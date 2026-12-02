/**
 * Resolves and verifies the exact token IDs for a compact-plan prefix.
 */
export function resolveForcedPrefixIds(tokenizer: any, prefixText?: "satsuki-compact-plan/1"): number[];
/**
 * Concatenates forced prefix token IDs onto `input_ids` and extends `attention_mask` with `1n`.
 * Does not mutate the original `inputs` tensors.
 */
export function appendPrefixToInputs(inputs: any, prefixIds: any, TensorCtor: any): any;
export function finalizeCompactPlanText(rawDecoded: any, prefixText?: "satsuki-compact-plan/1"): string;
/**
 * Extracts per-request compact-plan DSL slot candidates (`bind`, `action`, `options`,
 * quotes, ranges, scene IDs) aligned to tokenizer boundaries for speculative drafting.
 */
export function prepareCompactPlanSpecContext({ tokenizer, messages, promptIds, eosIds, }?: {
    messages?: any;
    promptIds?: any;
    eosIds?: number[];
}): {
    anchors: any;
    requestLower: any;
    layoutAfterCreate: number[];
    bindCands: {
        name: any;
        words: string[];
        valType: any;
        seq: number[];
        fullSeq: number[];
    }[];
    actionCands: any;
    optionsCands: {
        words: string[];
        seq: number[];
        fullSeq: number[];
    }[];
    quotedCands: {
        name: any;
        words: string[];
        inScene: boolean;
        seq: number[];
        seqNl: number[];
        seqJson: number[];
    }[];
    sceneIdCands: {
        name: any;
        type: any;
        words: string[];
        reqScore: number;
        seq: number[];
    }[];
    rangeAfterMin: {
        min: any;
        max: any;
        step: any;
        seq: number[];
        fullSeq: number[];
    }[];
    controlAttrSeqs: Map<any, any>;
    encodeText: (s: any) => number[];
    decodeLine(generated: any): any;
};
/**
 * Matches compact-plan DSL slots against the current generated token prefix
 * for zero-GPU lossless speculative drafting.
 */
export function matchCompactPlanRequestSlot(generated: any, cap: any, requestContext: any, eosSet: any): any[];
export const COMPACT_PLAN_PREFIX_TEXT: "satsuki-compact-plan/1";
/**
 * Incrementally decodes newly emitted compact-plan tokens and detects terminal
 * plan states without decoding the complete output on every token.
 */
export class IncrementalCompactPlanTracker {
    constructor({ tokenizer, eosIds, initialText, prefixText, onLine }?: {
        eosIds?: any[];
        initialText?: string;
        prefixText?: "satsuki-compact-plan/1";
        onLine?: any;
    });
    tokenizer: any;
    prefixText: "satsuki-compact-plan/1";
    ignoreIds: Set<number>;
    committedLines: any[];
    carryText: string;
    pendingTokens: any[];
    stoppedReason: string;
    tokenCount: number;
    onLine: any;
    pushToken(rawTokenId: any): boolean;
    getTextSoFar(): string;
}
