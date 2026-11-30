import { isJsonObjectPrefix } from './json-prefix.js';
import { createDecoderDeadEndDiagnostic, createDecoderInvalidPrefixDiagnostic, DecoderDeadEndError, DecoderInvalidPrefixError, normalizeDecoderDiagnosticOptions } from './decoder-diagnostic.js';

export { DECODER_DEAD_END_CODE, DECODER_DIAGNOSTIC_VERSION, DECODER_INVALID_PREFIX_CODE, DecoderDeadEndError, DecoderInvalidPrefixError, finalizeDecoderDiagnostic, validateDecoderDiagnostic, validateRedactedDecoderDiagnostic } from './decoder-diagnostic.js';

function endsInsideString(text) {
  let quoted = false;
  let escaped = false;
  for (const char of text) {
    if (!quoted) { if (char === '"') quoted = true; }
    else if (escaped) escaped = false;
    else if (char === '\\') escaped = true;
    else if (char === '"') quoted = false;
  }
  return quoted;
}

function getTopKCandidates(scores, maxK = 128) {
  const K = Math.min(maxK, scores.length);
  const topIds = new Int32Array(K).fill(-1);
  const topScores = new Float32Array(K).fill(-Infinity);

  for (let id = 0; id < scores.length; id += 1) {
    const score = scores[id];
    if (!Number.isFinite(score) || score <= topScores[0]) continue;

    let i = 0;
    while (i < K - 1 && score > topScores[i + 1]) {
      topScores[i] = topScores[i + 1];
      topIds[i] = topIds[i + 1];
      i += 1;
    }
    topScores[i] = score;
    topIds[i] = id;
  }
  return Array.from(topIds).filter((id) => id >= 0);
}

function hasFiniteCandidate(scores) {
  for (const score of scores) if (Number.isFinite(score)) return true;
  return false;
}

// Greedy decoding only: select the highest scoring token that can extend JSON.
// Decode the entire candidate sequence because byte-level tokens are contextual.
export function createJsonLogitsProcessor(tokenizer, {
  promptTokens,
  eosTokenIds,
  checkPrefix = isJsonObjectPrefix,
  isCancelled,
  fallbackTokens = [],
  maxCandidateChecks = 512,
  allowWhitespaceProgress = false,
  allowCompleteContinuation = false,
  diagnostics,
} = {}) {
  const eos = new Set(eosTokenIds.map(Number));
  const special = new Set((tokenizer.all_special_ids ?? []).map(Number));
  const decode = (ids) => ids.length ? tokenizer.decode(ids, { skip_special_tokens: true, clean_up_tokenization_spaces: false }) : '';
  if (!eos.size) throw new Error('JSON decoding requires an end-of-sequence token');

  const diagnosticOptions = normalizeDecoderDiagnosticOptions(diagnostics);
  const stats = { processingMs: 0, candidateChecks: 0, rejectedTokens: 0, fallbackChecks: 0, fallbackRejectedTokens: 0, fallbackRecoveries: 0, deadEnds: 0, invalidPrefixes: 0 };
  const processor = (inputIds, logits) => {
    const started = performance.now();
    try {
    if (inputIds.length !== 1 || logits.dims[0] !== 1) throw new Error('JSON decoding supports one sequence at a time');
    const scores = logits.data;
    let chosen = -1;

    if (isCancelled && isCancelled()) {
      for (const id of eos) if (id < scores.length && (chosen < 0 || scores[id] > scores[chosen])) chosen = id;
      if (chosen < 0) chosen = Array.from(eos)[0];
      scores.fill(-Infinity);
      scores[chosen] = 0;
      return logits;
    }

    const generated = inputIds[0].slice(promptTokens);
    const text = decode(generated);
    const prefix = checkPrefix(text);
    const insideString = endsInsideString(text);
    let rejected = 0;
    let fallbackChecks = 0;
    let fallbackRejected = 0;
    const candidateRecords = [];
    let checkCount = 0;
    let candidateLimitReached = false;
    if (!prefix.valid) {
      const diagnostic = createDecoderInvalidPrefixDiagnostic({
        options: diagnosticOptions, phase: 'prefix_validation', text,
        generatedTokens: generated.length, complete: prefix.complete, insideString, fallbackConfigured: fallbackTokens.length > 0,
      });
      stats.invalidPrefixes += 1;
      processor.lastDiagnostic = diagnostic;
      throw new DecoderInvalidPrefixError('JSON decoding encountered an invalid prefix', diagnostic);
    }

    if (prefix.complete && !allowCompleteContinuation) {
      // End immediately after the object; do not let trailing whitespace loop.
      for (const id of eos) if (id < scores.length && (chosen < 0 || scores[id] > scores[chosen])) chosen = id;
      if (chosen < 0 && eos.size) chosen = Array.from(eos)[0];
    } else {
      let ordered = null;
      while (chosen < 0 && checkCount < maxCandidateChecks) {
        let candidate = -1;
        if (ordered?.length) candidate = ordered.pop();
        else {
          let best = -Infinity;
          for (let id = 0; id < scores.length; id += 1) {
            if (scores[id] > best) { best = scores[id]; candidate = id; }
          }
        }
        if (candidate < 0 || !Number.isFinite(scores[candidate])) break;
        const candidateScore = scores[candidate];
        checkCount += 1;
        stats.candidateChecks += 1;
        let rejection = null;
        let candidateDelta = '';
        if (eos.has(candidate)) {
          if (prefix.complete) chosen = candidate;
          else rejection = 'eos_before_complete';
        } else if (!special.has(candidate)) {
          const next = decode([...generated, BigInt(candidate)]);
          candidateDelta = next.slice(text.length);
          const progress = next !== text
            && (allowWhitespaceProgress || insideString || next.trimEnd() !== text.trimEnd());
          if (progress && checkPrefix(next).valid) chosen = candidate;
          else if (next === text) rejection = 'no_text_progress';
          else if (!allowWhitespaceProgress && !insideString && next.trimEnd() === text.trimEnd()) rejection = 'whitespace_only_progress';
          else rejection = 'prefix_rejected';
        } else rejection = 'special_token';
        // Usually the first token is valid. Avoid repeated vocabulary scans when
        // the model strongly prefers many invalid continuations.
        if (chosen < 0) {
          candidateRecords.push({ source: 'model', rank: checkCount, tokenId: candidate, score: candidateScore, rejection, delta: candidateDelta });
          scores[candidate] = -Infinity; rejected += 1; stats.rejectedTokens += 1;
        }
        if (chosen < 0 && rejected === 8) {
          ordered = getTopKCandidates(scores, 128);
        }
      }
      candidateLimitReached = chosen < 0 && checkCount >= maxCandidateChecks
        && hasFiniteCandidate(scores);

      // Fallback Recovery: if the model's logits produce no valid continuation,
      // probe structural fallback tokens (e.g. closing quotes, braces, brackets)
      // to safely complete or advance the JSON syntax instead of crashing.
      if (chosen < 0 && Array.isArray(fallbackTokens) && fallbackTokens.length > 0) {
        for (const fbId of fallbackTokens) {
          const idNum = Number(fbId);
          if (idNum >= 0 && idNum < scores.length && !eos.has(idNum) && !special.has(idNum)) {
            stats.candidateChecks += 1;
            stats.fallbackChecks += 1;
            fallbackChecks += 1;
            const next = decode([...generated, BigInt(idNum)]);
            const progress = next !== text
              && (allowWhitespaceProgress || insideString || next.trimEnd() !== text.trimEnd());
            if (progress && checkPrefix(next).valid) {
              chosen = idNum;
              stats.fallbackRecoveries += 1;
              break;
            }
            let rejection = 'prefix_rejected';
            if (next === text) rejection = 'no_text_progress';
            else if (!allowWhitespaceProgress && !insideString && next.trimEnd() === text.trimEnd()) rejection = 'whitespace_only_progress';
            candidateRecords.push({ source: 'fallback', rank: fallbackChecks, tokenId: idNum, rejection, delta: next.slice(text.length) });
            stats.rejectedTokens += 1;
            stats.fallbackRejectedTokens += 1;
            fallbackRejected += 1;
          }
        }
      }
    }
    if (chosen < 0) {
      const diagnostic = createDecoderDeadEndDiagnostic({
        options: diagnosticOptions,
        terminal: fallbackTokens.length > 0 ? 'fallback_exhausted' : candidateLimitReached ? 'candidate_budget_exhausted' : 'finite_candidates_exhausted',
        phase: fallbackTokens.length > 0 ? 'fallback_candidates' : 'model_candidates',
        text, generatedTokens: generated.length, complete: prefix.complete, insideString,
        fallbackConfigured: fallbackTokens.length > 0, modelChecks: checkCount, modelRejections: rejected,
        fallbackChecks, fallbackRejections: fallbackRejected,
        candidateRecords,
      });
      stats.deadEnds += 1;
      processor.lastDiagnostic = diagnostic;
      throw new DecoderDeadEndError('No valid JSON continuation is available from this model', diagnostic);
    }
    scores.fill(-Infinity);
    scores[chosen] = 0;
    return logits;
    } finally {
      stats.processingMs += performance.now() - started;
    }
  };
  return Object.assign(processor, { stats, lastDiagnostic: null });
}
