import {
  DSL_EXTRA_VOCAB_BASE_LIMIT,
  DSL_EXTRA_VOCAB_IDS,
  DSL_NGRAM_ENTRIES,
} from './dsl-ngram-table.js';
import {
  buildActiveExtraVocabIds as buildGenericActiveExtraVocabIds,
  createHybridSpeculativeDrafter as createGenericHybridSpeculativeDrafter,
} from '@satsuki/inference/inference/speculative-helpers.js';
import {
  matchCompactPlanRequestSlot,
  prepareCompactPlanSpecContext,
} from '@satsuki/inference/inference/compact-plan-helpers.js';

export {
  buildKvCropOnnxBytes,
  cropCpuKvMap,
} from '@satsuki/inference/inference/speculative-helpers.js';

export const prepareRequestSpecContext = prepareCompactPlanSpecContext;

/**
 * Creates a hybrid zero-GPU drafter combining compact-plan DSL slots, recent
 * self/prompt n-grams, and the static DSL table through the shared SDK primitives.
 */
export function createHybridSpeculativeDrafter({
  entries = DSL_NGRAM_ENTRIES,
  eosIds = [151645, 151643],
  maxDraftTokens = 7,
  minConfidence = 0.55,
  maxMatchN = 5,
} = {}) {
  return createGenericHybridSpeculativeDrafter({
    entries,
    eosIds,
    maxDraftTokens,
    minConfidence,
    maxMatchN,
    matchRequestSlot: matchCompactPlanRequestSlot,
  });
}

/**
 * Builds the compact per-request sorted list of token IDs >= baseVocabSize for hybrid lm_head.
 */
export function buildActiveExtraVocabIds({
  tokenizer,
  messages,
  rawPromptIds = [],
  baseVocabSize = DSL_EXTRA_VOCAB_BASE_LIMIT,
  baseExtraIds = DSL_EXTRA_VOCAB_IDS,
  eosIds = [151645, 151643],
} = {}) {
  const text = typeof messages?.[1]?.content === 'string'
    ? messages[1].content
    : Array.isArray(messages)
      ? messages.map((m) => (typeof m?.content === 'string' ? m.content : '')).join('\n')
      : '';
  return buildGenericActiveExtraVocabIds({
    tokenizer,
    text,
    promptIds: rawPromptIds,
    baseVocabSize,
    baseExtraIds,
    eosIds,
    wordProbeVariants: (word) => [
      word,
      `a ${word}`,
      `=${word}`,
      `-${word}`,
      `"${word}`,
      `${word}"`,
      `a ${word}" `,
      `${word}"\n`,
      `.${word}`,
    ],
  });
}
