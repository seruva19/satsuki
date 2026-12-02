export function validateOutputProtocol(value: any, name?: string): Readonly<{
    format: any;
    decoderVersion: any;
}>;
export function validateCheckpointTokenBudget(profile: any, promptTokens: any, maxNewTokens: any): Readonly<{
    promptTokens: any;
    maxNewTokens: any;
    totalTokens: any;
    limit: any;
}>;
export function summarizeManifest(manifest: any, { manifestUrl, manifestSha256, expectedTarget }?: {
    manifestSha256?: any;
    expectedTarget?: any;
}): Readonly<{
    format: any;
    manifestUrl: any;
    manifestSha256: any;
    baseModel: any;
    baseRevision: any;
    sourceProvenanceSha256: any;
    target: Readonly<{
        device: any;
        dtype: any;
    }>;
    hashes: Readonly<{
        tokenizer: any;
        tokenizerConfig: any;
        chatTemplate: any;
        config: any;
        generationConfig: any;
        onnx: any;
        weights: any;
        hybridOnnx: any;
    }>;
    artifacts: Readonly<{
        onnx: any;
        weights: string;
    }>;
    prompt: Readonly<{
        protocolVersion: "satsuki-chat-template-v1";
        applyChatTemplate: boolean;
        addGenerationPrompt: boolean;
        enableThinking: boolean;
    }>;
    compatibilityProfile: any;
    outputProtocol: Readonly<{
        format: any;
        decoderVersion: any;
    }>;
    decoderVersion: any;
}>;
export function validateLoadedIdentity(request: any, loaded: any): any;
export function validateGenerationIdentity(loaded: any, reported: any): any;
export function validateGenerationMetrics(loaded: any, metrics: any): any;
export function createGenerationReceipt(loadedIdentity: any): Readonly<{
    requestedModelKey: any;
    resolvedModelKey: any;
    repo: any;
    revision: any;
    manifest: any;
    outputProtocol: any;
}>;
export const PROMPT_PROTOCOL_VERSION: "satsuki-chat-template-v1";
export const DECODER_VERSION: "satsuki-json-prefix-v1";
export const JSON_OUTPUT_FORMAT: "satsuki-response/1";
export const MODEL_IR_OUTPUT_FORMAT: "satsuki-model/0";
export const MODEL_IR_DECODER_VERSION: "satsuki-model-prefix-v1";
export const COMPACT_PLAN_OUTPUT_FORMAT: "satsuki-compact-plan/1";
export const COMPACT_PLAN_DECODER_VERSION: "satsuki-compact-plan-greedy-v1";
export const DEFAULT_OUTPUT_PROTOCOL: Readonly<{
    format: "satsuki-response/1";
    decoderVersion: "satsuki-json-prefix-v1";
}>;
export const COMPACT_PLAN_OUTPUT_PROTOCOL: Readonly<{
    format: "satsuki-compact-plan/1";
    decoderVersion: "satsuki-compact-plan-greedy-v1";
}>;
