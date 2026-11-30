/**
 * Satsuki — Generative UI Architecture
 * Seamlessly orchestrates decoupled Satsuki UI Library and Satsuki AI Adapter.
 */

import {
  createRenderer,
  validateSpec,
  ComponentCatalog,
  createDefaultCatalog,
  defaultCatalog,
  defaultPromptKit,
  defaultUiKit,
  registerDefaultKit,
  columnAdapter,
  rowAdapter,
  gridAdapter,
  cardAdapter,
  accordionAdapter,
  headingAdapter,
  textAdapter,
  metricAdapter,
  badgeAdapter,
  listAdapter,
  tableAdapter,
  calloutAdapter,
  progressAdapter,
  avatarAdapter,
  dividerAdapter,
  codeAdapter,
  timelineAdapter,
  chartAdapter,
  buttonAdapter,
  inputAdapter,
  toggleAdapter,
  sliderAdapter,
  selectAdapter,
  tabsAdapter,
  createMinimalCatalog,
  minimalCatalog,
  minimalUiKit,
  registerMinimalKit,
  createSatsukiAmbientCanvas,
  SATSUKI_PALETTES,
  createSatsukiUi,
  SATSUKI_EVENT_VERSION,
  SATSUKI_EVENT_PAYLOAD_SCHEMA,
} from './library/index.js';

import {
  createModelResolver,
  createInferenceClient,
  buildMessages,
  parseModelOutput,
  generateValidated,
  createSatsukiAiAdapter,
} from './adapter/index.js';

export { createCheckpointPromptRegistry } from './adapter/checkpoint-prompt-registry.js';

export {
  // Pure UI Library exports
  createRenderer,
  validateSpec,
  ComponentCatalog,
  createDefaultCatalog,
  defaultCatalog,
  defaultPromptKit,
  defaultUiKit,
  registerDefaultKit,
  columnAdapter,
  rowAdapter,
  gridAdapter,
  cardAdapter,
  accordionAdapter,
  headingAdapter,
  textAdapter,
  metricAdapter,
  badgeAdapter,
  listAdapter,
  tableAdapter,
  calloutAdapter,
  progressAdapter,
  avatarAdapter,
  dividerAdapter,
  codeAdapter,
  timelineAdapter,
  chartAdapter,
  buttonAdapter,
  inputAdapter,
  toggleAdapter,
  sliderAdapter,
  selectAdapter,
  tabsAdapter,
  createMinimalCatalog,
  minimalCatalog,
  minimalUiKit,
  registerMinimalKit,
  createSatsukiAmbientCanvas,
  SATSUKI_PALETTES,
  createSatsukiUi,
  SATSUKI_EVENT_VERSION,
  SATSUKI_EVENT_PAYLOAD_SCHEMA,

  // AI Adapter exports
  createModelResolver,
  createInferenceClient,
  buildMessages,
  parseModelOutput,
  generateValidated,
  createSatsukiAiAdapter,
};

/**
 * High-level Satsuki orchestrator: pairs the Satsuki UI Library with the Satsuki AI Adapter.
 * Can be instantiated all-in-one or by passing pre-configured decoupled { ui, adapter }.
 */
export function createSatsuki(options = {}) {
  // If decoupled instances are passed directly:
  const ui = options.ui ?? createSatsukiUi({
    target: options.target,
    data: options.data,
    state: options.state,
    actions: options.actions,
    actionDescriptors: options.actionDescriptors,
    catalog: options.catalog,
    recipes: options.recipes,
    promptKit: options.promptKit,
    theme: options.theme ?? 'minimal',
    palette: options.palette ?? 'meadow',
    ambientCanvas: options.ambientCanvas ?? false,
  });

  const adapter = options.adapter ?? createSatsukiAiAdapter({
    inference: options.inference,
    model: options.model,
    modelRegistry: options.modelRegistry,
    defaultModelKey: options.defaultModelKey,
    promptStrategy: options.promptStrategy ?? 'few-shot',
    checkpointProfiles: options.checkpointProfiles,
    requestPolicy: options.requestPolicy,
    onProgress: options.onProgress,
    onToken: options.onToken,
  });

  let destroyed = false;

  function ensureActive() {
    if (destroyed) throw new Error('Satsuki instance has been destroyed');
  }

  async function generate(request, genOptions = {}) {
    ensureActive();
    const requestOptions = {
      ui,
      data: options.data,
      actions: options.actions,
      state: ui.getState(),
      actionDescriptors: options.actionDescriptors,
    };
    if (Object.hasOwn(options, 'promptStrategy')) requestOptions.strategy = options.promptStrategy;
    Object.assign(requestOptions, genOptions);
    const result = await adapter.generate(request, requestOptions);
    ensureActive();
    return result;
  }

  return {
    ui,
    adapter,
    load(modelKey) {
      ensureActive();
      return adapter.load(modelKey);
    },
    generate,
    update(request, genOptions = {}) {
      return generate(request, { ...genOptions, update: true });
    },
    render(spec) {
      ensureActive();
      ui.render(spec);
    },
    getState() {
      return ui.getState();
    },
    setState(patchOrFn) {
      ensureActive();
      ui.setState(patchOrFn);
    },
    deleteState(path) {
      ensureActive();
      return ui.deleteState(path);
    },
    subscribe(listener) {
      return ui.subscribe(listener);
    },
    registerComponent(type, compAdapter, descriptor) {
      ensureActive();
      ui.registerComponent(type, compAdapter, descriptor);
      return this;
    },
    catalog: ui.catalog,
    theme: ui.theme,
    palette: ui.palette,
    getSpec() {
      return ui.getSpec();
    },
    cancel() {
      adapter.cancel();
    },
    async destroy() {
      destroyed = true;
      const errors = [];
      try { await ui.destroy(); } catch (error) { errors.push(error); }
      try { await adapter.dispose(); } catch (error) { errors.push(error); }
      if (errors.length > 0) {
        const error = errors[0];
        if (errors.length > 1) error.cleanupErrors = errors.slice(1);
        throw error;
      }
    },
  };
}

/** @deprecated Use createSatsuki instead. */
export const createEidos = createSatsuki;
