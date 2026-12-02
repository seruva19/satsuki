import {
  createFastWebGpuDecoder as createGenericFastWebGpuDecoder,
  extractContextPrefixIds as extractGenericContextPrefixIds,
} from '@satsuki/inference/inference/webgpu-fast-decoder.js';
import {
  buildActiveExtraVocabIds,
  createHybridSpeculativeDrafter,
  prepareRequestSpecContext,
} from './speculative-helpers.js';
import {
  IncrementalDslTracker,
  SATSUKI_PREFIX_TEXT,
  finalizeDslText,
} from './runtime-helpers.js';
import { DSL_EXTRA_VOCAB_BASE_LIMIT } from './dsl-ngram-table.js';

export {
  argmaxFp16ExcludingEos,
  isExactTokenPrefix,
} from '@satsuki/inference/inference/webgpu-fast-decoder.js';

const SHOWCASE_EOS_IDS = Object.freeze([151645, 151643]);
const SYSTEM_END_MARKER = '<|im_end|>\n';
const SCENE_SPLIT_MARKER = '\nRequest:';
const SCENE_PROBE_PATTERN = /"scene"\s*:/;
const WARMUP_FALLBACK_TOKENS = Object.freeze([151644, 8948]);

/**
 * Extracts token-verified system and scene prefix IDs using the showcase chat protocol.
 */
export function extractContextPrefixIds(tokenizer, messages, fullPromptIds) {
  return extractGenericContextPrefixIds(tokenizer, messages, fullPromptIds, {
    enableThinking: false,
    systemEndMarker: SYSTEM_END_MARKER,
    sceneSplitMarker: SCENE_SPLIT_MARKER,
    sceneProbePattern: SCENE_PROBE_PATTERN,
  });
}

/**
 * Showcase-configured wrapper over the shared generic WebGPU decoder.
 */
export function createFastWebGpuDecoder(options = {}) {
  const eosIds = options.eosIds ?? SHOWCASE_EOS_IDS;
  const maxDraftTokens = options.maxDraftTokens ?? 7;
  const decoder = createGenericFastWebGpuDecoder({
    ...options,
    eosIds,
    enableThinking: false,
    systemEndMarker: SYSTEM_END_MARKER,
    sceneSplitMarker: SCENE_SPLIT_MARKER,
    sceneProbePattern: SCENE_PROBE_PATTERN,
    forcedPrefixText: SATSUKI_PREFIX_TEXT,
    createLineTracker: (args) => new IncrementalDslTracker(args),
    finalizeText: finalizeDslText,
    maxDraftTokens,
    specDrafter: options.specDrafter ?? createHybridSpeculativeDrafter({
      eosIds,
      maxDraftTokens,
      minConfidence: options.specMinConfidence ?? 0.55,
    }),
    prepareSpecContext: options.prepareSpecContext ?? prepareRequestSpecContext,
    buildExtraVocabIds: options.buildExtraVocabIds ?? ((args) => buildActiveExtraVocabIds({
      tokenizer: args.tokenizer,
      messages: args.messages,
      rawPromptIds: args.rawPromptIds,
      baseVocabSize: args.baseVocabSize > 0 ? args.baseVocabSize : DSL_EXTRA_VOCAB_BASE_LIMIT,
      eosIds: args.eosIds,
    })),
    warmupFallbackTokens: options.warmupFallbackTokens ?? WARMUP_FALLBACK_TOKENS,
  });

  const innerGenerate = decoder.generate;
  async function generate({ onToken = null, abortSignal = null, ...rest } = {}) {
    return innerGenerate({
      ...rest,
      abortSignal,
      onToken: typeof onToken === 'function'
        ? (_delta, newTokenIds) => {
            for (const tokenId of newTokenIds) {
              if (abortSignal?.aborted) break;
              onToken(tokenId);
            }
          }
        : null,
    });
  }

  return {
    ...decoder,
    generate,
  };
}
