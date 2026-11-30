/** Pure generic repeat expansion. Lowering and binding allocation remain caller-owned. */
export function expandRepeatNode(node: any, { maxRepeat, recipes }?: {
    maxRepeat?: number;
}): any[];
