import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductionDecoding, createWorkerDecoding } from '../inference/worker-decoding.js';
import { DEFAULT_OUTPUT_PROTOCOL, MODEL_IR_DECODER_VERSION } from '../inference/model-identity.js';

const modelIrProtocol = Object.freeze({ format: 'satsuki-model/0', decoderVersion: MODEL_IR_DECODER_VERSION });

function constraints() {
  return {
    version: 'satsuki-decoding-constraints/1', format: 'satsuki-model/0', isEdit: false,
    capabilities: {
      version: 'satsuki-capabilities/1', catalogId: 'worker-test', revision: 1,
      formats: ['satsuki-response/1'],
      limits: { maxDepth: 4, maxNodes: 8, maxOperations: 4, maxRepeat: 2, maxStringLength: 64, maxResponseBytes: 512 },
      types: {
        column: { version: 1, description: 'Column', generation: true, lowering: 'identity', children: 'ordered', repeat: false,
          properties: {}, bindings: {}, events: {} },
      },
      bindings: [], actions: {},
    },
    sceneIds: [], sceneIndex: [],
    planProfile: { version: 'satsuki-plan-decoding/1', compatibility: 'canonical',
      recipes: { version: 'satsuki-plan-recipes/2', defaultLayout: 'column', layouts: { column: { rootType: 'column' } } } },
  };
}

function tokenizer(pieces) {
  return {
    all_special_ids: [0],
    decode(ids) { return ids.map((id) => pieces[Number(id)] ?? '').join(''); },
    encode(text) { return text === '\n' ? [4] : [10, 11]; },
  };
}

function logits(values) { return { dims: [1, values.length], data: Float32Array.from(values) }; }

test('worker decoding defaults to JSON and selects Model IR only from matching explicit identity and request', () => {
  assert.equal(createWorkerDecoding, createProductionDecoding);
  const tok = tokenizer({ 0: '', 1: '{', 2: '{}', 4: '\n', 5: 'S0 create' });
  const json = createWorkerDecoding(tok, {
    identity: { outputProtocol: DEFAULT_OUTPUT_PROTOCOL }, requestedProtocol: DEFAULT_OUTPUT_PROTOCOL,
    promptTokens: 0, eosTokenIds: [0],
  });
  assert.equal(json.decoding, 'json-object-greedy');
  assert.deepEqual(json.outputProtocol, DEFAULT_OUTPUT_PROTOCOL);

  assert.throws(() => createWorkerDecoding(tok, {
    identity: { outputProtocol: DEFAULT_OUTPUT_PROTOCOL }, requestedProtocol: modelIrProtocol,
    uiConstraints: constraints(), promptTokens: 0, eosTokenIds: [0],
  }), /does not match/);
  assert.throws(() => createWorkerDecoding(tok, {
    identity: { outputProtocol: modelIrProtocol }, requestedProtocol: modelIrProtocol,
    promptTokens: 0, eosTokenIds: [0],
  }), /requires satsuki-model\/0 decoding constraints/);
  assert.throws(() => createWorkerDecoding(tok, {
    identity: { outputProtocol: modelIrProtocol }, requestedProtocol: modelIrProtocol,
    uiConstraints: { ...constraints(), format: 'satsuki-response/1' }, promptTokens: 0, eosTokenIds: [0],
  }), /requires satsuki-model\/0 decoding constraints/);

  const modelIr = createWorkerDecoding(tok, {
    identity: { outputProtocol: modelIrProtocol }, requestedProtocol: modelIrProtocol,
    uiConstraints: constraints(), promptTokens: 0, eosTokenIds: [0],
  });
  assert.equal(modelIr.decoding, 'satsuki-model-prefix-greedy');
  assert.deepEqual(modelIr.outputProtocol, modelIrProtocol);
});

test('public and worker routes share exact JSON fallback configuration and truthful forced-fallback stats', () => {
  const fallbackText = ['"}', '"]', '}', ']', '"', ',"', '":""', 'null', '0', 'true', 'false'];
  const pieces = { 0: '', 1: '{', 2: '{"x"', 3: '}', 4: 'bad' };
  const tok = {
    all_special_ids: [0],
    decode(ids) { return ids.map((id) => pieces[Number(id)] ?? '').join(''); },
    encode(text) { const index = fallbackText.indexOf(text); return index === 2 ? [3] : [20 + Math.max(0, index), 40]; },
  };
  const args = { identity: { outputProtocol: DEFAULT_OUTPUT_PROTOCOL }, requestedProtocol: DEFAULT_OUTPUT_PROTOCOL,
    uiConstraints: undefined, promptTokens: 0, eosTokenIds: [0] };
  const worker = createWorkerDecoding(tok, args);
  assert.deepEqual(worker.configuration, { format: 'satsuki-production-decoding/1', fallbackTokens: [3], allowWhitespaceProgress: false, allowCompleteContinuation: false, maxCandidateChecks: 512 });

  const scores = logits([-Infinity, -Infinity, -Infinity, -Infinity, -Infinity]);
  worker.processor([[1n]], scores);
  assert.equal(scores.data[3], 0);
  assert.equal(worker.processor.stats.fallbackChecks, 1);
  assert.equal(worker.processor.stats.fallbackRecoveries, 1);
  assert.equal(worker.processor.stats.fallbackRejectedTokens, 0);
});

test('S0 worker route preserves EOS, cancellation, and newline fallback behavior with truthful metrics', () => {
  const tok = tokenizer({ 0: '', 2: 'S0 unsupported reason="x"', 3: 'S0 unsupported reason="x', 4: '\n', 5: 'S0 create' });
  let cancelled = false;
  const route = createWorkerDecoding(tok, {
    identity: { outputProtocol: modelIrProtocol }, requestedProtocol: modelIrProtocol,
    uiConstraints: constraints(), promptTokens: 0, eosTokenIds: [0], isCancelled: () => cancelled,
  });

  const eosScores = logits([1, 9, 8, 7, 6, 5]);
  route.processor([[2n]], eosScores);
  assert.equal(eosScores.data[0], 0);

  cancelled = true;
  const cancelledScores = logits([-3, 9, 8, 7, 6, 5]);
  route.processor([[3n]], cancelledScores);
  assert.equal(cancelledScores.data[0], 0);
  cancelled = false;

  const fallbackScores = logits(Array(6).fill(-Infinity));
  route.processor([[5n]], fallbackScores);
  assert.equal(fallbackScores.data[4], 0);
  assert.equal(route.processor.stats.fallbackRecoveries, 1);
  assert.ok(route.processor.stats.fallbackChecks >= 1);
});
