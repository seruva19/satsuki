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
  verifyReleaseAssets,
} from '../inference/release-assets.js';
import { StreamingSha256, hashReadableStream } from '../inference/sha256-stream.js';

const bytes = (value) => new TextEncoder().encode(value);
const sha = (value) => createHash('sha256').update(value).digest('hex');

function rawManifest(revision = 'revision-0000001') {
  const tokenizer = bytes('tokenizer fixture');
  const model = bytes('model fixture');
  return {
    tokenizer,
    model,
    value: {
      version: RELEASE_ASSET_MANIFEST_VERSION,
      releaseId: 'fixture-model-q4f16',
      revision,
      contracts: { ir: IR_PROTOCOL_VERSION, prompt: PROMPT_PROTOCOL_VERSION, decoder: DECODER_VERSION, runtime: INFERENCE_RUNTIME_VERSION },
      licenses: [{ id: 'Apache-2.0', appliesTo: 'model and tokenizer' }],
      assets: [
        { path: 'tokenizer.json', size: tokenizer.byteLength, sha256: sha(tokenizer), license: 'Apache-2.0' },
        { path: 'onnx/model_q4f16.onnx', size: model.byteLength, sha256: sha(model), license: 'Apache-2.0' },
      ],
    },
  };
}

const validate = (value) => validateReleaseAssetManifest(value, { manifestSha256: sha('manifest fixture') });

test('streaming digest pulls remain coupled to a slow cache consumer', { timeout: 3000 }, async () => {
  const fixture = rawManifest();
  const manifest = validate({ ...fixture.value, assets: [fixture.value.assets[0]] });
  let pulls = 0;
  let consumed = 0;
  let reachedPause;
  const paused = new Promise((resolve) => { reachedPause = resolve; });
  let resume;
  const mayResume = new Promise((resolve) => { resume = resolve; });
  const pending = verifyReleaseAssets(manifest, {
    baseUrl: '/models/', maxInMemoryAssetBytes: 2,
    fetchImpl: async () => new Response(new ReadableStream({ pull(controller) {
      if (pulls === fixture.tokenizer.length) { controller.close(); return; }
      controller.enqueue(fixture.tokenizer.subarray(pulls, ++pulls));
    } }, { highWaterMark: 0 })),
    cache: { async putStream(key, body) {
      const reader = body.getReader();
      const first = await reader.read(); consumed += first.value.byteLength;
      reachedPause(); await mayResume;
      while (true) { const item = await reader.read(); if (item.done) break; consumed += item.value.byteLength; }
      reader.releaseLock(); return true;
    } },
  });
  await paused;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(pulls, 1, 'verification cannot drain source while cache is paused');
  resume();
  const receipt = await pending;
  assert.equal(consumed, fixture.tokenizer.length);
  assert.equal(receipt.downloadedBytes, fixture.tokenizer.length);
});

test('network-only streaming completion hashes the suffix after cache cancellation and rejects dishonest commits', async () => {
  const fixture = rawManifest();
  const manifest = validate({ ...fixture.value, assets: [fixture.value.assets[0]] });
  const putStream = async (key, body) => {
    const reader = body.getReader();
    await reader.read(); await reader.cancel('quota'); reader.releaseLock(); return false;
  };
  const options = { baseUrl: '/models/', maxInMemoryAssetBytes: 2, cache: { putStream } };
  const response = (value) => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(value.subarray(0, 1)); controller.enqueue(value.subarray(1)); controller.close();
  } }));
  const receipt = await verifyReleaseAssets(manifest, { ...options, fetchImpl: async () => response(fixture.tokenizer) });
  assert.equal(receipt.downloadedBytes, fixture.tokenizer.length);
  const corrupt = fixture.tokenizer.slice(); corrupt[corrupt.length - 1] ^= 1;
  await assert.rejects(verifyReleaseAssets(manifest, { ...options, fetchImpl: async () => response(corrupt) }), /SHA-256/);
  await assert.rejects(verifyReleaseAssets(manifest, { ...options, cache: { async putStream() { return true; } },
    fetchImpl: async () => response(fixture.tokenizer) }), /before consuming/);
});

test('release manifest freezes compatible contracts, immutable identity, hashes, sizes and licenses', () => {
  const { value } = rawManifest();
  const result = validate(value);
  assert.equal(result.contracts.runtime, INFERENCE_RUNTIME_VERSION);
  assert.equal(result.assets[1].license, 'Apache-2.0');
  assert.equal(Object.isFrozen(result.assets), true);
  assert.throws(() => validate({ ...value, contracts: { ...value.contracts, decoder: 'future-decoder/9' } }), /incompatible/);
  assert.throws(() => validate({ ...value, assets: [{ ...value.assets[0], path: 'https:\/\/cdn.example\/model' }] }), /absolute|non-portable/);
  assert.throws(() => validate({ ...value, assets: [{ ...value.assets[0], path: '../model.onnx' }] }), /absolute|non-portable/);
  assert.throws(() => validate({ ...value, assets: [{ ...value.assets[0], path: '%252e%252e/model.onnx' }] }), /encoded/);
  assert.throws(() => validate({ ...value, assets: [{ ...value.assets[0], license: 'missing' }] }), /undeclared/);
  assert.throws(() => validate({ ...value, surprise: true }), /unknown/);
  assert.throws(() => validate({ ...value, contracts: { ...value.contracts, surprise: true } }), /unknown/);
  assert.throws(() => validate({ ...value, licenses: [{ ...value.licenses[0], surprise: true }] }), /unknown/);
  assert.throws(() => validate({ ...value, licenses: [value.licenses[0], value.licenses[0]] }), /duplicate/);
  assert.throws(() => validate({ ...value, assets: [{ ...value.assets[0], surprise: true }] }), /unknown/);
  assert.throws(() => validate({ ...value, releaseId: '../shared' }), /portable identifier/);
});

test('asset verifier accepts only validator-owned manifests and canonical HTTP(S) base URLs', async () => {
  const fixture = rawManifest();
  const forged = Object.freeze({ ...validate(fixture.value) });
  await assert.rejects(verifyReleaseAssets(forged, { baseUrl: '/models/' }), /immutable result/);
  const manifest = validate(fixture.value);
  await assert.rejects(verifyReleaseAssets(manifest, { baseUrl: 'data:text/plain,/' }), /HTTP\(S\)/);
  await assert.rejects(verifyReleaseAssets(manifest, { baseUrl: 'https://user:pass@app.test/models/' }), /credentials/);
});

test('asset verifier detects corrupt cache, evicts it, verifies fresh bytes and emits a receipt', async () => {
  const fixture = rawManifest();
  const manifest = validate(fixture.value);
  const values = new Map([
    ['tokenizer.json', fixture.tokenizer],
    ['onnx/model_q4f16.onnx', fixture.model],
  ]);
  const cacheValues = new Map([[`${manifest.releaseId}/${manifest.revision}/${manifest.assets[0].sha256}`, bytes('corrupt')]]);
  const deleted = [];
  const cache = {
    async get(key) { return cacheValues.get(key) ?? null; },
    async put(key, value) { cacheValues.set(key, value.slice()); },
    async delete(key) { deleted.push(key); cacheValues.delete(key); },
  };
  const fetched = [];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname.replace('/models/', '');
    fetched.push(path);
    const value = values.get(path);
    return new Response(value, { status: 200, headers: { 'content-length': String(value.byteLength) } });
  };
  const receipt = await verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', fetchImpl, cache });
  assert.equal(deleted.length, 1);
  assert.deepEqual(fetched, ['tokenizer.json', 'onnx/model_q4f16.onnx']);
  assert.equal(receipt.downloadedBytes, fixture.tokenizer.byteLength + fixture.model.byteLength);
  assert.deepEqual(receipt.assets.map((asset) => asset.source), ['network', 'network']);
  const warm = await verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', fetchImpl, cache });
  assert.equal(warm.downloadedBytes, 0);
  assert.deepEqual(warm.assets.map((asset) => asset.source), ['cache', 'cache']);
});

test('revision participates in cache identity and stale release bytes are not reused', async () => {
  const first = validate(rawManifest('revision-0000001').value);
  const secondFixture = rawManifest('revision-0000002');
  const second = validate(secondFixture.value);
  const cache = new Map([[`${first.releaseId}/${first.revision}/${first.assets[0].sha256}`, secondFixture.tokenizer]]);
  const fetched = [];
  await verifyReleaseAssets(second, {
    baseUrl: '/offline/models/',
    cache: { get: async (key) => cache.get(key), put: async (key, value) => cache.set(key, value) },
    fetchImpl: async (url) => {
      const path = new URL(url).pathname.split('/offline/models/')[1]; fetched.push(path);
      const value = path === 'tokenizer.json' ? secondFixture.tokenizer : secondFixture.model;
      return new Response(value);
    },
  });
  assert.deepEqual(fetched, ['tokenizer.json', 'onnx/model_q4f16.onnx']);
});

test('streaming SHA-256 matches standard vectors across arbitrary chunk boundaries', async () => {
  const value = bytes('abc'.repeat(1000));
  const digest = new StreamingSha256();
  for (let offset = 0; offset < value.length; offset += 7) digest.update(value.subarray(offset, offset + 7));
  assert.equal(digest.digestHex(), sha(value));
  const result = await hashReadableStream(new ReadableStream({ start(controller) {
    controller.enqueue(value.subarray(0, 11)); controller.enqueue(value.subarray(11)); controller.close();
  } }), { expectedBytes: value.byteLength, maxBytes: value.byteLength });
  assert.deepEqual(result, { size: value.byteLength, sha256: sha(value) });

  const controller = new AbortController();
  let pulls = 0;
  await assert.rejects(hashReadableStream(new ReadableStream({ pull(stream) {
    stream.enqueue(bytes('chunk')); if (++pulls === 1) controller.abort();
  } }), { signal: controller.signal, maxBytes: 100 }), { name: 'AbortError' });
});

test('streaming SHA-256 covers padding boundaries, typed-array views and option limits', async () => {
  for (const length of [0, 1, 31, 55, 56, 57, 63, 64, 65, 127, 128, 129, 1024]) {
    const value = Uint8Array.from({ length }, (_, index) => (index * 131 + length) & 0xff);
    for (const chunkSize of [1, 3, 63, 64, 65, 257]) {
      const digest = new StreamingSha256();
      for (let offset = 0; offset < value.length; offset += chunkSize) digest.update(value.subarray(offset, offset + chunkSize));
      assert.equal(digest.digestHex(), sha(value), `length=${length}, chunk=${chunkSize}`);
    }
  }
  const backing = Uint8Array.from([99, 1, 2, 3, 88]);
  assert.equal(new StreamingSha256().update(new DataView(backing.buffer, 1, 3)).digestHex(), sha(Uint8Array.from([1, 2, 3])));
  assert.throws(() => new StreamingSha256().update('abc'), /ArrayBuffer/);
  for (const options of [{ expectedBytes: -1 }, { expectedBytes: 1.5 }, { maxBytes: -1 }, { maxBytes: Number.MAX_SAFE_INTEGER + 1 }]) {
    await assert.rejects(hashReadableStream(new ReadableStream({ start(c) { c.close(); } }), options), /safe integer/);
  }
  await assert.rejects(hashReadableStream(new ReadableStream({ start(c) { c.close(); } }), { onChunk: true }), /function/);
});

test('stream hashing aborts a pending read, cancels its reader and releases the lock', async () => {
  const controller = new AbortController();
  let cancelled = 0;
  let released = 0;
  const reader = {
    read() { return new Promise(() => {}); },
    cancel() { cancelled++; return Promise.resolve(); },
    releaseLock() { released++; },
  };
  const pending = hashReadableStream({ getReader: () => reader }, { signal: controller.signal, maxBytes: 10 });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(cancelled >= 1);
  assert.equal(released, 1);
});

test('stream hashing cancels on chunk and body failures while preserving the primary error', async () => {
  let cancelled = 0;
  let released = 0;
  const reader = {
    async read() { throw new Error('body failed'); },
    async cancel() { cancelled++; throw new Error('cancel failed'); },
    releaseLock() { released++; },
  };
  await assert.rejects(hashReadableStream({ getReader: () => reader }), /body failed/);
  assert.equal(cancelled, 1);
  assert.equal(released, 1);

  cancelled = 0;
  const chunks = {
    reads: 0,
    getReader() {
      return {
        read: async () => this.reads++ === 0 ? { done: false, value: bytes('oversized') } : { done: true },
        cancel: async () => { cancelled++; },
        releaseLock() {},
      };
    },
  };
  await assert.rejects(hashReadableStream(chunks, { maxBytes: 2 }), /byte limit/);
  assert.equal(cancelled, 1);
});

test('verification is abortable, fail-closed on bad bytes, and streams assets above the memory bound', async () => {
  const fixture = rawManifest();
  const manifest = validate(fixture.value);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(verifyReleaseAssets(manifest, { baseUrl: '/models/', signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(verifyReleaseAssets(manifest, {
    baseUrl: '/models/',
    fetchImpl: async () => new Response(bytes('same-size-corrupt!')),
  }), /byte limit|size mismatch|SHA-256 mismatch/);
  const values = new Map([['tokenizer.json', fixture.tokenizer], ['onnx/model_q4f16.onnx', fixture.model]]);
  const streamed = await verifyReleaseAssets(manifest, {
    baseUrl: '/models/', maxInMemoryAssetBytes: 2,
    fetchImpl: async (url) => new Response(values.get(new URL(url).pathname.replace('/models/', ''))),
  });
  assert.deepEqual(streamed.assets.map((asset) => asset.verification), ['stream', 'stream']);
  assert.equal(streamed.downloadedBytes, fixture.tokenizer.byteLength + fixture.model.byteLength);
  await assert.rejects(verifyReleaseAssets(manifest, {
    baseUrl: '/models/', maxInMemoryAssetBytes: 2, maxStreamingAssetBytes: 4,
  }), /maxStreamingAssetBytes/);

  const duringCache = new AbortController();
  let progressed = false;
  await assert.rejects(verifyReleaseAssets(manifest, {
    baseUrl: '/models/', signal: duringCache.signal,
    cache: { async get() { duringCache.abort(); return fixture.tokenizer; } },
    onProgress() { progressed = true; },
  }), { name: 'AbortError' });
  assert.equal(progressed, false);
});

test('verifier rejects malformed size headers and aborts from the final progress callback', async () => {
  const fixture = rawManifest();
  const oneAsset = validate({ ...fixture.value, assets: [fixture.value.assets[0]] });
  for (const header of ['1e1', 'NaN', '-1', `${fixture.tokenizer.byteLength}, ${fixture.tokenizer.byteLength}`]) {
    await assert.rejects(verifyReleaseAssets(oneAsset, {
      baseUrl: '/models/',
      fetchImpl: async () => new Response(fixture.tokenizer, { headers: { 'content-length': header } }),
    }), /size header mismatch/);
  }
  const controller = new AbortController();
  await assert.rejects(verifyReleaseAssets(oneAsset, {
    baseUrl: '/models/', signal: controller.signal,
    fetchImpl: async () => new Response(fixture.tokenizer),
    onProgress() { controller.abort(); },
  }), { name: 'AbortError' });
});

test('verifier cancels response bodies on pre-read rejection and during a pending small-asset read', async () => {
  const fixture = rawManifest();
  const oneAsset = validate({ ...fixture.value, assets: [fixture.value.assets[0]] });
  let cancelled = 0;
  await assert.rejects(verifyReleaseAssets(oneAsset, {
    baseUrl: '/models/',
    fetchImpl: async () => ({ ok: false, status: 503, body: { async cancel() { cancelled++; } } }),
  }), /503/);
  assert.equal(cancelled, 1);

  await assert.rejects(verifyReleaseAssets(oneAsset, {
    baseUrl: '/models/',
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => 'not-a-decimal' },
      body: { async cancel() { cancelled++; } },
    }),
  }), /size header mismatch/);
  assert.equal(cancelled, 2);

  const controller = new AbortController();
  let readerCancelled = 0;
  let released = 0;
  const pending = verifyReleaseAssets(oneAsset, {
    baseUrl: '/models/', signal: controller.signal,
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => null },
      body: { getReader: () => ({
        read: () => new Promise(() => {}),
        cancel: async () => { readerCancelled++; },
        releaseLock: () => { released++; },
      }) },
    }),
  });
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(readerCancelled >= 1);
  assert.equal(released, 1);
});

test('manifest rejects an aggregate byte count outside the safe integer range', () => {
  const { value } = rawManifest();
  const huge = { ...value.assets[0], size: Number.MAX_SAFE_INTEGER };
  assert.throws(() => validate({ ...value, assets: [huge, { ...huge, path: 'second.bin' }] }), /aggregate asset size/);
});
