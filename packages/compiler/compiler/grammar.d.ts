/** Source-neutral Plan IR shape checks. Component vocabulary is supplied. */
export function normalizeIRType(type: any, recipes: any): any;
export function validateIR(ir: any, options?: {}): {
    valid: boolean;
    errors: string[];
};
