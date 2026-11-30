import { parseTree } from 'jsonc-parser';
import { canonicalJson, validateCapabilitySnapshot } from '@satsuki/ir/contracts/capabilities.js';
import { validatePlanRecipes } from '@satsuki/ir/contracts/recipes.js';

const FORMATS = new Set(['satsuki-response/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-ast/1', 'satsuki-model/0']);
const PROMPT_PROFILES = new Set(['default', 'compact-en-v1']);
const COMPACT_FORMATS = new Set(['satsuki-response/1', 'satsuki-model/0']);

function rejectDuplicateKeys(source) {
  const nodes = [parseTree(source)];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.type === 'object') {
      const keys = new Set();
      for (const property of node.children ?? []) {
        const key = property.children[0].value;
        if (keys.has(key)) throw new SyntaxError(`Duplicate JSON property: ${key}`);
        keys.add(key);
      }
    }
    for (const child of node.children ?? []) nodes.push(child);
  }
}

function schemaSummary(schema) {
  if (schema.$ref) return schema.$ref;
  const type = Array.isArray(schema.type) ? schema.type.join('|') : schema.type;
  const details = [];
  if (schema.required) details.push('required');
  if (schema.enum) details.push(`enum=${JSON.stringify(schema.enum)}`);
  if (schema.minimum !== undefined || schema.maximum !== undefined) details.push(`range=${schema.minimum ?? '*'}..${schema.maximum ?? '*'}`);
  return details.length ? `${type}(${details.join(',')})` : type;
}

function capabilityVocabulary(capabilities) {
  const types = {};
  for (const [name, descriptor] of Object.entries(capabilities.types)) {
    if (!descriptor.generation) continue;
    const entry = { children: descriptor.children };
    const properties = Object.entries(descriptor.properties).map(([key, schema]) => `${key}:${schemaSummary(schema)}`);
    if (properties.length) entry.properties = properties;
    const bindings = Object.entries(descriptor.bindings).map(([key, binding]) => `${key}:${binding.type}/${binding.direction}${binding.valueProperty ? `->${binding.valueProperty}` : ''}`);
    if (bindings.length) entry.bindings = bindings;
    const events = Object.entries(descriptor.events).map(([key, event]) => `${key}:${event.event}`);
    if (events.length) entry.events = events;
    if (descriptor.repeat) entry.repeat = true;
    if (descriptor.collection) entry.collection = descriptor.collection;
    types[name] = entry;
  }
  return {
    catalog: { id: capabilities.catalogId, revision: capabilities.revision },
    limits: capabilities.limits,
    types,
    bindings: capabilities.bindings,
    actions: Object.entries(capabilities.actions).map(([name, action]) => ({ name, event: action.event })),
  };
}

function collectSceneTypes(node, capabilities, result = new Set()) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return result;
  const descriptor = capabilities.types[node.type];
  if (!descriptor) return result;
  result.add(node.type);
  for (const child of node.children ?? []) collectSceneTypes(child, capabilities, result);
  for (const [property, schema] of Object.entries(descriptor.properties)) {
    if (schema.$ref === 'node') collectSceneTypes(node[property], capabilities, result);
  }
  return result;
}

function recipeTypeDependencies(name, recipes, selected) {
  const recipe = recipes?.types?.[name];
  if (!recipe) return;
  selected.add(name);
  if (typeof recipe.astType === 'string') selected.add(recipe.astType);
  if (typeof recipe.titleChild?.type === 'string') selected.add(recipe.titleChild.type);
}

function layoutDependencies(name, recipes, selected) {
  const layout = recipes?.layouts?.[name];
  if (!layout) return;
  selected.add(layout.rootType);
  const titleType = layout.titleChild?.type ?? layout.titleType;
  if (typeof titleType === 'string') selected.add(titleType);
}

function compactSelection({ capabilityTypes, capabilities, recipes, currentSpec }) {
  if (capabilityTypes !== undefined && (!Array.isArray(capabilityTypes)
      || capabilityTypes.some((name) => typeof name !== 'string' || !name)
      || new Set(capabilityTypes).size !== capabilityTypes.length)) {
    throw new TypeError('capabilityTypes must be an array of unique non-empty strings');
  }
  const isEdit = currentSpec !== undefined && currentSpec !== null;
  const full = capabilityTypes === undefined;
  const selected = full
    ? new Set(Object.entries(capabilities.types).filter(([, descriptor]) => descriptor.generation).map(([name]) => name))
    : new Set();
  const selectedLayouts = new Set();
  for (const name of capabilityTypes ?? []) {
    if (!capabilities.types[name] && !recipes?.types?.[name] && !recipes?.layouts?.[name]) {
      throw new RangeError(`Unknown compact prompt capability type: ${name}`);
    }
    if (recipes?.layouts?.[name]) selectedLayouts.add(name);
    recipeTypeDependencies(name, recipes, selected);
    if (capabilities.types[name]) selected.add(name);
  }
  if (isEdit) collectSceneTypes(currentSpec?.root, capabilities, selected);
  if (!isEdit && recipes) {
    if (full) for (const name of Object.keys(recipes.layouts)) selectedLayouts.add(name);
    else selectedLayouts.add(recipes.defaultLayout);
    for (const name of selectedLayouts) layoutDependencies(name, recipes, selected);
  }
  for (const name of [...selected]) recipeTypeDependencies(name, recipes, selected);
  for (const name of selected) {
    const descriptor = capabilities.types[name];
    if (descriptor && !descriptor.generation && !isEdit) {
      throw new RangeError(`Compact create prompt type is not generation-qualified: ${name}`);
    }
  }
  return { selected, selectedLayouts, full };
}

function compactCapabilityVocabulary(capabilities, selected) {
  const types = {};
  for (const [name, descriptor] of Object.entries(capabilities.types)) {
    if (!selected.has(name)) continue;
    const entry = { about: descriptor.description };
    if (descriptor.children === 'ordered') entry.children = 'ordered';
    const properties = Object.entries(descriptor.properties).map(([key, schema]) => `${key}:${schemaSummary(schema)}`);
    if (properties.length) entry.fields = properties;
    const bindings = Object.entries(descriptor.bindings).map(([key, binding]) => `${key}:${binding.type}/${binding.direction}${binding.valueProperty ? `->${binding.valueProperty}` : ''}`);
    if (bindings.length) entry.bindings = bindings;
    const events = Object.entries(descriptor.events).map(([key, event]) => `${key}:${event.event}`);
    if (events.length) entry.events = events;
    if (descriptor.repeat) entry.repeat = true;
    if (descriptor.collection) entry.collection = descriptor.collection;
    if (!descriptor.generation) entry.existingOnly = true;
    types[name] = entry;
  }
  return {
    catalog: { id: capabilities.catalogId, revision: capabilities.revision },
    limits: capabilities.limits,
    types,
    bindings: capabilities.bindings,
    actions: Object.entries(capabilities.actions).map(([name, action]) => ({ name, event: action.event })),
  };
}

const COMPACT_RECIPE_KEYS = Object.freeze({
  astType: 'a', properties: 'p', children: 'c', titleChild: 'h', defaults: 'd', binding: 'b',
  output: 'o', label: 'l', repeat: 'r', event: 'e', bindingRequired: 'q',
});
const COMPACT_LAYOUT_KEYS = Object.freeze({
  rootType: 'r', titleChild: 'h', titleType: 't', titleProperty: 'p', columnsProperty: 'c',
  defaultColumns: 'd', output: 'o', arity: 'a', ratioProperty: 'q', legacyItemFields: 'x',
});

function compactKeys(value, aliases) {
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [aliases[key] ?? key, child]));
}

function compactRecipeVocabulary(recipes, { selected, selectedLayouts, full }, isEdit) {
  if (!recipes) return null;
  const typeEntries = Object.entries(recipes.types ?? {}).filter(([name, recipe]) =>
    selected.has(name) || (full && selected.has(recipe.astType)));
  const value = { version: recipes.version };
  if (!isEdit) {
    value.defaultLayout = recipes.defaultLayout;
    value.layouts = Object.fromEntries(Object.entries(recipes.layouts).filter(([name]) => selectedLayouts.has(name))
      .map(([name, layout]) => [name, compactKeys(layout, COMPACT_LAYOUT_KEYS)]));
  }
  value.types = Object.fromEntries(typeEntries.map(([name, recipe]) => [name, compactKeys(recipe, COMPACT_RECIPE_KEYS)]));
  return value;
}

function compactFormatInstructions(format, isEdit) {
  if (format === 'satsuki-model/0') return isEdit ? [
    'Satsuki compact-en/1. Output canonical S0 only; no envelope, prose, markdown, fences, comments, or blank lines.',
    'Task=edit. First line exactly S0 edit. Use exact scene IDs: set #id field=value; unset #id ["field"]; remove #id; move #id parent=#id plus optional before=#id or after=#id; add #parent then an indented node; replace #id then an indented node.',
    'Nodes: + type #optional-id then descriptor fields in lexicographic order; indent children exactly 2 spaces/level. Structural-name properties require escaped keys, e.g. ["items"]=[...]. Values are compact JSON; bindings are &path; actions are !name. Never quote & or ! markers.',
    'Preserve IDs. No typed/fuzzy selectors, catalog identity, aliases, undeclared fields, JavaScript, expressions, handlers, or HTML.',
    'If target is unclear: S0 ambiguous candidates=<JSON string array> question=<JSON string>. If impossible: S0 unsupported reason=<JSON string>.',
  ] : [
    'Satsuki compact-en/1. Output canonical S0 only; no envelope, prose, markdown, fences, comments, or blank lines.',
    'Task=create. First line starts S0 create with optional layout=<JSON string>, title=<JSON string>, columns=<JSON integer>, ratio=<JSON number array>.',
    'Nodes: + type #optional-id then descriptor fields in lexicographic order; indent children exactly 2 spaces/level. Structural-name properties require escaped keys, e.g. ["items"]=[...]. Values are compact JSON; bindings are &path; actions are !name. Never quote & or ! markers.',
    'Use unique stable IDs. No catalog identity, aliases, undeclared fields, JavaScript, expressions, handlers, or HTML.',
    'If impossible: S0 unsupported reason=<JSON string>. If clarification is required: S0 ambiguous candidates=<JSON string array> question=<JSON string>.',
  ];
  const node = 'Node={"type":string,"id"?:string,"repeat"?:integer,"labels"?:string[],"items"?:Node[],...descriptorFields}; items holds children only for ordered-child types.';
  const envelope = 'Envelope={"version":"satsuki-response/1","kind":"create"|"edit"|"unsupported"|"ambiguous","catalog":{"id":string,"revision":integer},...}. Echo catalog exactly. create/edit adds plan; unsupported adds reason; ambiguous adds question,candidates.';
  if (!isEdit) return [
    'Satsuki compact-en/1. Return exactly one compact JSON object; no prose, markdown, or fence.', envelope,
    'Task=create. plan={"op":"create","layout"?:string,"title"?:string,"columns"?:integer,"ratio"?:number[],"items":Node[]}.', node,
    'Use unique stable IDs and only declared vocabulary. No aliases, undeclared fields, JavaScript, expressions, handlers, or HTML.',
  ];
  return [
    'Satsuki compact-en/1. Return exactly one compact JSON object; no prose, markdown, or fence.', envelope,
    'Task=edit. plan={"op":"edit","actions":Action[]} with at least one action.', node,
    'Selector is exactly {"id":string} or {"type":string,"label"?:string,"text"?:string,"scopeId"?:string,"cardinality":"one"|"all"|"index","index"?:integer}; exact case-sensitive matches, zero-based index only with cardinality index.',
    'Actions: set {action:"set",target:Selector,props:object}; unset {action:"unset",target:{id:string},properties:string[]}; remove {action:"remove",target:Selector}; add {action:"add",parent:Selector,items:Node[],beforeId?|afterId?}; move {action:"move",target:{id:string},parent:{id:string},beforeId?|afterId?}; replace {action:"replace",target:Selector,item:Node}.',
    'Set props are nonempty declared fields excluding id,type,children,items. Unset only present optional fields. Move uses exact IDs and preserves the node. Never remove or move the root. Add/move has at most one anchor. Replace expands to one node. Preserve existing IDs; no aliases or selector strings.',
  ];
}

function formatInstructions(format, isEdit) {
  if (format === 'satsuki-model/0') return [
    'Return canonical S0 text only, with no JSON envelope, prose, markdown, or code fence.',
    isEdit ? 'The first line must be exactly S0 edit.' : 'The first line starts S0 create and may contain layout=<JSON string>, title=<JSON string>, columns=<JSON integer>, or ratio=<JSON number array>.',
    'Create nodes use + type #optional-id followed by descriptor fields in lexicographic order; indent children by exactly two spaces per level.',
    'Ordinary property values are compact JSON literals. Declared bindings must use &path and declared actions must use !name; never quote a binding or action marker.',
    'For edits use exact scene IDs only: set #id field=value, unset #id ["field"], remove #id, move #id parent=#id with optional before=#id or after=#id, add #parent with an indented node, or replace #id with an indented node.',
    'If the request cannot be fulfilled, return one line: S0 unsupported reason=<JSON string>. If an exact edit target is unclear, return one line: S0 ambiguous candidates=<JSON string array> question=<JSON string>.',
    'Preserve existing IDs during edits. Never emit typed or fuzzy selectors, catalog identity, comments, blank lines, aliases, JavaScript, HTML, or undeclared fields.',
  ];
  if (format === 'satsuki-ast/1') return [
    'Return exactly one compact JSON object and no prose or markdown.',
    'The object is {"version":"1","root":Node}. Each Node has id and type, plus only fields declared for that type.',
    'Use unique stable ids. Put ordered child nodes in children arrays. Preserve existing ids during edits.',
  ];
  if (format === 'satsuki-edit/1') return [
    'Return exactly one compact JSON object and no prose or markdown.',
    'The object is {"version":"satsuki-edit/1","ops":Operation[]}.',
    'Operations are set {id,props}, unset {id,properties}, insert {parentId,node,beforeId?|afterId?}, remove {id}, or move {id,parentId,beforeId?|afterId?}.',
    'Use actual ids from currentSpec. Do not change id, type, or children with set. Do not remove or move the root.',
  ];
  const planSyntax = [
    'Canonical create plan: {"op":"create","layout"?:string,"title"?:string,"columns"?:integer,"ratio"?:number[],"items":Node[]}.',
    'Canonical edit plan: {"op":"edit","actions":Action[]} with at least one action.',
    'Node is {"type":string,"id"?:string,"repeat"?:integer,"labels"?:string[],"items"?:Node[],...descriptorFields}; items is allowed only for ordered-child types.',
    'Selector is exactly {"id":string} or {"type":string,"label"?:string,"text"?:string,"scopeId"?:string,"cardinality":"one"|"all"|"index","index"?:integer}. Typed selectors use exact case-sensitive matches; index is zero-based and only valid with cardinality index.',
    'Edit actions are set {"action":"set","target":Selector,"props":object}, unset {"action":"unset","target":{"id":string},"properties":string[]}, remove {"action":"remove","target":Selector}, add {"action":"add","parent":Selector,"items":Node[],"beforeId"?:string,"afterId"?:string}, move {"action":"move","target":{"id":string},"parent":{"id":string},"beforeId"?:string,"afterId"?:string}, or replace {"action":"replace","target":Selector,"item":Node}.',
    'Set props must be nonempty descriptor-declared properties, bindings, or events and cannot contain id, type, children, or items. Unset removes only present optional descriptor fields. Move requires exact id selectors and preserves the entire node. Add and move accept at most one anchor. Replace must expand to one node.',
    'Canonical plans do not use legacy aliases or selector strings. Do not combine a binding with its descriptor value property.',
  ];
  if (format === 'satsuki-ir/1') return [
    'Return exactly one compact JSON object and no prose or markdown.',
    isEdit ? 'Return an edit plan {"op":"edit","actions":Action[]}.' : 'Return a create plan {"op":"create","layout":Layout,"title":string,"items":Node[]}.',
    'Use only descriptor-qualified types, properties, bindings, and actions. Do not invent semantic aliases.',
    ...planSyntax,
  ];
  return [
    'Return exactly one compact JSON object and no prose or markdown.',
    'The object is {"version":"satsuki-response/1","kind":"create"|"edit"|"unsupported"|"ambiguous","catalog":{"id":string,"revision":integer},...}.',
    'For create/edit include plan. For unsupported include reason. For ambiguous include question and candidates.',
    'Echo the supplied catalog identity exactly and use only descriptor-qualified vocabulary.',
    ...planSyntax,
  ];
}

function normalizeExamples(examples) {
  if (examples === undefined) return [];
  if (!Array.isArray(examples)) throw new TypeError('examples must be an array');
  return examples.flatMap((example) => {
    if (!example || typeof example !== 'object' || Array.isArray(example)) throw new TypeError('Each prompt example must be an object');
    const user = typeof example.user === 'string' ? example.user : JSON.stringify(example.user);
    const assistant = typeof example.assistant === 'string' ? example.assistant : JSON.stringify(example.assistant);
    if (!user || !assistant) throw new TypeError('Each prompt example requires user and assistant values');
    return [{ role: 'user', content: user }, { role: 'assistant', content: assistant }];
  });
}

export function buildMessages({ request, data, state, currentSpec, capabilities, format, recipes, examples,
  promptProfile, capabilityTypes } = {}) {
  const effectivePromptProfile = promptProfile ?? 'default';
  if (typeof request !== 'string' || !request.trim()) throw new TypeError('request must be a non-empty string');
  const validation = validateCapabilitySnapshot(capabilities);
  if (!validation.valid) throw new TypeError(`Invalid prompt capabilities: ${validation.errors.join('; ')}`);
  if (!FORMATS.has(format) || (format !== 'satsuki-model/0' && !capabilities.formats.includes(format))) throw new RangeError(`Unsupported prompt format: ${format}`);
  if (!PROMPT_PROFILES.has(effectivePromptProfile)) throw new RangeError(`Unsupported prompt profile: ${effectivePromptProfile}`);
  if (effectivePromptProfile === 'default' && capabilityTypes !== undefined) throw new TypeError('capabilityTypes requires promptProfile compact-en-v1');
  if (effectivePromptProfile === 'compact-en-v1' && !COMPACT_FORMATS.has(format)) throw new RangeError(`Prompt profile compact-en-v1 does not support format: ${format}`);
  const isEdit = currentSpec !== undefined && currentSpec !== null;
  if (recipes !== undefined) {
    const recipeValidation = validatePlanRecipes(recipes, capabilities);
    if (!recipeValidation.valid) throw new TypeError(`Invalid prompt plan recipes: ${recipeValidation.errors.join('; ')}`);
  }
  let system;
  if (effectivePromptProfile === 'compact-en-v1') {
    const selection = compactSelection({ capabilityTypes, capabilities, recipes, currentSpec });
    const compactRecipes = compactRecipeVocabulary(recipes, selection, isEdit);
    system = [...compactFormatInstructions(format, isEdit),
      'Obey limits. Read bindings resolve data before host/local state; writable bindings resolve host/local state only. Use only listed binding paths and action names. Never combine a binding with its descriptor value field.',
      'Recipe keys: a=astType,p=properties,c=children,h=titleChild,d=defaults,b=binding,o=output,l=label,r=repeat,e=event,q=bindingRequired; layout keys: r=rootType,h=titleChild,t=titleType,p=titleProperty,c=columnsProperty,d=defaultColumns,o=output,a=arity,q=ratioProperty,x=legacyItemFields. Capability type fields list exact descriptor properties.',
      ...(compactRecipes ? [`Recipes=${canonicalJson(compactRecipes)}.`] : []),
      `Capabilities=${JSON.stringify(compactCapabilityVocabulary(capabilities, selection.selected))}.`].join(' ');
  } else {
    const planInstructions = recipes && ['satsuki-ir/1', 'satsuki-response/1', 'satsuki-model/0'].includes(format)
      ? [`Plan recipe vocabulary: ${canonicalJson({
        version: recipes.version,
        defaultLayout: recipes.defaultLayout,
        layouts: recipes.layouts,
        types: recipes.types,
      })}`] : [];
    system = [...formatInstructions(format, isEdit),
      'Respect the supplied limits. Never emit JavaScript, expressions, event handlers, HTML, or undeclared fields.',
      'Read bindings resolve data first, then host/local state. Writable bindings resolve host/local state only. Never infer new host bindings or action permissions.',
      ...planInstructions,
      `Capabilities: ${JSON.stringify(capabilityVocabulary(capabilities))}`].join(' ');
  }
  const context = {
    request: request.trim(),
    data: data === undefined ? {} : data,
    actions: Object.keys(capabilities.actions),
    state: state === undefined ? {} : state,
  };
  if (isEdit) context.currentSpec = currentSpec;
  return [{ role: 'system', content: system }, ...normalizeExamples(examples), { role: 'user', content: JSON.stringify(context) }];
}

export function parseModelOutput(output) {
  if (typeof output !== 'string') throw new TypeError('Model output must be a string');
  const trimmed = output.trim();
  let source = trimmed;
  if (trimmed.startsWith('```')) {
    const match = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
    if (!match) throw new SyntaxError('Malformed or truncated JSON fence');
    source = match[1].trim();
  }
  if (!source.startsWith('{') || !source.endsWith('}')) throw new SyntaxError('Expected one complete JSON object');
  let value;
  try { value = JSON.parse(source); } catch (error) { throw new SyntaxError(`Invalid JSON: ${error.message}`); }
  rejectDuplicateKeys(source);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError('Root output must be an object');
  if (value.op === 'create' || value.op === 'edit') return value;
  if (value.version === 'satsuki-edit/1' || value.version === 'satsuki-response/1') return value;
  if (Object.keys(value).some((key) => key !== 'version' && key !== 'root')) throw new SyntaxError('Unsupported top-level property');
  if (value.version !== '1') throw new SyntaxError('Unsupported or missing schema version');
  if (!value.root || typeof value.root !== 'object' || Array.isArray(value.root)) throw new SyntaxError('Missing root node object');
  return value;
}
