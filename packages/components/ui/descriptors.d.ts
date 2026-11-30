export function sanitizeDefaultNode(node: any, context: any, helpers: any, inTemplate?: boolean): void;
export const commonPropertySchemas: any;
export const defaultUiDescriptors: Readonly<Record<string, {
    readonly version: number;
    readonly description: string;
    readonly generation: boolean;
    readonly lowering: 'identity' | 'builtin';
    readonly properties: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').JsonSchema>>;
    readonly children: 'none' | 'ordered';
    readonly bindings: Readonly<Record<string, unknown>>;
    readonly events: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').EventDescriptor>>;
    readonly repeat: boolean;
}>>;
