export function parseModelIr(input: any, options?: {}): {
    version: string;
    kind: any;
};
export function serializeModelIr(input: any, options?: {}): string;
export function lowerModelIr(input: any, options?: {}): any;
export const MODEL_IR_VERSION: "satsuki-model/0";
export class ModelIrError extends SyntaxError {
    constructor(code: any, message: any, path: string, line: any);
    code: any;
    path: string;
    line: any;
}
