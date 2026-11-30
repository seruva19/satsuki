export class ComponentCatalog {
    constructor({ catalogId, limits }?: {
        catalogId?: string;
        limits?: Readonly<{
            maxDepth: 12;
            maxNodes: 150;
            maxOperations: 32;
            maxRepeat: 12;
            maxStringLength: 4096;
            maxResponseBytes: 262144;
        }>;
    });
    catalogId: string;
    limits: {
        maxDepth: 12;
        maxNodes: 150;
        maxOperations: 32;
        maxRepeat: 12;
        maxStringLength: 4096;
        maxResponseBytes: 262144;
    };
    adapters: Map<any, any>;
    revision: number;
    register(type: any, adapter: any, descriptor?: any): this;
    get(type: any): any;
    has(type: any): boolean;
    getTypes(): any[];
    getDescriptor(type: any): any;
    getDescriptors(): {};
    getAllowedProperties(type: any): any;
    isContainer(type: any): any;
    snapshot({ formats, limits, bindings, actions }?: {
        formats?: string[];
        limits?: {
            maxDepth: 12;
            maxNodes: 150;
            maxOperations: 32;
            maxRepeat: 12;
            maxStringLength: 4096;
            maxResponseBytes: 262144;
        };
        bindings?: any[];
        actions?: {};
    }): any;
    clone(): ComponentCatalog;
}
export const DEFAULT_LIMITS: Readonly<{
    maxDepth: 12;
    maxNodes: 150;
    maxOperations: 32;
    maxRepeat: 12;
    maxStringLength: 4096;
    maxResponseBytes: 262144;
}>;
