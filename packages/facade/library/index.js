/**
 * Satsuki UI Library — Pure Component Library & Runtime
 * Decoupled from inference, workers, and LLM dependencies.
 */

import { createRenderer as createRawRenderer, validateSpec as validateRawSpec, sanitizeSpec as sanitizeRawSpec, ComponentCatalog, parsePath, resolvePath, setPath, deletePath, isScalar } from '@satsuki/renderer/core/index.js';
import { createDefaultCatalog, defaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
export { matchCurriculumV7ComponentAbi } from '@satsuki/components/ui/checkpoint-abi.js';
import { defaultPromptKit } from '@satsuki/components/ui/prompt-fixtures.js';
import { buildCapabilitySnapshot } from './capabilities.js';
import { canonicalJson } from '@satsuki/ir/contracts/capabilities.js';
export { buildMessages, buildCapabilityMessages, parseModelOutput } from './prompt.js';
export { SATSUKI_EVENT_VERSION, SATSUKI_EVENT_PAYLOAD_SCHEMA } from '@satsuki/ir/contracts/events.js';
import {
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
} from '@satsuki/components/ui/index.js';
import {
  createMinimalCatalog,
  minimalCatalog,
  minimalUiKit,
  registerMinimalKit,
  createSatsukiAmbientCanvas,
  SATSUKI_PALETTES,
} from '@satsuki/components/framework/index.js';

function createRenderer(target, options = {}) {
  return createRawRenderer(target, { ...options, catalog: options.catalog ?? defaultCatalog });
}
function validateSpec(spec, context = {}) {
  return validateRawSpec(spec, { ...context, catalog: context.catalog ?? (context.capabilities ? undefined : defaultCatalog) });
}
function sanitizeSpec(spec, context = {}) {
  return sanitizeRawSpec(spec, { ...context, catalog: context.catalog ?? defaultCatalog });
}

function isPlainStatePatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export {
  parsePath, resolvePath, setPath, deletePath, isScalar, buildCapabilitySnapshot, defaultPlanRecipes, defaultPromptKit,
  createRenderer,
  validateSpec,
  sanitizeSpec,
  ComponentCatalog,
  createDefaultCatalog,
  defaultCatalog,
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
};

/**
 * Creates a decoupled Satsuki UI instance for mounting, rendering, and reacting to UI specs.
 * Has zero dependencies on inference, WebGPU, or LLM workers.
 */
export function createSatsukiUi({
  target,
  data = {},
  state = {},
  actions = {},
  actionDescriptors = {},
  resourcePolicy,
  catalog,
  recipes = catalog ? null : defaultPlanRecipes,
  promptKit,
  theme = 'minimal',
  palette = 'meadow',
  ambientCanvas = false,
} = {}) {
  let ambientCanvasInstance = null;
  if (ambientCanvas && target) {
    ambientCanvasInstance = createSatsukiAmbientCanvas(target, { palette });
  }

  if (target?.classList) {
    if (theme === 'minimal') {
      target.classList.add('satsuki-theme-minimal');
      target.setAttribute('data-satsuki-theme', 'minimal');
    } else if (theme && theme !== 'default') {
      target.classList.add(`satsuki-theme-${theme}`);
      target.setAttribute('data-satsuki-theme', theme);
    }
    if (palette) {
      target.setAttribute('data-satsuki-palette', palette);
    }
  }

  const instanceCatalog = catalog
    ? catalog.clone()
    : (theme === 'minimal' ? createMinimalCatalog() : defaultCatalog.clone());
  const configuredPromptKit = promptKit ?? (catalog ? undefined : {
    ...defaultPromptKit,
    catalogId: instanceCatalog.catalogId,
  });

  const renderer = createRenderer(target, {
    data,
    state,
    actions,
    actionDescriptors,
    resourcePolicy,
    catalog: instanceCatalog,
    onStateChange() {
      stateRevision += 1;
      notifySubscribers();
    },
  });
  let currentSpec = null;
  let uiRevision = 0;
  let stateRevision = 0;
  let destroyed = false;
  const subscribers = new Set();
  const callbackIds = new WeakMap();
  let callbackSequence = 0;
  function contextFingerprint() {
    const callbacks = Object.keys(actions).sort().map((name) => {
      const callback = actions[name];
      if (typeof callback !== 'function') return [name, null];
      if (!callbackIds.has(callback)) callbackIds.set(callback, ++callbackSequence);
      return [name, callbackIds.get(callback)];
    });
    return canonicalJson({ data, state: renderer.getState(), recipes, callbacks, actionDescriptors });
  }

  function notifySubscribers() {
    const payload = { spec: currentSpec ? structuredClone(currentSpec) : null, state: renderer.getState() };
    for (const sub of subscribers) {
      try {
        sub(structuredClone(payload));
      } catch (err) {
        console.error('SatsukiUi subscriber error:', err);
      }
    }
  }

  function ensureActive() {
    if (destroyed) throw new Error('SatsukiUi instance has been destroyed');
  }

  function render(spec) {
    ensureActive();
    renderer.update(spec);
    currentSpec = structuredClone(spec);
    uiRevision += 1;
    notifySubscribers();
  }

  return {
    render,
    update: render,
    getContext() {
      ensureActive();
      const state = structuredClone(renderer.getState());
      const formats = recipes
        ? ['satsuki-ast/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-response/1']
        : ['satsuki-ast/1'];
      return { data: structuredClone(data), state, actions: { ...actions }, actionDescriptors: structuredClone(actionDescriptors), resourcePolicy: structuredClone(resourcePolicy), catalog: instanceCatalog,
        capabilities: buildCapabilitySnapshot({ catalog: instanceCatalog, data, state, actions, actionDescriptors, formats }), recipes,
        promptKit: configuredPromptKit };
    },
    getRevisions() {
      return { uiRevision, stateRevision, catalogRevision: instanceCatalog.revision, contextFingerprint: contextFingerprint() };
    },
    commitPrepared(result, base) {
      ensureActive();
      if (!base || base.uiRevision !== uiRevision || base.stateRevision !== stateRevision || base.catalogRevision !== instanceCatalog.revision
          || base.contextFingerprint !== contextFingerprint()) {
        const error = new Error('Generation snapshot is stale');
        error.name = 'StaleGenerationError';
        throw error;
      }
      const committed = renderer.updateTransaction(result.spec, result);
      currentSpec = structuredClone(result.spec);
      uiRevision += 1;
      if (committed.stateChanged) stateRevision += 1;
      notifySubscribers();
    },
    getState() { return structuredClone(renderer.getState()); },
    setState(patchOrFn) {
      ensureActive();
      const currentState = structuredClone(renderer.getState());
      let nextPatch;
      if (typeof patchOrFn === 'function') {
        nextPatch = patchOrFn(currentState);
      } else {
        nextPatch = patchOrFn;
      }
      if (nextPatch == null) return;
      if (!isPlainStatePatch(nextPatch)) throw new TypeError('setState patch must be a plain object or an updater returning a plain object');
      renderer.setState(structuredClone(nextPatch));
    },
    deleteState(path) {
      ensureActive();
      return renderer.deleteState(path);
    },
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('Listener must be a function');
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    registerComponent(type, adapter, descriptor) {
      ensureActive();
      instanceCatalog.register(type, adapter, descriptor);
      return this;
    },
    catalog: instanceCatalog,
    theme,
    palette,
    renderer,
    getSpec() { return currentSpec ? structuredClone(currentSpec) : null; },
    async destroy() {
      destroyed = true;
      subscribers.clear();
      if (ambientCanvasInstance) {
        ambientCanvasInstance.destroy();
      }
      if (target?.classList) {
        target.classList.remove('satsuki-theme-minimal');
        if (theme && theme !== 'default' && theme !== 'minimal') {
          target.classList.remove(`satsuki-theme-${theme}`);
        }
        target.removeAttribute('data-satsuki-theme');
        target.removeAttribute('data-satsuki-palette');
      }
      renderer.destroy();
    },
  };
}
