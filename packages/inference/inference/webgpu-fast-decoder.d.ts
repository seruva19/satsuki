/**
 * Zero-allocation greedy argmax directly over logits buffer, skipping EOS IDs.
 * Supports Uint16Array IEEE-754 float16 bit representation (exact -0/+0 parity)
 * as well as Float16Array / Float32Array.
 */
export function argmaxFp16ExcludingEos(data: any, eosSet: any, startOffset?: number, length?: number): number;
/**
 * Returns true iff `prefixIds` is a strict non-empty token-for-token prefix of `fullIds`.
 */
export function isExactTokenPrefix(fullIds: any, prefixIds: any): boolean;
/**
 * Extracts token-verified system and context prefix IDs from formatted chat messages.
 * Chat/scene markers are host-supplied; absent markers disable the corresponding cache probe.
 */
export function extractContextPrefixIds(tokenizer: any, messages: any, fullPromptIds: any, { enableThinking, systemEndMarker, sceneSplitMarker, sceneProbePattern, }?: {
    enableThinking?: boolean;
    systemEndMarker?: any;
    sceneSplitMarker?: any;
    sceneProbePattern?: any;
}): {
    systemPrefixIds: number[];
    contextPrefixIds: number[];
};
export function discoverKvLayout(session: any, modelConfig: any): {
    numLayers: any;
    kvHeads: any;
    headDim: any;
};
/**
 * Direct ORT WebGPU decode loop with zero-copy FP16 argmax / GPU ArgMax support,
 * immutable-prefix KV-cache slots, and optional speculative verification.
 * Protocol-specific extraction, tracking, prefix, vocabulary, and drafting
 * behavior is injected through the options below.
 */
export function createFastWebGpuDecoder({ model, tokenizer, TensorCtor, eosIds, enableThinking, systemEndMarker, sceneSplitMarker, sceneProbePattern, forcedPrefixIds, forcedPrefixText, resolveForcedPrefixIds, createLineTracker, finalizeText, systemPrompt, maxCachedSceneTokens, speculative, maxDraftTokens, specMinConfidence, specDrafter, speculativeEntries, matchRequestSlot, prepareSpecContext, cropKvFn, baseVocabSize: initialBaseVocabSize, buildExtraVocabIds, warmupFallbackTokens, }?: {
    eosIds?: any[];
    enableThinking?: boolean;
    systemEndMarker?: any;
    sceneSplitMarker?: any;
    sceneProbePattern?: any;
    forcedPrefixIds?: any;
    forcedPrefixText?: any;
    resolveForcedPrefixIds?: any;
    createLineTracker?: any;
    finalizeText?: any;
    systemPrompt?: any;
    maxCachedSceneTokens?: number;
    speculative?: boolean;
    maxDraftTokens?: number;
    specMinConfidence?: number;
    specDrafter?: any;
    speculativeEntries?: any[];
    matchRequestSlot?: any;
    prepareSpecContext?: any;
    cropKvFn?: any;
    baseVocabSize?: number;
    buildExtraVocabIds?: any;
    warmupFallbackTokens?: any;
}): {
    warmup: ({ systemPrompt: overrideSystemPrompt, abortSignal }?: {
        systemPrompt?: any;
        abortSignal?: any;
    }) => Promise<number | {
        aborted: boolean;
    }>;
    generate: ({ messages, maxNewTokens, forcedPrefix, useKvCache, speculative, onLine, onToken, abortSignal, }?: {
        maxNewTokens?: number;
        forcedPrefix?: boolean;
        useKvCache?: boolean;
        speculative?: boolean;
        onLine?: any;
        onToken?: any;
        abortSignal?: any;
    }) => Promise<{
        aborted: boolean;
        stoppedReason?: undefined;
        text?: undefined;
        tokens?: undefined;
        decodeSteps?: undefined;
        promptTokens?: undefined;
        tokenizeMs?: undefined;
        ttftMs?: undefined;
        decodeMs?: undefined;
        totalGenMs?: undefined;
        decodeTps?: undefined;
        overallTps?: undefined;
        interTokenP50Ms?: undefined;
        interTokenP95Ms?: undefined;
        firstLineMs?: undefined;
        kvCacheHitLen?: undefined;
        kvCacheSlot?: undefined;
        forwardTotalMs?: undefined;
        argmaxTotalMs?: undefined;
        trackerTotalMs?: undefined;
        hasGpuArgMax?: undefined;
        specEnabled?: undefined;
        specForwardSteps?: undefined;
        specDraftedTokens?: undefined;
        specAcceptedTokens?: undefined;
        specCropCount?: undefined;
        specCropTotalMs?: undefined;
        specTokensPerStep?: undefined;
        activeVocabSize?: undefined;
        generatedTokenIds?: undefined;
    } | {
        aborted: boolean;
        stoppedReason: any;
        text: any;
        tokens: number;
        decodeSteps: number;
        promptTokens: number;
        tokenizeMs: number;
        ttftMs: number;
        decodeMs: number;
        totalGenMs: number;
        decodeTps: number;
        overallTps: number;
        interTokenP50Ms: number;
        interTokenP95Ms: number;
        firstLineMs: number;
        kvCacheHitLen: number;
        kvCacheSlot: string;
        forwardTotalMs: number;
        argmaxTotalMs: number;
        trackerTotalMs: number;
        hasGpuArgMax: boolean;
        specEnabled: boolean;
        specForwardSteps: number;
        specDraftedTokens: number;
        specAcceptedTokens: number;
        specCropCount: number;
        specCropTotalMs: number;
        specTokensPerStep: number;
        activeVocabSize: any;
        generatedTokenIds: any[];
    }>;
    clearKvCache: () => void;
    dispose: () => Promise<void>;
    getCacheStats: () => {
        systemSeqLen: any;
        sceneSeqLen: any;
        hasGpuArgMax: boolean;
        hasExtraVocabIds: boolean;
        baseVocabSize: number;
        supportsSpecLogits: any;
    };
};
