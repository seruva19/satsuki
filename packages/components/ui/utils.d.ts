export function display(value: any): string;
export function parseTrend(trend: any): {
    value: string;
    direction: any;
};
export function updateVariantClasses(element: any, newVariant: any, prefix?: string): void;
export function createElement(document: any, tag: any, className: any, textContent?: any): any;
export function createSparklineSvg(doc: any, points: any, { width, height, direction }?: {
    width?: number;
    height?: number;
    direction?: string;
}): any;
