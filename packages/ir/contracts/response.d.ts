/** Parse and validate a canonical model response without compiling or mutating runtime state. */
export function parseResponseEnvelope(input: any, { capabilities, currentSpec }?: {
    currentSpec?: any;
}): any;
export function validateResponseEnvelope(input: any, context: any): {
    valid: boolean;
    value: any;
    errors: any[];
    error?: undefined;
} | {
    valid: boolean;
    value: any;
    errors: any[];
    error: any;
};
export const RESPONSE_VERSION: "satsuki-response/1";
export class ResponseProtocolError extends TypeError {
    constructor(code: any, message: any, path?: string);
    code: any;
    path: string;
}
/** Parse and validate a canonical model response without compiling or mutating runtime state. */
export function parseCanonicalResponse(input: any, { capabilities, currentSpec }?: {
    currentSpec?: any;
}): any;
