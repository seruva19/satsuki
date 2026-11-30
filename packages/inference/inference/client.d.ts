/**
 * @param {{modelRegistry: Array<{key: string, repo?: string, dtype?: string, device?: string, aliasFor?: string, local?: boolean, localBaseUrl?: string, networkPolicy?: string, webgpuRequiredFeatures?: string[], [key: string]: unknown}>, defaultModelKey?: string, onProgress?: (progress: any) => void, onToken?: (token: string) => void, loadTimeoutMs?: number, generationTimeoutMs?: number, maxInputBytes?: number, workerFactory?: () => Worker, lifecycleTarget?: EventTarget | null}} options
 */
export function createInferenceClient({ modelRegistry, defaultModelKey, onProgress, onToken, loadTimeoutMs, generationTimeoutMs, maxInputBytes, workerFactory, lifecycleTarget }?: {
    modelRegistry: Array<{
        key: string;
        repo?: string;
        dtype?: string;
        device?: string;
        aliasFor?: string;
        local?: boolean;
        localBaseUrl?: string;
        networkPolicy?: string;
        webgpuRequiredFeatures?: string[];
        [key: string]: unknown;
    }>;
    defaultModelKey?: string;
    onProgress?: (progress: any) => void;
    onToken?: (token: string) => void;
    loadTimeoutMs?: number;
    generationTimeoutMs?: number;
    maxInputBytes?: number;
    workerFactory?: () => Worker;
    lifecycleTarget?: EventTarget | null;
}): {
    load: (modelKey?: string) => Promise<{
        model: any;
        loadMs: any;
    }>;
    generate: (messages: any[], { maxNewTokens, uiConstraints, outputProtocol, diagnostics }?: {
        maxNewTokens?: number;
        uiConstraints?: any;
        outputProtocol?: string;
    }) => Promise<{
        text: any;
        metrics: any;
    }>;
    cancel: () => void;
    dispose: () => Promise<void>;
    interruptGeneration: () => boolean;
    getLoadedIdentity: () => any;
    getLoadedProtocol: () => any;
};
