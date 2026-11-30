export function matchCurriculumV7ComponentAbi(capabilities: any): Readonly<{
    compatible: false;
    errors: readonly any[];
}> | Readonly<{
    compatible: boolean;
    errors: readonly string[];
}>;
export const CURRICULUM_V7_COMPONENT_ABI: Readonly<{
    version: "satsuki-component-abi/1";
    id: "satsuki-default-ui/curriculum-v7";
    nodeLimit: 150;
    depthLimit: 12;
    types: Readonly<{
        column: string[];
        row: string[];
        grid: string[];
        card: string[];
        heading: string[];
        text: string[];
        button: string[];
        input: string[];
        list: string[];
        metric: string[];
        badge: string[];
        table: string[];
        toggle: string[];
        slider: string[];
        callout: string[];
        progress: string[];
        tabs: string[];
        avatar: string[];
        divider: string[];
        code: string[];
        accordion: string[];
        select: string[];
        timeline: string[];
        chart: string[];
    }>;
}>;
export const CURRICULUM_V7_COMPONENT_ABI_CANONICAL: any;
