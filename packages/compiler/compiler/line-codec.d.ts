/** @typedef {'exact-v1'|'intent-v2'} ReferenceQueryMode */
/**
 * Item assignments may be permuted with assignmentOrder: 'any'. JSON member
 * order and lexical spelling remain canonical; serialize always canonicalizes.
 * @param {{
 *   capabilities: any,
 *   recipes: any,
 *   qualification?: {types: string[], layouts: string[]},
 *   referenceQueries?: ReferenceQueryMode,
 *   assignmentOrder?: 'canonical'|'any',
 *   maxSourceBytes?: number
 * }} [options]
 */
export function createLineCodec({ capabilities, recipes, qualification, referenceQueries, assignmentOrder, maxSourceBytes }?: {
    capabilities: any;
    recipes: any;
    qualification?: {
        types: string[];
        layouts: string[];
    };
    referenceQueries?: ReferenceQueryMode;
    assignmentOrder?: "canonical" | "any";
    maxSourceBytes?: number;
}): Readonly<{
    version: "satsuki-compact-plan-line/1";
    parse: (source: any) => {
        version: "satsuki-compact-plan/1";
        outcome: string;
        layout: any;
    } | {
        version: "satsuki-compact-plan/1";
        outcome: string;
        actions: any;
    } | {
        version: "satsuki-compact-plan/1";
        outcome: string;
        question: any;
    } | {
        version: "satsuki-compact-plan/1";
        outcome: string;
        reason: any;
    };
    serialize: (value: any) => string;
    lower: (source: any, { currentSpec }?: {
        currentSpec?: any;
    }) => any;
    compile: (source: any, context?: {}) => {
        response: any;
        transaction: {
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
    };
    compileIntent: (source: any, context?: {}) => any;
}>;
export const LINE_CODEC_VERSION: "satsuki-compact-plan-line/1";
export const COMPACT_PLAN_VERSION: "satsuki-compact-plan/1";
export type ReferenceQueryMode = "exact-v1" | "intent-v2";
