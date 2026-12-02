/**
 * Builds an in-memory ONNX graph that slices every past KV layer along axis=2 to `ends`.
 */
export function buildKvCropOnnxBytes({ numLayers, kvHeads, headDim }?: {
    numLayers?: number;
    kvHeads?: number;
    headDim?: number;
}): Uint8Array<ArrayBuffer>;
/**
 * CPU/mock fallback that crops `[1, kvHeads, pastSeq, headDim]` KV tensors along axis 2.
 */
export function cropCpuKvMap(kvMap: any, keepLen: any, OrtTensorCtor: any): any;
/**
 * Creates a zero-GPU drafter combining an optional host slot matcher, recent
 * self/prompt n-grams, and an optional static n-gram table.
 */
export function createHybridSpeculativeDrafter({ entries, eosIds, maxDraftTokens, minConfidence, maxMatchN, matchRequestSlot, }?: {
    entries?: any[];
    eosIds?: any[];
    maxDraftTokens?: number;
    minConfidence?: number;
    maxMatchN?: number;
    matchRequestSlot?: any;
}): {
    draft: (promptIds: any, generatedSoFarIds: any, limit?: number, requestContext?: any) => any[];
};
/**
 * Builds a sorted per-request list of token IDs at or above `baseVocabSize`
 * for hybrid output-vocabulary graphs. Probe expansion is host-controlled;
 * the neutral default only probes the observed word forms themselves.
 */
export function buildActiveExtraVocabIds({ tokenizer, text, promptIds, baseVocabSize, baseExtraIds, eosIds, wordProbeVariants, }?: {
    text?: string;
    promptIds?: any[];
    baseVocabSize?: number;
    baseExtraIds?: any[];
    eosIds?: any[];
    wordProbeVariants?: any;
}): any[];
