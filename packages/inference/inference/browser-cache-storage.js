const CACHE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9][A-Za-z0-9._-]{5,127}\/[0-9a-f]{64}$/;
const CHUNK_MANIFEST_VERSION = 'satsuki-cache-chunks/1';
const pendingMutations = new Map();

function abortError() { return new DOMException('Release asset cache operation aborted', 'AbortError'); }

async function readChunk(reader, signal) {
  if (!signal) return reader.read();
  if (signal.aborted) throw abortError();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      const error = abortError();
      void Promise.resolve(reader.cancel(error)).catch(() => {});
      reject(error);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const item = await Promise.race([reader.read(), aborted]);
    if (signal.aborted) throw abortError();
    return item;
  } finally { signal.removeEventListener('abort', onAbort); }
}

function validateKey(key) {
  if (typeof key !== 'string' || !CACHE_KEY.test(key)) throw new TypeError('cache key must contain a portable release ID, revision and lowercase SHA-256');
  return key;
}

function validateScope(scopeUrl, expectedOrigin) {
  let scope;
  try { scope = new URL(scopeUrl); } catch { throw new TypeError('scopeUrl must be an absolute HTTP(S) directory URL'); }
  if (!['http:', 'https:'].includes(scope.protocol) || scope.username || scope.password || scope.search || scope.hash || !scope.pathname.endsWith('/')) {
    throw new TypeError('scopeUrl must be an absolute HTTP(S) directory URL without credentials, query, or fragment');
  }
  const origin = expectedOrigin ?? globalThis.location?.origin;
  if (typeof origin !== 'string' || new URL(origin).origin !== scope.origin) throw new TypeError('scopeUrl must use expectedOrigin');
  return scope;
}

/**
 * Adapts the browser Cache Storage API to the release-asset verifier. Cache
 * entries are private, immutable response bodies. The verifier always hashes
 * warm bodies; response headers are informational and never establish trust.
 */
export function createBrowserCacheStorageAdapter({
  cacheStorage = globalThis.caches,
  responseCtor = globalThis.Response,
  cacheName = 'satsuki-release-assets-v1',
  scopeUrl,
  expectedOrigin,
  writeFailurePolicy = 'fail-closed',
  maxSingleEntryBytes = 64 * 1024 * 1024,
  chunkBytes = 16 * 1024 * 1024,
} = {}) {
  if (!cacheStorage || typeof cacheStorage.open !== 'function') throw new TypeError('cacheStorage must implement CacheStorage.open');
  if (typeof responseCtor !== 'function') throw new TypeError('responseCtor must be a Response constructor');
  if (typeof cacheName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(cacheName)) throw new TypeError('cacheName must be a portable identifier');
  if (!['fail-closed', 'network-only'].includes(writeFailurePolicy)) throw new TypeError('writeFailurePolicy must be fail-closed or network-only');
  if (!Number.isSafeInteger(maxSingleEntryBytes) || maxSingleEntryBytes < 1) throw new RangeError('maxSingleEntryBytes must be a positive safe integer');
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 64 * 1024 || chunkBytes > maxSingleEntryBytes) throw new RangeError('chunkBytes must be between 64 KiB and maxSingleEntryBytes');
  const scope = validateScope(scopeUrl, expectedOrigin);
  const requestUrl = (key) => new URL(validateKey(key).split('/').map(encodeURIComponent).join('/'), scope).href;
  const chunkManifestUrl = (key) => `${requestUrl(key)}.chunks`;
  const chunkUrl = (key, index) => `${requestUrl(key)}.chunk-${String(index).padStart(6, '0')}`;
  const open = () => cacheStorage.open(cacheName);
  // Same-key mutation serialization also spans adapter instances. Native Web
  // Locks extend that exclusion to other tabs/workers sharing this origin.
  async function mutate(key, operation, signal) {
    const name = `satsuki-cache:${cacheName}:${requestUrl(key)}`;
    if (globalThis.navigator?.locks?.request) {
      return globalThis.navigator.locks.request(name, { mode: 'exclusive', ...(signal ? { signal } : {}) }, operation);
    }
    const previous = pendingMutations.get(name) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(() => {
      if (signal?.aborted) throw abortError();
      return operation();
    });
    pendingMutations.set(name, current);
    try { return await current; }
    finally { if (pendingMutations.get(name) === current) pendingMutations.delete(name); }
  }

  async function chunkManifest(cache, key, signal) {
    const response = await cache.match(chunkManifestUrl(key));
    if (!response) return null;
    let value;
    let reader;
    try {
      reader = response.body.getReader();
      const bytes = new Uint8Array(4096);
      let length = 0;
      while (true) {
        const item = await readChunk(reader, signal);
        if (item.done) break;
        if (!(item.value instanceof Uint8Array) || item.value.byteLength > bytes.byteLength - length) {
          throw new Error('Cached chunk manifest exceeds its byte limit');
        }
        bytes.set(item.value, length); length += item.value.byteLength;
      }
      value = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
    } catch (error) {
      if (reader) void Promise.resolve(reader.cancel(error)).catch(() => {});
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      return null;
    } finally { try { reader?.releaseLock(); } catch {} }
    if (value?.version !== CHUNK_MANIFEST_VERSION || value.key !== key
        || !Number.isSafeInteger(value.size) || value.size < 0
        || !Number.isSafeInteger(value.chunks) || value.chunks < 1
        || !Number.isSafeInteger(value.chunkBytes) || value.chunkBytes < 64 * 1024
        || value.chunkBytes > maxSingleEntryBytes
        || value.chunks !== Math.max(1, Math.ceil(value.size / value.chunkBytes))) return null;
    return value;
  }

  async function removeChunks(cache, key, count = null) {
    // Never allocate a deletion list from untrusted cached metadata. Native
    // Cache.keys() discovers committed and orphaned physical entries alike.
    const chunks = count ?? 0;
    const urls = new Set([requestUrl(key), chunkManifestUrl(key)]);
    for (let index = 0; index < chunks; index++) urls.add(chunkUrl(key, index));
    // If a prior process died before publishing the commit record, or if that
    // record itself is corrupt, enumerate only this exact key's private prefix
    // so stale partial chunks cannot permanently consume quota.
    if (typeof cache.keys === 'function') {
      const prefix = `${requestUrl(key)}.chunk-`;
      for (const request of await cache.keys()) {
        const url = typeof request === 'string' ? request : request?.url;
        if (typeof url === 'string' && url.startsWith(prefix)) urls.add(url);
      }
    }
    const values = await Promise.allSettled([...urls].map((url) => Promise.resolve().then(() => cache.delete(url))));
    const failed = values.find((value) => value.status === 'rejected');
    if (failed) throw failed.reason;
    return values.some((value) => value.status === 'fulfilled' && value.value === true);
  }

  async function remove(key) {
    return mutate(key, async () => removeChunks(await open(), key));
  }

  async function matchStream(key, signal) {
    if (signal?.aborted) throw abortError();
    const cache = await open();
    if (signal?.aborted) throw abortError();
    const response = await cache.match(requestUrl(key));
    if (signal?.aborted) throw abortError();
    if (response) return response;
    const metadata = await chunkManifest(cache, key, signal);
    if (!metadata) return null;
    let index = 0;
    let reader = null;
    let emitted = 0;
    const body = new ReadableStream({
      async pull(controller) {
        try {
          if (signal?.aborted) throw abortError();
          while (!reader) {
            if (index >= metadata.chunks) {
              if (emitted !== metadata.size) throw new Error('Cached chunked release asset size metadata mismatch');
              controller.close(); return;
            }
            const part = await cache.match(chunkUrl(key, index));
            if (!part?.body?.getReader) throw new Error(`Cached release asset chunk ${index} is missing`);
            reader = part.body.getReader(); index += 1;
          }
          const item = await readChunk(reader, signal);
          if (item.done) { try { reader.releaseLock(); } catch {} reader = null; return this.pull(controller); }
          const bytes = item.value instanceof Uint8Array ? item.value : new Uint8Array(item.value);
          emitted += bytes.byteLength;
          if (emitted > metadata.size) throw new Error('Cached chunked release asset exceeds declared size');
          controller.enqueue(bytes);
        } catch (error) {
          if (reader) {
            void Promise.resolve(reader.cancel(error)).catch(() => {});
            try { reader.releaseLock(); } catch {}
            reader = null;
          }
          controller.error(error);
        }
      },
      cancel(reason) {
        if (reader) {
          void Promise.resolve(reader.cancel(reason)).catch(() => {});
          try { reader.releaseLock(); } catch {}
          reader = null;
        }
      },
    });
    return new responseCtor(body, { headers: {
      'content-length': String(metadata.size), 'content-type': 'application/octet-stream',
      'x-satsuki-cache-chunks': String(metadata.chunks),
    } });
  }

  async function putSingle(cache, url, response, signal) {
    let aborted = false;
    let onAbort;
    const put = Promise.resolve().then(() => cache.put(url, response));
    const abort = signal && new Promise((_, reject) => {
      onAbort = () => { aborted = true; reject(abortError()); };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      if (abort) await Promise.race([put, abort]); else await put;
      if (signal?.aborted) throw abortError();
    } catch (error) {
      await Promise.resolve(cache.delete(url)).catch(() => {});
      // Hold the mutation lock until a late native Cache.put has settled so
      // its cleanup cannot erase a subsequent writer's successful commit.
      if (aborted) { await put.catch(() => {}); await Promise.resolve(cache.delete(url)).catch(() => {}); }
      throw error;
    } finally { if (signal && onAbort) signal.removeEventListener('abort', onAbort); }
  }

  async function putChunked(cache, key, body, metadata) {
    const { signal, size } = metadata;
    const reader = body.getReader();
    let buffer = new Uint8Array(chunkBytes);
    let buffered = 0;
    let count = 0;
    let consumed = 0;
    const commit = async (bytes) => {
      await putSingle(cache, chunkUrl(key, count), new responseCtor(bytes, { headers: {
        'content-length': String(bytes.byteLength), 'content-type': 'application/octet-stream',
      } }), signal);
      count += 1;
    };
    try {
      while (true) {
        if (signal?.aborted) throw abortError();
        const item = await readChunk(reader, signal);
        if (item.done) break;
        const bytes = item.value instanceof Uint8Array ? item.value : new Uint8Array(item.value);
        if (bytes.byteLength > size - consumed) throw new Error('Cached release asset stream exceeds declared size');
        consumed += bytes.byteLength;
        let offset = 0;
        while (offset < bytes.byteLength) {
          const take = Math.min(buffer.byteLength - buffered, bytes.byteLength - offset);
          buffer.set(bytes.subarray(offset, offset + take), buffered);
          buffered += take; offset += take;
          if (buffered === buffer.byteLength) { await commit(buffer); buffer = new Uint8Array(chunkBytes); buffered = 0; }
        }
      }
      if (consumed !== size) throw new Error('Cached release asset stream ended before declared size');
      if (buffered || count === 0) await commit(buffer.subarray(0, buffered));
      const chunkRecord = { version: CHUNK_MANIFEST_VERSION, key, size, chunkBytes, chunks: count };
      await putSingle(cache, chunkManifestUrl(key), new responseCtor(JSON.stringify(chunkRecord), {
        headers: { 'content-type': 'application/json', 'content-length': String(JSON.stringify(chunkRecord).length) },
      }), signal);
      return true;
    } catch (error) {
      void Promise.resolve(reader.cancel(error)).catch(() => {});
      await removeChunks(cache, key, count);
      throw error;
    } finally { try { reader.releaseLock(); } catch {} }
  }

  async function putStreamUnlocked(key, body, { signal, releaseId, revision, sha256, size } = {}) {
    validateKey(key);
    if (!body?.getReader) throw new TypeError('body must be a readable byte stream');
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('cache entry size must be a non-negative safe integer');
    if (`${releaseId}/${revision}/${sha256}` !== key) throw new TypeError('cache metadata must match the release cache key');
    if (signal?.aborted) throw abortError();
    let cache = null;
    try {
      cache = await open();
      if (signal?.aborted) throw abortError();
      const url = requestUrl(key);
      await removeChunks(cache, key);
      if (size > maxSingleEntryBytes) return await putChunked(cache, key, body, { signal, size });
      const reader = body.getReader();
      let ended = false;
      const finish = (reason) => {
        if (ended) return;
        ended = true;
        if (reason) void Promise.resolve(reader.cancel(reason)).catch(() => {});
        try { reader.releaseLock(); } catch {}
      };
      const abortableBody = new ReadableStream({
        async pull(controller) {
          try {
            const item = await readChunk(reader, signal);
            if (item.done) { finish(); controller.close(); }
            else controller.enqueue(item.value);
          } catch (error) { finish(error); controller.error(error); }
        },
        cancel(reason) { finish(reason ?? abortError()); },
      });
      const response = new responseCtor(abortableBody, { headers: {
        'content-length': String(size), 'content-type': 'application/octet-stream',
        'x-satsuki-release-id': releaseId, 'x-satsuki-revision': revision, 'x-satsuki-sha256': sha256,
      } });
      try { await putSingle(cache, url, response, signal); }
      catch (error) { finish(error); throw error; }
      return true;
    } catch (error) {
      if (cache) await removeChunks(cache, key);
      if (writeFailurePolicy === 'network-only' && error?.name !== 'AbortError') return false;
      throw error;
    }
  }

  async function putStream(key, body, metadata = {}) {
    try { return await mutate(key, () => putStreamUnlocked(key, body, metadata), metadata.signal); }
    catch (error) {
      if (body?.cancel && !body.locked) void Promise.resolve(body.cancel(error)).catch(() => {});
      throw error;
    }
  }

  return Object.freeze({
    async get(key, { signal } = {}) {
      const response = await matchStream(key, signal);
      if (!response) return null;
      const value = await response.arrayBuffer();
      if (signal?.aborted) throw abortError();
      return new Uint8Array(value);
    },
    async getStream(key, { signal } = {}) {
      const response = await matchStream(key, signal);
      if (!response) return null;
      if (!response.body?.getReader) throw new Error('Cached release asset has no readable response body');
      return Object.freeze({ body: response.body });
    },
    async put(key, bytes, metadata = {}) {
      const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      return putStream(key, new responseCtor(value).body, { ...metadata, size: value.byteLength });
    },
    putStream,
    delete: remove,
  });
}
