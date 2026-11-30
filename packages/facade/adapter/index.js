/**
 * Satsuki AI Adapter — WebLLM & Browser Inference Generator
 * Decoupled from the DOM renderer and UI library.
 */

import { createInferenceClient as createRawInferenceClient } from '@satsuki/inference/inference/client.js';
import { createModelResolver } from '@satsuki/inference/inference/model-request.js';
import { buildMessages, parseModelOutput } from '../library/prompt.js';
import { createCheckpointPromptRegistry } from './checkpoint-prompt-registry.js';
import { buildUIConstraints } from '@satsuki/inference/inference/ui-constraints.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import { buildCapabilitySnapshot } from '../library/capabilities.js';
import { defaultCatalog } from '@satsuki/components/ui/catalog.js';
import { generateValidated } from './generation.js';
import { parseResponseEnvelope, validateResponseEnvelope, ResponseProtocolError } from '@satsuki/ir/contracts/response.js';

export {
  createModelResolver,
  buildMessages,
  parseModelOutput,
  generateValidated,
  createCheckpointPromptRegistry,
  parseResponseEnvelope,
  validateResponseEnvelope,
  ResponseProtocolError,
};

export function createInferenceClient(options = {}) {
  return createRawInferenceClient(options);
}

/**
 * Creates a generative AI adapter that converts natural language intent into valid Satsuki UI specs.
 */
export function createSatsukiAiAdapter({
  inference,
  model,
  modelRegistry,
  defaultModelKey,
  promptStrategy = 'few-shot',
  requestPolicy,
  checkpointProfiles = createCheckpointPromptRegistry(),
  onProgress,
  onToken,
} = {}) {
  if (requestPolicy !== undefined && typeof requestPolicy !== 'function') {
    throw new TypeError('requestPolicy must be a function');
  }
  if (!checkpointProfiles || typeof checkpointProfiles.resolve !== 'function') throw new TypeError('checkpointProfiles must be a checkpoint prompt registry');
  let client = inference ?? null;
  const getClient = () => {
    client ??= createInferenceClient({ modelRegistry, defaultModelKey, onProgress, onToken });
    return client;
  };
  let loadedModelKey = null;
  let loadedIdentity = null;
  let generationSequence = 0;
  let disposed = false;

  async function load(modelKey = model ?? defaultModelKey) {
    const key = modelKey ?? model ?? defaultModelKey;
    const info = await getClient().load(key);
    loadedModelKey = key ?? info?.model?.key ?? null;
    loadedIdentity = info?.model ?? getClient().getLoadedIdentity?.() ?? null;
    return info;
  }

  async function generate(request, generationOptions = {}) {
    const {
    ui = null,
    data = {},
    state = {},
    actions = {},
    actionDescriptors = {},
    maxNewTokens = 1024,
    update = false,
    maxRetries = 1,
    strategy = promptStrategy,
    responseFormat,
    promptKit,
    diagnostics = 'redacted',
    } = generationOptions;
    if (disposed) throw new Error('AI adapter has been disposed');
    const requestSequence = ++generationSequence;
    const inferenceClient = getClient();
    inferenceClient.interruptGeneration?.();
    const host = ui?.getContext?.() ?? { data, state: ui ? ui.getState() : state, actions, actionDescriptors, catalog: ui?.catalog };
    const base = ui?.getRevisions?.();
    const effectiveData = structuredClone(host.data);
    const effectiveState = structuredClone(host.state);
    const effectiveActions = { ...host.actions };
    const effectiveActionDescriptors = structuredClone(host.actionDescriptors ?? actionDescriptors);
    const effectiveResourcePolicy = structuredClone(host.resourcePolicy ?? {});
    const effectiveSpec = update && ui ? structuredClone(ui.getSpec()) : null;
    const effectiveCatalog = ui?.catalog;
    const capabilities = host.capabilities ? structuredClone(host.capabilities) : undefined;
    const effectiveRecipes = host.recipes ? structuredClone(host.recipes) : host.recipes;

    const checkpointProfile = loadedIdentity?.manifest?.compatibilityProfile ?? null;
    const checkpointIntegration = checkpointProfiles.resolve(checkpointProfile);
    const checkpointBound = checkpointIntegration !== null;
    if (checkpointBound) {
      if (Object.hasOwn(generationOptions, 'strategy') || Object.hasOwn(generationOptions, 'promptKit')) {
        throw new Error('Checkpoint-bound generation does not allow strategy or promptKit overrides');
      }
      if (Object.hasOwn(generationOptions, 'maxRetries') && maxRetries !== 0) {
        throw new Error('Checkpoint-bound generation requires maxRetries=0 because correction prompts were not in training');
      }
    }
    const checkpointFormat = checkpointBound
      ? (effectiveSpec == null ? checkpointProfile.outputs.create.format : checkpointProfile.outputs.edit.format)
      : null;
    if (checkpointBound && responseFormat === 'satsuki-response/1') {
      return Object.freeze({
        status: 'unsupported',
        reason: 'The loaded checkpoint has no trained ambiguity or response-envelope route; the working interface was retained.',
        attempts: Object.freeze([]),
        generationOutcome: Object.freeze({ attemptCount: 0, firstAttemptSuccess: false, assistedSuccess: false }),
      });
    }
    if (checkpointBound && responseFormat != null && responseFormat !== checkpointFormat) {
      throw new Error(`Checkpoint route requires response format ${checkpointFormat}`);
    }
    const selectedResponseFormat = checkpointFormat ?? responseFormat
      ?? (strategy === 'zero-shot' && host.recipes
        ? 'satsuki-ir/1'
        : (effectiveSpec && host.capabilities?.formats?.includes('satsuki-edit/1') ? 'satsuki-edit/1' : 'satsuki-ast/1'));
    if (selectedResponseFormat === 'satsuki-model/0') {
      if (typeof inferenceClient.getLoadedProtocol !== 'function') {
        throw new Error('satsuki-model/0 requires an inference client with attributable output protocol identity');
      }
      const loadedProtocol = inferenceClient.getLoadedProtocol();
      if (loadedProtocol?.format !== 'satsuki-model/0' || loadedProtocol.decoderVersion !== 'satsuki-model-prefix-v1') {
        throw new Error('Loaded model is not compatible with satsuki-model/0 and satsuki-model-prefix-v1');
      }
      const loadedIdentity = inferenceClient.getLoadedIdentity?.();
      if (loadedIdentity?.manifest?.prompt?.enableThinking !== false) {
        throw new Error('satsuki-model/0 requires a manifest with prompt.enableThinking=false');
      }
    }
    const generationContext = {
      data: effectiveData, actions: effectiveActions, actionDescriptors: effectiveActionDescriptors,
      state: effectiveState, currentSpec: effectiveSpec, catalog: effectiveCatalog,
      capabilities, recipes: effectiveRecipes, resourcePolicy: effectiveResourcePolicy,
      format: strategy === 'zero-shot' ? 'legacy' : 'satsuki-ast/1', responseFormat: selectedResponseFormat,
    };
    const assertCurrent = () => {
      if (disposed || requestSequence !== generationSequence) throw new DOMException('Generation superseded or cancelled', 'AbortError');
      if (ui && base) {
        const latest = ui.getRevisions?.();
        if (!latest || latest.uiRevision !== base.uiRevision || latest.stateRevision !== base.stateRevision
            || latest.catalogRevision !== base.catalogRevision || latest.contextFingerprint !== base.contextFingerprint) {
          const error = new Error('Generation snapshot is stale'); error.name = 'StaleGenerationError'; throw error;
        }
      }
    };
    // Match generateValidated's capability/recipe fallback before validating a host builder.
    const checkpointRecipes = effectiveRecipes ?? (effectiveCatalog != null ? null : defaultPlanRecipes);
    const checkpointCapabilities = capabilities ?? (checkpointBound ? buildCapabilitySnapshot({
      ...generationContext, catalog: effectiveCatalog ?? defaultCatalog,
      formats: checkpointRecipes ? ['satsuki-ast/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-response/1'] : ['satsuki-ast/1'],
    }) : undefined);
    const messages = checkpointBound ? await checkpointIntegration.buildMessages({
      request,
      data: effectiveData,
      state: effectiveState,
      actions: Object.keys(effectiveActions).sort(),
      currentSpec: effectiveSpec,
    }, { capabilities: checkpointCapabilities, uiConstraints: buildUIConstraints({
      capabilities: checkpointCapabilities, recipes: checkpointRecipes, currentSpec: effectiveSpec,
      format: selectedResponseFormat, legacy: generationContext.format === 'legacy',
    }) }) : buildMessages({
      request,
      data: effectiveData,
      state: effectiveState,
      actions: effectiveActions,
      currentSpec: effectiveSpec,
      capabilities,
      recipes: effectiveRecipes,
      promptKit: promptKit ?? host.promptKit,
      format: selectedResponseFormat,
      strategy,
    });
    assertCurrent();

    const result = await generateValidated(inferenceClient, messages, {
      maxNewTokens,
      maxRetries: checkpointBound ? 0 : maxRetries,
      requestPolicy,
      diagnostics,
      context: generationContext,
    });

    assertCurrent();
    if (ui && result.status !== 'unsupported' && result.status !== 'ambiguous'
        && result.status !== 'no_change' && result.spec) {
      if (typeof ui.commitPrepared === 'function') ui.commitPrepared(result, base);
      else ui.render(result.spec);
    }

    return result;
  }

  return {
    get client() { return client; },
    load,
    generate,
    update(request, options = {}) {
      return generate(request, { ...options, update: true });
    },
    cancel() {
      generationSequence += 1;
      client?.cancel?.();
    },
    async dispose() {
      disposed = true;
      generationSequence += 1;
      client?.cancel?.();
      await client?.dispose?.();
      loadedModelKey = null;
      loadedIdentity = null;
    },
    isReady() {
      return loadedModelKey !== null;
    },
    getLoadedKey() {
      return loadedModelKey;
    },
  };
}
