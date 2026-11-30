/**
 * Build a descriptor-driven checker. Incomplete output is constrained as exact
 * JSON; descriptor semantics are applied once a complete object is available.
 */
export function createSatsukiPrefixChecker(constraints?: {}): (text: any) => {
    valid: boolean;
    complete: boolean;
};
/**
 * Build the experimental satsuki-model/0 prefix checker from a structured-clone
 * safe request snapshot. The checker owns only model-boundary syntax; completed
 * documents are validated by the same descriptor/topology rules as JSON output.
 */
export function createModelIrPrefixChecker(constraints?: {}): (text: any) => {
    valid: boolean;
    complete: boolean;
};
