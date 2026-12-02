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
