/**
 * Creates a decoupled Satsuki UI instance for mounting, rendering, and reacting to UI specs.
 * Has zero dependencies on inference, WebGPU, or LLM workers.
 */
export type SatsukiStatePatch = Record<string, unknown>;
export type SatsukiStateUpdater = (previous: Record<string, unknown>) => SatsukiStatePatch | null | undefined;
export function createSatsukiUi({ target, data, state, actions, actionDescriptors, catalog, recipes, promptKit, theme, palette, ambientCanvas, }?: {
    target?: Element;
    data?: Record<string, unknown>;
    state?: Record<string, unknown>;
    actions?: import('./capabilities.js').ActionMap;
    actionDescriptors?: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').EventDescriptor>>;
    recipes?: Readonly<{
        version: "satsuki-plan-recipes/1";
        defaultLayout: "card";
        layouts: {
            card: {
                rootType: string;
                titleType: string;
            };
            column: {
                rootType: string;
                titleType: string;
            };
            row: {
                rootType: string;
                titleType: string;
            };
            grid: {
                rootType: string;
                titleType: string;
                columnsProperty: string;
                defaultColumns: number;
            };
            dashboard: {
                rootType: string;
                titleType: string;
            };
            split: {
                rootType: string;
                titleType: string;
                output: {
                    variant: string;
                };
                arity: number;
                ratioProperty: string;
                legacyItemFields: string[];
            };
        };
        types: {
            [k: string]: {
                astType: string;
                properties: string[];
            };
        };
        legacyAdapter: {
            typeAliases: {
                buttons: string;
                btn: string;
                btns: string;
                sliders: string;
                toggles: string;
                switch: string;
                switches: string;
                inputs: string;
                metrics: string;
                cards: string;
                columns: string;
                rows: string;
                grids: string;
                headings: string;
                header: string;
                paragraph: string;
                badges: string;
                tables: string;
                lists: string;
                charts: string;
                graph: string;
                graphs: string;
                timelines: string;
                accordions: string;
                avatars: string;
                dividers: string;
                codes: string;
                snippet: string;
                snippets: string;
                progresses: string;
                progressbar: string;
                callouts: string;
                selects: string;
                dropdown: string;
            };
            fieldAliases: {
                children: string;
                count: string;
            };
            editAliases: {
                add: {
                    to: {
                        field: string;
                    };
                    item: {
                        field: string;
                        wrap: string;
                    };
                };
            };
        };
        colorTokens: {
            red: {
                variant: string;
                tone: string;
            };
            danger: {
                variant: string;
                tone: string;
            };
            critical: {
                variant: string;
                tone: string;
            };
            green: {
                tone: string;
            };
            success: {
                tone: string;
            };
            blue: {
                variant: string;
            };
            primary: {
                variant: string;
            };
        };
    }>;
    theme?: string;
    palette?: string;
    ambientCanvas?: boolean;
}): {
    render: (spec: any) => void;
    update: (spec: any) => void;
    getContext(): {
        data: {};
        state: any;
        actions: import('./capabilities.js').ActionMap;
        actionDescriptors: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').EventDescriptor>>;
        catalog: any;
        capabilities: any;
        recipes: Readonly<{
            version: "satsuki-plan-recipes/1";
            defaultLayout: "card";
            layouts: {
                card: {
                    rootType: string;
                    titleType: string;
                };
                column: {
                    rootType: string;
                    titleType: string;
                };
                row: {
                    rootType: string;
                    titleType: string;
                };
                grid: {
                    rootType: string;
                    titleType: string;
                    columnsProperty: string;
                    defaultColumns: number;
                };
                dashboard: {
                    rootType: string;
                    titleType: string;
                };
                split: {
                    rootType: string;
                    titleType: string;
                    output: {
                        variant: string;
                    };
                    arity: number;
                    ratioProperty: string;
                    legacyItemFields: string[];
                };
            };
            types: {
                [k: string]: {
                    astType: string;
                    properties: string[];
                };
            };
            legacyAdapter: {
                typeAliases: {
                    buttons: string;
                    btn: string;
                    btns: string;
                    sliders: string;
                    toggles: string;
                    switch: string;
                    switches: string;
                    inputs: string;
                    metrics: string;
                    cards: string;
                    columns: string;
                    rows: string;
                    grids: string;
                    headings: string;
                    header: string;
                    paragraph: string;
                    badges: string;
                    tables: string;
                    lists: string;
                    charts: string;
                    graph: string;
                    graphs: string;
                    timelines: string;
                    accordions: string;
                    avatars: string;
                    dividers: string;
                    codes: string;
                    snippet: string;
                    snippets: string;
                    progresses: string;
                    progressbar: string;
                    callouts: string;
                    selects: string;
                    dropdown: string;
                };
                fieldAliases: {
                    children: string;
                    count: string;
                };
                editAliases: {
                    add: {
                        to: {
                            field: string;
                        };
                        item: {
                            field: string;
                            wrap: string;
                        };
                    };
                };
            };
            colorTokens: {
                red: {
                    variant: string;
                    tone: string;
                };
                danger: {
                    variant: string;
                    tone: string;
                };
                critical: {
                    variant: string;
                    tone: string;
                };
                green: {
                    tone: string;
                };
                success: {
                    tone: string;
                };
                blue: {
                    variant: string;
                };
                primary: {
                    variant: string;
                };
            };
        }>;
        promptKit: any;
    };
    getRevisions(): {
        uiRevision: number;
        stateRevision: number;
        catalogRevision: any;
        contextFingerprint: any;
    };
    commitPrepared(result: any, base: any): void;
    getState(): any;
    setState(patchOrFn: SatsukiStatePatch | SatsukiStateUpdater): void;
    deleteState(path: any): boolean;
    subscribe(listener: any): () => boolean;
    registerComponent(type: any, adapter: any, descriptor: any): {
        render: (spec: any) => void;
        update: (spec: any) => void;
        getContext(): {
            data: {};
            state: any;
            actions: import('./capabilities.js').ActionMap;
            actionDescriptors: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').EventDescriptor>>;
            catalog: any;
            capabilities: any;
            recipes: Readonly<{
                version: "satsuki-plan-recipes/1";
                defaultLayout: "card";
                layouts: {
                    card: {
                        rootType: string;
                        titleType: string;
                    };
                    column: {
                        rootType: string;
                        titleType: string;
                    };
                    row: {
                        rootType: string;
                        titleType: string;
                    };
                    grid: {
                        rootType: string;
                        titleType: string;
                        columnsProperty: string;
                        defaultColumns: number;
                    };
                    dashboard: {
                        rootType: string;
                        titleType: string;
                    };
                    split: {
                        rootType: string;
                        titleType: string;
                        output: {
                            variant: string;
                        };
                        arity: number;
                        ratioProperty: string;
                        legacyItemFields: string[];
                    };
                };
                types: {
                    [k: string]: {
                        astType: string;
                        properties: string[];
                    };
                };
                legacyAdapter: {
                    typeAliases: {
                        buttons: string;
                        btn: string;
                        btns: string;
                        sliders: string;
                        toggles: string;
                        switch: string;
                        switches: string;
                        inputs: string;
                        metrics: string;
                        cards: string;
                        columns: string;
                        rows: string;
                        grids: string;
                        headings: string;
                        header: string;
                        paragraph: string;
                        badges: string;
                        tables: string;
                        lists: string;
                        charts: string;
                        graph: string;
                        graphs: string;
                        timelines: string;
                        accordions: string;
                        avatars: string;
                        dividers: string;
                        codes: string;
                        snippet: string;
                        snippets: string;
                        progresses: string;
                        progressbar: string;
                        callouts: string;
                        selects: string;
                        dropdown: string;
                    };
                    fieldAliases: {
                        children: string;
                        count: string;
                    };
                    editAliases: {
                        add: {
                            to: {
                                field: string;
                            };
                            item: {
                                field: string;
                                wrap: string;
                            };
                        };
                    };
                };
                colorTokens: {
                    red: {
                        variant: string;
                        tone: string;
                    };
                    danger: {
                        variant: string;
                        tone: string;
                    };
                    critical: {
                        variant: string;
                        tone: string;
                    };
                    green: {
                        tone: string;
                    };
                    success: {
                        tone: string;
                    };
                    blue: {
                        variant: string;
                    };
                    primary: {
                        variant: string;
                    };
                };
            }>;
            promptKit: any;
        };
        getRevisions(): {
            uiRevision: number;
            stateRevision: number;
            catalogRevision: any;
            contextFingerprint: any;
        };
        commitPrepared(result: any, base: any): void;
        getState(): any;
        setState(patchOrFn: SatsukiStatePatch | SatsukiStateUpdater): void;
        deleteState(path: any): boolean;
        subscribe(listener: any): () => boolean;
        registerComponent(type: any, adapter: any, descriptor: any): /*elided*/ any;
        catalog: any;
        theme: string;
        palette: string;
        renderer: {
            render(spec: any): any;
            update(spec: any): any;
            updateTransaction(spec: any, { localDefaults, localRemovals }?: {
                localDefaults?: {};
                localRemovals?: any[];
            }): {
                element: any;
                stateChanged: boolean;
            };
            getState(): any;
            setState(patchOrKey: any, val: any): void;
            deleteState(path: any): boolean;
            notifyState(key: any, value: any): void;
            catalog: any;
            destroy(): void;
        };
        getSpec(): any;
        destroy(): Promise<void>;
    };
    catalog: any;
    theme: string;
    palette: string;
    renderer: {
        render(spec: any): any;
        update(spec: any): any;
        updateTransaction(spec: any, { localDefaults, localRemovals }?: {
            localDefaults?: {};
            localRemovals?: any[];
        }): {
            element: any;
            stateChanged: boolean;
        };
        getState(): any;
        setState(patchOrKey: any, val: any): void;
        deleteState(path: any): boolean;
        notifyState(key: any, value: any): void;
        catalog: any;
        destroy(): void;
    };
    getSpec(): any;
    destroy(): Promise<void>;
};
import { parsePath } from '@satsuki/renderer/core/index.js';
import { resolvePath } from '@satsuki/renderer/core/index.js';
import { setPath } from '@satsuki/renderer/core/index.js';
import { deletePath } from '@satsuki/renderer/core/index.js';
import { isScalar } from '@satsuki/renderer/core/index.js';
import { buildCapabilitySnapshot } from './capabilities.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import { defaultPromptKit } from '@satsuki/components/ui/prompt-fixtures.js';
export function createRenderer(target: any, options?: {}): {
    render(spec: any): any;
    update(spec: any): any;
    updateTransaction(spec: any, { localDefaults, localRemovals }?: {
        localDefaults?: {};
        localRemovals?: any[];
    }): {
        element: any;
        stateChanged: boolean;
    };
    getState(): any;
    setState(patchOrKey: any, val: any): void;
    deleteState(path: any): boolean;
    notifyState(key: any, value: any): void;
    catalog: any;
    destroy(): void;
};
export function validateSpec(spec: any, context?: {}): {
    valid: boolean;
    errors: any[];
};
export function sanitizeSpec(spec: any, context?: {}): any;
import { ComponentCatalog } from '@satsuki/renderer/core/index.js';
import { createDefaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultUiKit } from '@satsuki/components/ui/index.js';
import { registerDefaultKit } from '@satsuki/components/ui/index.js';
import { columnAdapter } from '@satsuki/components/ui/index.js';
import { rowAdapter } from '@satsuki/components/ui/index.js';
import { gridAdapter } from '@satsuki/components/ui/index.js';
import { cardAdapter } from '@satsuki/components/ui/index.js';
import { accordionAdapter } from '@satsuki/components/ui/index.js';
import { headingAdapter } from '@satsuki/components/ui/index.js';
import { textAdapter } from '@satsuki/components/ui/index.js';
import { metricAdapter } from '@satsuki/components/ui/index.js';
import { badgeAdapter } from '@satsuki/components/ui/index.js';
import { listAdapter } from '@satsuki/components/ui/index.js';
import { tableAdapter } from '@satsuki/components/ui/index.js';
import { calloutAdapter } from '@satsuki/components/ui/index.js';
import { progressAdapter } from '@satsuki/components/ui/index.js';
import { avatarAdapter } from '@satsuki/components/ui/index.js';
import { dividerAdapter } from '@satsuki/components/ui/index.js';
import { codeAdapter } from '@satsuki/components/ui/index.js';
import { timelineAdapter } from '@satsuki/components/ui/index.js';
import { chartAdapter } from '@satsuki/components/ui/index.js';
import { buttonAdapter } from '@satsuki/components/ui/index.js';
import { inputAdapter } from '@satsuki/components/ui/index.js';
import { toggleAdapter } from '@satsuki/components/ui/index.js';
import { sliderAdapter } from '@satsuki/components/ui/index.js';
import { selectAdapter } from '@satsuki/components/ui/index.js';
import { tabsAdapter } from '@satsuki/components/ui/index.js';
import { createMinimalCatalog } from '@satsuki/components/framework/index.js';
import { minimalCatalog } from '@satsuki/components/framework/index.js';
import { minimalUiKit } from '@satsuki/components/framework/index.js';
import { registerMinimalKit } from '@satsuki/components/framework/index.js';
import { createSatsukiAmbientCanvas } from '@satsuki/components/framework/index.js';
import { SATSUKI_PALETTES } from '@satsuki/components/framework/index.js';
export { parsePath, resolvePath, setPath, deletePath, isScalar, buildCapabilitySnapshot, defaultPlanRecipes, defaultPromptKit, ComponentCatalog, createDefaultCatalog, defaultCatalog, defaultUiKit, registerDefaultKit, columnAdapter, rowAdapter, gridAdapter, cardAdapter, accordionAdapter, headingAdapter, textAdapter, metricAdapter, badgeAdapter, listAdapter, tableAdapter, calloutAdapter, progressAdapter, avatarAdapter, dividerAdapter, codeAdapter, timelineAdapter, chartAdapter, buttonAdapter, inputAdapter, toggleAdapter, sliderAdapter, selectAdapter, tabsAdapter, createMinimalCatalog, minimalCatalog, minimalUiKit, registerMinimalKit, createSatsukiAmbientCanvas, SATSUKI_PALETTES };
export { buildMessages, buildCapabilityMessages, parseModelOutput } from "./prompt.js";
export { SATSUKI_EVENT_VERSION, SATSUKI_EVENT_PAYLOAD_SCHEMA } from "@satsuki/ir/contracts/events.js";
export type { ActionCallback, EventDescriptor, JsonPrimitive, SatsukiEventPayload, TrustedActionContext } from "@satsuki/ir/contracts/events.js";
export { matchCurriculumV7ComponentAbi } from '@satsuki/components/ui/checkpoint-abi.js';
