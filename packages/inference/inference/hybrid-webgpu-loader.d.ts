/**
 * Loads a hybrid WebGPU ONNX graph when the host can prove the corresponding
 * artifact is available, or when no asset inventory hook is supplied. Any
 * hybrid-load failure falls back to the standard Transformers.js model load.
 */
export function loadHybridWebGpuModel({ AutoModelCtor, modelSource, dtype, device, hybridModelFileName, preferHybrid, localFilesOnly, revision, progressCallback, hasAsset, loadExternalDataBytes, logger, }?: {
    hybridModelFileName?: string;
    preferHybrid?: boolean;
    localFilesOnly?: boolean;
    hasAsset?: any;
    loadExternalDataBytes?: any;
    logger?: any;
}): Promise<{
    model: any;
    modelVariant: string;
    fallbackReason: any;
}>;
