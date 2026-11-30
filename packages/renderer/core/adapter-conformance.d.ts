/**
 * Exercises the renderer contract used by third-party adapters. The harness is
 * intentionally independent of @satsuki/components and model-generated plans.
 */
export function runAdapterConformance({ document, target }?: {
    document?: Document;
}): any;
export function assertAdapterConformance(options: any): any;
export const ADAPTER_CONFORMANCE_VERSION: "satsuki-adapter-conformance/1";
