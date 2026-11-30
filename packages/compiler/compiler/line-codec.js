import {deriveLineSyntax,LINE_EDIT_ACTIONS,LINE_TEXT_FIELDS,LINE_GRAMMAR_LIMITS,LINE_PLAN_VERSION} from '@satsuki/ir/contracts/line-grammar.js';
/** Native canonical line codec. Syntax compatible with satsuki-compact-plan/1; not S0. */
import { validateCapabilitySnapshot, validatePropertyValue, assertJsonData, canonicalJson } from '@satsuki/ir/contracts/capabilities.js';
import { validatePlanRecipes } from '@satsuki/ir/contracts/recipes.js';
import { parseResponseEnvelope } from '@satsuki/ir/contracts/response.js';
import { SatsukiCompiler } from './index.js';
export const LINE_CODEC_VERSION = 'satsuki-compact-plan-line/1';
export const COMPACT_PLAN_VERSION = LINE_PLAN_VERSION;

/** @typedef {'exact-v1'|'intent-v2'} ReferenceQueryMode */
/**
 * Item assignments may be permuted with assignmentOrder: 'any'. JSON member
 * order and lexical spelling remain canonical; serialize always canonicalizes.
 * @param {{
 *   capabilities: any,
 *   recipes: any,
 *   qualification?: {types: string[], layouts: string[]},
 *   referenceQueries?: ReferenceQueryMode,
 *   assignmentOrder?: 'canonical'|'any',
 *   maxSourceBytes?: number
 * }} [options]
 */
export function createLineCodec({ capabilities, recipes, qualification, referenceQueries, assignmentOrder = 'canonical', maxSourceBytes = 65536 } = {}) {
  if (!['canonical','any'].includes(assignmentOrder)) throw new TypeError('assignmentOrder must be canonical or any');
  if (referenceQueries !== undefined && !['exact-v1','intent-v2'].includes(referenceQueries)) throw new TypeError('referenceQueries must be exact-v1 or intent-v2 when provided');
  const queriesEnabled = referenceQueries === 'exact-v1' || referenceQueries === 'intent-v2';
  if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1 || maxSourceBytes > 65536) throw new TypeError('maxSourceBytes must be an integer from 1 through 65536');
  const valid = validateCapabilitySnapshot(capabilities);
  if (!valid.valid) throw new TypeError(`Invalid line capabilities: ${valid.errors.join('; ')}`);
  const recipeValid = validatePlanRecipes(recipes, capabilities);
  if (!recipeValid.valid) throw new TypeError(`Invalid line recipes: ${recipeValid.errors.join('; ')}`);
  capabilities = structuredClone(capabilities); recipes = structuredClone(recipes);
  const COMPACT_PLAN_CONTRACT = deriveLineSyntax({capabilities,recipes,qualification});
const COMMON_PLAN_KEYS = new Set(['version', 'outcome']);
const CREATE_PLAN_KEYS = new Set([...COMMON_PLAN_KEYS, 'layout', 'items']);
const EDIT_PLAN_KEYS = new Set([...COMMON_PLAN_KEYS, 'actions']);
const AMBIGUOUS_PLAN_KEYS = new Set([...COMMON_PLAN_KEYS, 'question', 'candidates']);
const UNSUPPORTED_PLAN_KEYS = new Set([...COMMON_PLAN_KEYS, 'reason']);
const ITEM_KEYS = new Set([
  'type', ...Object.values(COMPACT_PLAN_CONTRACT.types).flatMap(type => type.fields),
]);
const IDENTIFIER = /^[a-z][a-z0-9-]{0,31}$/;
const REFERENCE = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
const LAYOUTS = new Set(Object.keys(COMPACT_PLAN_CONTRACT.layouts));
const COMPONENTS = new Set(Object.keys(COMPACT_PLAN_CONTRACT.types));
const MAX_DEPTH = LINE_GRAMMAR_LIMITS.maxDepth;
const MAX_ITEMS = LINE_GRAMMAR_LIMITS.maxItems;
const MAX_REPEAT = LINE_GRAMMAR_LIMITS.maxRepeat;
const MAX_TEXT = LINE_GRAMMAR_LIMITS.maxText;
  const MAX_VALUE_DEPTH = LINE_GRAMMAR_LIMITS.maxValueDepth;
  const MAX_ARRAY_ITEMS = LINE_GRAMMAR_LIMITS.maxArrayItems;
  const MAX_OBJECT_PROPERTIES = LINE_GRAMMAR_LIMITS.maxObjectProperties;
const MAX_ACTIONS = LINE_GRAMMAR_LIMITS.maxActions;
const MAX_EXPANDED_OPERATIONS = LINE_GRAMMAR_LIMITS.maxExpandedOperations;
const MAX_PROPERTIES = LINE_GRAMMAR_LIMITS.maxProperties;
const CANONICAL_EDIT_ACTIONS = new Set(LINE_EDIT_ACTIONS);
const PROPERTY_NAME = /^[a-z][A-Za-z0-9]{0,31}$/;

class PlanCodecError extends TypeError {
  constructor(code, message, path = '$') {
    super(`${path}: ${message}`);
    this.name = 'PlanCodecError';
    this.code = code;
    this.path = path;
  }
}

function fail(code, message, path = '$') {
  throw new PlanCodecError(code, message, path);
}

function plainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('unknown_field', `unknown field ${JSON.stringify(key)}`, `${path}.${key}`);
  }
}

function identifier(value, path) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    fail('invalid_identifier', 'expected a lowercase ASCII identifier', path);
  }
  return value;
}

function reference(value, path) {
  if (typeof value !== 'string' || !REFERENCE.test(value)) {
    fail('invalid_reference', 'expected a bounded binding/action reference', path);
  }
  return value;
}

function text(value, path) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT) {
    fail('invalid_text', `expected non-empty text of at most ${MAX_TEXT} UTF-16 code units`, path);
  }
  return value;
}

 function boundedJsonValue(value, path, depth = 0) {
   if (typeof value === 'string') {
     if (value.length > MAX_TEXT) fail('invalid_setting', `string exceeds ${MAX_TEXT} UTF-16 code units`, path);
     return;
   }
   if (value === null || typeof value === 'boolean') return;
   if (typeof value === 'number') {
     if (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value)) {
       fail('invalid_setting', 'number must be finite safe JSON data', path);
     }
     return;
   }
   if (depth >= MAX_VALUE_DEPTH) fail('invalid_setting', `JSON nesting exceeds ${MAX_VALUE_DEPTH}`, path);
   if (Array.isArray(value)) {
     if (value.length > MAX_ARRAY_ITEMS) fail('invalid_setting', `array exceeds ${MAX_ARRAY_ITEMS} items`, path);
     value.forEach((item, index) => boundedJsonValue(item, `${path}[${index}]`, depth + 1));
     return;
   }
   if (plainObject(value)) {
     const keys = Object.keys(value);
     if (keys.length > MAX_OBJECT_PROPERTIES) fail('invalid_setting', `object exceeds ${MAX_OBJECT_PROPERTIES} properties`, path);
     for (const key of keys) boundedJsonValue(value[key], `${path}.${key}`, depth + 1);
     return;
   }
   fail('invalid_setting', 'expected finite plain JSON data', path);
 }

 function createProperty(metadata, value, path) {
   boundedJsonValue(value, path);
   const errors = validatePropertyValue(value, metadata.schema, path);
   if (errors.length) fail('invalid_setting', errors.join('; '), path);
   return structuredClone(value);
 }

function normalizeItem(value, path, depth, budget, { allowRepeat = true } = {}) {
  if (!plainObject(value)) fail('invalid_item', 'expected an item object', path);
  if (depth > MAX_DEPTH) fail('depth_limit', `item nesting exceeds ${MAX_DEPTH}`, path);
  budget.count += 1;
  if (budget.count > MAX_ITEMS) fail('item_limit', `plan exceeds ${MAX_ITEMS} item declarations`, path);
  exactKeys(value, ITEM_KEYS, path);

  const type = identifier(value.type, `${path}.type`);
  if (!COMPONENTS.has(type)) fail('unsupported_component', `unsupported component ${JSON.stringify(type)}`, `${path}.type`);
  const contract = COMPACT_PLAN_CONTRACT.types[type];
  if (Object.hasOwn(value, 'repeat') && (!allowRepeat || !contract.repeat)) {
    fail('invalid_repeat', `repeat is unsupported for component ${JSON.stringify(type)} in this position`, `${path}.repeat`);
  }
  const allowedFields = new Set(contract.fields);
  for (const key of Object.keys(value)) {
     if (key !== 'type' && !allowedFields.has(key)) {
      fail('unsupported_field', `${key} is unsupported for component ${JSON.stringify(type)}`, `${path}.${key}`);
    }
  }
  const normalized = { type };
   for (const key of contract.fields) {
     if (!Object.hasOwn(value, key) || key === 'items') continue;
     const metadata = contract.fieldMetadata[key];
     if (metadata.encoding === 'integer') {
       if (!Number.isSafeInteger(value[key]) || value[key] < 2 || value[key] > MAX_REPEAT) {
         fail('invalid_repeat', `repeat must be an integer from 2 through ${MAX_REPEAT}`, `${path}.${key}`);
       }
       normalized[key] = value[key];
     } else if (metadata.encoding === 'reference') normalized[key] = reference(value[key], `${path}.${key}`);
     else if (metadata.schema?.$ref === 'node') {
       normalized[key] = normalizeItem(value[key], `${path}.${key}`, depth + 1, budget, { allowRepeat: false });
     } else if (LINE_TEXT_FIELDS.includes(key)) normalized[key] = text(value[key], `${path}.${key}`);
     else normalized[key] = createProperty(metadata, value[key], `${path}.${key}`);
   }
  if (normalized.label !== undefined && normalized.prefix !== undefined) {
    fail('conflicting_label', 'label and prefix are mutually exclusive', path);
  }
  if (normalized.prefix !== undefined && normalized.repeat === undefined) {
    fail('orphan_label_prefix', 'prefix requires repeat', `${path}.prefix`);
  }
  const astType = recipes.types[type]?.astType ?? type;
  const valueProperty = capabilities.types[astType]?.bindings?.bind?.valueProperty;
  if (normalized.bind !== undefined && valueProperty && Object.hasOwn(normalized, valueProperty)) {
    fail('binding_conflict', `${path} combines binding and literal value`, `${path}.bind`);
  }
   if (Object.hasOwn(value, 'items') && contract.fieldMetadata.items?.kind === 'children') {
    if (!Array.isArray(value.items) || value.items.length === 0) {
      fail('invalid_items', 'items must be a non-empty array', `${path}.items`);
    }
    if (!contract.children) fail('invalid_container', 'only qualified containers may contain items', `${path}.items`);
    normalized.items = value.items.map((item, index) => normalizeItem(item, `${path}.items[${index}]`, depth + 1, budget));
   } else if (Object.hasOwn(value, 'items')) {
     normalized.items = createProperty(contract.fieldMetadata.items, value.items, `${path}.items`);
  }
  return normalized;
}

function exactQuery(value, path) {
  if (!plainObject(value)) fail('invalid_selector', 'expected an exact reference query object', path);
  exactKeys(value, new Set(['type', 'label', 'text', 'scopeId']), path);
  const keys = Object.keys(value);
  if (typeof value.type !== 'string' || !COMPONENTS.has(value.type)) fail('invalid_selector', 'query type must be a supported component', `${path}.type`);
  if (Number(Object.hasOwn(value, 'label')) + Number(Object.hasOwn(value, 'text')) !== 1) fail('invalid_selector', 'query requires exactly one of label or text', path);
  const result = { type: value.type };
  if (Object.hasOwn(value, 'label')) result.label = text(value.label, `${path}.label`);
  if (Object.hasOwn(value, 'text')) result.text = text(value.text, `${path}.text`);
  if (Object.hasOwn(value, 'scopeId')) result.scopeId = reference(value.scopeId, `${path}.scopeId`);
  return result;
}

function exactIdSelector(value, path) {
  if (queriesEnabled && plainObject(value) && Object.keys(value).length === 1 && Object.hasOwn(value, 'query')) {
    return { query: exactQuery(value.query, `${path}.query`) };
  }
  if (!plainObject(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'id')) {
    fail('invalid_selector', 'expected an exact typed selector {id}', path);
  }
  return { id: reference(value.id, `${path}.id`) };
}

function propertyName(value, path) {
  if (typeof value !== 'string' || !PROPERTY_NAME.test(value) || ['id', 'type', 'children'].includes(value)) {
    fail('invalid_property', 'expected an editable ASCII property name', path);
  }
  return value;
}

function propertyValue(value, path) {
   try { boundedJsonValue(value, path); }
   catch (error) {
     if (error instanceof PlanCodecError) fail('invalid_property_value', error.message.slice(error.message.indexOf(': ') + 2), path);
     throw error;
   }
   return structuredClone(value);
}

function normalizeProps(value, path) {
  if (!plainObject(value)) fail('invalid_properties', 'expected a property object', path);
  const keys = Object.keys(value).sort();
  if (keys.length < 1 || keys.length > MAX_PROPERTIES) {
    fail('invalid_properties', `expected 1 through ${MAX_PROPERTIES} properties`, path);
  }
  return Object.fromEntries(keys.map(key => [propertyName(key, `${path}.${key}`), propertyValue(value[key], `${path}.${key}`)]));
}

function normalizeAction(value, path, budget) {
  if (!plainObject(value)) fail('invalid_action', 'expected an action object', path);
  if (!CANONICAL_EDIT_ACTIONS.has(value.action)) fail('invalid_action', 'unsupported edit action', `${path}.action`);
  const keys = {
    set: new Set(['action', 'target', 'props']),
    unset: new Set(['action', 'target', 'properties']),
    remove: new Set(['action', 'target']),
    add: new Set(['action', 'parent', 'items', 'beforeId', 'afterId', 'referenceAnchor']),
    move: new Set(['action', 'target', 'parent', 'beforeId', 'afterId', 'parentOf']),
    replace: new Set(['action', 'target', 'item']),
  }[value.action];
  exactKeys(value, keys, path);
  const normalized = { action: value.action };
  if (['set', 'unset', 'remove', 'move', 'replace'].includes(value.action)) {
    normalized.target = exactIdSelector(value.target, `${path}.target`);
  }
  if (['add', 'move'].includes(value.action)) normalized.parent = exactIdSelector(value.parent, `${path}.parent`);
  if (normalized.target?.query && ['unset', 'replace'].includes(value.action)) {
    fail('invalid_selector', `query targets are unsupported for ${value.action}`, `${path}.target`);
  }
  if (value.action === 'add' && normalized.parent?.query && value.referenceAnchor !== 'after') {
    fail('invalid_selector', 'query parents require insert-after syntax', `${path}.parent`);
  }
  if (value.action === 'move' && (normalized.target?.query || normalized.parent?.query)
      && !(value.parentOf === true && normalized.target?.query && normalized.parent?.query)) {
    fail('invalid_selector', 'query moves require query target and heading parent-of query', path);
  }
  if (Object.hasOwn(value, 'referenceAnchor')) {
    if (!queriesEnabled || value.action !== 'add' || value.referenceAnchor !== 'after' || !value.parent?.query) fail('invalid_anchor', 'referenceAnchor is only valid for exact-v1 insert-after queries', `${path}.referenceAnchor`);
    normalized.referenceAnchor = 'after';
  }
  if (Object.hasOwn(value, 'parentOf')) {
    if (!queriesEnabled || value.action !== 'move' || value.parentOf !== true || !value.parent?.query || value.parent.query.type !== 'heading') fail('invalid_parent', 'parentOf requires an exact-v1 heading query', `${path}.parentOf`);
    normalized.parentOf = true;
  }
  if (Object.hasOwn(value, 'beforeId') && Object.hasOwn(value, 'afterId')) {
    fail('invalid_anchor', 'beforeId and afterId are mutually exclusive', path);
  }
  if (Object.hasOwn(value, 'beforeId')) normalized.beforeId = reference(value.beforeId, `${path}.beforeId`);
  if (Object.hasOwn(value, 'afterId')) normalized.afterId = reference(value.afterId, `${path}.afterId`);
  if (value.action === 'set') normalized.props = normalizeProps(value.props, `${path}.props`);
  if (value.action === 'unset') {
    if (!Array.isArray(value.properties) || value.properties.length < 1 || value.properties.length > MAX_PROPERTIES) {
      fail('invalid_properties', `expected 1 through ${MAX_PROPERTIES} property names`, `${path}.properties`);
    }
    normalized.properties = value.properties.map((name, index) => propertyName(name, `${path}.properties[${index}]`)).sort();
    if (new Set(normalized.properties).size !== normalized.properties.length) {
      fail('invalid_properties', 'property names must be unique', `${path}.properties`);
    }
  }
  if (value.action === 'add') {
    if (!Array.isArray(value.items) || value.items.length === 0) fail('invalid_items', 'items must be non-empty', `${path}.items`);
    normalized.items = value.items.map((item, index) => normalizeItem(item, `${path}.items[${index}]`, 1, budget));
    budget.operations += normalized.items.reduce((count, item) => count + (item.repeat ?? 1), 0);
  } else {
    budget.operations += value.action === 'replace' ? 2 : 1;
  }
  if (value.action === 'replace') normalized.item = normalizeItem(value.item, `${path}.item`, 1, budget, { allowRepeat: false });
  return normalized;
}

/** Validate and return a detached object with the one canonical key order. */
function normalizePlan(value) {
  if (!plainObject(value)) fail('invalid_plan', 'expected a plan object');
  if (value.version !== COMPACT_PLAN_VERSION) {
    fail('invalid_version', `expected version ${JSON.stringify(COMPACT_PLAN_VERSION)}`, '$.version');
  }
  if (value.outcome === 'create') {
    exactKeys(value, CREATE_PLAN_KEYS, '$');
    const layout = identifier(value.layout, '$.layout');
    if (!LAYOUTS.has(layout)) fail('unsupported_layout', `unsupported layout ${JSON.stringify(layout)}`, '$.layout');
    const normalized = { version: COMPACT_PLAN_VERSION, outcome: 'create', layout };
    if (!Array.isArray(value.items) || value.items.length === 0) {
      fail('invalid_items', 'items must be a non-empty array', '$.items');
    }
    const budget = { count: 0 };
    normalized.items = value.items.map((item, index) => normalizeItem(item, `$.items[${index}]`, 1, budget));
    return normalized;
  }
  if (value.outcome === 'edit') {
    exactKeys(value, EDIT_PLAN_KEYS, '$');
    if (!Array.isArray(value.actions) || value.actions.length < 1 || value.actions.length > MAX_ACTIONS) {
      fail('invalid_actions', `actions must contain 1 through ${MAX_ACTIONS} entries`, '$.actions');
    }
    const budget = { count: 0, operations: 0 };
    const normalized = {
      version: COMPACT_PLAN_VERSION,
      outcome: 'edit',
      actions: value.actions.map((action, index) => normalizeAction(action, `$.actions[${index}]`, budget)),
    };
    if (budget.operations > MAX_EXPANDED_OPERATIONS) {
      fail('resource_limit', `edit expands beyond ${MAX_EXPANDED_OPERATIONS} production operations`, '$.actions');
    }
    return normalized;
  }
  if (value.outcome === 'ambiguous') {
    exactKeys(value, AMBIGUOUS_PLAN_KEYS, '$');
    const normalized = {
      version: COMPACT_PLAN_VERSION,
      outcome: 'ambiguous',
      question: text(value.question, '$.question'),
    };
    if (!Array.isArray(value.candidates) || value.candidates.length < 2 || value.candidates.length > 8) {
      fail('invalid_candidates', 'candidates must contain 2 through 8 references', '$.candidates');
    }
    normalized.candidates = value.candidates.map((candidate, index) => reference(candidate, `$.candidates[${index}]`));
    if (new Set(normalized.candidates).size !== normalized.candidates.length) {
      fail('invalid_candidates', 'candidates must be unique', '$.candidates');
    }
    return normalized;
  }
  if (value.outcome === 'unsupported') {
    exactKeys(value, UNSUPPORTED_PLAN_KEYS, '$');
    return {
      version: COMPACT_PLAN_VERSION,
      outcome: 'unsupported',
      reason: text(value.reason, '$.reason'),
    };
  }
  fail('invalid_outcome', 'expected outcome create, edit, ambiguous, or unsupported', '$.outcome');
}

 function lowerRecipeItem(item) {
   const recipe = recipes.types[item.type];
   const contract = COMPACT_PLAN_CONTRACT.types[item.type];
   const astType = recipe.astType ?? item.type;
   const lowered = { type: astType, ...(structuredClone(recipe.output ?? {})) };
   for (const [key, value] of Object.entries(item)) {
     if (['type', 'items', 'title'].includes(key)) continue;
     const metadata = contract.fieldMetadata[key];
     lowered[key] = metadata?.schema?.$ref === 'node' ? lowerRecipeItem(value) : structuredClone(value);
   }
   if (contract.fieldMetadata.items?.kind === 'children' && Object.hasOwn(item, 'items')) {
     lowered.items = item.items.map(lowerRecipeItem);
   } else if (Object.hasOwn(item, 'items')) lowered.items = structuredClone(item.items);
   if (recipe.titleChild && Object.hasOwn(item, 'title')) {
     const title = { type: recipe.titleChild.type, [recipe.titleChild.property]: item.title };
     lowered.items = [title, ...(lowered.items ?? [])];
   } else if (Object.hasOwn(item, 'title')) lowered.title = item.title;
   return lowered;
 }

 function lowerRecipePlan(plan) {
   if (plan.outcome === 'create') return { ...plan, items: plan.items.map(lowerRecipeItem) };
   if (plan.outcome !== 'edit') return plan;
   return { ...plan, actions: plan.actions.map(action => {
     if (action.action === 'add') return { ...action, items: action.items.map(lowerRecipeItem) };
     if (action.action === 'replace') return { ...action, item: lowerRecipeItem(action.item) };
     return action;
   }) };
 }

function quote(value) {
  return JSON.stringify(value);
}

function encodeJson(plan) {
  return JSON.stringify(plan);
}

 const TEXT_FIELDS = new Set(LINE_TEXT_FIELDS);

function encodeLineItem(item, depth, output) {
  const fields = [];
   const contract = COMPACT_PLAN_CONTRACT.types[item.type];
   for (const key of contract.fields) {
    if (!Object.hasOwn(item, key)) continue;
     const metadata = contract.fieldMetadata[key];
     if (metadata.encoding === 'children') continue;
     const value = metadata.encoding === 'json' ? canonicalJson(item[key]) : String(item[key]);
    fields.push(`${key}=${value}`);
  }
  output.push(`${'  '.repeat(depth)}${item.type}${fields.length ? ` ${fields.join(' ')}` : ''}`);
   if (contract.fieldMetadata.items?.encoding === 'children') {
     for (const child of item.items ?? []) encodeLineItem(child, depth + 1, output);
   }
}

function encodeLineAction(action, output) {
  const query = selector => JSON.stringify(selector.query);
  if (action.action === 'set' && action.target.query) {
     output.push(`set ${query(action.target)} ${Object.entries(action.props).map(([key, value]) => `${key}=${canonicalJson(value)}`).join(' ')}`);
   } else if (action.action === 'set') output.push(`set ${action.target.id} ${canonicalJson(action.props)}`);
  else if (action.action === 'unset') output.push(`unset ${action.target.id} ${action.properties.join(' ')}`);
  else if (action.action === 'remove') output.push(`remove ${action.target.query ? query(action.target) : action.target.id}`);
  else if (action.action === 'move') {
    if (action.parentOf) {
      output.push(`move ${query(action.target)} into-parent-of ${query(action.parent)}`);
      return;
    }
    const anchor = action.beforeId !== undefined ? ` before ${action.beforeId}`
      : action.afterId !== undefined ? ` after ${action.afterId}` : '';
    output.push(`move ${action.target.id} ${action.parent.id}${anchor}`);
  } else if (action.action === 'add') {
    if (action.referenceAnchor === 'after') {
      output.push(`insert after ${query(action.parent)}`);
      for (const item of action.items) encodeLineItem(item, 1, output);
      return;
    }
    const anchor = action.beforeId !== undefined ? ` before ${action.beforeId}`
      : action.afterId !== undefined ? ` after ${action.afterId}` : '';
    output.push(`add ${action.parent.id}${anchor}`);
    for (const item of action.items) encodeLineItem(item, 1, output);
  } else {
    output.push(`replace ${action.target.id}`);
    encodeLineItem(action.item, 1, output);
  }
}

function readJsonToken(source, start, lineNumber) {
  const opening = source[start];
  if (!['{', '[', '"', '-', 't', 'f', 'n'].includes(opening) && !/[0-9]/u.test(opening ?? '')) {
    fail('syntax', 'expected a JSON value', `line:${lineNumber}`);
  }
  let inString = false, escaped = false, objectDepth = 0, arrayDepth = 0, end = start;
  for (; end < source.length; end += 1) {
    const character = source[end];
    if (inString) {
      if (!escaped && character === '"') {
        inString = false;
        if (objectDepth === 0 && arrayDepth === 0) { end += 1; break; }
      }
      if (!escaped && character === '\\') escaped = true;
      else escaped = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') objectDepth += 1;
    else if (character === '}') objectDepth -= 1;
    else if (character === '[') arrayDepth += 1;
    else if (character === ']') arrayDepth -= 1;
    if (!inString && objectDepth === 0 && arrayDepth === 0 && (end > start || !['{', '[', '"'].includes(opening))) {
      if (end + 1 === source.length || source[end + 1] === ' ') { end += 1; break; }
    }
  }
  const token = source.slice(start, end);
  let value;
  try { value = JSON.parse(token); } catch (error) { fail('syntax', error.message, `line:${lineNumber}`); }
  return { value, end };
}

function parseQueryAt(source, start, lineNumber) {
  const parsed = readJsonToken(source, start, lineNumber);
  return { selector: { query: parsed.value }, end: parsed.end };
}

function parsePropertyAssignments(source, start, lineNumber) {
  const props = {};
  let cursor = start;
  while (cursor < source.length) {
    const match = /^([a-z][A-Za-z0-9]{0,31})=/u.exec(source.slice(cursor));
    if (!match || Object.hasOwn(props, match[1])) fail('syntax', 'invalid or duplicate property assignment', `line:${lineNumber}`);
    cursor += match[0].length;
    const parsed = readJsonToken(source, cursor, lineNumber);
    props[match[1]] = parsed.value;
    cursor = parsed.end;
    if (cursor < source.length) {
      if (source[cursor] !== ' ') fail('syntax', 'properties must be separated by one space', `line:${lineNumber}`);
      cursor += 1;
    }
  }
  return props;
}

function encodeLine(plan) {
  const output = [`${COMPACT_PLAN_VERSION} ${plan.outcome}${plan.outcome === 'create' ? ` ${plan.layout}` : ''}`];
  if (plan.outcome === 'create') for (const item of plan.items) encodeLineItem(item, 0, output);
  else if (plan.outcome === 'edit') for (const action of plan.actions) encodeLineAction(action, output);
  else if (plan.outcome === 'ambiguous') {
    output.push(`question ${quote(plan.question)}`);
    for (const candidate of plan.candidates) output.push(`candidate ${candidate}`);
  } else output.push(`reason ${quote(plan.reason)}`);
  output.push('end');
  return output.join('\n');
}

 function parseLineFields(type, source, lineNumber) {
  const result = {};
   const contract = COMPACT_PLAN_CONTRACT.types[type];
   if (!contract) fail('unsupported_component', `unsupported component ${JSON.stringify(type)}`, `line:${lineNumber}`);
  let cursor = 0;
  while (cursor < source.length) {
     const match = /^([a-z][A-Za-z0-9]{0,31})=/u.exec(source.slice(cursor));
     if (!match) fail('syntax', 'invalid line field', `line:${lineNumber}`);
    const key = match[1];
    if (Object.hasOwn(result, key)) fail('syntax', `duplicate field ${key}`, `line:${lineNumber}`);
     const metadata = contract.fieldMetadata[key];
     if (!metadata || metadata.encoding === 'children') fail('syntax', `unsupported field ${key}`, `line:${lineNumber}`);
    cursor += match[0].length;
     if (TEXT_FIELDS.has(key)) {
      if (source[cursor] !== '"') fail('syntax', `${key} must use a JSON string`, `line:${lineNumber}`);
      let end = cursor + 1;
      let escaped = false;
      for (; end < source.length; end += 1) {
        const character = source[end];
        if (!escaped && character === '"') break;
        if (!escaped && character === '\\') escaped = true;
        else escaped = false;
      }
      if (end >= source.length) fail('syntax', 'unterminated JSON string', `line:${lineNumber}`);
      const token = source.slice(cursor, end + 1);
      try { result[key] = JSON.parse(token); } catch (error) { fail('syntax', error.message, `line:${lineNumber}`); }
      cursor = end + 1;
     } else if (metadata.encoding === 'json') {
      const parsed = readJsonToken(source, cursor, lineNumber);
      result[key] = parsed.value;
      cursor = parsed.end;
    } else {
      const end = source.indexOf(' ', cursor);
      const token = source.slice(cursor, end < 0 ? source.length : end);
      result[key] = key === 'repeat' ? Number(token) : token;
      cursor = end < 0 ? source.length : end;
    }
    if (cursor < source.length) {
      if (source[cursor] !== ' ') fail('syntax', 'fields must be separated by one space', `line:${lineNumber}`);
      cursor += 1;
    }
  }
  return result;
}

function parseLineItems(lines, start, end, baseIndent = 0) {
  const items = [];
   const stack = [{ depth: -1, items, children: true }];
  for (let index = start; index < end; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line || /\t/u.test(line)) fail('syntax', 'blank lines and tabs are forbidden', `line:${lineNumber}`);
    const indent = /^ */u.exec(line)[0].length;
    if (indent < baseIndent || (indent - baseIndent) % 2 !== 0) {
      fail('syntax', 'indentation must use pairs of spaces', `line:${lineNumber}`);
    }
    const depth = (indent - baseIndent) / 2;
    if (depth > stack.length - 1) fail('syntax', 'indentation skipped a parent level', `line:${lineNumber}`);
    while (stack.length - 1 > depth) stack.pop();
     if (!stack.at(-1).children) fail('invalid_container', 'only qualified containers may contain indented items', `line:${lineNumber}`);
    const body = line.slice(indent);
    const typeMatch = /^([a-z][a-z0-9-]{0,31})(?: (.*))?$/u.exec(body);
    if (!typeMatch) fail('syntax', 'invalid item line', `line:${lineNumber}`);
     const contract = COMPACT_PLAN_CONTRACT.types[typeMatch[1]];
     if (!contract) fail('unsupported_component', `unsupported component ${JSON.stringify(typeMatch[1])}`, `line:${lineNumber}`);
     const item = { type: typeMatch[1], ...(typeMatch[2] ? parseLineFields(typeMatch[1], typeMatch[2], lineNumber) : {}) };
    stack.at(-1).items.push(item);
     const children = contract.fieldMetadata.items?.encoding === 'children';
     if (children) item.items = [];
     stack.push({ depth, items: children ? item.items : null, children });
  }
  function removeEmpty(nodes) {
    for (const item of nodes) {
       if (COMPACT_PLAN_CONTRACT.types[item.type].fieldMetadata.items?.encoding !== 'children') continue;
       if (item.items.length) removeEmpty(item.items);
       else delete item.items;
    }
  }
  removeEmpty(items);
  return items;
}

function parseLineEdit(lines) {
  const actions = [];
  let index = 1;
  while (index < lines.length - 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line || line.startsWith(' ') || /\t/u.test(line)) fail('syntax', 'expected an edit action', `line:${lineNumber}`);
    const parts = line.split(' ');
    const action = parts[0];
    let parsed;
    if (action === 'set') {
      if (queriesEnabled && line.startsWith('set {')) {
        const target = parseQueryAt(line, 4, lineNumber);
        if (line[target.end] !== ' ') fail('syntax', 'expected query and property assignments', `line:${lineNumber}`);
        parsed = { action, target: target.selector, props: parsePropertyAssignments(line, target.end + 1, lineNumber) };
      } else {
      const match = /^set ([A-Za-z_][A-Za-z0-9_.:-]{0,63}) (\{.*\})$/u.exec(line);
      if (!match) fail('syntax', 'expected set target and JSON properties', `line:${lineNumber}`);
      let props;
      try { props = JSON.parse(match[2]); } catch (error) { fail('syntax', error.message, `line:${lineNumber}`); }
      parsed = { action, target: { id: match[1] }, props };
      }
    } else if (action === 'unset') {
      if (parts.length < 3) fail('syntax', 'expected unset target and properties', `line:${lineNumber}`);
      parsed = { action, target: { id: parts[1] }, properties: parts.slice(2) };
    } else if (action === 'remove') {
      if (queriesEnabled && line.startsWith('remove {')) {
        const target = parseQueryAt(line, 7, lineNumber);
        if (target.end !== line.length) fail('syntax', 'unexpected text after query', `line:${lineNumber}`);
        parsed = { action, target: target.selector };
      } else {
        if (parts.length !== 2) fail('syntax', 'expected remove target', `line:${lineNumber}`);
        parsed = { action, target: { id: parts[1] } };
      }
    } else if (action === 'move') {
      if (queriesEnabled && line.startsWith('move {')) {
        const target = parseQueryAt(line, 5, lineNumber);
        const separator = ' into-parent-of ';
        if (line.slice(target.end, target.end + separator.length) !== separator) fail('syntax', 'expected into-parent-of heading query', `line:${lineNumber}`);
        const parent = parseQueryAt(line, target.end + separator.length, lineNumber);
        if (parent.end !== line.length) fail('syntax', 'unexpected text after query', `line:${lineNumber}`);
        parsed = { action, target: target.selector, parent: parent.selector, parentOf: true };
      } else {
      if (![3, 5].includes(parts.length) || (parts.length === 5 && !['before', 'after'].includes(parts[3]))) {
        fail('syntax', 'expected move target parent and optional anchor', `line:${lineNumber}`);
      }
      parsed = { action, target: { id: parts[1] }, parent: { id: parts[2] } };
      if (parts.length === 5) parsed[`${parts[3]}Id`] = parts[4];
      }
    } else if (action === 'insert' && queriesEnabled) {
      if (!line.startsWith('insert after {')) fail('syntax', 'expected insert after query', `line:${lineNumber}`);
      const anchor = parseQueryAt(line, 13, lineNumber);
      if (anchor.end !== line.length) fail('syntax', 'unexpected text after query', `line:${lineNumber}`);
      let end = index + 1;
      while (end < lines.length - 1 && lines[end].startsWith(' ')) end += 1;
      if (end === index + 1) fail('syntax', 'insert requires indented item data', `line:${lineNumber}`);
      parsed = { action: 'add', parent: anchor.selector, referenceAnchor: 'after', items: parseLineItems(lines, index + 1, end, 2) };
      index = end - 1;
    } else if (action === 'add' || action === 'replace') {
      const valid = action === 'add'
        ? (parts.length === 2 || (parts.length === 4 && ['before', 'after'].includes(parts[2])))
        : parts.length === 2;
      if (!valid) fail('syntax', `invalid ${action} action`, `line:${lineNumber}`);
      let end = index + 1;
      while (end < lines.length - 1 && lines[end].startsWith(' ')) end += 1;
      if (end === index + 1) fail('syntax', `${action} requires indented item data`, `line:${lineNumber}`);
      const items = parseLineItems(lines, index + 1, end, 2);
      parsed = action === 'add'
        ? { action, parent: { id: parts[1] }, items }
        : { action, target: { id: parts[1] }, item: items[0] };
      if (action === 'add' && parts.length === 4) parsed[`${parts[2]}Id`] = parts[3];
      if (action === 'replace' && items.length !== 1) fail('syntax', 'replace requires exactly one item', `line:${lineNumber}`);
      index = end - 1;
    } else fail('syntax', 'unknown edit action', `line:${lineNumber}`);
    actions.push(parsed);
    index += 1;
  }
  return { version: COMPACT_PLAN_VERSION, outcome: 'edit', actions };
}

function parseLine(source) {
  const lines = source.split('\n');
  const header = /^satsuki-compact-plan\/1 (create ([a-z][a-z0-9-]{0,31})|edit|ambiguous|unsupported)$/.exec(lines[0] ?? '');
  if (!header) fail('syntax', 'expected versioned outcome header', 'line:1');
  if (lines.length < 3 || lines.at(-1) !== 'end') fail('syntax', 'expected final end line', `line:${lines.length}`);
  const outcome = header[1].split(' ')[0];
  if (outcome === 'edit') return parseLineEdit(lines);
  if (outcome === 'ambiguous') {
    const question = /^question ("(?:[^"\\]|\\.)*")$/u.exec(lines[1] ?? '');
    if (!question || lines.length < 5) fail('syntax', 'expected question and at least two candidates', 'line:2');
    let parsedQuestion;
    try { parsedQuestion = JSON.parse(question[1]); } catch (error) { fail('syntax', error.message, 'line:2'); }
    const candidates = lines.slice(2, -1).map((line, index) => {
      const match = /^candidate ([A-Za-z_][A-Za-z0-9_.:-]{0,63})$/u.exec(line);
      if (!match) fail('syntax', 'expected candidate reference', `line:${index + 3}`);
      return match[1];
    });
    return { version: COMPACT_PLAN_VERSION, outcome, question: parsedQuestion, candidates };
  }
  if (outcome === 'unsupported') {
    const reason = /^reason ("(?:[^"\\]|\\.)*")$/u.exec(lines[1] ?? '');
    if (!reason || lines.length !== 3) fail('syntax', 'expected exactly one reason line', 'line:2');
    try {
      return { version: COMPACT_PLAN_VERSION, outcome, reason: JSON.parse(reason[1]) };
    } catch (error) { fail('syntax', error.message, 'line:2'); }
  }
  return {
    version: COMPACT_PLAN_VERSION,
    outcome: 'create',
    layout: header[2],
    items: parseLineItems(lines, 1, lines.length - 1),
  };
}


  function checkSource(source) {
    if (typeof source !== 'string' || !source) fail('invalid_source', 'source must be non-empty text');
    if (new TextEncoder().encode(source).byteLength > maxSourceBytes) fail('source_limit', `source exceeds ${maxSourceBytes} UTF-8 bytes`);
  }
  function serialize(value) { assertJsonData(value); const source = encodeLine(normalizePlan(value)); checkSource(source); return source; }
  function orderedItemAssignments(source) {
    const lines = source.split('\n'), create = lines[0].startsWith(`${COMPACT_PLAN_VERSION} create `);
    if (!create && lines[0] !== `${COMPACT_PLAN_VERSION} edit`) return source;
    return lines.map((line, index) => {
      if (index === 0 || index === lines.length - 1 || !create && !line.startsWith('  ')) return line;
      const match = /^( *)([a-z][a-z0-9-]{0,31})(?: (.*))?$/u.exec(line);
      const contract = match && COMPACT_PLAN_CONTRACT.types[match[2]];
      if (!contract || !match[3]) return line;
      const fields = match[3], parts = [];
      let cursor = 0;
      while (cursor < fields.length) {
        const start = cursor, field = /^([a-z][A-Za-z0-9]{0,31})=/u.exec(fields.slice(cursor));
        if (!field) return line;
        const key = field[1], metadata = contract.fieldMetadata[key];
        if (!metadata || metadata.encoding === 'children') return line;
        cursor += field[0].length;
        if (TEXT_FIELDS.has(key) || metadata.encoding === 'json') cursor = readJsonToken(fields, cursor, index + 1).end;
        else {
          const end = fields.indexOf(' ', cursor);
          cursor = end < 0 ? fields.length : end;
        }
        parts.push({ key, raw: fields.slice(start, cursor) });
        if (cursor < fields.length) {
          if (fields[cursor] !== ' ' || cursor + 1 === fields.length) return line;
          cursor += 1;
        }
      }
      parts.sort((a,b) => contract.fields.indexOf(a.key) - contract.fields.indexOf(b.key));
      return `${match[1]}${match[2]} ${parts.map(part => part.raw).join(' ')}`;
    }).join('\n');
  }
  function parse(source) {
    checkSource(source);
    const parsed = parseLine(source); assertJsonData(parsed);
    const plan = normalizePlan(parsed);
    const checkedSource = assignmentOrder === 'any' ? orderedItemAssignments(source) : source;
    if (encodeLine(plan) !== checkedSource) fail('noncanonical', 'source is not canonical line serialization');
    return plan;
  }
  function lower(source, { currentSpec = null } = {}) {
     const plan = lowerRecipePlan(parse(source));
    const envelope = { version:'satsuki-response/1', kind:plan.outcome, catalog:{id:capabilities.catalogId,revision:capabilities.revision} };
    if (plan.outcome === 'create') envelope.plan={op:'create',layout:plan.layout,items:plan.items};
    else if (plan.outcome === 'edit') envelope.plan={op:'edit',actions:plan.actions};
    else if (plan.outcome === 'ambiguous') { envelope.question=plan.question; envelope.candidates=plan.candidates; }
    else envelope.reason=plan.reason;
    const hasQuery = plan.outcome === 'edit' && plan.actions.some(action => action.target?.query || action.parent?.query);
    return hasQuery ? structuredClone(envelope) : parseResponseEnvelope(envelope, { capabilities, currentSpec });
  }
  function compile(source, context = {}) {
    const response = lower(source, context);
    const transaction = response.plan ? new SatsukiCompiler().compileTransaction(response.plan, { ...context, capabilities, recipes, format:'satsuki-response/1', referenceQueries:referenceQueries==='intent-v2'?'exact-v1':referenceQueries }) : null;
    return { response, transaction };
  }
  function compileIntent(source, context = {}) {
    if (referenceQueries !== 'intent-v2') throw new TypeError('compileIntent requires referenceQueries intent-v2');
    const response = lower(source, context);
    if (!response.plan) throw new TypeError('compileIntent requires a create or edit plan');
    return { response, ...new SatsukiCompiler().compileTransactionIntent(response.plan,
      { ...context, capabilities, recipes, format:'satsuki-response/1', referenceQueries }) };
  }
  return Object.freeze({version:LINE_CODEC_VERSION,parse,serialize,lower,compile,compileIntent});
}
