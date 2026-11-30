import type { DecoderDiagnostic, DecoderDiagnosticOptions } from './decoder-diagnostic.js';
import { isJsonObjectPrefix } from './json-prefix.js';
export { DECODER_DEAD_END_CODE, DECODER_DIAGNOSTIC_VERSION, DECODER_INVALID_PREFIX_CODE, DecoderDeadEndError, DecoderInvalidPrefixError, finalizeDecoderDiagnostic, validateRedactedDecoderDiagnostic } from './decoder-diagnostic.js';
export function createJsonLogitsProcessor(tokenizer: any, { promptTokens, eosTokenIds, checkPrefix, isCancelled, fallbackTokens, maxCandidateChecks, allowWhitespaceProgress, allowCompleteContinuation, diagnostics, }?: {
    promptTokens: number;
    eosTokenIds: Array<number | bigint>;
    checkPrefix?: typeof isJsonObjectPrefix;
    isCancelled?: () => boolean;
    fallbackTokens?: any[];
    maxCandidateChecks?: number;
    allowWhitespaceProgress?: boolean;
    allowCompleteContinuation?: boolean;
    diagnostics?: DecoderDiagnosticOptions;
}): ((inputIds: any, logits: any) => any) & {
    stats: {
        processingMs: number;
        candidateChecks: number;
        rejectedTokens: number;
        fallbackChecks: number;
        fallbackRejectedTokens: number;
        fallbackRecoveries: number;
        deadEnds: number;
        invalidPrefixes: number;
    };
    lastDiagnostic: DecoderDiagnostic | null;
};
