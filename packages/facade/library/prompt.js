import { buildMessages as buildCapabilityMessages, parseModelOutput } from '@satsuki/compiler/compiler/prompt.js';
import { validateSpec } from '@satsuki/ir/contracts/schema.js';
import { defaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultPromptKit } from '@satsuki/components/ui/prompt-fixtures.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import { buildCapabilitySnapshot } from './capabilities.js';

const DEFAULT_ACTION = Object.freeze({ event: 'activate', payloadType: Object.freeze({ type: 'null', required: false }) });

function defaultCapabilities({ data, state, actions }) {
  const callbacks = actions && !Array.isArray(actions) ? actions : {};
  const snapshot = buildCapabilitySnapshot({ catalog: defaultCatalog, data, state, actions: callbacks });
  if (!Array.isArray(actions)) return snapshot;
  const declared = {};
  for (const action of actions) {
    const name = typeof action === 'string' ? action : action?.name;
    if (typeof name !== 'string' || !name) continue;
    declared[name] = action && typeof action === 'object'
      ? { event: action.event ?? DEFAULT_ACTION.event, payloadType: action.payloadType ?? DEFAULT_ACTION.payloadType }
      : DEFAULT_ACTION;
  }
  return defaultCatalog.snapshot({ formats: snapshot.formats, limits: snapshot.limits, bindings: snapshot.bindings, actions: declared });
}

function exampleValue(value, label) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); }
  catch (error) { throw new TypeError(`${label} must be JSON: ${error.message}`); }
}

function validateAstExample(example, capabilities, index) {
  if (!example || typeof example !== 'object' || Array.isArray(example)) {
    return [`example ${index + 1} must be an object`];
  }
  let user;
  let assistant;
  try {
    user = exampleValue(example.user, `example ${index + 1} user`);
    assistant = exampleValue(example.assistant, `example ${index + 1} assistant`);
  } catch (error) {
    return [error.message];
  }
  if (!user || typeof user !== 'object' || Array.isArray(user)) return [`example ${index + 1} user must be an object`];
  const actionNames = Array.isArray(user.actions) ? user.actions : [];
  const unknownActions = actionNames.filter((name) => !Object.hasOwn(capabilities.actions, name));
  if (unknownActions.length) return [`example ${index + 1} uses undeclared actions: ${unknownActions.join(', ')}`];
  const actions = Object.fromEntries(actionNames.map((name) => [name, () => {}]));
  const validation = validateSpec(assistant, {
    capabilities,
    data: user.data ?? {},
    state: user.state ?? {},
    actions,
  });
  const generationErrors = [];
  const inspectGenerated = (node, path = 'root') => {
    if (!node || typeof node !== 'object') return;
    const descriptor = capabilities.types?.[node.type];
    if (!descriptor?.generation) generationErrors.push(`example ${index + 1}: ${path} component ${JSON.stringify(node.type)} is not generation-qualified`);
    for (const [childIndex, child] of (node.children ?? []).entries()) inspectGenerated(child, `${path}.children[${childIndex}]`);
    for (const [property, schema] of Object.entries(descriptor?.properties ?? {})) if (schema.$ref === 'node' && node[property]) inspectGenerated(node[property], `${path}.${property}`);
  };
  inspectGenerated(assistant?.root);
  return [...(validation.valid ? [] : validation.errors.map((error) => `example ${index + 1}: ${error}`)), ...generationErrors];
}

function resolveExamples({ examples, promptKit, capabilities, format }) {
  const explicit = examples !== undefined;
  const selectedKit = promptKit;
  if (selectedKit !== undefined) {
    if (!selectedKit || typeof selectedKit !== 'object' || Array.isArray(selectedKit)) throw new TypeError('promptKit must be an object');
    if (selectedKit.catalogId !== capabilities.catalogId) {
      throw new TypeError(`Prompt kit ${String(selectedKit.catalogId)} does not match capability catalog ${capabilities.catalogId}`);
    }
  }
  const selected = explicit ? examples : selectedKit?.examples?.[format] ?? [];
  if (!Array.isArray(selected)) throw new TypeError('examples must be an array');
  if (format !== 'satsuki-ast/1') {
    if (selected.length) throw new TypeError(`Prompt examples are not validated for format ${format}`);
    return [];
  }
  const compatible = [];
  const errors = [];
  for (const [index, example] of selected.entries()) {
    const exampleErrors = validateAstExample(example, capabilities, index);
    if (exampleErrors.length) errors.push(...exampleErrors);
    else compatible.push(example);
  }
  if (explicit && errors.length) throw new TypeError(`Invalid prompt examples: ${errors.join('; ')}`);
  return compatible;
}

export function buildMessages({ strategy = 'zero-shot', format, capabilities, recipes, examples, promptKit, ...context } = {}) {
  if (!['zero-shot', 'few-shot'].includes(strategy)) throw new RangeError(`Unknown prompt strategy: ${strategy}`);
  const effectiveFormat = format ?? (strategy === 'few-shot' ? 'satsuki-ast/1' : 'satsuki-ir/1');
  const effectiveCapabilities = capabilities ?? defaultCapabilities(context);
  const effectiveRecipes = recipes ?? (capabilities === undefined ? defaultPlanRecipes : null);
  if (['satsuki-ir/1', 'satsuki-response/1', 'satsuki-model/0'].includes(effectiveFormat) && !effectiveRecipes) {
    throw new TypeError(`Format ${effectiveFormat} requires explicit plan recipes for the supplied capability catalog`);
  }
  const effectivePromptKit = promptKit ?? (capabilities === undefined && strategy === 'few-shot' ? defaultPromptKit : undefined);
  const effectiveExamples = resolveExamples({ examples, promptKit: effectivePromptKit, capabilities: effectiveCapabilities, format: effectiveFormat });
  return buildCapabilityMessages({ ...context, capabilities: effectiveCapabilities, format: effectiveFormat,
    ...(effectiveRecipes ? { recipes: effectiveRecipes } : {}), examples: effectiveExamples });
}

export { parseModelOutput, buildCapabilityMessages };
