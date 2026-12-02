import { assertJsonData } from '@satsuki/ir/contracts/capabilities.js';
import { validateOutputProtocol } from './model-identity.js';

function assertNonEmptyString(value, name) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${name} must be a non-empty string`);
}

function validateLocalBaseUrl(value) {
  assertNonEmptyString(value, 'model config localBaseUrl');
  if (!value.endsWith('/')) throw new TypeError('model config localBaseUrl must end with /');
  if (value.includes('\\') || /%(?:2e|2f|5c)/i.test(value) || /(?:^|\/)\.\.(?:\/|$)/.test(value)) {
    throw new TypeError('model config localBaseUrl must not contain backslashes or parent segments');
  }
  let parsed;
  try { parsed = new URL(value, 'https://satsuki.invalid/'); }
  catch { throw new TypeError('model config localBaseUrl must be a valid URL or URL path'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError('model config localBaseUrl must be an HTTP(S) URL or URL path without credentials, query, or fragment');
  }
  if (!parsed.pathname.endsWith('/')) throw new TypeError('model config localBaseUrl must resolve to a directory path');
}

function validateRuntimeBaseUrl(value) {
  assertNonEmptyString(value, 'model config runtimeBaseUrl');
  if (!value.endsWith('/')) throw new TypeError('model config runtimeBaseUrl must end with /');
  if (value.includes('\\') || /%(?:2e|2f|5c)/i.test(value) || /(?:^|\/)\.\.(?:\/|$)/.test(value)) {
    throw new TypeError('model config runtimeBaseUrl must not contain backslashes or parent segments');
  }
  let parsed;
  try { parsed = new URL(value, 'https://satsuki.invalid/'); }
  catch { throw new TypeError('model config runtimeBaseUrl must be a valid URL or URL path'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.pathname.endsWith('/')) {
    throw new TypeError('model config runtimeBaseUrl must be an HTTP(S) directory without credentials, query, or fragment');
  }
}

function validateLocalRepo(repo) {
  assertNonEmptyString(repo, 'model config repo');
  const segments = repo.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || !/^[A-Za-z0-9._-]+$/.test(segment))) {
    throw new TypeError('local model config repo must contain only safe URL path segments');
  }
  return segments;
}

function validateWebGpuFeatures(config) {
  if (config.webgpuRequiredFeatures == null) return;
  if (!Array.isArray(config.webgpuRequiredFeatures)
      || config.webgpuRequiredFeatures.some((feature) => typeof feature !== 'string' || !feature)) {
    throw new TypeError('model config webgpuRequiredFeatures must be an array of non-empty strings');
  }
  if (config.device !== 'webgpu' && config.webgpuRequiredFeatures.length > 0) {
    throw new TypeError('model config webgpuRequiredFeatures requires device webgpu');
  }
}


function validateConfiguredOutputProtocol(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('model config outputProtocol must be an object');
  }
  try {
    return validateOutputProtocol(value, 'model config outputProtocol');
  } catch (error) {
    throw new TypeError(error.message);
  }
}

function validateFastDecoderOptions(value) {
  if (value == null) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('model config fastDecoder must be an object');
  }
  const allowed = ['enabled', 'preferHybrid', 'speculative', 'maxDraftTokens', 'warmup', 'warmupSystemPrompt'];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`model config fastDecoder.${key} is unknown`);
  }
  for (const key of ['enabled', 'preferHybrid', 'speculative', 'warmup']) {
    if (value[key] != null && typeof value[key] !== 'boolean') {
      throw new TypeError(`model config fastDecoder.${key} must be a boolean`);
    }
  }
  if (value.maxDraftTokens != null && (!Number.isSafeInteger(value.maxDraftTokens) || value.maxDraftTokens < 1 || value.maxDraftTokens > 64)) {
    throw new TypeError('model config fastDecoder.maxDraftTokens must be an integer from 1 to 64');
  }
  if (value.warmupSystemPrompt != null && typeof value.warmupSystemPrompt !== 'string') {
    throw new TypeError('model config fastDecoder.warmupSystemPrompt must be a string');
  }
}

function snapshotConfig(config) {
  assertJsonData(config, 'model config');
  const copy = structuredClone(config);
  return deepFreeze(copy);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function createModelResolver(modelRegistry, defaultModelKey) {
  if (!Array.isArray(modelRegistry) || modelRegistry.length === 0) throw new TypeError('modelRegistry must be a non-empty array');
  const registry = new Map();
  for (const candidate of modelRegistry) {
    assertNonEmptyString(candidate?.key, 'model key');
    if (registry.has(candidate.key)) throw new RangeError(`Duplicate model key: ${candidate.key}`);
    registry.set(candidate.key, snapshotConfig(candidate));
  }
  if (defaultModelKey != null && !registry.has(defaultModelKey)) throw new RangeError(`Unknown default model: ${defaultModelKey}`);

  return function resolveModelRequest(modelKey = defaultModelKey) {
    assertNonEmptyString(modelKey, 'modelKey');
    const requested = registry.get(modelKey);
    if (!requested) throw new RangeError(`Unknown model: ${modelKey}`);
    const resolved = requested.aliasFor ? registry.get(requested.aliasFor) : requested;
    if (!resolved) throw new RangeError(`Unknown model alias target: ${requested.aliasFor}`);
    if (resolved.aliasFor) throw new Error(`Nested model alias is not allowed: ${requested.key}`);
    return validateResolvedModelRequest({ requestedKey: requested.key, resolvedKey: resolved.key, config: resolved });
  };
}

export function validateResolvedModelRequest(request) {
  assertNonEmptyString(request?.requestedKey, 'requestedKey');
  assertNonEmptyString(request?.resolvedKey, 'resolvedKey');
  let config = request?.config;
  if (!config || config.key !== request.resolvedKey) throw new Error('Resolved model config key does not match resolvedKey');
  const outputProtocol = validateConfiguredOutputProtocol(config.outputProtocol);
  if (outputProtocol) config = { ...config, outputProtocol };
  validateFastDecoderOptions(config.fastDecoder);
  for (const field of ['repo', 'dtype', 'device']) assertNonEmptyString(config[field], `model config ${field}`);
  if (config.aliasFor) throw new Error('Resolved model config cannot be an alias');
  if (config.local) {
    if (config.networkPolicy != null && !['same-origin-only', 'explicit-cross-origin'].includes(config.networkPolicy)) {
      throw new TypeError('local model config networkPolicy must be same-origin-only or explicit-cross-origin');
    }
    validateLocalBaseUrl(config.localBaseUrl);
    validateLocalRepo(config.repo);
    const hasReleaseManifest = config.releaseAssetManifest != null;
    const hasReleaseManifestSha256 = config.releaseAssetManifestSha256 != null;
    if (hasReleaseManifest !== hasReleaseManifestSha256) {
      throw new TypeError('local model config must provide releaseAssetManifest and releaseAssetManifestSha256 together');
    }
    if (hasReleaseManifest) {
      if (!config.releaseAssetManifest || typeof config.releaseAssetManifest !== 'object' || Array.isArray(config.releaseAssetManifest)) {
        throw new TypeError('model config releaseAssetManifest must be an object');
      }
      if (typeof config.releaseAssetManifestSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(config.releaseAssetManifestSha256)) {
        throw new TypeError('model config releaseAssetManifestSha256 must be a lowercase SHA-256');
      }
      validateRuntimeBaseUrl(config.runtimeBaseUrl);
    }
  } else if (config.networkPolicy !== 'remote-only') {
    throw new TypeError('remote model config requires explicit networkPolicy "remote-only"; external inference fallback is never implicit');
  }
  validateWebGpuFeatures(config);
  return Object.freeze({ requestedKey: request.requestedKey, resolvedKey: request.resolvedKey, config: snapshotConfig(config) });
}

export function resolveLocalRuntimeUrls(config, pageUrl) {
  if (!config?.local) throw new TypeError('resolveLocalRuntimeUrls requires a local model config');
  validateRuntimeBaseUrl(config.runtimeBaseUrl);
  assertNonEmptyString(pageUrl, 'pageUrl');
  let baseUrl;
  try { baseUrl = new URL(config.runtimeBaseUrl, pageUrl); }
  catch { throw new TypeError('pageUrl must be a valid absolute URL'); }
  const page = new URL(pageUrl);
  if (baseUrl.origin !== page.origin) throw new TypeError('local runtimeBaseUrl must resolve to the worker origin');
  return Object.freeze({
    mjs: new URL('ort-wasm-simd-threaded.asyncify.mjs', baseUrl).href,
    wasm: new URL('ort-wasm-simd-threaded.asyncify.wasm', baseUrl).href,
  });
}

export function resolveLocalModelUrls(config, pageUrl) {
  if (!config?.local) throw new TypeError('resolveLocalModelUrls requires a local model config');
  validateLocalBaseUrl(config.localBaseUrl);
  const segments = validateLocalRepo(config.repo);
  assertNonEmptyString(pageUrl, 'pageUrl');
  let localBaseUrl;
  try { localBaseUrl = new URL(config.localBaseUrl, pageUrl); }
  catch { throw new TypeError('pageUrl must be a valid absolute URL'); }
  const page = new URL(pageUrl);
  if ((config.networkPolicy ?? 'same-origin-only') === 'same-origin-only' && localBaseUrl.origin !== page.origin) {
    throw new TypeError('same-origin-only local model config cannot resolve to another origin');
  }
  const repoPath = segments.map((segment) => encodeURIComponent(segment)).join('/');
  return Object.freeze({
    localModelPath: localBaseUrl.href,
    manifestUrl: new URL(`${repoPath}/export-manifest.json`, localBaseUrl).href,
  });
}

export function getWebGpuRequiredFeatures(config) {
  if (!config || typeof config !== 'object') throw new TypeError('model config must be an object');
  validateWebGpuFeatures(config);
  if (config.device !== 'webgpu') return null;
  return Object.freeze([...(config.webgpuRequiredFeatures ?? [])]);
}
