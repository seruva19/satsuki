export function parsePath(path: any): string[];
export function resolvePath(object: any, path: any): {
    found: boolean;
    value: any;
};
export function setPath(object: any, path: any, value: any): boolean;
export function deletePath(object: any, path: any): boolean;
export function isScalar(value: any): boolean;
export function validateSpec(spec: any, context?: {}): {
    valid: boolean;
    errors: any[];
};
export function sanitizeSpec(spec: any, context?: {}): any;
