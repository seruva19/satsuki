import { StreamingSha256 } from './sha256-stream.js';
import { verifyReleaseAssets } from './release-assets.js';

const SYNTHETIC_ROOT = '/.satsuki/verified-models/';
function abortError() { return new DOMException('Verified model asset operation aborted', 'AbortError'); }
function requestUrl(request, base) {
  if (typeof request === 'string' || request instanceof URL) return new URL(request, base).href;
  if (request && typeof request.url === 'string') return new URL(request.url, base).href;
  throw new TypeError('Transformers cache request must be a URL, string, or Request');
}
function contentType(path) {
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.txt') || path.endsWith('.jinja')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}
async function openStored(cache, key, signal, responseCtor) {
  if (cache.getStream) return cache.getStream(key, { signal });
  const value = await cache.get?.(key, { signal });
  if (value == null) return null;
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  return Object.freeze({ body: new responseCtor(bytes).body });
}
function verifiedStream(body, asset, { signal, onFailure }) {
  if (!body?.getReader) throw new Error(`Cached release asset has no readable response stream: ${asset.path}`);
  const reader = body.getReader();
  const digest = new StreamingSha256();
  let size = 0;
  let settled = false;
  const fail = async (error) => {
    if (!settled) {
      settled = true;
      await Promise.resolve(onFailure?.()).catch(() => {});
      await Promise.resolve(reader.cancel(error)).catch(() => {});
      try { reader.releaseLock(); } catch {}
    }
    return error;
  };
  return new ReadableStream({
    async pull(controller) {
      if (signal?.aborted) { controller.error(await fail(abortError())); return; }
      try {
        const chunk = await reader.read();
        if (signal?.aborted) throw abortError();
        if (chunk.done) {
          const actual = digest.digestHex();
          if (size !== asset.size) throw new Error(`Verified model asset size mismatch: ${asset.path}`);
          if (actual !== asset.sha256) throw new Error(`Verified model asset SHA-256 mismatch: ${asset.path}`);
          settled = true;
          try { reader.releaseLock(); } catch {}
          controller.close();
          return;
        }
        const bytes = chunk.value instanceof Uint8Array ? chunk.value : new Uint8Array(chunk.value);
        if (bytes.byteLength > asset.size - size) throw new Error(`Verified model asset exceeds declared size: ${asset.path}`);
        size += bytes.byteLength;
        digest.update(bytes);
        controller.enqueue(bytes);
      } catch (error) { controller.error(await fail(error)); }
    },
    async cancel(reason) {
      settled = true;
      await Promise.resolve(reader.cancel(reason)).catch(() => {});
      try { reader.releaseLock(); } catch {}
    },
  });
}

export async function prepareVerifiedTransformersAssets({
  manifest, baseUrl, cache, fetchImpl = globalThis.fetch, responseCtor = globalThis.Response,
  signal, logicalRepo = manifest?.releaseId, runtimeBaseUrl, onProgress,
  maxInMemoryAssetBytes, maxStreamingAssetBytes,
} = {}) {
  if ((!cache?.getStream && !cache?.get) || !cache?.delete) throw new TypeError('cache must implement getStream or get, plus delete, for verified Transformers consumption');
  if (typeof responseCtor !== 'function') throw new TypeError('responseCtor must be a Response constructor');
  if (typeof logicalRepo !== 'string' || !logicalRepo) throw new TypeError('logicalRepo must be a non-empty string');
  const sourceBase = new URL(baseUrl, globalThis.location?.href ?? 'https://satsuki.invalid/');
  const runtimeRoot = new URL(runtimeBaseUrl ?? SYNTHETIC_ROOT, sourceBase);
  if (!runtimeRoot.pathname.endsWith('/')) throw new TypeError('runtimeBaseUrl must resolve to a directory URL');
  const modelRoot = new URL(`release-${manifest.manifestSha256}/`, runtimeRoot);
  const runtimeModelId = modelRoot.href.slice(0, -1);
  const receipt = await verifyReleaseAssets(manifest, {
    baseUrl: sourceBase.href, cache, fetchImpl, signal, onProgress,
    ...(maxInMemoryAssetBytes == null ? {} : { maxInMemoryAssetBytes }),
    ...(maxStreamingAssetBytes == null ? {} : { maxStreamingAssetBytes }),
  });
  const byUrl = new Map(manifest.assets.map((asset) => [new URL(asset.path, modelRoot).href, asset]));
  for (const asset of manifest.assets) {
    if (signal?.aborted) throw abortError();
    const key = `${manifest.releaseId}/${manifest.revision}/${asset.sha256}`;
    const stored = await openStored(cache, key, signal, responseCtor);
    if (!stored?.body?.getReader) throw new Error(`Verified release asset was not committed to cache: ${asset.path}`);
    await stored.body.cancel().catch(() => {});
  }
  const transformersCache = Object.freeze({
    async match(request) {
      if (signal?.aborted) throw abortError();
      const url = requestUrl(request, runtimeRoot);
      const asset = byUrl.get(url);
      if (!asset) return undefined;
      const key = `${manifest.releaseId}/${manifest.revision}/${asset.sha256}`;
      const stored = await openStored(cache, key, signal, responseCtor);
      if (!stored) return undefined;
      return new responseCtor(verifiedStream(stored.body, asset, { signal, onFailure: () => cache.delete(key) }), {
        status: 200,
        headers: { 'content-length': String(asset.size), 'content-type': contentType(asset.path),
          'x-satsuki-release-id': manifest.releaseId, 'x-satsuki-release-revision': manifest.revision, 'x-satsuki-sha256': asset.sha256 },
      });
    },
    async put() { throw new Error('Verified Transformers asset cache is read-only'); },
  });
  const modelFetch = createVerifiedModelFetch({ runtimeModelId, baseUrl: sourceBase.href, fetchImpl, responseCtor });
  return Object.freeze({ receipt, logicalRepo, runtimeModelId, localModelPath: runtimeRoot.href,
    modelRootUrl: modelRoot.href, cache: transformersCache, fetch: modelFetch });
}

export function createVerifiedModelFetch({ runtimeModelId, baseUrl, fetchImpl = globalThis.fetch, responseCtor = globalThis.Response } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (typeof responseCtor !== 'function') throw new TypeError('responseCtor must be a Response constructor');
  const runtimeRoot = new URL(`${String(runtimeModelId).replace(/\/$/, '')}/`);
  const sourceRoot = new URL(baseUrl);
  return async function verifiedModelFetch(request, init) {
    const url = requestUrl(request, runtimeRoot);
    if (url.startsWith(runtimeRoot.href) || url.startsWith(sourceRoot.href)) {
      throw new Error(`Model fetch blocked: verified cache is the only permitted model byte source (${url})`);
    }
    return fetchImpl(request, init);
  };
}
