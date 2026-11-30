export function registerMinimalKit(catalog: any): any;
export function createMinimalCatalog(): ComponentCatalog;
/**
 * Satsuki Minimal — Minimalist, Editorial UI Framework Adapters
 * Inspired by Linear, Vercel Geist, Apple Craftsman, and Tremor.
 */
export const minimalColumnAdapter: {
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalRowAdapter: {
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalGridAdapter: {
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalCardAdapter: {
    properties: string[];
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any, context: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
};
export const minimalAccordionAdapter: {
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any): void;
    getChildrenContainer(element: any): any;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalHeadingAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalTextAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalMetricAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalBadgeAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalListAdapter: {
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any, context: any, visitChild: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalTableAdapter: {
    mount(node: any, context: any, visitChild: any): any;
    update(element: any, node: any, context: any, visitChild: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalCalloutAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalProgressAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    unmount(element: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalAvatarAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalDividerAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalCodeAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalTimelineAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalChartAdapter: {
    mount(node: any, context: any): any;
    update(element: any, node: any, context: any): void;
    name: string;
    tag: string;
    isContainer: boolean;
    properties: string[];
};
export const minimalButtonAdapter: {
    isContainer?: boolean;
    mount(node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): Element;
    update?(element: Element, node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): void;
    unmount?(element: Element): void;
    getChildrenContainer?(element: Element): Element;
};
export const minimalInputAdapter: {
    isContainer?: boolean;
    mount(node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): Element;
    update?(element: Element, node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): void;
    unmount?(element: Element): void;
    getChildrenContainer?(element: Element): Element;
};
export const minimalToggleAdapter: {
    isContainer?: boolean;
    mount(node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): Element;
    update?(element: Element, node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): void;
    unmount?(element: Element): void;
    getChildrenContainer?(element: Element): Element;
};
export const minimalSliderAdapter: {
    isContainer?: boolean;
    mount(node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): Element;
    update?(element: Element, node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): void;
    unmount?(element: Element): void;
    getChildrenContainer?(element: Element): Element;
};
export const minimalSelectAdapter: {
    isContainer?: boolean;
    mount(node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): Element;
    update?(element: Element, node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): void;
    unmount?(element: Element): void;
    getChildrenContainer?(element: Element): Element;
};
export const minimalTabsAdapter: {
    isContainer?: boolean;
    mount(node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): Element;
    update?(element: Element, node: import("@satsuki/renderer").RendererNodeRef, context: import("@satsuki/renderer").RendererAdapterContext, visitChild: (child: import("@satsuki/renderer").RendererNodeRef, context?: import("@satsuki/renderer").RendererAdapterContext) => Element): void;
    unmount?(element: Element): void;
    getChildrenContainer?(element: Element): Element;
};
export namespace minimalUiKit {
    export { minimalColumnAdapter as column };
    export { minimalRowAdapter as row };
    export { minimalGridAdapter as grid };
    export { minimalCardAdapter as card };
    export { minimalAccordionAdapter as accordion };
    export { minimalHeadingAdapter as heading };
    export { minimalTextAdapter as text };
    export { minimalMetricAdapter as metric };
    export { minimalBadgeAdapter as badge };
    export { minimalListAdapter as list };
    export { minimalTableAdapter as table };
    export { minimalCalloutAdapter as callout };
    export { minimalProgressAdapter as progress };
    export { minimalAvatarAdapter as avatar };
    export { minimalDividerAdapter as divider };
    export { minimalCodeAdapter as code };
    export { minimalTimelineAdapter as timeline };
    export { minimalChartAdapter as chart };
    export { minimalButtonAdapter as button };
    export { minimalInputAdapter as input };
    export { minimalToggleAdapter as toggle };
    export { minimalSliderAdapter as slider };
    export { minimalSelectAdapter as select };
    export { minimalTabsAdapter as tabs };
}
export const minimalCatalog: ComponentCatalog;
import { ComponentCatalog } from '@satsuki/renderer/core/catalog.js';
