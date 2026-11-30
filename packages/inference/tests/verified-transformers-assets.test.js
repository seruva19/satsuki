import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  DECODER_VERSION,
  PROMPT_PROTOCOL_VERSION,
} from '../inference/model-identity.js';
import {
  INFERENCE_RUNTIME_VERSION,
  IR_PROTOCOL_VERSION,
  RELEASE_ASSET_MANIFEST_VERSION,
  validateReleaseAssetManifest,
} from '../inference/release-assets.js';
import {
  createVerifiedModelFetch,
  prepareVerifiedTransformersAssets,
} from '../inference/verified-transformers-assets.js';

const bytes = (value) => new TextEncoder().encode(value);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function fixture(revision = 'revision-0000001', suffix = '') {
  const values = new Map([
    ['tokenizer.json', bytes(`{"fixture":"tokenizer${suffix}"}`)],
    ['config.json', bytes(`{"model_type":"fixture${suffix}"}`)],
    ['onnx/model_q4f16.onnx', bytes(`onnx graph fixture${suffix}`)],
    ['onnx/model_q4f16.onnx_data', bytes(`onnx weights fixture${suffix}`)],
  ]);
  const raw = {
    version: RELEASE_ASSET_MANIFEST_VERSION,
    releaseId: 'verified-transformers-fixture',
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
  const manifest = validateReleaseAssetManifest(raw, {
    manifestSha256: sha256(bytes(JSON.stringify(raw))),
  });
  return { manifest, values };
}

function memoryAssetCache() {
  const entries = new Map();
  const deleted = [];
  return {
    entries,
    deleted,
    adapter: {
      async get(key) {
        const value = entries.get(key);
        return value == null ? null : value.slice();
      },
      async put(key, value) {
        entries.set(key, new Uint8Array(value).slice());
      },
      async delete(key) {
        deleted.push(key);
        return entries.delete(key);
      },
    },
  };
}

function fixtureFetch(values, calls) {
  return async (request, init) => {
    const url = new URL(typeof request === 'string' ? request : request.url);
    calls.push({ url: url.href, init });
    const marker = '/release/';
    const index = url.pathname.indexOf(marker);
    const path = index === -1 ? null : decodeURI(url.pathname.slice(index + marker.length));
    const value = path == null ? null : values.get(path);
    return value == null
      ? new Response(null, { status: 404 })
      : new Response(value.slice(), {
          status: 200,
          headers: { 'content-length': String(value.byteLength) },
        });
  };
}

function assetUrl(runtimeModelId, path) {
  return new URL(path, `${runtimeModelId.replace(/\/$/, '')}/`).href;
}

async function readCache(cache, request) {
  const response = await cache.match(request);
  assert.ok(response instanceof Response, `expected a Response for ${String(request)}`);
  return new Uint8Array(await response.arrayBuffer());
}

test('cold preparation verifies every manifest asset before exposing loader cache bytes', async () => {
  const { manifest, values } = fixture();
  const storage = memoryAssetCache();
  const network = [];
  const prepared = await prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(values, network),
    logicalRepo: 'fixture/local',
  });

  assert.equal(Object.isFrozen(prepared), true);
  assert.equal(prepared.receipt.manifestSha256, manifest.manifestSha256);
  assert.deepEqual(prepared.receipt.assets.map((asset) => asset.source),
    manifest.assets.map(() => 'network'));
  assert.deepEqual(network.map(({ url }) => new URL(url).pathname),
    manifest.assets.map((asset) => `/release/${asset.path}`));
  assert.match(prepared.runtimeModelId, new RegExp(manifest.manifestSha256));
  assert.doesNotThrow(() => new URL(prepared.runtimeModelId));

  for (const [path, expected] of values) {
    assert.deepEqual(
      await readCache(prepared.cache, new Request(assetUrl(prepared.runtimeModelId, path))),
      expected,
    );
  }
});

test('warm preparation and loader consumption perform zero network model fetches', async () => {
  const { manifest, values } = fixture();
  const storage = memoryAssetCache();
  await prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(values, []),
    logicalRepo: 'fixture/local',
  });

  let networkCalls = 0;
  const warm = await prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: async () => {
      networkCalls++;
      throw new Error('offline network must not be reached');
    },
    logicalRepo: 'fixture/local',
  });
  assert.equal(warm.receipt.downloadedBytes, 0);
  assert.deepEqual(warm.receipt.assets.map((asset) => asset.source),
    manifest.assets.map(() => 'cache'));

  for (const [path, expected] of values) {
    assert.deepEqual(await readCache(warm.cache, assetUrl(warm.runtimeModelId, path)), expected);
  }
  assert.equal(networkCalls, 0);
});

test('loader cache rechecks consumed bytes and fails closed on same-size mutation', async () => {
  const { manifest, values } = fixture();
  const storage = memoryAssetCache();
  const prepared = await prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(values, []),
    logicalRepo: 'fixture/local',
  });
  const asset = manifest.assets[0];
  const key = `${manifest.releaseId}/${manifest.revision}/${asset.sha256}`;
  const corrupt = storage.entries.get(key).slice();
  corrupt[0] ^= 0xff;
  storage.entries.set(key, corrupt);

  await assert.rejects(
    () => readCache(prepared.cache, assetUrl(prepared.runtimeModelId, asset.path)),
    /SHA-256|digest|verified asset/i,
  );
  assert.equal(storage.entries.has(key), false);
  assert.ok(storage.deleted.includes(key));
});

test('loader cache serves only exact declared paths for its manifest identity and is read-only', async () => {
  const { manifest, values } = fixture();
  const storage = memoryAssetCache();
  const prepared = await prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(values, []),
    logicalRepo: 'fixture/local',
  });

  assert.equal(await prepared.cache.match(assetUrl(prepared.runtimeModelId, 'generation_config.json')), undefined);
  assert.equal(await prepared.cache.match(`${assetUrl(prepared.runtimeModelId, 'tokenizer.json')}?bypass=1`), undefined);
  assert.equal(await prepared.cache.match('https://app.test/models/another-identity/tokenizer.json'), undefined);
  await assert.rejects(
    prepared.cache.put(assetUrl(prepared.runtimeModelId, 'tokenizer.json'), new Response(bytes('replacement'))),
    /read-only|verified/i,
  );
});

test('abort and corrupt network bytes reject preparation without exposing a loader identity', async () => {
  const { manifest, values } = fixture();
  const storage = memoryAssetCache();
  const controller = new AbortController();
  controller.abort();
  let fetches = 0;
  await assert.rejects(prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: async () => { fetches++; return new Response(); },
    signal: controller.signal,
    logicalRepo: 'fixture/local',
  }), { name: 'AbortError' });
  assert.equal(fetches, 0);

  const corruptValues = new Map(values);
  const original = corruptValues.get('tokenizer.json');
  const corrupt = original.slice();
  corrupt[0] ^= 0xff;
  corruptValues.set('tokenizer.json', corrupt);
  await assert.rejects(prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(corruptValues, []),
    logicalRepo: 'fixture/local',
  }), /SHA-256/);
});

test('manifest digest separates runtime identities and blocks cross-manifest cache reads', async () => {
  const first = fixture('revision-0000001', '-first');
  const second = fixture('revision-0000002', '-second');
  const storage = memoryAssetCache();
  const preparedFirst = await prepareVerifiedTransformersAssets({
    manifest: first.manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(first.values, []),
    logicalRepo: 'fixture/local',
  });
  const preparedSecond = await prepareVerifiedTransformersAssets({
    manifest: second.manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(second.values, []),
    logicalRepo: 'fixture/local',
  });

  assert.notEqual(preparedFirst.runtimeModelId, preparedSecond.runtimeModelId);
  assert.equal(
    await preparedFirst.cache.match(assetUrl(preparedSecond.runtimeModelId, 'tokenizer.json')),
    undefined,
  );
  assert.equal(
    await preparedSecond.cache.match(assetUrl(preparedFirst.runtimeModelId, 'tokenizer.json')),
    undefined,
  );
});

test('verified model fetch never falls back to the network for synthetic or source model URLs', async () => {
  const { manifest, values } = fixture();
  const storage = memoryAssetCache();
  const prepared = await prepareVerifiedTransformersAssets({
    manifest,
    baseUrl: 'https://app.test/release/',
    cache: storage.adapter,
    fetchImpl: fixtureFetch(values, []),
    logicalRepo: 'fixture/local',
  });
  const delegated = [];
  const verifiedFetch = createVerifiedModelFetch({
    runtimeModelId: prepared.runtimeModelId,
    baseUrl: 'https://app.test/release/',
    fetchImpl: async (request, init) => {
      delegated.push({ request: String(request), init });
      return new Response('runtime dependency');
    },
  });

  for (const url of [
    assetUrl(prepared.runtimeModelId, 'tokenizer.json'),
    'https://app.test/release/tokenizer.json',
  ]) {
    await assert.rejects(verifiedFetch(url), /verified cache|model fetch|blocked/i);
  }
  assert.equal(delegated.length, 0);

  const response = await verifiedFetch('https://app.test/runtime/ort-wasm.wasm');
  assert.equal(await response.text(), 'runtime dependency');
  assert.equal(delegated.length, 1);
});
