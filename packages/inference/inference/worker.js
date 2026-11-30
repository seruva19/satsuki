import { env, AutoModelForCausalLM, AutoTokenizer, TextStreamer, LogitsProcessorList, InterruptableStoppingCriteria, StoppingCriteriaList } from '@huggingface/transformers';
import { getWebGpuRequiredFeatures, resolveLocalModelUrls, resolveLocalRuntimeUrls, validateResolvedModelRequest } from './model-request.js';
import { DEFAULT_OUTPUT_PROTOCOL, summarizeManifest, validateCheckpointTokenBudget } from './model-identity.js';
import { inspectWebGPU } from './gpu.js';
import { createWorkerDecoding } from './worker-decoding.js';
import { createWorkerStageReceipt } from './worker-stage-receipt.js';
import { createWorkerErrorMessage, createWorkerFailureReceipt } from './worker-failure-receipt.js';
import { finalizeDecoderDiagnostic } from './decoder-diagnostic.js';
import { validateReleaseAssetManifest } from './release-assets.js';
import { createBrowserCacheStorageAdapter } from './browser-cache-storage.js';
import { prepareVerifiedTransformersAssets } from './verified-transformers-assets.js';
import { validateCheckpointRouteRequest } from '@satsuki/ir/contracts/checkpoint-profile.js';

const runtimeFetch = env.fetch;

let model = null;
let tokenizer = null;
let active = null;
let currentStoppingCriteria = null;
let activePromise = Promise.resolve();
let gpuInfo = null;
let loadedIdentity = null;
let activeGeneration = null;
let activeLoad = null;
const acknowledgedCancellations = new Set();

const send = (message) => self.postMessage(message);
const describeError = (error) => {
  const message = error?.message ?? String(error);
  return { name: error?.name ?? 'Error', message: /^\d+$/.test(message) ? `Inference backend failed with runtime code ${message}. Check browser GPU compatibility or try another model.` : message, stack: error?.stack };
};

function failureReceipt(context, outcome) {
  const now = performance.now();
  const stages = { ...context.stages };
  if (context.stage === 'chat-template' && stages.chatTemplateMs == null) stages.chatTemplateMs = now - context.stageStarted;
  if (context.stage === 'backend-generate' && stages.backendGenerateMs == null) stages.backendGenerateMs = now - context.stageStarted;
  if (context.stage === 'final-decode' && stages.finalDecodeMs == null) stages.finalDecodeMs = now - context.stageStarted;
  return createWorkerFailureReceipt({
    outcome,
    stage: context.stage,
    outputProtocol: loadedIdentity.outputProtocol,
    stages,
    completed: context.completed,
    workerTotalMs: now - context.started,
    backendFirstTokenMs: context.firstTokenAt == null || context.backendStarted == null ? null : context.firstTokenAt - context.backendStarted,
    promptTokens: context.promptTokens,
    outputTokens: context.outputTokens,
    decoderOverlapMs: context.decoderStats?.processingMs ?? 0,
  });
}

async function sendGenerationError(id, context, outcome, sourceError = null) {
  let decoderDiagnostic = null;
  if (sourceError?.diagnostic != null) {
    try { decoderDiagnostic = await finalizeDecoderDiagnostic(sourceError.diagnostic); }
    catch { decoderDiagnostic = null; }
  }
  send({ type: 'error', id, error: createWorkerErrorMessage({
    outcome,
    failureReceipt: failureReceipt(context, outcome),
    decoderDiagnostic,
    errorCode: decoderDiagnostic ? sourceError.code : null,
  }) });
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function unload() {
  activeLoad?.controller.abort();
  activeLoad = null;
  active = null;
  if (currentStoppingCriteria) currentStoppingCriteria.interrupt();
  currentStoppingCriteria = null;
  if (model?.dispose) await model.dispose();
  model = null;
  tokenizer = null;
  gpuInfo = null;
  loadedIdentity = null;
  activeGeneration = null;
}

async function load(id, modelRequest) {
  await unload();
  const request = validateResolvedModelRequest(modelRequest);
  const config = request.config;
  const started = performance.now();
  const progress_callback = (progress) => send({ type: 'progress', id, progress });
  const webGpuRequiredFeatures = getWebGpuRequiredFeatures(config);
  if (webGpuRequiredFeatures) {
    progress_callback({ status: 'Checking WebGPU device' });
    gpuInfo = await inspectWebGPU(undefined, { requiredFeatures: webGpuRequiredFeatures });
  }
  if (config.local) {
    const { localModelPath, manifestUrl } = resolveLocalModelUrls(config, self.location.href);
    const runtimeUrls = resolveLocalRuntimeUrls(config, self.location.href);
    if (!config.releaseAssetManifest || !config.releaseAssetManifestSha256) {
      throw new Error(`Local model ${config.repo} requires a pinned releaseAssetManifest and releaseAssetManifestSha256`);
    }
    const embeddedReleaseSha256 = await sha256Hex(new TextEncoder().encode(JSON.stringify(config.releaseAssetManifest)));
    if (embeddedReleaseSha256 !== config.releaseAssetManifestSha256) {
      throw new Error(`Pinned release asset manifest bytes do not match releaseAssetManifestSha256 for ${config.repo}`);
    }
    const releaseManifest = validateReleaseAssetManifest(config.releaseAssetManifest, {
      manifestSha256: config.releaseAssetManifestSha256,
    });
    if (!env.backends?.onnx?.wasm) throw new Error('Transformers runtime does not expose the ONNX WASM configuration surface');
    env.backends.onnx.wasm.wasmPaths = runtimeUrls;
    const modelBaseUrl = `${localModelPath}${config.repo.split('/').map(encodeURIComponent).join('/')}/`;
    const controller = new AbortController();
    activeLoad = Object.freeze({ id, controller });
    const releaseCache = createBrowserCacheStorageAdapter({
      scopeUrl: `${self.location.origin}/.satsuki/release-assets/`,
      expectedOrigin: self.location.origin,
    });
    const verified = await prepareVerifiedTransformersAssets({
      manifest: releaseManifest,
      baseUrl: modelBaseUrl,
      cache: releaseCache,
      fetchImpl: runtimeFetch,
      signal: controller.signal,
      logicalRepo: config.repo,
      onProgress: ({ index, total, path, source }) => progress_callback({
        status: 'Verifying model assets', index, total, file: path, source,
      }),
    });
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = verified.localModelPath;
    env.useCustomCache = true;
    env.customCache = verified.cache;
    env.useBrowserCache = false;
    env.useFSCache = false;
    env.fetch = verified.fetch;
    const manifestResponse = await verified.cache.match(`${verified.runtimeModelId}/export-manifest.json`);
    if (!manifestResponse?.ok) throw new Error(`Verified model release does not contain export-manifest.json for ${config.repo}`);
    const manifestBytes = await manifestResponse.arrayBuffer();
    const computedManifestSha256 = await sha256Hex(manifestBytes);
    const declaredExportAsset = releaseManifest.assets.find((asset) => asset.path === 'export-manifest.json');
    if (!declaredExportAsset || declaredExportAsset.sha256 !== computedManifestSha256) throw new Error('Verified release manifest does not bind export-manifest.json');
    const manifest = summarizeManifest(JSON.parse(new TextDecoder().decode(manifestBytes)), { manifestUrl, manifestSha256: computedManifestSha256, expectedTarget: { dtype: config.dtype, device: config.device } });
    tokenizer = await AutoTokenizer.from_pretrained(verified.runtimeModelId, {
      local_files_only: true,
      progress_callback,
    });
    model = await AutoModelForCausalLM.from_pretrained(verified.runtimeModelId, {
      dtype: config.dtype,
      device: config.device,
      local_files_only: true,
      progress_callback,
    });
    if (controller.signal.aborted) throw new DOMException('Model load aborted', 'AbortError');
    activeLoad = null;
    loadedIdentity = Object.freeze({ key: request.requestedKey, requestedKey: request.requestedKey, resolvedKey: request.resolvedKey, repo: config.repo, revision: releaseManifest.revision, dtype: config.dtype, device: config.device, manifest, releaseAssets: verified.receipt, outputProtocol: manifest.outputProtocol });
  } else {
    env.fetch = runtimeFetch;
    env.useCustomCache = false;
    env.customCache = null;
    env.useBrowserCache = true;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    tokenizer = await AutoTokenizer.from_pretrained(config.repo, { revision: config.revision, progress_callback });
    model = await AutoModelForCausalLM.from_pretrained(config.repo, {
      revision: config.revision,
      dtype: config.dtype,
      device: config.device,
      progress_callback,
    });
    loadedIdentity = Object.freeze({ key: request.requestedKey, requestedKey: request.requestedKey, resolvedKey: request.resolvedKey, repo: config.repo, revision: config.revision, dtype: config.dtype, device: config.device, manifest: null, outputProtocol: DEFAULT_OUTPUT_PROTOCOL });
  }
  send({ type: 'loaded', id, identity: loadedIdentity, loadMs: performance.now() - started, gpuInfo });
}

async function generate(id, messages, options) {
  if (!model || !tokenizer) throw new Error('Load a model before generating');
  active = id;
  currentStoppingCriteria = new InterruptableStoppingCriteria();
  const stoppingCriteria = new StoppingCriteriaList();
  stoppingCriteria.push(currentStoppingCriteria);
  const started = performance.now();
  const context = {
    id, started, stage: 'chat-template', stageStarted: started,
    stages: { chatTemplateMs: null, backendGenerateMs: null, finalDecodeMs: null },
    completed: { chatTemplate: false, backendGenerate: false, finalDecode: false },
    backendStarted: null, firstTokenAt: null, promptTokens: null, outputTokens: 0, decoderStats: null,
  };
  activeGeneration = context;
  const compatibilityProfile = loadedIdentity?.manifest?.compatibilityProfile ?? null;
  if (compatibilityProfile) {
    if (messages.length !== 2 || messages[0]?.role !== 'system' || messages[1]?.role !== 'user') {
      throw new Error('Checkpoint-bound generation requires exactly one system and one user message');
    }
    const systemSha256 = await sha256Hex(new TextEncoder().encode(messages[0].content));
    const matchedRoute = Object.entries(compatibilityProfile.prompt.routes)
      .find(([, route]) => route.systemSha256 === systemSha256)?.[0] ?? null;
    if (!matchedRoute) throw new Error('Generation system prompt does not match the loaded checkpoint profile');
    validateCheckpointRouteRequest(compatibilityProfile, matchedRoute, messages, options?.uiConstraints);
    context.checkpointRoute = matchedRoute;
  }
  let firstTokenAt = null;
  let streamedTokens = 0;
  let text = '';
  const chatTemplateStarted = performance.now();
  const inputs = tokenizer.apply_chat_template(messages, {
    add_generation_prompt: true,
    enable_thinking: false,
    tokenize: true,
    return_dict: true,
  });
  const chatTemplateEnded = performance.now();
  context.stages.chatTemplateMs = chatTemplateEnded - chatTemplateStarted;
  context.completed.chatTemplate = true;
  context.stage = 'backend-generate';
  context.stageStarted = chatTemplateEnded;
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
    decode_kwargs: { clean_up_tokenization_spaces: false },
    callback_function(delta) {
      if (!delta || active !== id) return;
      text += delta;
      send({ type: 'token', id, delta });
    },
    token_callback_function(tokens) {
      if (active !== id) return;
      if (firstTokenAt === null) firstTokenAt = performance.now();
      streamedTokens += tokens.length;
      context.firstTokenAt = firstTokenAt;
      context.outputTokens = streamedTokens;
    },
  });
  const maxNewTokens = Number.isInteger(options?.maxNewTokens) ? options.maxNewTokens : 768;
  const promptTokens = inputs.input_ids.dims.at(-1);
  context.promptTokens = promptTokens;
  if (compatibilityProfile) validateCheckpointTokenBudget(compatibilityProfile, promptTokens, maxNewTokens);
  const configuredEos = model.generation_config?.eos_token_id ?? tokenizer.eos_token_id;
  const eosIds = (Array.isArray(configuredEos) ? configuredEos : [configuredEos]).filter((id) => id != null).map(Number);
  const processors = new LogitsProcessorList();
  const decodingRoute = createWorkerDecoding(tokenizer, {
    identity: loadedIdentity,
    requestedProtocol: options?.outputProtocol,
    uiConstraints: options?.uiConstraints,
    promptTokens,
    eosTokenIds: eosIds,
    isCancelled: () => active !== id,
    diagnostics: { mode: options?.diagnostics ?? 'redacted' },
  });
  processors.push(decodingRoute.processor);
  context.decoderStats = decodingRoute.processor.stats;
  const backendStarted = performance.now();
  context.backendStarted = backendStarted;
  context.stageStarted = backendStarted;
  const output = await model.generate({
    ...inputs,
    max_new_tokens: maxNewTokens,
    do_sample: false,
    forced_eos_token_id: null,
    logits_processor: processors,
    stopping_criteria: stoppingCriteria,
    streamer,
  });
  const backendEnded = performance.now();
  context.stages.backendGenerateMs = backendEnded - backendStarted;
  context.completed.backendGenerate = true;
  if (active !== id) { acknowledgedCancellations.delete(id); return; }
  currentStoppingCriteria = null;
  // TextStreamer can buffer text; decoding generated ids gives an exact final string.
  const finalDecodeStarted = performance.now();
  context.stage = 'final-decode';
  context.stageStarted = finalDecodeStarted;
  const generatedIds = output.slice(null, [promptTokens, null]);
  const outputTokens = generatedIds.dims.at(-1);
  text = tokenizer.batch_decode(generatedIds, { skip_special_tokens: true, clean_up_tokenization_spaces: false })[0];
  const ended = performance.now();
  context.stages.finalDecodeMs = ended - finalDecodeStarted;
  context.completed.finalDecode = true;
  context.outputTokens = outputTokens;
  const lastId = Number(output.data[output.data.length - 1]);
  const workerStages = createWorkerStageReceipt({
    chatTemplateMs: chatTemplateEnded - chatTemplateStarted,
    backendGenerateMs: backendEnded - backendStarted,
    finalDecodeMs: ended - finalDecodeStarted,
    workerTotalMs: ended - started,
    backendFirstTokenMs: firstTokenAt === null ? null : firstTokenAt - backendStarted,
    promptTokens,
    outputTokens,
    decoderOverlapMs: decodingRoute.processor.stats.processingMs,
  });
  send({
    type: 'result', id, text, identity: loadedIdentity,
    metrics: {
      firstTokenMs: firstTokenAt === null ? null : firstTokenAt - started,
      generationMs: ended - started,
      outputTokens,
      streamedTokens,
      workerStages,
      gpuInfo,
      outputProtocol: decodingRoute.outputProtocol,
      decoderVersion: decodingRoute.outputProtocol.decoderVersion,
      decoding: decodingRoute.decoding,
      decoderMetrics: { ...decodingRoute.processor.stats },
      ...(decodingRoute.outputProtocol.format === 'satsuki-response/1'
        ? { jsonDecoding: { ...decodingRoute.processor.stats } }
        : { modelIrDecoding: { ...decodingRoute.processor.stats } }),
      truncated: outputTokens >= maxNewTokens && !eosIds.includes(lastId),
    },
  });
  active = null;
  activeGeneration = null;
}

self.addEventListener('message', async ({ data }) => {
  if (data.type === 'cancel' || data.type === 'interrupt') {
    if (activeLoad && (!data.id || data.id === activeLoad.id)) activeLoad.controller.abort();
    if (!data.id || data.id === active) {
      const cancelled = activeGeneration;
      if (cancelled && (!data.id || data.id === cancelled.id)) {
        await sendGenerationError(cancelled.id, cancelled, 'cancelled');
        acknowledgedCancellations.add(cancelled.id);
      }
      active = null;
      activeGeneration = null;
      if (currentStoppingCriteria) {
        currentStoppingCriteria.interrupt();
        currentStoppingCriteria = null;
      }
    }
    return;
  }

  activePromise = activePromise.then(async () => {
    try {
      if (data.type === 'load') await load(data.id, data.modelRequest);
      else if (data.type === 'generate') await generate(data.id, data.messages, data.options);
      else if (data.type === 'dispose') { await unload(); send({ type: 'disposed', id: data.id }); }
    } catch (error) {
      if (data.type === 'generate' && acknowledgedCancellations.delete(data.id)) return;
      const failedGeneration = data.type === 'generate' && activeGeneration?.id === data.id ? activeGeneration : null;
      active = null;
      activeGeneration = null;
      if (data.type === 'load') await unload().catch(() => {});
      if (failedGeneration) await sendGenerationError(data.id, failedGeneration, error?.name === 'AbortError' ? 'cancelled' : 'failed', error);
      else send({ type: 'error', id: data.id, error: describeError(error) });
    }
  }).catch(() => {});
});
