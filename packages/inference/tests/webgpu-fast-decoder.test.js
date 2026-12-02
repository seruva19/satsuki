import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { Tensor } from '@huggingface/transformers';
import { validateCheckpointProfile } from '@satsuki/ir/contracts/checkpoint-profile.js';
import {
  argmaxFp16ExcludingEos,
  createFastWebGpuDecoder,
  isExactTokenPrefix,
} from '../inference/webgpu-fast-decoder.js';
import {
  buildKvCropOnnxBytes,
  cropCpuKvMap,
  createHybridSpeculativeDrafter,
} from '../inference/speculative-helpers.js';
import { loadHybridWebGpuModel } from '../inference/hybrid-webgpu-loader.js';
import {
  COMPACT_PLAN_PREFIX_TEXT,
  IncrementalCompactPlanTracker,
  finalizeCompactPlanText,
  resolveForcedPrefixIds,
} from '../inference/compact-plan-helpers.js';
import {
  COMPACT_PLAN_OUTPUT_FORMAT,
  COMPACT_PLAN_OUTPUT_PROTOCOL,
  DEFAULT_OUTPUT_PROTOCOL,
  summarizeManifest,
  validateGenerationMetrics,
  validateLoadedIdentity,
} from '../inference/model-identity.js';
import { validateResolvedModelRequest } from '../inference/model-request.js';

const encode = (value) => new TextEncoder().encode(value);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sourceProvenanceSha256 = 'b'.repeat(64);
const CHECKPOINT_PROFILE = validateCheckpointProfile({
  version: 'satsuki-checkpoint-profile/1', id: 'fixture/compact-plan',
  source: { dataset: 'fixture@1', trainSha256: '1'.repeat(64), devSha256: '2'.repeat(64), sourceProvenanceSha256 },
  prompt: { protocolVersion: 'fixture-messages/1', serialization: 'compact-json-v1',
    chatTemplate: { applyChatTemplate: true, addGenerationPrompt: true, enableThinking: false }, maxSequenceTokens: 2048,
    routes: { create: { systemSha256: '3'.repeat(64) }, edit: { systemSha256: '4'.repeat(64) } } },
  outputs: { create: { format: 'satsuki-ast/1' }, edit: { format: 'satsuki-edit/1' } },
  componentAbi: { version: 'satsuki-component-abi/1', id: 'fixture/components', sha256: '5'.repeat(64) },
});

function compactPlanTokenizer() {
  const pieces = new Map([
    [11, COMPACT_PLAN_PREFIX_TEXT],
    [21, ' create column\n'],
    [22, 'end'],
  ]);
  return {
    all_special_ids: [99],
    encode(text) {
      if (text === COMPACT_PLAN_PREFIX_TEXT) return [11];
      return Array.from(text, (char) => char.charCodeAt(0));
    },
    decode(ids) {
      if (ids.map(Number).join(',') === '11') return COMPACT_PLAN_PREFIX_TEXT;
      return ids.map((id) => pieces.get(Number(id)) ?? '').join('');
    },
  };
}

test('generic fast decoder emits token deltas, uses fp16/logits argmax, and disposes cleanly', async () => {
  assert.equal(isExactTokenPrefix([1, 2, 3], [1, 2]), true);
  assert.equal(isExactTokenPrefix([1, 2], [1, 2]), false);
  const logits = new Uint16Array(1200);
  logits[99] = 0x7c00;
  logits[21] = 0x4000;
  assert.equal(argmaxFp16ExcludingEos(logits, new Set([99])), 21);

  const tokenizer = compactPlanTokenizer();
  tokenizer.apply_chat_template = () => ({
    input_ids: new Tensor('int64', new BigInt64Array([1n, 2n, 3n]), [1, 3]),
  });
  const tensors = new Set();
  const session = {
    inputNames: ['input_ids'],
    outputNames: ['logits'],
    inputMetadata: [],
    async run(feeds) {
      const last = Number(feeds.input_ids.data.at(-1));
      const next = last === 11 ? 21 : 22;
      const data = new Uint16Array(1200);
      data[next] = 0x4000;
      const tensor = { location: 'cpu', dims: [1, 1, 1200], data, dispose() { tensors.delete(tensor); } };
      tensors.add(tensor);
      return { logits: tensor };
    },
  };
  const decoder = createFastWebGpuDecoder({
    model: { sessions: { model: session }, generation_config: { eos_token_id: [99] } },
    tokenizer,
    TensorCtor: Tensor,
    eosIds: [99],
    forcedPrefixIds: [11],
    forcedPrefixText: COMPACT_PLAN_PREFIX_TEXT,
    createLineTracker: (args) => new IncrementalCompactPlanTracker(args),
    finalizeText: finalizeCompactPlanText,
    speculative: false,
  });
  const deltas = [];
  const result = await decoder.generate({
    messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
    onToken(delta, ids) { deltas.push([delta, ids]); },
  });
  assert.equal(result.text, `${COMPACT_PLAN_PREFIX_TEXT} create column\nend`);
  assert.deepEqual(deltas.map(([, ids]) => ids), [[21], [22]]);
  assert.equal(result.aborted, false);
  await decoder.dispose();
});

test('speculative helpers crop CPU KV, emit a Slice graph, and draft generically without protocol IDs', () => {
  const bytes = buildKvCropOnnxBytes({ numLayers: 1, kvHeads: 1, headDim: 2 });
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 20);
  const kvMap = { 'past_key_values.0.key': { type: 'float32', data: new Float32Array([1, 2, 3, 4]), dims: [1, 1, 2, 2] } };
  const cropped = cropCpuKvMap(kvMap, 1, Tensor);
  assert.deepEqual(Array.from(cropped['past_key_values.0.key'].data), [1, 2]);

  const drafter = createHybridSpeculativeDrafter({
    entries: [['1', 2, 0.9]],
    eosIds: [3],
    maxDraftTokens: 4,
  });
  assert.deepEqual(drafter.draft([1], [], 4, null), []);
  assert.deepEqual(drafter.draft([], [1], 4, null), [2]);
});

test('hybrid WebGPU loader gates verified assets and falls back to standard loading', async () => {
  const calls = [];
  const Auto = {
    async from_pretrained(source, options) {
      calls.push({ source, options });
      if (options.model_file_name === 'model_hybrid' && !state.allowHybrid) throw new Error('missing hybrid graph');
      return { source, options };
    },
  };
  const state = { allowHybrid: true };
  const gated = await loadHybridWebGpuModel({
    AutoModelCtor: Auto, modelSource: 'fixture/model', dtype: 'q4f16', device: 'webgpu', hasAsset: () => false,
  });
  assert.equal(gated.modelVariant, 'standard');
  assert.match(gated.fallbackReason, /does not contain/);
  assert.equal(calls.at(-1).options.model_file_name, undefined);

  calls.length = 0;
  const hybrid = await loadHybridWebGpuModel({
    AutoModelCtor: Auto, modelSource: 'fixture/model', dtype: 'q4f16', device: 'webgpu', hasAsset: () => true,
  });
  assert.equal(hybrid.modelVariant, 'hybrid');
  assert.equal(calls[0].options.model_file_name, 'model_hybrid');
  assert.equal(calls[0].options.session_options.externalData[0].path, 'model_q4f16.onnx_data');

  state.allowHybrid = false;
  const fallback = await loadHybridWebGpuModel({
    AutoModelCtor: Auto, modelSource: 'fixture/model', dtype: 'q4f16', device: 'webgpu', hasAsset: () => true,
  });
  assert.equal(fallback.modelVariant, 'standard');
  assert.match(fallback.fallbackReason, /missing hybrid graph/);

  state.allowHybrid = true;
  calls.length = 0;
  const localMissingLoader = await loadHybridWebGpuModel({
    AutoModelCtor: Auto, modelSource: 'fixture/model', dtype: 'q4f16', device: 'webgpu', localFilesOnly: true, hasAsset: () => true,
  });
  assert.equal(localMissingLoader.modelVariant, 'standard');
  assert.match(localMissingLoader.fallbackReason, /loadExternalDataBytes/);

  calls.length = 0;
  const verifiedWeights = new Uint8Array([1, 2, 3, 4]);
  const localVerifiedHybrid = await loadHybridWebGpuModel({
    AutoModelCtor: Auto,
    modelSource: 'fixture/model',
    dtype: 'q4f16',
    device: 'webgpu',
    localFilesOnly: true,
    hasAsset: () => true,
    loadExternalDataBytes: async (assetPath) => {
      assert.equal(assetPath, 'onnx/model_q4f16.onnx_data');
      return verifiedWeights;
    },
  });
  assert.equal(localVerifiedHybrid.modelVariant, 'hybrid');
  assert.equal(calls[0].options.session_options.externalData[0].data, verifiedWeights);
});

test('compact-plan identity, manifest hash, metrics, and request validation fail closed', () => {
  const tokenizerBytes = encode('tokenizer');
  const configBytes = encode('config');
  const onnxBytes = encode('onnx');
  const weightsBytes = encode('weights');
  const hybridBytes = encode('hybrid');
  const manifest = {
    format: 'eidos-transformersjs-export-v1', base_model: 'Fixture/Base', base_revision: 'rev',
    source_provenance: { sha256: sourceProvenanceSha256 },
    target: { device: 'webgpu', dtype: 'q4f16' },
    prompt: { apply_chat_template: true, add_generation_prompt: true, enable_thinking: false },
    compatibility_profile: CHECKPOINT_PROFILE,
    output_protocol: { format: COMPACT_PLAN_OUTPUT_FORMAT, decoder_version: COMPACT_PLAN_OUTPUT_PROTOCOL.decoderVersion },
    checkpoint_sha256: { 'tokenizer.json': sha256(tokenizerBytes), 'config.json': sha256(configBytes) },
    artifact_sha256: {
      'onnx/model_q4f16.onnx': sha256(onnxBytes),
      'onnx/model_q4f16.onnx_data': sha256(weightsBytes),
      'onnx/model_hybrid_q4f16.onnx': sha256(hybridBytes),
    },
  };
  const summary = summarizeManifest(manifest, { manifestUrl: 'https://example.test/manifest.json', manifestSha256: 'a'.repeat(64) });
  assert.equal(summary.outputProtocol.format, COMPACT_PLAN_OUTPUT_FORMAT);
  assert.equal(summary.hashes.hybridOnnx, sha256(hybridBytes));

  const request = validateResolvedModelRequest({
    requestedKey: 'compact', resolvedKey: 'compact',
    config: {
      key: 'compact', repo: 'fixture/compact', revision: 'rev', networkPolicy: 'remote-only', dtype: 'q4f16', device: 'webgpu',
      outputProtocol: COMPACT_PLAN_OUTPUT_PROTOCOL,
      fastDecoder: { enabled: true, preferHybrid: true, speculative: true, maxDraftTokens: 5, warmup: false, warmupSystemPrompt: 'system' },
    },
  });
  assert.equal(request.config.outputProtocol.format, COMPACT_PLAN_OUTPUT_FORMAT);
  assert.throws(() => validateResolvedModelRequest({
    requestedKey: 'compact', resolvedKey: 'compact',
    config: { ...request.config, outputProtocol: COMPACT_PLAN_OUTPUT_FORMAT },
  }), /must be an object/);

  const loaded = validateLoadedIdentity(request, {
    requestedKey: 'compact', resolvedKey: 'compact', repo: 'fixture/compact', revision: 'rev', dtype: 'q4f16', device: 'webgpu',
    manifest: null, outputProtocol: COMPACT_PLAN_OUTPUT_PROTOCOL,
  });
  const stats = { processingMs: 1, candidateChecks: 0, rejectedTokens: 0, fallbackChecks: 0, fallbackRejectedTokens: 0, fallbackRecoveries: 0 };
  const metrics = validateGenerationMetrics(loaded, {
    outputProtocol: COMPACT_PLAN_OUTPUT_PROTOCOL,
    decoderVersion: COMPACT_PLAN_OUTPUT_PROTOCOL.decoderVersion,
    decoding: 'satsuki-compact-plan-webgpu-fast',
    decoderMetrics: stats,
    compactPlanDecoding: { ...stats },
    outputTokens: 2,
    fastDecoder: { kvCacheHitLen: 3 },
    workerStages: {
      version: 'satsuki-worker-stages/1',
      stages: { chatTemplateMs: 1, backendGenerateMs: 2, finalDecodeMs: 1 },
      workerTotalMs: 4,
      backendFirstTokenMs: 1,
      tokens: { prompt: 3, output: 2 },
      decoderOverlapMs: 1,
      accountedMs: 4,
      unattributedMs: 0,
    },
  });
  assert.equal(metrics.decoding, 'satsuki-compact-plan-webgpu-fast');
  assert.throws(() => validateGenerationMetrics(loaded, { ...metrics, decoding: 'json-object-greedy' }), /decoding mode/);
  assert.throws(() => validateGenerationMetrics(loaded, { ...metrics, jsonDecoding: metrics.compactPlanDecoding }), /do not match the loaded output protocol/);
  assert.throws(() => validateGenerationMetrics(loaded, { ...metrics, fastDecoder: { unexpectedField: 1 } }), /unsupported field/);
  assert.throws(() => validateGenerationMetrics({ ...loaded, outputProtocol: DEFAULT_OUTPUT_PROTOCOL }, {
    outputProtocol: DEFAULT_OUTPUT_PROTOCOL,
    decoderVersion: DEFAULT_OUTPUT_PROTOCOL.decoderVersion,
    decoding: 'json-object-greedy',
    decoderMetrics: stats,
    jsonDecoding: { ...stats },
    outputTokens: 2,
    fastDecoder: { kvCacheHitLen: 3 },
    workerStages: metrics.workerStages,
  }), /only valid for compact-plan/);
  assert.throws(() => validateResolvedModelRequest({
    requestedKey: 'compact', resolvedKey: 'compact',
    config: { ...request.config, fastDecoder: { enabled: true, unknown: true } },
  }), /unknown/);
  assert.equal(DEFAULT_OUTPUT_PROTOCOL.format, 'satsuki-response/1');
});

const transformerMockSource = `
const state = globalThis.__satsukiCompactWorkerState;
const PREFIX = 'satsuki-compact-plan/1';
export const env = { fetch: async () => new Response(null, { status: 404 }), backends: { onnx: { wasm: {} } } };
export class Tensor {
  constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; }
  slice(_dim, range) {
    const start = Array.isArray(range) ? range[0] : 0;
    const end = Array.isArray(range) && range[1] == null ? this.data.length : range?.[1];
    return new Tensor(this.type, this.data.slice(start, end), [1, end - start]);
  }
}
export class TextStreamer {
  constructor(tokenizer, options) { this.tokenizer = tokenizer; Object.assign(this, options); }
}
export class LogitsProcessorList { push() {} }
export class InterruptableStoppingCriteria { interrupt() { this.interrupted = true; } }
export class StoppingCriteriaList { push() {} }
function tokenizer() {
  return {
    all_special_ids: [99],
    apply_chat_template() {
      return { input_ids: new Tensor('int64', new BigInt64Array([1n, 2n, 3n]), [1, 3]), attention_mask: new Tensor('int64', new BigInt64Array([1n, 1n, 1n]), [1, 3]) };
    },
    encode(text) { return text === PREFIX ? [11] : Array.from(text, (char) => char.charCodeAt(0)); },
    decode(ids) {
      if (ids.map(Number).join(',') === '11') return PREFIX;
      return ids.map((id) => Number(id) === 21 ? ' create column\\n' : Number(id) === 22 ? 'end' : '').join('');
    },
    batch_decode(tensor) {
      const ids = Array.from(tensor.data ?? tensor, Number);
      return [ids.includes(21) && ids.includes(22) ? ' create column\\nend' : ''];
    },
  };
}
function model() {
  return {
    sessions: state.includeSessions ? { model: {} } : undefined,
    generation_config: { eos_token_id: [99] },
    async generate(inputs) {
      state.generateCalls.push(inputs);
      if (inputs.streamer?.token_callback_function) inputs.streamer.token_callback_function([21]);
      if (inputs.streamer?.callback_function) inputs.streamer.callback_function(' create column\\nend');
      const promptLen = inputs.input_ids.dims[1];
      const data = new BigInt64Array(promptLen + 2);
      data.set(inputs.input_ids.data, 0);
      data[promptLen] = 21n;
      data[promptLen + 1] = 22n;
      return new Tensor('int64', data, [1, promptLen + 2]);
    },
    async dispose() { state.modelDisposed++; },
  };
}
async function factory(kind, source, options) {
  state.factoryOrder.push(kind);
  state.factoryCalls.push({ kind, source, options });
  return await new Promise((resolve) => state.factoryResolvers.push({ kind, resolve: () => resolve(kind === 'tokenizer' ? tokenizer() : model()) }));
}
export const AutoTokenizer = { from_pretrained: (source, options) => factory('tokenizer', source, options) };
export const AutoModelForCausalLM = { from_pretrained: (source, options) => factory('model', source, options) };
`;

const decoderMockSource = `
const state = globalThis.__satsukiCompactWorkerState;
export function createFastWebGpuDecoder(options) {
  state.decoderOptions.push(options);
  if (state.decoderShouldThrow) throw new Error('decoder init failed');
  return state.fastDecoder;
}
export function argmaxFp16ExcludingEos() { return 0; }
export function isExactTokenPrefix() { return false; }
export function extractContextPrefixIds() { return { systemPrefixIds: null, contextPrefixIds: null }; }
export function discoverKvLayout() { return null; }
`;

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test('SDK worker loads in parallel, streams compact fast-path tokens, cancels with GENERATION_CANCELLED, falls back greedily, and disposes', async (t) => {
  const originalGlobals = new Map(['self', 'navigator', '__satsukiCompactWorkerState']
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  const state = {
    factoryOrder: [], factoryCalls: [], factoryResolvers: [], decoderOptions: [],
    includeSessions: true, decoderShouldThrow: false, modelDisposed: 0, generateCalls: [],
    fastDecoder: null,
  };
  globalThis.__satsukiCompactWorkerState = state;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {
    gpu: {
      async requestAdapter() {
        return { features: new Set(), info: {}, async requestDevice() { return { destroy() {} }; } };
      },
    },
  } });

  const posted = [];
  const waiters = new Map();
  let onMessage;
  globalThis.self = {
    location: new URL('https://app.test/inference/worker.js'),
    addEventListener(type, listener) { if (type === 'message') onMessage = listener; },
    postMessage(message) {
      posted.push(message);
      if (['loaded', 'error', 'disposed', 'result'].includes(message.type)) {
        waiters.get(message.id)?.(message);
        waiters.delete(message.id);
      }
    },
  };

  const transformerUrl = `data:text/javascript,${encodeURIComponent(transformerMockSource)}`;
  const decoderUrl = `data:text/javascript,${encodeURIComponent(decoderMockSource)}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@huggingface/transformers') return { url: transformerUrl, shortCircuit: true };
      if (specifier === './webgpu-fast-decoder.js' && context.parentURL?.endsWith('/inference/worker.js')) {
        return { url: decoderUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  await import('../inference/worker.js');
  assert.equal(typeof onMessage, 'function');

  const send = (data) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker fixture timed out: ${data.type}/${data.id}`)), 3000);
    waiters.set(data.id, (message) => { clearTimeout(timer); resolve(message); });
    onMessage({ data });
  });
  const modelRequest = {
    requestedKey: 'compact', resolvedKey: 'compact',
    config: {
      key: 'compact', repo: 'fixture/compact', revision: 'rev', networkPolicy: 'remote-only', dtype: 'q4f16', device: 'webgpu',
      outputProtocol: COMPACT_PLAN_OUTPUT_PROTOCOL,
      fastDecoder: { enabled: true, preferHybrid: true, speculative: true, maxDraftTokens: 5, warmup: true },
    },
  };

  state.fastDecoder = {
    warmups: 0,
    disposals: 0,
    async warmup() { this.warmups++; return 1; },
    async generate({ onToken }) {
      onToken(' create column\n', [21]);
      onToken('end', [22]);
      return {
        aborted: false,
        text: `${COMPACT_PLAN_PREFIX_TEXT} create column\nend`,
        generatedTokenIds: [11, 21, 22],
        decodeSteps: 2,
        kvCacheHitLen: 3,
        kvCacheSlot: 'system',
        forwardTotalMs: 2,
        argmaxTotalMs: 0.25,
        trackerTotalMs: 0.25,
        hasGpuArgMax: false,
        specEnabled: true,
        specForwardSteps: 1,
        specDraftedTokens: 1,
        specAcceptedTokens: 1,
        specCropCount: 0,
        specCropTotalMs: 0,
        specTokensPerStep: 2,
        activeVocabSize: 1200,
      };
    },
    async dispose() { this.disposals++; },
  };

  const loadPromise = send({ type: 'load', id: 'load-fast', modelRequest });
  await flush();
  assert.deepEqual(state.factoryOrder, ['tokenizer', 'model']);
  assert.equal(state.factoryCalls[1].options.model_file_name, 'model_hybrid');
  for (const pending of state.factoryResolvers.splice(0)) pending.resolve();
  const loaded = await loadPromise;
  assert.equal(loaded.type, 'loaded', loaded.error?.message);
  assert.equal(loaded.identity.outputProtocol.format, COMPACT_PLAN_OUTPUT_FORMAT);
  assert.equal(state.decoderOptions.length, 1);
  assert.equal(state.decoderOptions[0].maxDraftTokens, 5);
  assert.equal(state.fastDecoder.warmups, 1);

  posted.length = 0;
  const result = await send({ type: 'generate', id: 'gen-fast', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], options: { maxNewTokens: 20 } });
  assert.equal(result.type, 'result', result.error?.message);
  assert.equal(result.text, `${COMPACT_PLAN_PREFIX_TEXT} create column\nend`);
  assert.equal(result.metrics.decoding, 'satsuki-compact-plan-webgpu-fast');
  assert.equal(result.metrics.outputTokens, 2);
  assert.equal(result.metrics.workerStages.tokens.output, 2);
  assert.equal(result.metrics.compactPlanDecoding.processingMs, result.metrics.decoderMetrics.processingMs);
  assert.equal(result.metrics.fastDecoder.kvCacheHitLen, 3);
  assert.deepEqual(posted.filter((message) => message.type === 'token').map((message) => message.delta), [' create column\n', 'end']);

  state.fastDecoder.generate = ({ abortSignal }) => new Promise((resolve) => {
    const done = () => resolve({ aborted: true, generatedTokenIds: [], decodeSteps: 0 });
    if (abortSignal.aborted) done();
    else abortSignal.addEventListener('abort', done, { once: true });
  });
  const cancelledPromise = send({ type: 'generate', id: 'gen-cancel', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], options: {} });
  await flush();
  onMessage({ data: { type: 'cancel', id: 'gen-cancel' } });
  const cancelled = await cancelledPromise;
  assert.equal(cancelled.type, 'error');
  assert.equal(cancelled.error.version, 'satsuki-worker-error/2');
  assert.equal(cancelled.error.code, 'GENERATION_CANCELLED');
  assert.equal(cancelled.error.failureReceipt.outcome, 'cancelled');

  state.includeSessions = false;
  const fallbackLoadPromise = send({ type: 'load', id: 'load-fallback', modelRequest });
  await flush();
  for (const pending of state.factoryResolvers.splice(0)) pending.resolve();
  await flush();
  for (const pending of state.factoryResolvers.splice(0)) pending.resolve();
  const fallbackLoaded = await fallbackLoadPromise;
  assert.equal(fallbackLoaded.type, 'loaded', fallbackLoaded.error?.message);
  assert.equal(state.factoryCalls.at(-1).options.model_file_name, undefined);
  const fallback = await send({ type: 'generate', id: 'gen-fallback', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], options: { maxNewTokens: 20 } });
  assert.equal(fallback.type, 'result', fallback.error?.message);
  assert.equal(fallback.metrics.decoding, 'satsuki-compact-plan-greedy');
  assert.equal(fallback.metrics.outputTokens, 2);
  assert.equal(fallback.text, `${COMPACT_PLAN_PREFIX_TEXT} create column\nend`);
  assert.equal(state.generateCalls.length, 1);
  assert.equal(state.generateCalls[0].max_new_tokens, 20);

  const disposed = await send({ type: 'dispose', id: 'dispose' });
  assert.equal(disposed.type, 'disposed');
  assert.equal(state.modelDisposed, 3);
});
