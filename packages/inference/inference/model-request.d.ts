export function createModelResolver(modelRegistry: any, defaultModelKey: any): (modelKey?: any) => Readonly<{
    requestedKey: any;
    resolvedKey: any;
    config: any;
}>;
export function validateResolvedModelRequest(request: any): Readonly<{
    requestedKey: any;
    resolvedKey: any;
    config: any;
}>;
export function resolveLocalRuntimeUrls(config: any, pageUrl: any): Readonly<{
    mjs: string;
    wasm: string;
}>;
export function resolveLocalModelUrls(config: any, pageUrl: any): Readonly<{
    localModelPath: string;
    manifestUrl: string;
}>;
export function getWebGpuRequiredFeatures(config: any): readonly any[];
