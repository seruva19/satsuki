import { DECODER_VERSION, PROMPT_PROTOCOL_VERSION } from './model-identity.js';
import { hashReadableStream, StreamingSha256 } from './sha256-stream.js';

export const RELEASE_ASSET_MANIFEST_VERSION = 'satsuki-release-assets/1';
export const INFERENCE_RUNTIME_VERSION = 'satsuki-inference/1';
export const IR_PROTOCOL_VERSION = 'satsuki-ir/1';

const SHA256 = /^[0-9a-f]{64}$/;
const SPDX = /^[A-Za-z0-9][A-Za-z0-9.+-]*(?:\s+(?:AND|OR|WITH)\s+[A-Za-z0-9][A-Za-z0-9.+-]*)*$/;
const validatedManifests = new WeakSet();

function fail(message) { throw new Error(`Invalid release asset manifest: ${message}`); }
function string(value, name) { if (typeof value !== 'string' || !value) fail(`${name} must be a non-empty string`); return value; }
function hash(value, name) { if (typeof value !== 'string' || !SHA256.test(value)) fail(`${name} must be a lowercase SHA-256`); return value; }
function exactKeys(value, allowed, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${name}.${key} is unknown`);
}

function safeRelativeUrl(value, name) {
  string(value, name);
  if (value.startsWith('/') || value.includes('\\') || value.includes('%') || value.split('/').some((part) => !part || part === '.' || part === '..' || !/^[A-Za-z0-9._-]+$/.test(part))) {
    fail(`${name} contains an absolute, encoded, empty, or non-portable path segment`);
  }
  let url;
  try { url = new URL(value, 'https://satsuki.invalid/'); } catch { fail(`${name} is not a URL`); }
  if (url.origin !== 'https://satsuki.invalid' || url.username || url.password || url.search || url.hash) fail(`${name} must be a relative immutable path without credentials, query, or fragment`);
  if (url.pathname.split('/').some((part) => part === '..')) fail(`${name} contains a parent segment`);
  return value;
}

/**
 * @param {unknown} value
 * @param {{manifestSha256: string, expected?: {ir?: string, prompt?: string, decoder?: string, runtime?: string}}} options
 */
export function validateReleaseAssetManifest(value, {
  manifestSha256,
  expected = {},
} = {}) {
  exactKeys(value, ['version', 'releaseId', 'revision', 'contracts', 'licenses', 'assets'], 'manifest');
  if (!value || value.version !== RELEASE_ASSET_MANIFEST_VERSION) fail(`version must be ${RELEASE_ASSET_MANIFEST_VERSION}`);
  hash(manifestSha256, 'manifestSha256');
  const releaseId = string(value.releaseId, 'releaseId');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(releaseId)) fail('releaseId must be a portable identifier');
  const revision = string(value.revision, 'revision');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{6,127}$/.test(revision)) fail('revision must be an immutable revision identifier');
  const contracts = value.contracts;
  exactKeys(contracts, ['ir', 'prompt', 'decoder', 'runtime'], 'contracts');
  const supported = Object.freeze({
    ir: IR_PROTOCOL_VERSION,
    prompt: PROMPT_PROTOCOL_VERSION,
    decoder: DECODER_VERSION,
    runtime: INFERENCE_RUNTIME_VERSION,
  });
  for (const [key, supportedVersion] of Object.entries(supported)) {
    string(contracts[key], `contracts.${key}`);
    const wanted = expected[key] ?? supportedVersion;
    if (contracts[key] !== wanted) fail(`contracts.${key} ${contracts[key]} is incompatible with ${wanted}`);
  }
  if (!Array.isArray(value.licenses) || value.licenses.length === 0) fail('licenses must be a non-empty array');
  const licenses = value.licenses.map((license, index) => {
    exactKeys(license, ['id', 'appliesTo'], `licenses[${index}]`);
    const id = string(license?.id, `licenses[${index}].id`);
    if (!SPDX.test(id)) fail(`licenses[${index}].id is not an SPDX expression`);
    return Object.freeze({ id, appliesTo: string(license.appliesTo, `licenses[${index}].appliesTo`) });
  });
  if (new Set(licenses.map((license) => license.id)).size !== licenses.length) fail('licenses must not contain duplicate ids');
  if (!Array.isArray(value.assets) || value.assets.length === 0) fail('assets must be a non-empty array');
  const seen = new Set();
  let totalAssetBytes = 0;
  const assets = value.assets.map((asset, index) => {
    exactKeys(asset, ['path', 'size', 'sha256', 'license'], `assets[${index}]`);
    const path = safeRelativeUrl(asset?.path, `assets[${index}].path`);
    if (seen.has(path)) fail(`duplicate asset path ${path}`);
    seen.add(path);
    if (!Number.isSafeInteger(asset.size) || asset.size < 0) fail(`assets[${index}].size must be a non-negative safe integer`);
    if (asset.size > Number.MAX_SAFE_INTEGER - totalAssetBytes) fail('aggregate asset size must be a safe integer');
    totalAssetBytes += asset.size;
    const license = string(asset.license, `assets[${index}].license`);
    if (!licenses.some((candidate) => candidate.id === license)) fail(`assets[${index}].license is undeclared`);
    return Object.freeze({ path, size: asset.size, sha256: hash(asset.sha256, `assets[${index}].sha256`), license });
  });
  const manifest = Object.freeze({
    version: RELEASE_ASSET_MANIFEST_VERSION,
    releaseId,
    revision,
    manifestSha256,
    contracts: Object.freeze({ ir: contracts.ir, prompt: contracts.prompt, decoder: contracts.decoder, runtime: contracts.runtime }),
    licenses: Object.freeze(licenses),
    assets: Object.freeze(assets),
  });
  validatedManifests.add(manifest);
  return manifest;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function abortError() { return new DOMException('Release asset verification aborted', 'AbortError'); }
async function cancelResponseBody(response, reason) {
  try { await response?.body?.cancel?.(reason); } catch { /* Preserve the verification error. */ }
}

// The cache is the sole consumer of this hashing stream. A native tee would
// let the faster digest branch buffer the entire download behind a slow cache.
async function verifyAndCacheStream(body, asset, cache, cacheKey, metadata, maxBytes) {
  const reader = body.getReader();
  const digest = new StreamingSha256();
  const { signal } = metadata;
  let size = 0;
  let complete = false;
  let verificationError = null;
  let canceled = false;
  let pendingRead = null;
  async function readNext() {
    if (signal?.aborted) throw abortError();
    let onAbort;
    const aborted = signal && new Promise((_, reject) => {
      onAbort = () => {
        const error = abortError();
        void Promise.resolve(reader.cancel(error)).catch(() => {});
        reject(error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    let item;
    try { item = aborted ? await Promise.race([reader.read(), aborted]) : await reader.read(); }
    finally { if (onAbort) signal.removeEventListener('abort', onAbort); }
    if (signal?.aborted) throw abortError();
    if (item.done) {
      if (size !== asset.size) throw new Error(`Release asset stream size mismatch: ${asset.path}`);
      if (digest.digestHex() !== asset.sha256) throw new Error(`Release asset SHA-256 mismatch: ${asset.path}`);
      complete = true;
    } else {
      if (!(item.value instanceof Uint8Array)) throw new TypeError('Release asset stream must yield Uint8Array chunks');
      if (item.value.byteLength > Math.min(asset.size, maxBytes) - size) throw new RangeError('Release asset stream exceeded its byte limit');
      size += item.value.byteLength;
      digest.update(item.value);
    }
    return item;
  }
  function next() {
    if (pendingRead) return pendingRead;
    pendingRead = readNext().finally(() => { pendingRead = null; });
    return pendingRead;
  }
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const item = await next();
        if (canceled) return;
        if (item.done) controller.close(); else controller.enqueue(item.value);
      } catch (error) { verificationError = error; if (!canceled) controller.error(error); }
    },
    // A network-only cache failure may cancel its reader. Retain the source
    // reader until the write result is known, then hash its remaining bytes.
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  try {
    const stored = await cache.putStream(cacheKey, stream, metadata);
    if (verificationError) throw verificationError;
    if (signal?.aborted) throw abortError();
    if (stored === false) {
      while (!complete) await next();
    } else if (!complete) throw new Error('Release asset cache returned before consuming the verified stream');
  } finally {
    if (!complete) void Promise.resolve(reader.cancel(verificationError ?? abortError())).catch(() => {});
    try { reader.releaseLock(); } catch {}
  }
}

/**
 * Verifies assets sequentially so peak verifier memory is bounded by
 * maxInMemoryAssetBytes. Larger assets are hashed incrementally from a
 * ReadableStream. A cache may additionally implement {getStream, putStream}
 * to persist them without materializing the complete payload. cache is an optional host-owned {get, put, delete}
 * adapter; cached entries are never trusted without size and hash verification.
 * @param {ReturnType<typeof validateReleaseAssetManifest>} manifest
 * @param {{baseUrl: string, fetchImpl?: typeof fetch, cache?: {get: (key: string, options?: any) => Promise<ArrayBuffer|Uint8Array|null>|ArrayBuffer|Uint8Array|null, put?: (key: string, bytes: Uint8Array, metadata?: any) => Promise<void>|void, delete?: (key: string) => Promise<void>|void}|null, signal?: AbortSignal, maxInMemoryAssetBytes?: number, maxStreamingAssetBytes?: number, onProgress?: (progress: {index: number, total: number, path: string, source: string}) => void}} options
 */
export async function verifyReleaseAssets(manifest, {
  baseUrl,
  fetchImpl = globalThis.fetch,
  cache = null,
  signal,
  maxInMemoryAssetBytes = 32 * 1024 * 1024,
  maxStreamingAssetBytes = 2 * 1024 * 1024 * 1024,
  onProgress = () => {},
} = {}) {
  if (!manifest || !validatedManifests.has(manifest)) throw new TypeError('manifest must be the immutable result of validateReleaseAssetManifest');
  if (typeof baseUrl !== 'string' || !baseUrl.endsWith('/')) throw new TypeError('baseUrl must be an absolute or relative directory URL ending in /');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (!Number.isSafeInteger(maxInMemoryAssetBytes) || maxInMemoryAssetBytes < 1) throw new RangeError('maxInMemoryAssetBytes must be a positive safe integer');
  if (!Number.isSafeInteger(maxStreamingAssetBytes) || maxStreamingAssetBytes < maxInMemoryAssetBytes) throw new RangeError('maxStreamingAssetBytes must be a safe integer at least maxInMemoryAssetBytes');
  let base;
  try { base = new URL(baseUrl, 'https://satsuki.invalid/'); } catch { throw new TypeError('baseUrl must be a valid directory URL'); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new TypeError('baseUrl must be an HTTP(S) directory URL without credentials, query, or fragment');
  }
  const verified = [];
  let downloadedBytes = 0;
  for (let index = 0; index < manifest.assets.length; index++) {
    if (signal?.aborted) throw abortError();
    const asset = manifest.assets[index];
    if (asset.size > maxStreamingAssetBytes) throw new RangeError(`Asset ${asset.path} exceeds maxStreamingAssetBytes`);
    const streaming = asset.size > maxInMemoryAssetBytes;
    const cacheKey = `${manifest.releaseId}/${manifest.revision}/${asset.sha256}`;
    let bytes = !streaming && cache ? await cache.get(cacheKey, { signal }) : null;
    if (signal?.aborted) throw abortError();
    let source = 'cache';
    if (streaming && cache?.getStream) {
      const cached = await cache.getStream(cacheKey, { signal });
      if (signal?.aborted) throw abortError();
      if (cached != null) {
        try {
          if (!cached.body?.getReader) throw new Error('Cached release asset has no readable response stream');
          const result = await hashReadableStream(cached.body, { signal, expectedBytes: asset.size, maxBytes: maxStreamingAssetBytes });
          if (result.sha256 !== asset.sha256) throw new Error(`Cached release asset SHA-256 mismatch: ${asset.path}`);
          bytes = false;
        } catch (error) {
          // Cancellation does not make an already committed warm entry
          // corrupt. Other read/size/hash failures do.
          if (signal?.aborted || error?.name === 'AbortError') throw error;
          await cache.delete?.(cacheKey);
          bytes = null;
          source = 'network';
        }
      }
    }
    if (bytes != null && bytes !== false) {
      bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const cachedHash = bytes.byteLength === asset.size ? await sha256Hex(bytes) : null;
      if (signal?.aborted) throw abortError();
      if (cachedHash !== asset.sha256) { await cache.delete?.(cacheKey); bytes = null; source = 'network'; }
      if (signal?.aborted) throw abortError();
    }
    if (bytes == null) {
      source = 'network';
      const url = new URL(asset.path, base);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error(`Release asset escaped baseUrl: ${asset.path}`);
      const response = await fetchImpl(url.href, { signal, cache: 'no-store', redirect: 'error' });
      if (signal?.aborted) {
        const error = abortError(); await cancelResponseBody(response, error); throw error;
      }
      if (!response?.ok) {
        const error = new Error(`Release asset request failed (${response?.status ?? 'unknown'}): ${asset.path}`);
        await cancelResponseBody(response, error); throw error;
      }
      const contentLength = response.headers?.get?.('content-length');
      if (contentLength != null) {
        const normalizedLength = String(contentLength).trim();
        if (!/^[0-9]+$/.test(normalizedLength) || !Number.isSafeInteger(Number(normalizedLength)) || Number(normalizedLength) !== asset.size) {
          const error = new Error(`Release asset size header mismatch: ${asset.path}`);
          await cancelResponseBody(response, error); throw error;
        }
      }
      if (streaming) {
        if (!response.body?.getReader) throw new Error(`Release asset ${asset.path} requires a readable response stream`);
        try {
          if (cache?.putStream) await verifyAndCacheStream(response.body, asset, cache, cacheKey, {
            signal, releaseId: manifest.releaseId, revision: manifest.revision, sha256: asset.sha256, size: asset.size,
          }, maxStreamingAssetBytes);
          else {
            const result = await hashReadableStream(response.body, { signal, expectedBytes: asset.size, maxBytes: maxStreamingAssetBytes });
            if (signal?.aborted) throw abortError();
            if (result.sha256 !== asset.sha256) throw new Error(`Release asset SHA-256 mismatch: ${asset.path}`);
          }
        } catch (error) {
          await cache?.delete?.(cacheKey);
          throw error;
        }
        if (asset.size > Number.MAX_SAFE_INTEGER - downloadedBytes) throw new RangeError('Downloaded asset byte count exceeds safe integer range');
        downloadedBytes += asset.size;
        bytes = false;
      } else {
        let actualHash;
        if (response.body?.getReader) {
          bytes = new Uint8Array(asset.size);
          const result = await hashReadableStream(response.body, {
            signal,
            expectedBytes: asset.size,
            maxBytes: asset.size,
            onChunk(chunk, cumulativeBytes) { bytes.set(chunk, cumulativeBytes - chunk.byteLength); },
          });
          actualHash = result.sha256;
        } else {
          const buffer = await response.arrayBuffer();
          if (signal?.aborted) throw abortError();
          bytes = new Uint8Array(buffer);
          if (bytes.byteLength !== asset.size) throw new Error(`Release asset size mismatch: ${asset.path}`);
          actualHash = await sha256Hex(bytes);
        }
        if (signal?.aborted) throw abortError();
        if (actualHash !== asset.sha256) throw new Error(`Release asset SHA-256 mismatch: ${asset.path}`);
        await cache?.put?.(cacheKey, bytes, { signal, releaseId: manifest.releaseId, revision: manifest.revision, sha256: asset.sha256 });
        if (signal?.aborted) throw abortError();
        if (bytes.byteLength > Number.MAX_SAFE_INTEGER - downloadedBytes) throw new RangeError('Downloaded asset byte count exceeds safe integer range');
        downloadedBytes += bytes.byteLength;
      }
    }
    verified.push(Object.freeze({ path: asset.path, size: asset.size, sha256: asset.sha256, source, verification: streaming ? 'stream' : 'buffer' }));
    if (signal?.aborted) throw abortError();
    onProgress(Object.freeze({ index: index + 1, total: manifest.assets.length, path: asset.path, source }));
    if (signal?.aborted) throw abortError();
  }
  return Object.freeze({
    version: RELEASE_ASSET_MANIFEST_VERSION,
    releaseId: manifest.releaseId,
    revision: manifest.revision,
    manifestSha256: manifest.manifestSha256,
    downloadedBytes,
    assets: Object.freeze(verified),
  });
}
