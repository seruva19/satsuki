import { AutoModelForCausalLM, AutoTokenizer, Tensor, env } from '@huggingface/transformers';
import { SATSUKI_SYSTEM_PROMPT } from '../training/data/satsuki-vocab.mjs';
import { createFastWebGpuDecoder } from './fast-decoder.js';
import { loadShowcaseWebGpuModel, resolveForcedPrefixIds } from './runtime-helpers.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = typeof caches !== 'undefined';
env.localModelPath = '/models/';

let tokenizer = null;
let model = null;
let forcedPrefixIds = null;
let fastDecoder = null;

function getHeapUsedMB() {
  const mem = performance?.memory?.usedJSHeapSize;
  return typeof mem === 'number' ? +(mem / (1024 * 1024)).toFixed(2) : null;
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
    if (type === 'clearKvCache') {
      fastDecoder?.clearKvCache();
      self.postMessage({ id, type: 'cleared_kv', payload: { ok: true } });
      return;
    }

    if (type === 'load') {
      if (!navigator.gpu) {
        throw new Error('WebGPU API is unavailable in this browser.');
      }
      const tLoad0 = performance.now();
      const adapter =
        (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })) ??
        (await navigator.gpu.requestAdapter()) ??
        (await navigator.gpu.requestAdapter({ forceFallbackAdapter: true }));
      if (!adapter) throw new Error('No WebGPU adapter found.');
      const info = adapter.info ?? (typeof adapter.requestAdapterInfo === 'function' ? await adapter.requestAdapterInfo() : null);
      const gpuInfo = info ? {
        vendor: info.vendor || '',
        architecture: info.architecture || '',
        device: info.device || '',
        description: info.description || '',
        isFallbackAdapter: Boolean(adapter.isFallbackAdapter ?? info.isFallbackAdapter),
      } : null;

      const modelId = payload?.modelId ?? 'satsuki-qwen3-0.6b-webgpu';
      const tTok0 = performance.now();
      let tokenizerLoadMs = 0;
      const tokPromise = AutoTokenizer.from_pretrained(modelId).then((res) => {
        tokenizerLoadMs = +(performance.now() - tTok0).toFixed(2);
        return res;
      });

      const tMod0 = performance.now();
      let modelLoadMs = 0;
      const modPromise = loadShowcaseWebGpuModel(AutoModelForCausalLM, modelId, {
        preferHybrid: payload?.preferHybrid !== false,
      }).then((res) => {
        modelLoadMs = +(performance.now() - tMod0).toFixed(2);
        return res;
      });

      const [loadedTokenizer, loaded] = await Promise.all([tokPromise, modPromise]);
      tokenizer = loadedTokenizer;
      model = loaded.model;
      const modelVariant = loaded.modelVariant;
      forcedPrefixIds = resolveForcedPrefixIds(tokenizer);
      const eosRaw = model.generation_config?.eos_token_id ?? [151645, 151643];
      const eosIds = Array.isArray(eosRaw) ? eosRaw : [eosRaw];

      fastDecoder?.dispose();
      fastDecoder = createFastWebGpuDecoder({
        model,
        tokenizer,
        TensorCtor: Tensor,
        eosIds,
        forcedPrefixIds,
        systemPrompt: SATSUKI_SYSTEM_PROMPT,
      });

      let warmupMs = 0;
      if (payload?.warmup !== false) {
        warmupMs = await fastDecoder.warmup();
      }
      const totalLoadMs = +(performance.now() - tLoad0).toFixed(2);

      self.postMessage({
        id,
        type: 'loaded',
        payload: {
          modelId,
          modelVariant,
          gpuInfo,
          tokenizerLoadMs,
          modelLoadMs,
          warmupMs,
          totalLoadMs,
          heapUsedMB: getHeapUsedMB(),
        },
      });
      return;
    }

    if (type === 'generate') {
      if (!fastDecoder || !tokenizer) throw new Error('Model is not loaded');
      const {
        messages,
        maxNewTokens = 256,
        forcedPrefix = true,
        useKvCache = true,
        speculative,
      } = payload;
      const out = await fastDecoder.generate({
        messages,
        maxNewTokens,
        forcedPrefix,
        useKvCache,
        ...(speculative !== undefined ? { speculative } : {}),
      });

      self.postMessage({
        id,
        type: 'result',
        payload: {
          text: out.text,
          tokens: out.tokens,
          decodeSteps: out.decodeSteps,
          promptTokens: out.promptTokens,
          totalGenMs: out.totalGenMs,
          tokenizeMs: out.tokenizeMs,
          ttftMs: out.ttftMs,
          decodeMs: out.decodeMs,
          decodeTps: out.decodeTps,
          overallTps: out.overallTps,
          interTokenP50Ms: out.interTokenP50Ms,
          interTokenP95Ms: out.interTokenP95Ms,
          firstLineMs: out.firstLineMs,
          kvCacheHitLen: out.kvCacheHitLen,
          kvCacheSlot: out.kvCacheSlot,
          forwardTotalMs: out.forwardTotalMs,
          argmaxTotalMs: out.argmaxTotalMs,
          trackerTotalMs: out.trackerTotalMs,
          hasGpuArgMax: out.hasGpuArgMax,
          specEnabled: out.specEnabled,
          specForwardSteps: out.specForwardSteps,
          specDraftedTokens: out.specDraftedTokens,
          specAcceptedTokens: out.specAcceptedTokens,
          specCropCount: out.specCropCount,
          specCropTotalMs: out.specCropTotalMs,
          specTokensPerStep: out.specTokensPerStep,
          activeVocabSize: out.activeVocabSize,
          processorTotalMs: out.argmaxTotalMs,
          stoppingCriteriaTotalMs: out.trackerTotalMs,
          generatedTokenIds: out.generatedTokenIds,
          heapUsedMB: getHeapUsedMB(),
        },
      });
    }
  } catch (error) {
    self.postMessage({ id, type: 'error', payload: { message: error?.message ?? String(error) } });
  }
};
