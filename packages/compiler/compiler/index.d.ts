export function resolveSelector(selector: any, spec: any, path?: string): any[];
export function resolveTargetId(target: any, spec: any): any;
export class CompilerError extends Error {
    constructor(code: any, message: any, path: any, candidates: any);
    code: any;
    path: any;
    candidates: any;
}
export class SatsukiCompiler {
    constructor(o?: {});
    maxRepeat: any;
    defaultColumns: any;
    recipes: any;
    format: any;
    parseIR(x: any): any;
    compileTransaction(input: any, context?: {}): {
        spec: {
            version: string;
            root: {
                id: any;
                type: any;
            };
        };
        operations: any[];
        localDefaults: any;
        localRemovals: any[];
        execution?: undefined;
    } | {
        spec: any;
        operations: ({
            op: string;
            parentId: any;
            node: any;
        } | {
            op: string;
            id: any;
            props: any;
            properties?: undefined;
        } | {
            op: string;
            id: any;
            properties: any;
            props?: undefined;
        } | {
            op: string;
            id: any;
            props?: undefined;
            properties?: undefined;
        } | {
            afterId?: any;
            beforeId?: any;
            op: string;
            id: any;
            parentId: any;
            props?: undefined;
            properties?: undefined;
        })[];
        execution: {
            kind: string;
            spec: any;
            operations?: undefined;
        } | {
            kind: string;
            operations: any;
            spec?: undefined;
        };
        localDefaults: any;
        localRemovals: any[];
    };
    compile(input: any, c?: {}): any;
    compileEdit(input: any, c?: {}): {
        version: string;
        ops: any[] | ({
            op: string;
            parentId: any;
            node: any;
        } | {
            op: string;
            id: any;
            props: any;
            properties?: undefined;
        } | {
            op: string;
            id: any;
            properties: any;
            props?: undefined;
        } | {
            op: string;
            id: any;
            props?: undefined;
            properties?: undefined;
        } | {
            afterId?: any;
            beforeId?: any;
            op: string;
            id: any;
            parentId: any;
            props?: undefined;
            properties?: undefined;
        })[];
    };
}
