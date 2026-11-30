import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBrowserCacheStorageAdapter } from '../inference/browser-cache-storage.js';
import {
  INFERENCE_RUNTIME_VERSION, IR_PROTOCOL_VERSION, RELEASE_ASSET_MANIFEST_VERSION,
  validateReleaseAssetManifest, verifyReleaseAssets,
} from '../inference/release-assets.js';
import { DECODER_VERSION, PROMPT_PROTOCOL_VERSION } from '../inference/model-identity.js';

const bytes = (value) => new TextEncoder().encode(value);
const sha = (value) => createHash('sha256').update(value).digest('hex');

function fixture(value = bytes('large streaming model fixture')) {
  return validateReleaseAssetManifest({
    version: RELEASE_ASSET_MANIFEST_VERSION, releaseId: 'cache-fixture', revision: 'revision-0001',
    contracts: { ir: IR_PROTOCOL_VERSION, prompt: PROMPT_PROTOCOL_VERSION, decoder: DECODER_VERSION, runtime: INFERENCE_RUNTIME_VERSION },
    licenses: [{ id: 'MIT', appliesTo: 'fixture' }],
    assets: [{ path: 'model.bin', size: value.byteLength, sha256: sha(value), license: 'MIT' }],
  }, { manifestSha256: sha(bytes('manifest')) });
}

function fakeCacheStorage({ putError = null, failAt = null } = {}) {
  const entries = new Map();
  const deleted = [];
  let puts = 0;
  const cache = {
    async match(url) {
      const entry = entries.get(url);
      return entry ? new Response(entry.bytes.slice(), { headers: entry.headers }) : undefined;
    },
    async put(url, response) {
      puts += 1;
      if (putError || puts === failAt) throw putError ?? new DOMException('quota', 'QuotaExceededError');
      entries.set(url, { bytes: new Uint8Array(await response.arrayBuffer()), headers: Object.fromEntries(response.headers) });
    },
    async delete(url) { deleted.push(url); return entries.delete(url); },
    async keys() { return [...entries.keys()].map((url) => new Request(url)); },
  };
  return { entries, deleted, get puts() { return puts; }, cacheStorage: { async open() { return cache; } } };
}

test('Cache Storage adapter streams a cold asset, then rehashes a warm response without fetching', async () => {
  const value = bytes('large streaming model fixture');
  const manifest = fixture(value);
  const storage = fakeCacheStorage();
  const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' });
  let fetches = 0;
  const options = { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, cache,
    fetchImpl: async () => { fetches++; return new Response(value); } };
  const cold = await verifyReleaseAssets(manifest, options);
  assert.equal(cold.assets[0].source, 'network');
  assert.equal(cold.downloadedBytes, value.byteLength);
  const warm = await verifyReleaseAssets(manifest, { ...options, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(warm.assets[0].source, 'cache');
  assert.equal(warm.assets[0].verification, 'stream');
  assert.equal(warm.downloadedBytes, 0);
  assert.equal(fetches, 1);
});

test('corrupt warm streams are evicted and replaced from the same-origin asset URL', async () => {
  const value = bytes('large streaming model fixture');
  const manifest = fixture(value);
  const storage = fakeCacheStorage();
  const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' });
  await verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, cache, fetchImpl: async () => new Response(value) });
  const [url, entry] = [...storage.entries][0];
  storage.entries.set(url, { ...entry, bytes: bytes('same-size-corrupt-stream-value') });
  let fetches = 0;
  const repaired = await verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, cache,
    fetchImpl: async () => { fetches++; return new Response(value); } });
  assert.equal(fetches, 1);
  assert.equal(repaired.assets[0].source, 'network');
  assert.ok(storage.deleted.length >= 1);
});

test('digest failures and fail-closed Cache.put failures leave no committed entry', async () => {
  const value = bytes('large streaming model fixture');
  const manifest = fixture(value);
  const storage = fakeCacheStorage();
  const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' });
  await assert.rejects(verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, cache,
    fetchImpl: async () => new Response(bytes('same length but definitely corrupt')) }), /byte limit|size mismatch|SHA-256/);
  assert.equal(storage.entries.size, 0);

  const quota = fakeCacheStorage({ putError: new DOMException('quota', 'QuotaExceededError') });
  const strict = createBrowserCacheStorageAdapter({ cacheStorage: quota.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' });
  await assert.rejects(verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, cache: strict, fetchImpl: async () => new Response(value) }), { name: 'QuotaExceededError' });
  assert.equal(quota.entries.size, 0);
});

test('network-only write policy is explicit and URL/key validation fails closed', async () => {
  assert.throws(() => createBrowserCacheStorageAdapter({ cacheStorage: fakeCacheStorage().cacheStorage, scopeUrl: 'https://cdn.test/cache/', expectedOrigin: 'https://app.test' }), /expectedOrigin/);
  const value = bytes('large streaming model fixture');
  const manifest = fixture(value);
  const storage = fakeCacheStorage({ putError: new DOMException('quota', 'QuotaExceededError') });
  const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test', writeFailurePolicy: 'network-only' });
  const receipt = await verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, cache, fetchImpl: async () => new Response(value) });
  assert.equal(receipt.assets[0].source, 'network');
  assert.equal(storage.entries.size, 0);
  await assert.rejects(cache.getStream('../escape/' + '0'.repeat(64)), /cache key/);
});

test('network-only write policy covers CacheStorage.open quota failures', async () => {
  const error = new DOMException('quota', 'QuotaExceededError');
  const cacheStorage = { async open() { throw error; } };
  const key = `cache-fixture/revision-0001/${'a'.repeat(64)}`;
  const metadata = { releaseId: 'cache-fixture', revision: 'revision-0001', sha256: 'a'.repeat(64) };
  const fallback = createBrowserCacheStorageAdapter({
    cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test', writeFailurePolicy: 'network-only',
  });
  assert.equal(await fallback.put(key, bytes('fixture'), metadata), false);
  const strict = createBrowserCacheStorageAdapter({
    cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test',
  });
  await assert.rejects(strict.put(key, bytes('fixture'), metadata), error);
});

test('large Cache Storage payloads are atomically chunked, reconstructed, rehashed, and repaired', async () => {
  const value = Uint8Array.from({ length: 200_000 }, (_, index) => (index * 31 + 7) & 0xff);
  const manifest = fixture(value);
  const storage = fakeCacheStorage();
  const cache = createBrowserCacheStorageAdapter({
    cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test',
    maxSingleEntryBytes: 64 * 1024, chunkBytes: 64 * 1024,
  });
  const options = { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, maxStreamingAssetBytes: value.byteLength, cache,
    fetchImpl: async () => new Response(value) };
  const cold = await verifyReleaseAssets(manifest, options);
  assert.equal(cold.assets[0].source, 'network');
  assert.equal(storage.entries.size, 5); // four chunks plus the final commit record
  assert.equal([...storage.entries].some(([url]) => url.endsWith('.chunks')), true);
  const warm = await verifyReleaseAssets(manifest, { ...options, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(warm.assets[0].source, 'cache');
  assert.equal(warm.downloadedBytes, 0);

  const firstChunk = [...storage.entries].find(([url]) => url.includes('.chunk-'));
  firstChunk[1].bytes[0] ^= 0xff;
  let repairFetches = 0;
  const repaired = await verifyReleaseAssets(manifest, { ...options, fetchImpl: async () => { repairFetches += 1; return new Response(value); } });
  assert.equal(repairFetches, 1);
  assert.equal(repaired.assets[0].source, 'network');
  assert.equal(storage.entries.size, 5);
});

test('chunked Cache Storage quota failure removes every partial chunk and commit record', async () => {
  const value = Uint8Array.from({ length: 200_000 }, (_, index) => index & 0xff);
  const manifest = fixture(value);
  const storage = fakeCacheStorage({ failAt: 3 });
  const cache = createBrowserCacheStorageAdapter({
    cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test',
    maxSingleEntryBytes: 64 * 1024, chunkBytes: 64 * 1024,
  });
  await assert.rejects(verifyReleaseAssets(manifest, {
    baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2, maxStreamingAssetBytes: value.byteLength,
    cache, fetchImpl: async () => new Response(value),
  }), { name: 'QuotaExceededError' });
  assert.equal(storage.entries.size, 0);
});

test('corrupt chunk count cannot cause unbounded cleanup and orphan chunks are removed', async () => {
  const storage = fakeCacheStorage();
  const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' });
  const key = `cache-fixture/revision-0001/${'a'.repeat(64)}`;
  const root = `https://app.test/.satsuki/${key}`;
  storage.entries.set(`${root}.chunks`, { bytes: bytes(JSON.stringify({ version: 'satsuki-cache-chunks/1', key,
    size: Number.MAX_SAFE_INTEGER, chunkBytes: 1, chunks: Number.MAX_SAFE_INTEGER })), headers: {} });
  storage.entries.set(`${root}.chunk-000000`, { bytes: bytes('orphan'), headers: {} });
  assert.equal(await cache.getStream(key), null);
  await cache.delete(key);
  assert.equal(storage.entries.size, 0);
  assert.ok(storage.deleted.length < 10);
  storage.entries.set(`${root}.chunks`, { bytes: bytes(' '.repeat(8192)), headers: {} });
  assert.equal(await cache.getStream(key), null);
  await cache.delete(key);
  assert.equal(storage.entries.size, 0);
});

test('native Web Locks receive one stable name for same-key mutations across adapter instances', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const lockCalls = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
    async request(name, options, callback) { lockCalls.push({ name, options }); return callback(); },
  } } });
  try {
    const storage = fakeCacheStorage();
    const options = { cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' };
    const first = createBrowserCacheStorageAdapter(options);
    const second = createBrowserCacheStorageAdapter(options);
    const key = `cache-fixture/revision-0001/${'a'.repeat(64)}`;
    const controller = new AbortController();
    await first.put(key, bytes('fixture'), { signal: controller.signal,
      releaseId: 'cache-fixture', revision: 'revision-0001', sha256: 'a'.repeat(64) });
    await second.delete(key);
    assert.equal(lockCalls.length, 2);
    assert.equal(lockCalls[0].name, lockCalls[1].name);
    assert.equal(lockCalls[0].options.mode, 'exclusive');
    assert.equal(lockCalls[0].options.signal, controller.signal);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
  }
});

test('abort interrupts a stalled source read for single and chunked commits', { timeout: 3000 }, async () => {
  for (const size of [16, 100_000]) {
    const storage = fakeCacheStorage();
    const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage,
      scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test',
      maxSingleEntryBytes: 64 * 1024, chunkBytes: 64 * 1024 });
    const key = `cache-fixture/revision-0001/${'a'.repeat(64)}`;
    const controller = new AbortController();
    let readStarted;
    const started = new Promise((resolve) => { readStarted = resolve; });
    let canceled = false;
    const body = new ReadableStream({ pull() { readStarted(); return new Promise(() => {}); }, cancel() { canceled = true; } }, { highWaterMark: 0 });
    const pending = cache.putStream(key, body, { signal: controller.signal, size,
      releaseId: 'cache-fixture', revision: 'revision-0001', sha256: 'a'.repeat(64) });
    await started;
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(canceled, true);
    assert.equal(storage.entries.size, 0);
  }
});

test('same-key writes across adapter instances serialize aborted late native commits', { timeout: 3000 }, async () => {
  const storage = fakeCacheStorage();
  const native = await storage.cacheStorage.open();
  const ordinaryPut = native.put;
  let firstPutStarted;
  const firstStarted = new Promise((resolve) => { firstPutStarted = resolve; });
  let releaseFirst;
  const firstMayFinish = new Promise((resolve) => { releaseFirst = resolve; });
  let calls = 0;
  native.put = async (...args) => {
    if (++calls === 1) { firstPutStarted(); await firstMayFinish; }
    return ordinaryPut(...args);
  };
  const options = { cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' };
  const first = createBrowserCacheStorageAdapter(options);
  const second = createBrowserCacheStorageAdapter(options);
  const key = `cache-fixture/revision-0001/${'a'.repeat(64)}`;
  const metadata = { releaseId: 'cache-fixture', revision: 'revision-0001', sha256: 'a'.repeat(64) };
  const controller = new AbortController();
  const oldWrite = first.put(key, bytes('first'), { ...metadata, signal: controller.signal });
  const rejectedOldWrite = assert.rejects(oldWrite, { name: 'AbortError' });
  await firstStarted;
  controller.abort();
  const newWrite = second.put(key, bytes('second'), metadata);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls, 1);
  releaseFirst();
  await rejectedOldWrite;
  await newWrite;
  assert.deepEqual(await second.get(key), bytes('second'));
});

test('cleanup failures are reported rather than claiming successful eviction', async () => {
  const storage = fakeCacheStorage();
  const native = await storage.cacheStorage.open();
  native.delete = async () => { throw new Error('delete denied'); };
  const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage, scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test' });
  await assert.rejects(cache.delete(`cache-fixture/revision-0001/${'a'.repeat(64)}`), /delete denied/);
});

test('network-only quota failure retains verification across a pending read and partial chunk commits', async () => {
  for (const value of [bytes('delayed small streaming fixture'), new Uint8Array(200_000).fill(31)]) {
    const manifest = fixture(value);
    const storage = fakeCacheStorage({ failAt: value.length > 64 * 1024 ? 2 : 1 });
    const cache = createBrowserCacheStorageAdapter({ cacheStorage: storage.cacheStorage,
      scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test',
      maxSingleEntryBytes: 64 * 1024, chunkBytes: 64 * 1024, writeFailurePolicy: 'network-only' });
    let offset = 0;
    const receipt = await verifyReleaseAssets(manifest, { baseUrl: 'https://app.test/models/', maxInMemoryAssetBytes: 2,
      maxStreamingAssetBytes: value.length, cache, fetchImpl: async () => new Response(new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 2));
          if (offset === value.length) { controller.close(); return; }
          const nextOffset = Math.min(offset + 32_768, value.length);
          controller.enqueue(value.subarray(offset, nextOffset)); offset = nextOffset;
        },
      }, { highWaterMark: 0 })) });
    assert.equal(receipt.downloadedBytes, value.length);
    assert.equal(storage.entries.size, 0);
    assert.equal(offset, value.length);
  }
});
