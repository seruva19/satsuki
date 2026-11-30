export function createTopologyReplay(sceneIndex?: any[]): Readonly<{
    has(nodeId: any): boolean;
    get(nodeId: any): any;
    subtree(nodeId: any): any[];
    snapshot(): any[];
    apply(transition: any): /*elided*/ any;
    applyAll(transitions: any): /*elided*/ any;
}>;
export function indexSceneTopology(spec: any): any[];
/** The collision-free allocator used by compiler lowering and decoder replay. */
export class TopologyIdAllocator {
    constructor(existingIds?: any[]);
    seen: Set<any>;
    allocate(base?: string, suffix?: string): string;
    has(nodeId: any): boolean;
    record(nodeId: any): void;
}
