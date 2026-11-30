import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  DECODER_DEAD_END_CODE, DECODER_INVALID_PREFIX_CODE, DecoderDeadEndError, DecoderInvalidPrefixError,
  createJsonLogitsProcessor, finalizeDecoderDiagnostic, validateRedactedDecoderDiagnostic,
} from '../inference/json-decoding.js';
import { createDecoderDeadEndDiagnostic } from '../inference/decoder-diagnostic.js';

function tokenizer(parts) { return { all_special_ids: [1], decode(ids) { return ids.map((id) => parts[Number(id)] ?? '').join(''); } }; }
function fail(processor, generated, scores) {
  try { processor([[99n, ...generated.map(BigInt)]], { dims: [1, scores.length], data: Float32Array.from(scores) }); }
  catch (error) { return error; }
  assert.fail('expected decoder failure');
}

test('invalid current prefix has a separate stable error path and redacted envelope', () => {
  const secret = 'private customer prompt';
  const processor = createJsonLogitsProcessor(tokenizer({ 0: '', 1: '', 2: `{${secret}` }), { promptTokens: 1, eosTokenIds: [0] });
  const error = fail(processor, [2], [-Infinity, -Infinity, -Infinity]);
  assert.ok(error instanceof DecoderInvalidPrefixError);
  assert.equal(error instanceof DecoderDeadEndError, false);
  assert.equal(error.code, DECODER_INVALID_PREFIX_CODE);
  assert.equal(error.diagnostic.fault, 'current_prefix_invalid');
  assert.equal(error.diagnostic.terminal, undefined);
  assert.equal(error.diagnostic.phase, 'prefix_validation');
  assert.deepEqual(error.diagnostic.counts, { generatedTokens: 1, utf8Bytes: 24, codePoints: 24, modelChecks: 0, modelRejections: 0, fallbackChecks: 0, fallbackRejections: 0, totalChecks: 0, totalRejections: 0 });
  assert.deepEqual(error.diagnostic.state, { complete: false, insideString: false, fallbackConfigured: false });
  assert.equal(JSON.stringify(error.diagnostic).includes(secret), false);
  assert.equal(JSON.stringify(error.diagnostic).includes('tokenId'), false);
  assert.equal(processor.stats.invalidPrefixes, 1);
  assert.equal(processor.stats.deadEnds, 0);
  assert.equal(validateRedactedDecoderDiagnostic(error.diagnostic), error.diagnostic);
});

test('candidate budget terminal and counters reconcile deterministically', () => {
  const processor = createJsonLogitsProcessor(tokenizer({ 0: '', 1: '', 2: '{', 3: 'bad', 4: 'also-bad' }), { promptTokens: 1, eosTokenIds: [0], maxCandidateChecks: 1 });
  const error = fail(processor, [2], [-Infinity, -Infinity, -Infinity, 10, 9]);
  assert.ok(error instanceof DecoderDeadEndError);
  assert.equal(error.code, DECODER_DEAD_END_CODE);
  assert.equal(error.diagnostic.terminal, 'candidate_budget_exhausted');
  assert.equal(error.diagnostic.phase, 'model_candidates');
  assert.deepEqual(error.diagnostic.counts, { generatedTokens: 1, utf8Bytes: 1, codePoints: 1, modelChecks: 1, modelRejections: 1, fallbackChecks: 0, fallbackRejections: 0, totalChecks: 1, totalRejections: 1 });
});

test('local-full bounds Unicode tail and deltas by UTF-8 bytes and finalizes exact SHA-256', async () => {
  const text = '{"x":"🙂🙂🙂"';
  const diagnostic = createDecoderDeadEndDiagnostic({
    options: { mode: 'local-full', maxTailBytes: 5, maxCandidateDeltaBytes: 64, maxCandidateRecords: 1 },
    terminal: 'fallback_exhausted', phase: 'fallback_candidates', text, generatedTokens: 4,
    modelChecks: 1, modelRejections: 1, fallbackChecks: 1, fallbackRejections: 1,
    candidateRecords: [{ source: 'fallback', rank: 1, tokenId: 7, rejection: 'prefix_rejected', delta: '🙂'.repeat(20) }],
  });
  assert.equal(Buffer.byteLength(diagnostic.local.tail, 'utf8') <= 5, true);
  assert.equal(diagnostic.local.tail, '🙂"');
  assert.equal(Buffer.byteLength(diagnostic.local.candidates[0].delta, 'utf8'), 64);
  assert.equal(diagnostic.local.finalized, false);
  assert.equal(diagnostic.local.sha256, null);
  const finalized = await finalizeDecoderDiagnostic(diagnostic);
  assert.equal(finalized.local.finalized, true);
  assert.equal(finalized.local.sha256, `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`);
  assert.equal(finalized.local.tail, diagnostic.local.tail);
});

test('fallback records use the stable fallback taxonomy and bounded record count', () => {
  const processor = createJsonLogitsProcessor(tokenizer({ 0: '', 1: '', 2: '{', 3: 'bad', 4: 'worse', 5: ']' }), {
    promptTokens: 1, eosTokenIds: [0], fallbackTokens: [5], maxCandidateChecks: 2,
    diagnostics: { mode: 'local-full', maxTailBytes: 1, maxCandidateRecords: 2 },
  });
  const error = fail(processor, [2], [-Infinity, -Infinity, -Infinity, 10, 9, -Infinity]);
  assert.equal(error.diagnostic.terminal, 'fallback_exhausted');
  assert.equal(error.diagnostic.phase, 'fallback_candidates');
  assert.deepEqual(error.diagnostic.local.candidates.map(({ source, tokenId, rejection }) => ({ source, tokenId, rejection })), [
    { source: 'model', tokenId: 3, rejection: 'prefix_rejected' },
    { source: 'model', tokenId: 4, rejection: 'prefix_rejected' },
  ]);
  assert.deepEqual(error.diagnostic.counts, { generatedTokens: 1, utf8Bytes: 1, codePoints: 1, modelChecks: 2, modelRejections: 2, fallbackChecks: 1, fallbackRejections: 1, totalChecks: 3, totalRejections: 3 });
});

test('public redacted validator rejects extra fields and irreconcilable or tampered counts', async () => {
  const good = createDecoderDeadEndDiagnostic({ terminal: 'finite_candidates_exhausted', phase: 'model_candidates', text: '{', generatedTokens: 1 });
  assert.throws(() => validateRedactedDecoderDiagnostic({ ...good, suffix: 'leak' }), /envelope is invalid/);
  assert.throws(() => validateRedactedDecoderDiagnostic({ ...good, counts: { ...good.counts, totalChecks: 1 } }), /do not reconcile/);
  await assert.rejects(() => finalizeDecoderDiagnostic({ mode: 'local-full', local: { finalized: false } }), /unavailable or was tampered/);
});

test('rejects unknown diagnostic privacy modes before decoding', () => {
  assert.throws(() => createJsonLogitsProcessor(tokenizer({ 0: '' }), { promptTokens: 1, eosTokenIds: [0], diagnostics: { mode: 'verbose' } }), /must be redacted or local-full/);
});
