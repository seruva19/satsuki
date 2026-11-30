export function canonicalJson(value: any): any;
export function assertJsonData(value: any, path?: string, ancestors?: Set<any>, depth?: number): void;
export function matchesJsonType(value: any, type: any): boolean;
export function validatePropertyValue(value: any, schema: any, path?: string): any;
export function validateBindingValue(value: any, type: any, path?: string): any[];
export function validBindingPath(path: any): boolean;
export function isSafeResourceUrl(value: any): boolean;
export function validateResourceUrl(value: any, policy?: {}): boolean;
/** AST V1 direction selects scope before type/permission validation. */
export function resolveCapabilityBinding(snapshot: any, path: any, direction?: string): any;
export function validateCapabilitySnapshot(snapshot: any): {
    valid: boolean;
    errors: any[];
};
export function freezeCapabilitySnapshot(snapshot: any): any;
