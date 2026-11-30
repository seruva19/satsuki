/**
 * High-level Satsuki orchestrator: pairs the Satsuki UI Library with the Satsuki AI Adapter.
 * Can be instantiated all-in-one or by passing pre-configured decoupled { ui, adapter }.
 */
export interface SatsukiOptions {
    checkpointProfiles?: import('./adapter/checkpoint-prompt-registry.js').CheckpointPromptRegistry;
    requestPolicy?: import('./adapter/generation.js').RequestPolicy;
    target?: Element;
    data?: Record<string, unknown>;
    state?: Record<string, unknown>;
    actions?: import('./library/capabilities.js').ActionMap;
    actionDescriptors?: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').EventDescriptor>>;
    [key: string]: unknown;
}
export type SatsukiStatePatch = Record<string, unknown>;
export { createCheckpointPromptRegistry } from './adapter/checkpoint-prompt-registry.js';
export type { CheckpointPromptRegistry, CheckpointPromptRegistration, ValidatedCheckpointPromptProfile } from './adapter/checkpoint-prompt-registry.js';
export type SatsukiStateUpdater = (previous: Record<string, unknown>) => SatsukiStatePatch | null | undefined;
export function createSatsuki(options?: SatsukiOptions): {
    ui: any;
    adapter: any;
    load(modelKey: any): any;
    generate: (request: any, genOptions?: {}) => Promise<any>;
    update(request: any, genOptions?: {}): Promise<any>;
    render(spec: any): void;
    getState(): any;
    setState(patchOrFn: SatsukiStatePatch | SatsukiStateUpdater): void;
    deleteState(path: any): any;
    subscribe(listener: any): any;
    registerComponent(type: any, compAdapter: any, descriptor: any): {
        ui: any;
        adapter: any;
        load(modelKey: any): any;
        generate: (request: any, genOptions?: {}) => Promise<any>;
        update(request: any, genOptions?: {}): Promise<any>;
        render(spec: any): void;
        getState(): any;
        setState(patchOrFn: SatsukiStatePatch | SatsukiStateUpdater): void;
        deleteState(path: any): any;
        subscribe(listener: any): any;
        registerComponent(type: any, compAdapter: any, descriptor: any): /*elided*/ any;
        catalog: any;
        theme: any;
        palette: any;
        getSpec(): any;
        cancel(): void;
        destroy(): Promise<void>;
    };
    catalog: any;
    theme: any;
    palette: any;
    getSpec(): any;
    cancel(): void;
    destroy(): Promise<void>;
};
/**
 * High-level Satsuki orchestrator: pairs the Satsuki UI Library with the Satsuki AI Adapter.
 * Can be instantiated all-in-one or by passing pre-configured decoupled { ui, adapter }.
 */
export function createEidos(options?: SatsukiOptions): {
    ui: any;
    adapter: any;
    load(modelKey: any): any;
    generate: (request: any, genOptions?: {}) => Promise<any>;
    update(request: any, genOptions?: {}): Promise<any>;
    render(spec: any): void;
    getState(): any;
    setState(patchOrFn: SatsukiStatePatch | SatsukiStateUpdater): void;
    deleteState(path: any): any;
    subscribe(listener: any): any;
    registerComponent(type: any, compAdapter: any, descriptor: any): {
        ui: any;
        adapter: any;
        load(modelKey: any): any;
        generate: (request: any, genOptions?: {}) => Promise<any>;
        update(request: any, genOptions?: {}): Promise<any>;
        render(spec: any): void;
        getState(): any;
        setState(patchOrFn: SatsukiStatePatch | SatsukiStateUpdater): void;
        deleteState(path: any): any;
        subscribe(listener: any): any;
        registerComponent(type: any, compAdapter: any, descriptor: any): /*elided*/ any;
        catalog: any;
        theme: any;
        palette: any;
        getSpec(): any;
        cancel(): void;
        destroy(): Promise<void>;
    };
    catalog: any;
    theme: any;
    palette: any;
    getSpec(): any;
    cancel(): void;
    destroy(): Promise<void>;
};
import { createRenderer } from './library/index.js';
import { validateSpec } from './library/index.js';
import { ComponentCatalog } from './library/index.js';
import { createDefaultCatalog } from './library/index.js';
import { defaultCatalog } from './library/index.js';
import { defaultPromptKit } from './library/index.js';
import { defaultUiKit } from './library/index.js';
import { registerDefaultKit } from './library/index.js';
import { columnAdapter } from './library/index.js';
import { rowAdapter } from './library/index.js';
import { gridAdapter } from './library/index.js';
import { cardAdapter } from './library/index.js';
import { accordionAdapter } from './library/index.js';
import { headingAdapter } from './library/index.js';
import { textAdapter } from './library/index.js';
import { metricAdapter } from './library/index.js';
import { badgeAdapter } from './library/index.js';
import { listAdapter } from './library/index.js';
import { tableAdapter } from './library/index.js';
import { calloutAdapter } from './library/index.js';
import { progressAdapter } from './library/index.js';
import { avatarAdapter } from './library/index.js';
import { dividerAdapter } from './library/index.js';
import { codeAdapter } from './library/index.js';
import { timelineAdapter } from './library/index.js';
import { chartAdapter } from './library/index.js';
import { buttonAdapter } from './library/index.js';
import { inputAdapter } from './library/index.js';
import { toggleAdapter } from './library/index.js';
import { sliderAdapter } from './library/index.js';
import { selectAdapter } from './library/index.js';
import { tabsAdapter } from './library/index.js';
import { createMinimalCatalog } from './library/index.js';
import { minimalCatalog } from './library/index.js';
import { minimalUiKit } from './library/index.js';
import { registerMinimalKit } from './library/index.js';
import { createSatsukiAmbientCanvas } from './library/index.js';
import { SATSUKI_PALETTES } from './library/index.js';
import { createSatsukiUi } from './library/index.js';
import { createModelResolver } from './adapter/index.js';
import { createInferenceClient } from './adapter/index.js';
import { buildMessages } from './adapter/index.js';
import { parseModelOutput } from './adapter/index.js';
import { generateValidated } from './adapter/index.js';
import { createSatsukiAiAdapter } from './adapter/index.js';
export { createRenderer, validateSpec, ComponentCatalog, createDefaultCatalog, defaultCatalog, defaultPromptKit, defaultUiKit, registerDefaultKit, columnAdapter, rowAdapter, gridAdapter, cardAdapter, accordionAdapter, headingAdapter, textAdapter, metricAdapter, badgeAdapter, listAdapter, tableAdapter, calloutAdapter, progressAdapter, avatarAdapter, dividerAdapter, codeAdapter, timelineAdapter, chartAdapter, buttonAdapter, inputAdapter, toggleAdapter, sliderAdapter, selectAdapter, tabsAdapter, createMinimalCatalog, minimalCatalog, minimalUiKit, registerMinimalKit, createSatsukiAmbientCanvas, SATSUKI_PALETTES, createSatsukiUi, SATSUKI_EVENT_VERSION, SATSUKI_EVENT_PAYLOAD_SCHEMA, createModelResolver, createInferenceClient, buildMessages, parseModelOutput, generateValidated, createSatsukiAiAdapter };
export type { ActionCallback, EventDescriptor, JsonPrimitive, SatsukiEventPayload, TrustedActionContext } from '@satsuki/ir/contracts/events.js';
