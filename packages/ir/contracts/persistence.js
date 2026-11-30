import { assertJsonData } from './capabilities.js';
import { validateSpec } from './schema.js';

export const SAVED_SCENE_VERSION = 'satsuki-saved-scene/1';

export class SavedSceneError extends TypeError {
  constructor(code, message, path = '$') {
    super(message);
    this.name = 'SavedSceneError';
    this.code = code;
    this.path = path;
  }
}

function fail(code, message, path) { throw new SavedSceneError(code, message, path); }

function exactKeys(value, keys, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_type', `${path}: expected object`, path);
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail('unknown_property', `${path}.${key}: unknown property`, `${path}.${key}`);
  for (const key of keys) if (!Object.hasOwn(value, key)) fail('missing_property', `${path}.${key}: required`, `${path}.${key}`);
}

function boundedJson(value, { maxDepth, maxItems, maxStringLength }, path = '$', depth = 0, budget = { items: 0 }) {
  if (depth > maxDepth) fail('resource_limit', `${path}: maximum depth exceeded`, path);
  budget.items += 1;
  if (budget.items > maxItems) fail('resource_limit', `${path}: item limit exceeded`, path);
  if (typeof value === 'string' && value.length > maxStringLength) fail('resource_limit', `${path}: string limit exceeded`, path);
  if (Array.isArray(value)) value.forEach((item, index) => boundedJson(item, { maxDepth, maxItems, maxStringLength }, `${path}[${index}]`, depth + 1, budget));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
    if (key.length > maxStringLength) fail('resource_limit', `${path}: property name length exceeded`, path);
    boundedJson(item, { maxDepth, maxItems, maxStringLength }, `${path}.${key}`, depth + 1, budget);
  }
}

function parse(input, maxBytes) {
  if (typeof input !== 'string') {
    try { assertJsonData(input); } catch (error) { fail('invalid_json', error.message); }
    const value = structuredClone(input);
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > maxBytes) fail('resource_limit', 'Saved scene byte limit exceeded');
    return value;
  }
  if (new TextEncoder().encode(input).byteLength > maxBytes) fail('resource_limit', 'Saved scene byte limit exceeded');
  let value;
  try { value = JSON.parse(input); } catch (error) { fail('invalid_json', `Invalid saved scene JSON: ${error.message}`); }
  try { assertJsonData(value); } catch (error) { fail('invalid_json', error.message); }
  return value;
}

/**
 * Parse an immutable saved scene. Version/catalog/model mismatches fail closed;
 * migration is deliberately a separate host operation.
 */
export function parseSavedScene(input, {
  catalog,
  model = null,
  validationContext = {},
  maxBytes = 1_048_576,
  maxItems = 10_000,
  maxDepth = 64,
  maxStringLength = 65_536,
} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxItems) || maxItems < 1
      || !Number.isSafeInteger(maxDepth) || maxDepth < 1 || !Number.isSafeInteger(maxStringLength) || maxStringLength < 1) {
    throw new RangeError('Saved scene limits must be positive safe integers');
  }
  const value = parse(input, maxBytes);
  boundedJson(value, { maxDepth, maxItems, maxStringLength });
  exactKeys(value, ['version', 'catalog', 'model', 'scene'], '$');
  if (value.version !== SAVED_SCENE_VERSION) fail('unsupported_version', '$.version: unsupported saved scene version', '$.version');
  exactKeys(value.catalog, ['id', 'revision'], '$.catalog');
  if (typeof value.catalog.id !== 'string' || value.catalog.id.length === 0 || value.catalog.id.length > 256
      || !Number.isSafeInteger(value.catalog.revision) || value.catalog.revision < 0) fail('invalid_catalog', '$.catalog: invalid identity', '$.catalog');
  if (!catalog || value.catalog.id !== catalog.id || value.catalog.revision !== catalog.revision) fail('catalog_mismatch', '$.catalog: catalog identity mismatch', '$.catalog');
  if (value.model !== null) {
    exactKeys(value.model, ['key', 'revision', 'manifestSha256'], '$.model');
    if (typeof value.model.key !== 'string' || value.model.key.length === 0 || value.model.key.length > 256
        || typeof value.model.revision !== 'string' || value.model.revision.length === 0 || value.model.revision.length > 256
        || typeof value.model.manifestSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.model.manifestSha256)) {
      fail('invalid_model', '$.model: invalid identity', '$.model');
    }
  }
  if ((model === null) !== (value.model === null)
      || (model && (model.key !== value.model.key || model.revision !== value.model.revision || model.manifestSha256 !== value.model.manifestSha256))) {
    fail('model_mismatch', '$.model: model identity mismatch', '$.model');
  }
  exactKeys(value.scene, ['spec', 'state'], '$.scene');
  const checked = validateSpec(value.scene.spec, {
    actions: {},
    actionDescriptors: {},
    ...validationContext,
    state: value.scene.state,
  });
  if (!checked.valid) fail('invalid_scene', `$.scene.spec: ${checked.errors.join('; ')}`, '$.scene.spec');
  return structuredClone(value);
}

export function createSavedScene({ spec, state = {}, catalog, model = null }, options = {}) {
  return parseSavedScene({ version: SAVED_SCENE_VERSION, catalog, model, scene: { spec, state } }, {
    ...options,
    catalog,
    model,
  });
}
