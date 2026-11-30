import { parseTree } from 'jsonc-parser';
import { assertJsonData, validateCapabilitySnapshot } from './capabilities.js';

export const RESPONSE_VERSION = 'satsuki-response/1';

export class ResponseProtocolError extends TypeError {
  constructor(code, message, path = '$') {
    super(message);
    this.name = 'ResponseProtocolError';
    this.code = code;
    this.path = path;
  }
}

function fail(code, message, path) {
  throw new ResponseProtocolError(code, message, path);
}

function exactKeys(value, expected, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('invalid_type', `${path}: expected object`, path);
  }
  const actual = Object.keys(value);
  for (const key of actual) {
    if (!expected.includes(key)) fail('unknown_property', `${path}.${key}: unknown property`, `${path}.${key}`);
  }
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) fail('missing_property', `${path}.${key}: required`, `${path}.${key}`);
  }
}

function rejectDuplicateKeys(source) {
  const root = parseTree(source);
  if (!root) fail('invalid_json', 'Invalid JSON', '$');
  const visit = (node, path = '$') => {
    if (node.type === 'object') {
      const seen = new Set();
      for (const property of node.children ?? []) {
        const [key, child] = property.children ?? [];
        const childPath = `${path}.${key?.value}`;
        if (seen.has(key?.value)) fail('duplicate_key', `${childPath}: duplicate key`, childPath);
        seen.add(key?.value);
        visit(child, childPath);
      }
    } else if (node.type === 'array') {
      (node.children ?? []).forEach((child, index) => visit(child, `${path}[${index}]`));
    }
  };
  visit(root);
}

function sceneIds(spec) {
  const ids = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (typeof node.id === 'string') ids.add(node.id);
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(spec?.root);
  return ids;
}

function parseJson(input, maxResponseBytes) {
  if (typeof input !== 'string') {
    try { assertJsonData(input); } catch (error) { fail('invalid_json', error.message, '$'); }
    return structuredClone(input);
  }
  if (new TextEncoder().encode(input).byteLength > maxResponseBytes) {
    fail('resource_limit', 'Response byte limit exceeded', '$');
  }
  const source = input.trim();
  if (!source.startsWith('{') || !source.endsWith('}')) fail('invalid_json', 'Expected one complete JSON object', '$');
  rejectDuplicateKeys(source);
  try {
    const value = JSON.parse(source);
    assertJsonData(value);
    return value;
  } catch (error) {
    if (error instanceof ResponseProtocolError) throw error;
    fail('invalid_json', `Invalid JSON: ${error.message}`, '$');
  }
}

/** Parse and validate a canonical model response without compiling or mutating runtime state. */
export function parseResponseEnvelope(input, { capabilities, currentSpec = null } = {}) {
  const checked = validateCapabilitySnapshot(capabilities);
  if (!checked.valid) fail('invalid_capabilities', `Invalid capabilities: ${checked.errors.join('; ')}`, '$');
  const value = parseJson(input, capabilities.limits?.maxResponseBytes ?? 262144);
  if (value.version !== RESPONSE_VERSION) fail('unsupported_version', '$.version: unsupported response version', '$.version');
  if (!['create', 'edit', 'unsupported', 'ambiguous'].includes(value.kind)) {
    fail('invalid_kind', '$.kind: unsupported response kind', '$.kind');
  }
  const fields = value.kind === 'unsupported'
    ? ['version', 'kind', 'catalog', 'reason']
    : value.kind === 'ambiguous'
      ? ['version', 'kind', 'catalog', 'question', 'candidates']
      : ['version', 'kind', 'catalog', 'plan'];
  exactKeys(value, fields, '$');
  exactKeys(value.catalog, ['id', 'revision'], '$.catalog');
  if (value.catalog.id !== capabilities.catalogId || value.catalog.revision !== capabilities.revision) {
    fail('catalog_mismatch', '$.catalog: identity or revision does not match the request snapshot', '$.catalog');
  }
  const maxStringLength = capabilities.limits?.maxStringLength ?? 4096;
  if (value.kind === 'create' || value.kind === 'edit') {
    if (!value.plan || typeof value.plan !== 'object' || Array.isArray(value.plan)) fail('invalid_plan', '$.plan: expected object', '$.plan');
    if (value.plan.op !== value.kind) fail('kind_mismatch', '$.plan.op must match $.kind', '$.plan.op');
  } else if (value.kind === 'unsupported') {
    if (typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > maxStringLength) {
      fail('invalid_reason', '$.reason: expected nonempty bounded text', '$.reason');
    }
  } else {
    if (typeof value.question !== 'string' || !value.question.trim() || value.question.length > maxStringLength) {
      fail('invalid_question', '$.question: expected nonempty bounded text', '$.question');
    }
    if (!Array.isArray(value.candidates)) fail('invalid_candidates', '$.candidates: expected array', '$.candidates');
    const available = sceneIds(currentSpec);
    const unique = new Set();
    for (const [index, id] of value.candidates.entries()) {
      if (typeof id !== 'string' || !available.has(id)) fail('unknown_candidate', `$.candidates[${index}]: unknown scene id`, `$.candidates[${index}]`);
      if (unique.has(id)) fail('duplicate_candidate', `$.candidates[${index}]: duplicate scene id`, `$.candidates[${index}]`);
      unique.add(id);
    }
  }
  return value;
}

export function validateResponseEnvelope(input, context) {
  try { return { valid: true, value: parseResponseEnvelope(input, context), errors: [] }; }
  catch (error) { return { valid: false, value: null, errors: [error.message], error }; }
}

export const parseCanonicalResponse = parseResponseEnvelope;
