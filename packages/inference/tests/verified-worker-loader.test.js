import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { validateCheckpointProfile } from '@satsuki/ir/contracts/checkpoint-profile.js';
import {
  DECODER_VERSION,
  PROMPT_PROTOCOL_VERSION,
} from '../inference/model-identity.js';
import {
  INFERENCE_RUNTIME_VERSION,
  IR_PROTOCOL_VERSION,
  RELEASE_ASSET_MANIFEST_VERSION,
} from '../inference/release-assets.js';

const encode = (value) => new TextEncoder().encode(value);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sourceProvenanceSha256 = 'b'.repeat(64);

const CHECKPOINT_PROFILE = validateCheckpointProfile({
  version: 'satsuki-checkpoint-profile/1', id: 'fixture/checkpoint',
  source: { dataset: 'fixture@1', trainSha256: '1'.repeat(64), devSha256: '2'.repeat(64), sourceProvenanceSha256 },
  prompt: { protocolVersion: 'fixture-messages/1', serialization: 'compact-json-v1',
    chatTemplate: { applyChatTemplate: true, addGenerationPrompt: true, enableThinking: false }, maxSequenceTokens: 2048,
    routes: { create: { systemSha256: '3'.repeat(64) }, edit: { systemSha256: '4'.repeat(64) } } },
  outputs: { create: { format: 'satsuki-ast/1' }, edit: { format: 'satsuki-edit/1' } },
  componentAbi: { version: 'satsuki-component-abi/1', id: 'fixture/components', sha256: '5'.repeat(64) },
});

function releaseFixture({ revision, suffix, exportDtype = 'q4f16' }) {
  const values = new Map([
    ['tokenizer.json', encode(`{"fixture":"tokenizer-${suffix}"}`)],
    ['config.json', encode(`{"model_type":"fixture-${suffix}"}`)],
    ['onnx/model_q4f16.onnx', encode(`onnx-${suffix}`)],
    ['onnx/model_q4f16.onnx_data', encode(`weights-${suffix}`)],
  ]);
  const compatibilityProfile = structuredClone(CHECKPOINT_PROFILE);
  compatibilityProfile.id = `fixture/${suffix}`;
  compatibilityProfile.source.sourceProvenanceSha256 = sourceProvenanceSha256;
  const exportManifest = {
    format: 'eidos-transformersjs-export-v1',
    base_model: 'Fixture/Base',
    base_revision: 'base-revision',
    source_provenance: { sha256: sourceProvenanceSha256 },
    target: { device: 'wasm', dtype: exportDtype },
    prompt: { apply_chat_template: true, add_generation_prompt: true, enable_thinking: false },
    compatibility_profile: compatibilityProfile,
    checkpoint_sha256: {
      'tokenizer.json': sha256(values.get('tokenizer.json')),
      'config.json': sha256(values.get('config.json')),
    },
    artifact_sha256: {
      'onnx/model_q4f16.onnx': sha256(values.get('onnx/model_q4f16.onnx')),
      'onnx/model_q4f16.onnx_data': sha256(values.get('onnx/model_q4f16.onnx_data')),
    },
  };
  values.set('export-manifest.json', encode(JSON.stringify(exportManifest)));
  const manifest = {
    version: RELEASE_ASSET_MANIFEST_VERSION,
    releaseId: 'verified-worker-fixture',
    revision,
    contracts: {
      ir: IR_PROTOCOL_VERSION,
      prompt: PROMPT_PROTOCOL_VERSION,
      decoder: DECODER_VERSION,
      runtime: INFERENCE_RUNTIME_VERSION,
    },
    licenses: [{ id: 'Apache-2.0', appliesTo: 'test fixture' }],
    assets: [...values].map(([path, value]) => ({
      path,
      size: value.byteLength,
      sha256: sha256(value),
      license: 'Apache-2.0',
    })),
  };
  return {
    values,
    manifest,
    manifestSha256: sha256(encode(JSON.stringify(manifest))),
  };
}

function modelRequest(fixture) {
  return {
    requestedKey: 'fixture-local',
    resolvedKey: 'fixture-local',
    config: {
      key: 'fixture-local',
      repo: 'fixture/local',
      local: true,
      localBaseUrl: '/release/',
      runtimeBaseUrl: '/runtime/onnxruntime-web/pinned/',
      networkPolicy: 'same-origin-only',
      dtype: 'q4f16',
      device: 'wasm',
      releaseAssetManifest: fixture.manifest,
      releaseAssetManifestSha256: fixture.manifestSha256,
    },
  };
}

function fakeCacheStorage() {
  const entries = new Map();
  const cache = {
    async match(url) {
      const entry = entries.get(String(url));
      return entry ? new Response(entry.bytes.slice(), { headers: entry.headers }) : undefined;
    },
    async put(url, response) {
      entries.set(String(url), {
        bytes: new Uint8Array(await response.arrayBuffer()),
        headers: Object.fromEntries(response.headers),
      });
    },
    async delete(url) { return entries.delete(String(url)); },
  };
  return { entries, open: async () => cache };
}

const transformerMock = `
  const state = globalThis.__satsukiVerifiedWorkerState;
  export const env = { fetch: state.fetchImpl, backends: { onnx: { wasm: {} } } };
  async function load(kind, modelId, options) {
    state.events.push({ type: 'factory', kind, modelId, options,
      cache: env.customCache, allowRemoteModels: env.allowRemoteModels });
    for (const path of state.factoryPaths[kind]) {
      const url = new URL(path, modelId + '/').href;
      const response = await env.customCache.match(url);
      if (!response) throw new Error('factory received no verified bytes for ' + url);
      state.consumed.push({ kind, url, bytes: new Uint8Array(await response.arrayBuffer()) });
    }
    return kind === 'tokenizer' ? { apply_chat_template() { throw new Error('generation not expected'); } }
      : { async dispose() { state.disposals++; } };
  }
  export const AutoTokenizer = { from_pretrained: (id, options) => load('tokenizer', id, options) };
  export const AutoModelForCausalLM = { from_pretrained: (id, options) => load('model', id, options) };
  export class TextStreamer { constructor() {} }
  export class LogitsProcessorList { push() {} }
  export class InterruptableStoppingCriteria { interrupt() {} }
  export class StoppingCriteriaList { push() {} }
`;

test('worker factories consume only verified assets; warm, mismatch, and abort paths fail closed', async (t) => {
  const originalGlobals = new Map(['self', 'caches', 'fetch', '__satsukiVerifiedWorkerState']
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  const good = releaseFixture({ revision: 'revision-0000001', suffix: 'good' });
  const storage = fakeCacheStorage();
  const state = {
    fixture: good,
    events: [],
    consumed: [],
    factoryPaths: {
      tokenizer: ['tokenizer.json'],
      model: ['config.json', 'onnx/model_q4f16.onnx', 'onnx/model_q4f16.onnx_data'],
    },
    networkCalls: 0,
    offline: false,
    pending: false,
    fetchStarted: null,
    fetchStartedResolve: null,
    disposals: 0,
  };
  state.fetchImpl = async (request, init = {}) => {
    const url = new URL(typeof request === 'string' ? request : request.url);
    state.networkCalls++;
    state.events.push({ type: 'fetch', url: url.href });
    state.fetchStartedResolve?.();
    if (state.pending) {
      return new Promise((resolve, reject) => {
        const fail = () => reject(new DOMException('fixture fetch aborted', 'AbortError'));
        if (init.signal?.aborted) fail();
        else init.signal?.addEventListener('abort', fail, { once: true });
      });
    }
    if (state.offline) throw new Error('offline model network access');
    const marker = '/release/fixture/local/';
    const index = url.pathname.indexOf(marker);
    const path = index < 0 ? null : decodeURI(url.pathname.slice(index + marker.length));
    const value = path == null ? null : state.fixture.values.get(path);
    return value == null ? new Response(null, { status: 404 }) : new Response(value.slice(), {
      status: 200,
      headers: { 'content-length': String(value.byteLength) },
    });
  };

  const posted = [];
  const waiters = new Map();
  let onMessage;
  const location = new URL('https://app.test/inference/worker.js');
  globalThis.__satsukiVerifiedWorkerState = state;
  globalThis.caches = storage;
  globalThis.fetch = state.fetchImpl;
  globalThis.self = {
    location,
    addEventListener(type, listener) { if (type === 'message') onMessage = listener; },
    postMessage(message) {
      posted.push(message);
      if (['loaded', 'error', 'disposed', 'result'].includes(message.type)) {
        waiters.get(message.id)?.(message);
        waiters.delete(message.id);
      }
    },
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@huggingface/transformers') {
        return { url: `data:text/javascript,${encodeURIComponent(transformerMock)}`, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  await import('../inference/worker.js');
  assert.equal(typeof onMessage, 'function');

  const send = (data) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker fixture timed out: ${data.type}/${data.id}`)), 2000);
    waiters.set(data.id, (message) => { clearTimeout(timer); resolve(message); });
    onMessage({ data });
  });

  const cold = await send({ type: 'load', id: 'cold', modelRequest: modelRequest(good) });
  assert.equal(cold.type, 'loaded', cold.error?.message);
  assert.equal(state.events.filter((event) => event.type === 'factory').length, 2);
  const firstFactory = state.events.findIndex((event) => event.type === 'factory');
  assert.equal(state.events.slice(firstFactory).some((event) => event.type === 'fetch'), false);
  for (const call of state.events.filter((event) => event.type === 'factory')) {
    assert.match(call.modelId, new RegExp(good.manifestSha256));
    assert.equal(call.options.local_files_only, true);
    assert.equal(call.allowRemoteModels, false);
    assert.ok(call.cache);
  }
  for (const consumed of state.consumed) {
    const path = new URL(consumed.url).pathname.split(`/release-${good.manifestSha256}/`)[1];
    assert.deepEqual(consumed.bytes, good.values.get(path));
  }

  const coldFetches = state.networkCalls;
  state.offline = true;
  const warm = await send({ type: 'load', id: 'warm', modelRequest: modelRequest(good) });
  assert.equal(warm.type, 'loaded', warm.error?.message);
  assert.equal(state.networkCalls, coldFetches);
  assert.deepEqual(warm.identity.releaseAssets.assets.map((asset) => asset.source),
    good.manifest.assets.map(() => 'cache'));

  const mismatch = releaseFixture({ revision: 'revision-0000002', suffix: 'mismatch', exportDtype: 'fp16' });
  state.fixture = mismatch;
  state.offline = false;
  const factoriesBeforeMismatch = state.events.filter((event) => event.type === 'factory').length;
  const mismatchResult = await send({ type: 'load', id: 'mismatch', modelRequest: modelRequest(mismatch) });
  assert.equal(mismatchResult.type, 'error');
  assert.match(mismatchResult.error.message, /does not match requested/);
  assert.equal(state.events.filter((event) => event.type === 'factory').length, factoriesBeforeMismatch);
  const afterMismatch = await send({ type: 'generate', id: 'after-mismatch', messages: [], options: {} });
  assert.equal(afterMismatch.type, 'error');
  assert.match(afterMismatch.error.message, /Load a model before generating/);

  const aborted = releaseFixture({ revision: 'revision-0000003', suffix: 'aborted' });
  state.fixture = aborted;
  state.pending = true;
  state.fetchStarted = new Promise((resolve) => { state.fetchStartedResolve = resolve; });
  const factoriesBeforeAbort = state.events.filter((event) => event.type === 'factory').length;
  const abortResultPromise = send({ type: 'load', id: 'aborted', modelRequest: modelRequest(aborted) });
  await state.fetchStarted;
  onMessage({ data: { type: 'cancel', id: 'aborted' } });
  const abortResult = await abortResultPromise;
  assert.equal(abortResult.type, 'error');
  assert.equal(abortResult.error.name, 'AbortError');
  assert.equal(state.events.filter((event) => event.type === 'factory').length, factoriesBeforeAbort);
  const afterAbort = await send({ type: 'generate', id: 'after-abort', messages: [], options: {} });
  assert.equal(afterAbort.type, 'error');
  assert.match(afterAbort.error.message, /Load a model before generating/);
  assert.equal(posted.some((message) => message.type === 'result'), false);
});
