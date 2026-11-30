import { AutoModelForCausalLM, AutoTokenizer, LogitsProcessor, LogitsProcessorList, env } from '@huggingface/transformers';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = false;
env.localModelPath = '/models/';

let tokenizer = null;
let model = null;

class RequireEndBeforeEosProcessor extends LogitsProcessor {
  constructor(tok, promptLen, eosIds) {
    super();
    this.tok = tok;
    this.promptLen = promptLen;
    this.eosIds = eosIds;
  }
  _call(inputIds, logits) {
    const seq = inputIds[0];
    const generated = seq.slice(this.promptLen);
    const text = generated.length ? this.tok.decode(generated, { skip_special_tokens: true }) : '';
    const hasEnd = /(?:^|\n)end\s*$/.test(text);
    const hasUnsupportedReason = /^satsuki-compact-plan\/1 unsupported\nreason "[^"\n]+"\s*$/.test(text);
    const scores = logits.data;
    if (hasEnd || hasUnsupportedReason) {
      scores.fill(-Infinity);
      scores[this.eosIds[0]] = 0;
    } else {
      for (const id of this.eosIds) {
        if (id >= 0 && id < scores.length) scores[id] = -Infinity;
      }
    }
    return logits;
  }
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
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
      tokenizer = await AutoTokenizer.from_pretrained(modelId, { progress_callback });
      model = await AutoModelForCausalLM.from_pretrained(modelId, {
        dtype: 'q4f16',
        device: 'webgpu',
        progress_callback,
      });
      self.postMessage({ id, type: 'loaded', payload: { modelId, gpuInfo } });
      return;
    }

    if (type === 'generate') {
      if (!model || !tokenizer) throw new Error('Model is not loaded');
      const { messages, maxNewTokens = 256 } = payload;
      const t0 = performance.now();
      const inputs = tokenizer.apply_chat_template(messages, {
        add_generation_prompt: true,
        enable_thinking: false,
        tokenize: true,
        return_dict: true,
        return_tensors: 'pt',
      });
      const promptLen = inputs.input_ids.dims[1];
      const eosRaw = model.generation_config?.eos_token_id ?? [151645, 151643];
      const eosIds = Array.isArray(eosRaw) ? eosRaw : [eosRaw];
      const processors = new LogitsProcessorList();
      processors.push(new RequireEndBeforeEosProcessor(tokenizer, promptLen, eosIds));
      const output = await model.generate({
        ...inputs,
        max_new_tokens: maxNewTokens,
        do_sample: false,
        logits_processor: processors,
      });
      const generatedIds = output.slice(null, [promptLen, null]);
      let decoded = tokenizer.batch_decode(generatedIds, { skip_special_tokens: true })[0].trim();
      if (/^satsuki-compact-plan\/1 unsupported\nreason "[^"\n]+"$/.test(decoded)) {
        decoded += '\nend';
      }
      const ms = performance.now() - t0;
      const tokens = output.dims[1] - promptLen;
      self.postMessage({ id, type: 'result', payload: { text: decoded, tokens, ms } });
    }
  } catch (error) {
    self.postMessage({ id, type: 'error', payload: { message: error?.message ?? String(error) } });
  }
};
