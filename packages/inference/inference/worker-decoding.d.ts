export function createProductionDecoding(tokenizer: any, { identity, requestedProtocol, uiConstraints, promptTokens, eosTokenIds, isCancelled, diagnostics, }?: {}): Readonly<{
    processor: ((inputIds: any, logits: any) => any) & {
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
        lastDiagnostic: import("./decoder-diagnostic.js").DecoderDiagnostic | null;
    };
    outputProtocol: Readonly<{
        format: any;
        decoderVersion: any;
    }>;
    decoding: string;
    constrained: boolean;
    configuration: Readonly<{
        format: "satsuki-production-decoding/1";
        fallbackTokens: readonly any[];
        allowWhitespaceProgress: boolean;
        allowCompleteContinuation: boolean;
        maxCandidateChecks: 512;
    }>;
}>;
export function createWorkerDecoding(tokenizer: any, { identity, requestedProtocol, uiConstraints, promptTokens, eosTokenIds, isCancelled, diagnostics, }?: {}): Readonly<{
    processor: ((inputIds: any, logits: any) => any) & {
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
        lastDiagnostic: import("./decoder-diagnostic.js").DecoderDiagnostic | null;
    };
    outputProtocol: Readonly<{
        format: any;
        decoderVersion: any;
    }>;
    decoding: string;
    constrained: boolean;
    configuration: Readonly<{
        format: "satsuki-production-decoding/1";
        fallbackTokens: readonly any[];
        allowWhitespaceProgress: boolean;
        allowCompleteContinuation: boolean;
        maxCandidateChecks: 512;
    }>;
}>;
