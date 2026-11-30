export function inspectWebGPU(gpu?: any, { requiredFeatures }?: {
    requiredFeatures?: any[];
}): Promise<{
    vendor: any;
    architecture: any;
    device: any;
    description: any;
    shaderF16: boolean;
}>;
