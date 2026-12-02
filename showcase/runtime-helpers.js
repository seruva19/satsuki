import { LogitsProcessor, StoppingCriteria } from '@huggingface/transformers';
import {
  COMPACT_PLAN_PREFIX_TEXT,
  IncrementalCompactPlanTracker,
  appendPrefixToInputs as appendCompactPlanPrefixToInputs,
  finalizeCompactPlanText,
  resolveForcedPrefixIds as resolveCompactPlanForcedPrefixIds,
} from '@satsuki/inference/inference/compact-plan-helpers.js';
import { loadHybridWebGpuModel } from '@satsuki/inference/inference/hybrid-webgpu-loader.js';

export const SATSUKI_PREFIX_TEXT = COMPACT_PLAN_PREFIX_TEXT;
export const EXPECTED_FORCED_PREFIX_IDS = Object.freeze([82, 1862, 21504, 12, 39760, 72981, 14, 16]);

/**
 * Resolves and verifies the exact token IDs for `SATSUKI_PREFIX_TEXT` (without trailing space).
 * Throws if tokenization round-trip does not match the canonical prefix text.
 */
export function resolveForcedPrefixIds(tokenizer) {
  return resolveCompactPlanForcedPrefixIds(tokenizer, SATSUKI_PREFIX_TEXT);
}

/**
 * Concatenates forced prefix token IDs onto `input_ids` and extends `attention_mask` with `1n`.
 * Does not mutate the original `inputs` tensors.
 */
export function appendPrefixToInputs(inputs, prefixIds, TensorCtor) {
  return appendCompactPlanPrefixToInputs(inputs, prefixIds, TensorCtor);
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
export class IncrementalDslTracker extends IncrementalCompactPlanTracker {}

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
  return finalizeCompactPlanText(rawDecoded, SATSUKI_PREFIX_TEXT);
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
 * Loads the accelerated hybrid WebGPU ONNX graph when available, cleanly falling
 * back to the standard ONNX release file for older snapshots or explicit opt-out.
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
  return loadHybridWebGpuModel({
    AutoModelCtor: AutoModelForCausalLM,
    modelSource: modelId,
    dtype,
    device,
    preferHybrid,
    progressCallback: progress_callback,
    logger: console,
  });
}
