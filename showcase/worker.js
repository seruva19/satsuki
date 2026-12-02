import { AutoModelForCausalLM, AutoTokenizer, Tensor, env } from '@huggingface/transformers';
import { SATSUKI_SYSTEM_PROMPT } from '../training/data/satsuki-vocab.mjs';
import { createFastWebGpuDecoder } from './fast-decoder.js';
import { createSingleFlightController, loadShowcaseWebGpuModel, resolveForcedPrefixIds } from './runtime-helpers.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = typeof caches !== 'undefined';
env.localModelPath = '/models/';

let tokenizer = null;
let model = null;
let forcedPrefixIds = null;
let fastDecoder = null;

const singleFlight = createSingleFlightController();

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
    if (type === 'abort') {
      const ok = singleFlight.abort(payload?.requestId ?? null, payload?.reason ?? 'aborted');
      self.postMessage({ id, type: 'abort_ack', payload: { ok } });
      return;
    }

    if (type === 'clearKvCache') {
      fastDecoder?.clearKvCache();
      self.postMessage({ id, type: 'cleared_kv', payload: { ok: true } });
      return;
    }

    if (type === 'load') {
      if (!navigator.gpu) {
        throw new Error('WebGPU API is unavailable in this browser. Open in Chrome/Edge 121+ with WebGPU enabled.');
      }
      const adapter =
        (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })) ??
        (await navigator.gpu.requestAdapter()) ??
        (await navigator.gpu.requestAdapter({ forceFallbackAdapter: true }));
      if (!adapter) {
        throw new Error(
          'No WebGPU adapter found. Check chrome://gpu (WebGPU must be "Hardware accelerated") and enable "Use graphics acceleration when available" in browser settings, or try Chrome/Edge.'
        );
      }
      const info = adapter.info ?? (typeof adapter.requestAdapterInfo === 'function' ? await adapter.requestAdapterInfo() : null);
      const gpuInfo = info ? {
        vendor: info.vendor || '',
        architecture: info.architecture || '',
        device: info.device || '',
        description: info.description || '',
      } : null;
      const modelId = payload?.modelId ?? 'satsuki-qwen3-0.6b-webgpu';
      const progress_callback = (p) => {
        self.postMessage({ id, type: 'progress', payload: p });
      };
      const [loadedTokenizer, loaded] = await Promise.all([
        AutoTokenizer.from_pretrained(modelId, { progress_callback }),
        loadShowcaseWebGpuModel(AutoModelForCausalLM, modelId, {
          progress_callback,
          preferHybrid: payload?.preferHybrid !== false,
        }),
      ]);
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

      self.postMessage({ id, type: 'loaded', payload: { modelId, modelVariant, gpuInfo, warmupMs } });
      return;
    }

    if (type === 'generate') {
      if (!fastDecoder || !tokenizer) throw new Error('Model is not loaded');
      const { messages, maxNewTokens = 256, forcedPrefix = true, useKvCache = true } = payload;
      const job = singleFlight.begin(id);
      const res = await job.run(async (entry) => {
        const abortSignal = { aborted: entry.aborted };
        entry.onAbort = () => {
          abortSignal.aborted = true;
        };
        if (abortSignal.aborted) {
          return { aborted: true, reason: entry.reason ?? 'aborted' };
        }

        const out = await fastDecoder.generate({
          messages,
          maxNewTokens,
          forcedPrefix,
          useKvCache,
          abortSignal,
          onLine: (line, linesCount, textSoFar, elapsedMs) => {
            if (!entry.aborted) {
              self.postMessage({ id, type: 'chunk', payload: { line, linesCount, textSoFar, elapsedMs } });
            }
          },
        });

        if (out.aborted || entry.aborted) {
          return { aborted: true, reason: entry.reason ?? 'aborted' };
        }

        return {
          aborted: false,
          payload: {
            text: out.text,
            tokens: out.tokens,
            decodeSteps: out.decodeSteps,
            ms: out.totalGenMs,
            ttftMs: out.ttftMs,
            firstLineMs: out.firstLineMs,
            kvCacheHitLen: out.kvCacheHitLen,
            kvCacheSlot: out.kvCacheSlot,
          },
        };
      });

      if (res.aborted) {
        self.postMessage({ id, type: 'aborted', payload: { reason: res.reason ?? 'aborted' } });
      } else {
        self.postMessage({ id, type: 'result', payload: res.payload });
      }
    }
  } catch (error) {
    self.postMessage({ id, type: 'error', payload: { message: error?.message ?? String(error) } });
  }
};
