export namespace columnAdapter {
    let name: string;
    let tag: string;
    let isContainer: boolean;
    let properties: string[];
    function mount(node: any, context: any, visitChild: any): any;
    function update(element: any, node: any): void;
}
export namespace rowAdapter {
    let name_1: string;
    export { name_1 as name };
    let tag_1: string;
    export { tag_1 as tag };
    let isContainer_1: boolean;
    export { isContainer_1 as isContainer };
    let properties_1: string[];
    export { properties_1 as properties };
    export function mount(node: any, context: any, visitChild: any): any;
    export function update(element: any, node: any): void;
}
export namespace gridAdapter {
    let name_2: string;
    export { name_2 as name };
    let tag_2: string;
    export { tag_2 as tag };
    let isContainer_2: boolean;
    export { isContainer_2 as isContainer };
    let properties_2: string[];
    export { properties_2 as properties };
    export function mount(node: any, context: any, visitChild: any): any;
    export function update(element: any, node: any): void;
}
export namespace cardAdapter {
    let name_3: string;
    export { name_3 as name };
    let tag_3: string;
    export { tag_3 as tag };
    let isContainer_3: boolean;
    export { isContainer_3 as isContainer };
    let properties_3: string[];
    export { properties_3 as properties };
    export function mount(node: any, context: any, visitChild: any): any;
    export function update(element: any, node: any): void;
}
export namespace accordionAdapter {
    let name_4: string;
    export { name_4 as name };
    let tag_4: string;
    export { tag_4 as tag };
    let isContainer_4: boolean;
    export { isContainer_4 as isContainer };
    let properties_4: string[];
    export { properties_4 as properties };
    export function mount(node: any, context: any, visitChild: any): any;
    export function update(element: any, node: any): void;
    export function getChildrenContainer(element: any): any;
}
