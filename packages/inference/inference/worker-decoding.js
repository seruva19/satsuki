import { createJsonLogitsProcessor } from './json-decoding.js';
import { createModelIrPrefixChecker, createSatsukiPrefixChecker } from './satsuki-prefix.js';
import {
  DEFAULT_OUTPUT_PROTOCOL,
  JSON_OUTPUT_FORMAT,
  MODEL_IR_OUTPUT_FORMAT,
  validateOutputProtocol,
} from './model-identity.js';

function equalProtocol(left, right) {
  return left?.format === right?.format && left?.decoderVersion === right?.decoderVersion;
}

function encodedSingleTokens(tokenizer, strings) {
  const tokens = [];
  if (typeof tokenizer.encode !== 'function') return tokens;
  for (const text of strings) {
    try {
      const encoded = tokenizer.encode(text, { add_special_tokens: false });
      const ids = Array.isArray(encoded) ? encoded : Array.from(encoded);
      if (ids.length === 1 && Number.isInteger(Number(ids[0])) && !tokens.includes(Number(ids[0]))) tokens.push(Number(ids[0]));
    } catch { /* A tokenizer is not required to encode every fallback probe. */ }
  }
  return tokens;
}

export function createProductionDecoding(tokenizer, {
  identity,
  requestedProtocol,
  uiConstraints,
  promptTokens,
  eosTokenIds,
  isCancelled,
  diagnostics,
} = {}) {
  const identityProtocol = validateOutputProtocol(identity?.outputProtocol, 'Loaded worker output protocol');
  const selectedProtocol = validateOutputProtocol(requestedProtocol, 'Requested generation output protocol');
  if (!equalProtocol(selectedProtocol, identityProtocol)) {
    throw new Error('Requested generation output protocol does not match the loaded model identity');
  }

  let checkPrefix;
  let fallbackTokens;
  let allowWhitespaceProgress = false;
  let allowCompleteContinuation = false;
  let decoding;
  if (selectedProtocol.format === MODEL_IR_OUTPUT_FORMAT) {
    if (!uiConstraints || uiConstraints.format !== MODEL_IR_OUTPUT_FORMAT) {
      throw new Error(`Model IR generation requires ${MODEL_IR_OUTPUT_FORMAT} decoding constraints`);
    }
    checkPrefix = createModelIrPrefixChecker(uiConstraints);
    fallbackTokens = encodedSingleTokens(tokenizer, ['\n', '  ', '"', ']', '}', '=']);
    allowWhitespaceProgress = true;
    allowCompleteContinuation = true;
    decoding = 'satsuki-model-prefix-greedy';
  } else {
    if (selectedProtocol.format !== JSON_OUTPUT_FORMAT || !equalProtocol(selectedProtocol, DEFAULT_OUTPUT_PROTOCOL)) {
      throw new Error('Unsupported worker output protocol');
    }
    checkPrefix = uiConstraints ? createSatsukiPrefixChecker(uiConstraints) : undefined;
    fallbackTokens = encodedSingleTokens(tokenizer, ['"}', '"]', '}', ']', '"', ',"', '":""', 'null', '0', 'true', 'false']);
    decoding = checkPrefix ? 'satsuki-schema-greedy' : 'json-object-greedy';
  }

  const maxCandidateChecks = 512;
  const processor = createJsonLogitsProcessor(tokenizer, {
    promptTokens,
    eosTokenIds,
    checkPrefix,
    fallbackTokens,
    isCancelled,
    allowWhitespaceProgress,
    allowCompleteContinuation,
    maxCandidateChecks,
    diagnostics,
  });
  const configuration = Object.freeze({
    format: 'satsuki-production-decoding/1',
    fallbackTokens: Object.freeze([...fallbackTokens]),
    allowWhitespaceProgress,
    allowCompleteContinuation,
    maxCandidateChecks,
  });
  return Object.freeze({
    processor,
    outputProtocol: selectedProtocol,
    decoding,
    constrained: Boolean(checkPrefix),
    configuration,
  });
}

// Kept as an alias for existing worker callers. Both names are the same
// function object so browser gates cannot accidentally reconstruct a nearby,
// but behaviorally different, decoder.
export const createWorkerDecoding = createProductionDecoding;

