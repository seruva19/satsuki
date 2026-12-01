import { LogitsProcessor, StoppingCriteria } from '@huggingface/transformers';

export const SATSUKI_PREFIX_TEXT = 'satsuki-compact-plan/1';
export const EXPECTED_FORCED_PREFIX_IDS = Object.freeze([82, 1862, 21504, 12, 39760, 72981, 14, 16]);

/**
 * Resolves and verifies the exact token IDs for `SATSUKI_PREFIX_TEXT` (without trailing space).
 * Throws if tokenization round-trip does not match the canonical prefix text.
 */
export function resolveForcedPrefixIds(tokenizer) {
  const raw = tokenizer.encode(SATSUKI_PREFIX_TEXT, { add_special_tokens: false });
  const ids = Array.from(raw, Number);
  const decoded = tokenizer.decode(ids, { skip_special_tokens: true });
  if (decoded !== SATSUKI_PREFIX_TEXT) {
    throw new Error(
      `Forced prefix round-trip mismatch: expected ${JSON.stringify(SATSUKI_PREFIX_TEXT)}, got ${JSON.stringify(decoded)}`,
    );
  }
  return ids;
}

/**
 * Concatenates forced prefix token IDs onto `input_ids` and extends `attention_mask` with `1n`.
 * Does not mutate the original `inputs` tensors.
 */
export function appendPrefixToInputs(inputs, prefixIds, TensorCtor) {
  if (!prefixIds?.length) return inputs;
  const origIds = inputs.input_ids;
  const batchSize = origIds.dims?.[0] ?? 1;
  if (batchSize !== 1) {
    throw new Error(`appendPrefixToInputs only supports batch_size=1, got ${batchSize}`);
  }
  const promptLen = origIds.dims[1];
  const totalLen = promptLen + prefixIds.length;

  const nextIdsData = new BigInt64Array(totalLen);
  for (let i = 0; i < promptLen; i += 1) {
    nextIdsData[i] = BigInt(origIds.data[i]);
  }
  for (let i = 0; i < prefixIds.length; i += 1) {
    nextIdsData[promptLen + i] = BigInt(prefixIds[i]);
  }

  const nextMaskData = new BigInt64Array(totalLen);
  if (inputs.attention_mask?.data) {
    for (let i = 0; i < promptLen; i += 1) {
      nextMaskData[i] = BigInt(inputs.attention_mask.data[i]);
    }
  } else {
    nextMaskData.fill(1n, 0, promptLen);
  }
  nextMaskData.fill(1n, promptLen, totalLen);

  return {
    ...inputs,
    input_ids: new TensorCtor('int64', nextIdsData, [1, totalLen]),
    attention_mask: new TensorCtor('int64', nextMaskData, [1, totalLen]),
  };
}

/**
 * Masks EOS token logits to -Infinity so stopping is governed by `SatsukiStoppingCriteria`
 * with zero per-step decoding or full-vocab array fills.
 */
export class BlockEosLogitsProcessor extends LogitsProcessor {
  constructor(eosIds, { profile = false } = {}) {
    super();
    this.eosIds = Array.isArray(eosIds) ? eosIds.map(Number) : [Number(eosIds)];
    this.profile = profile;
    this.calls = 0;
    this.totalMs = 0;
    this.maxMs = 0;
  }

  _call(_inputIds, logits) {
    const t0 = this.profile ? performance.now() : 0;
    const scores = logits.data;
    for (let i = 0; i < this.eosIds.length; i += 1) {
      const id = this.eosIds[i];
      if (id >= 0 && id < scores.length) scores[id] = -Infinity;
    }
    if (this.profile) {
      const dt = performance.now() - t0;
      this.calls += 1;
      this.totalMs += dt;
      if (dt > this.maxMs) this.maxMs = dt;
    }
    return logits;
  }
}

/**
 * Incrementally decodes only newly emitted line tokens and detects DSL terminal states
 * immediately upon token selection, saving a trailing forward pass.
 */
export class IncrementalDslTracker {
  constructor({ tokenizer, eosIds = [], initialText = '', onLine = null } = {}) {
    this.tokenizer = tokenizer;
    const specialIds = tokenizer?.all_special_ids ?? [];
    this.ignoreIds = new Set([...eosIds, ...specialIds].map(Number));
    this.committedLines = [];
    this.carryText = initialText;
    this.pendingTokens = [];
    this.stoppedReason = null;
    this.tokenCount = 0;
    this.onLine = onLine;
  }

  pushToken(rawTokenId) {
    if (this.stoppedReason) return true;
    const tokenId = Number(rawTokenId);
    if (this.ignoreIds.has(tokenId)) return false;

    this.tokenCount += 1;
    this.pendingTokens.push(tokenId);
    const chunk = this.tokenizer.decode(this.pendingTokens, { skip_special_tokens: true });
    const combined = this.carryText + chunk;

    if (combined.includes('\n') && !combined.endsWith('\uFFFD')) {
      const parts = combined.split('\n');
      for (let i = 0; i < parts.length - 1; i += 1) {
        this.committedLines.push(parts[i]);
        if (this.onLine) {
          this.onLine(parts[i], this.committedLines.length, this.committedLines.join('\n'));
        }
      }
      this.carryText = parts[parts.length - 1];
      this.pendingTokens = [];
    }

    const activeLine = this.pendingTokens.length ? combined : this.carryText;
    if (
      /^end\s*$/.test(activeLine) ||
      (this.committedLines.length > 0 && /^end\s*$/.test(this.committedLines[this.committedLines.length - 1]))
    ) {
      this.stoppedReason = 'end';
      return true;
    }

    if (
      (this.committedLines.length === 1 &&
        this.committedLines[0] === 'satsuki-compact-plan/1 unsupported' &&
        /^reason "(?:[^"\\\n]|\\.)+"\s*$/.test(activeLine)) ||
      (this.committedLines.length === 2 &&
        this.committedLines[0] === 'satsuki-compact-plan/1 unsupported' &&
        /^reason "(?:[^"\\\n]|\\.)+"\s*$/.test(this.committedLines[1]) &&
        activeLine.trim() === '')
    ) {
      this.stoppedReason = 'unsupported_reason';
      return true;
    }

    return false;
  }

  getTextSoFar() {
    if (!this.pendingTokens.length) {
      return this.carryText
        ? [...this.committedLines, this.carryText].join('\n')
        : this.committedLines.join('\n');
    }
    const chunk = this.tokenizer.decode(this.pendingTokens, { skip_special_tokens: true });
    const activeLine = this.carryText + chunk;
    return [...this.committedLines, activeLine].join('\n');
  }
}

/**
 * Stopping criterion wired to `IncrementalDslTracker` and cooperative abort.
 */
export class SatsukiStoppingCriteria extends StoppingCriteria {
  constructor({ promptLen, tracker, profile = false }) {
    super();
    this.promptLen = promptLen;
    this.seenLen = promptLen;
    this.tracker = tracker;
    this.aborted = false;
    this.profile = profile;
    this.calls = 0;
    this.totalMs = 0;
    this.maxMs = 0;
  }

  abort() {
    this.aborted = true;
  }

  _call(inputIds) {
    if (this.aborted) {
      return new Array(inputIds.length).fill(true);
    }
    const t0 = this.profile ? performance.now() : 0;
    const seq = inputIds[0];
    for (let i = this.seenLen; i < seq.length; i += 1) {
      this.tracker.pushToken(seq[i]);
    }
    this.seenLen = seq.length;
    const done = Boolean(this.tracker.stoppedReason);
    if (this.profile) {
      const dt = performance.now() - t0;
      this.calls += 1;
      this.totalMs += dt;
      if (dt > this.maxMs) this.maxMs = dt;
    }
    return new Array(inputIds.length).fill(done);
  }
}

export function finalizeDslText(rawDecoded) {
  const trimmed = String(rawDecoded ?? '').trim();
  if (/^satsuki-compact-plan\/1 unsupported\nreason "(?:[^"\\\n]|\\.)+"$/.test(trimmed)) {
    return `${trimmed}\nend`;
  }
  return trimmed;
}

/**
 * Serializes worker generation calls with latest-wins cooperative cancellation.
 */
export function createSingleFlightController() {
  let chain = Promise.resolve();
  let latestRequestId = null;
  const active = new Map();

  function abortEntry(entry, reason = 'aborted') {
    if (!entry || entry.aborted) return false;
    entry.aborted = true;
    entry.reason = reason;
    if (entry.onAbort) {
      try {
        entry.onAbort(reason);
      } catch {
        // Ignore abort callback errors
      }
    }
    return true;
  }

  return {
    begin(requestId) {
      for (const existing of active.values()) {
        if (existing.requestId !== requestId) {
          abortEntry(existing, 'superseded');
        }
      }
      latestRequestId = requestId;
      const entry = {
        requestId,
        aborted: false,
        reason: null,
        onAbort: null,
      };
      active.set(requestId, entry);

      return {
        entry,
        run(fn) {
          const next = chain.then(async () => {
            if (entry.aborted || entry.requestId !== latestRequestId) {
              return { aborted: true, reason: entry.reason ?? 'superseded' };
            }
            try {
              return await fn(entry);
            } finally {
              active.delete(requestId);
            }
          });
          chain = next.catch(() => {});
          return next;
        },
      };
    },

    abort(requestId = null, reason = 'aborted') {
      if (requestId !== null && requestId !== undefined) {
        return abortEntry(active.get(requestId), reason);
      }
      let any = false;
      for (const entry of active.values()) {
        if (abortEntry(entry, reason)) any = true;
      }
      return any;
    },

    getLatestRequestId() {
      return latestRequestId;
    },
  };
}

/**
 * Loads the accelerated hybrid WebGPU ONNX graph (`onnx/model_hybrid_<dtype>.onnx` sharing
 * `onnx/model_<dtype>.onnx_data`) when available, cleanly falling back to the standard ONNX
 * release file when loading an older snapshot or when `preferHybrid` is false.
 */
export async function loadShowcaseWebGpuModel(
  AutoModelForCausalLM,
  modelId,
  {
    progress_callback = undefined,
    preferHybrid = true,
    dtype = 'q4f16',
    device = 'webgpu',
  } = {},
) {
  if (preferHybrid) {
    try {
      const model = await AutoModelForCausalLM.from_pretrained(modelId, {
        dtype,
        device,
        model_file_name: 'model_hybrid',
        use_external_data_format: false,
        session_options: {
          externalData: [
            { path: `model_${dtype}.onnx_data`, data: `onnx/model_${dtype}.onnx_data` },
          ],
        },
        ...(progress_callback ? { progress_callback } : {}),
      });
      return { model, modelVariant: 'hybrid' };
    } catch (err) {
      console.warn?.(
        `[satsuki] Hybrid model_hybrid_${dtype}.onnx load failed (${err?.message ?? err}); falling back to standard model_${dtype}.onnx.`,
      );
    }
  }
  const model = await AutoModelForCausalLM.from_pretrained(modelId, {
    dtype,
    device,
    ...(progress_callback ? { progress_callback } : {}),
  });
  return { model, modelVariant: 'standard' };
}
