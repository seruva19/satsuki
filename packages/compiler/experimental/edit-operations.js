import { validateSpec } from '@satsuki/ir/contracts/schema.js';
import { createTopologyReplay, indexSceneTopology } from '@satsuki/ir/contracts/replay.js';
import { parseTree } from 'jsonc-parser';

const VERSION = 'satsuki-edit/1';
const MAX_OPERATIONS = 32;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const OP_KEYS = {
  set: new Set(['op', 'id', 'props']),
  unset: new Set(['op', 'id', 'properties']),
  insert: new Set(['op', 'parentId', 'beforeId', 'afterId', 'node']),
  remove: new Set(['op', 'id']),
  move: new Set(['op', 'id', 'parentId', 'beforeId', 'afterId']),
};

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function assertRecord(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${path} must be a plain object`);
  }
}

function assertExactKeys(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`${path}.${key} is forbidden`);
    if (!allowed.has(key)) throw new Error(`${path}.${key}: unknown property`);
  }
}

function assertId(value, path) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${path} must be a non-empty string`);
  }
}

function assertScalar(value, path) {
  if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
    throw new Error(`${path} must be scalar`);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${path} must be a finite number`);
  }
}

function validateEnvelope(envelope, maxOperations = MAX_OPERATIONS) {
  assertRecord(envelope, 'edit envelope');
  assertExactKeys(envelope, new Set(['version', 'ops']), 'edit envelope');
  if (envelope.version !== VERSION) throw new Error(`edit envelope.version must be "${VERSION}"`);
  if (!Array.isArray(envelope.ops)) throw new Error('edit envelope.ops must be an array');
  if (envelope.ops.length === 0) throw new Error('edit envelope.ops must not be empty');
  if (!Number.isSafeInteger(maxOperations) || maxOperations < 1) throw new Error('maxOperations must be a positive integer');
  if (envelope.ops.length > maxOperations) throw new Error(`edit envelope.ops exceeds maximum of ${maxOperations}`);

  envelope.ops.forEach((operation, index) => {
    const path = `edit envelope.ops[${index}]`;
    assertRecord(operation, path);
    if (!own(operation, 'op') || typeof operation.op !== 'string' || !own(OP_KEYS, operation.op)) {
      throw new Error(`${path}.op: unsupported operation "${String(operation.op)}"`);
    }
    assertExactKeys(operation, OP_KEYS[operation.op], path);
    if (operation.op === 'set') {
      assertId(operation.id, `${path}.id`);
      assertRecord(operation.props, `${path}.props`);
      const keys = Object.keys(operation.props);
      if (keys.length === 0) throw new Error(`${path}.props must not be empty`);
      for (const key of keys) {
        if (FORBIDDEN_KEYS.has(key) || key === 'id' || key === 'type' || key === 'children') {
          throw new Error(`${path}.props.${key} is forbidden`);
        }
        assertScalar(operation.props[key], `${path}.props.${key}`);
      }
    } else if (operation.op === 'unset') {
      assertId(operation.id, `${path}.id`);
      if (!Array.isArray(operation.properties) || operation.properties.length === 0) throw new Error(`${path}.properties must be a non-empty array`);
      if (new Set(operation.properties).size !== operation.properties.length) throw new Error(`${path}.properties must not contain duplicates`);
      for (const [propertyIndex, key] of operation.properties.entries()) {
        assertId(key, `${path}.properties[${propertyIndex}]`);
        if (FORBIDDEN_KEYS.has(key) || ['id', 'type', 'children'].includes(key)) throw new Error(`${path}.properties[${propertyIndex}] is forbidden`);
      }
    } else if (operation.op === 'insert') {
      assertId(operation.parentId, `${path}.parentId`);
      if (own(operation, 'beforeId')) assertId(operation.beforeId, `${path}.beforeId`);
      if (own(operation, 'afterId')) assertId(operation.afterId, `${path}.afterId`);
      assertRecord(operation.node, `${path}.node`);
    } else if (operation.op === 'remove') {
      assertId(operation.id, `${path}.id`);
    } else {
      assertId(operation.id, `${path}.id`);
      assertId(operation.parentId, `${path}.parentId`);
      if (own(operation, 'beforeId')) assertId(operation.beforeId, `${path}.beforeId`);
      if (own(operation, 'afterId')) assertId(operation.afterId, `${path}.afterId`);
    }
    if (own(operation, 'beforeId') && own(operation, 'afterId')) throw new Error(`${path}: only one insertion anchor is allowed`);
  });
  return envelope;
}

function cloneJson(value, path) {
  let source;
  try {
    source = JSON.stringify(value);
  } catch (error) {
    throw new Error(`${path} must be JSON-serializable: ${error.message}`);
  }
  if (source === undefined) throw new Error(`${path} must be JSON-serializable`);
  return JSON.parse(source);
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function assertValidSpec(spec, context, label) {
  const validation = validateSpec(spec, context);
  if (!validation.valid) throw new Error(`${label} is invalid: ${validation.errors.join('; ')}`);
}

function walk(node, parent = null, result = []) {
  result.push({ node, parent });
  if (Array.isArray(node.children)) {
    for (const child of node.children) walk(child, node, result);
  }
  return result;
}

function find(spec, id) {
  return walk(spec.root).find((entry) => entry.node.id === id) ?? null;
}

function requireNode(spec, id, path) {
  const entry = find(spec, id);
  if (!entry) throw new Error(`${path}: unknown node id "${id}"`);
  return entry;
}

function requireContainer(spec, id, path, context) {
  const entry = requireNode(spec, id, path);
  const descriptor = context.capabilities?.types?.[entry.node.type] ?? context.catalog?.getDescriptor?.(entry.node.type);
  if (descriptor?.children !== 'ordered' && !context.catalog?.isContainer?.(entry.node.type)) throw new Error(`${path}: node "${id}" is not a container`);
  if (!own(entry.node, 'children')) entry.node.children = [];
  return entry;
}

function assertNoDuplicateJsonKeys(node, path = 'edit envelope') {
  if (!node) return;
  if (node.type === 'object') {
    const keys = new Set();
    for (const property of node.children ?? []) {
      const [keyNode, valueNode] = property.children ?? [];
      const key = keyNode?.value;
      if (keys.has(key)) throw new Error(`${path}.${key}: duplicate JSON property`);
      keys.add(key);
      assertNoDuplicateJsonKeys(valueNode, `${path}.${key}`);
    }
  } else if (node.type === 'array') {
    for (const [index, child] of (node.children ?? []).entries()) {
      assertNoDuplicateJsonKeys(child, `${path}[${index}]`);
    }
  }
}

function insertionIndex(parent, operation, path) {
  if (own(operation, 'beforeId')) {
    const target = operation.beforeId;
    const index = parent.children.findIndex((child) => child.id === target);
    if (index === -1) throw new Error(`${path}.beforeId: node "${target}" is not a direct child of "${parent.id}"`);
    return index;
  }
  if (own(operation, 'afterId')) {
    const target = operation.afterId;
    const index = parent.children.findIndex((child) => child.id === target);
    if (index === -1) throw new Error(`${path}.afterId: node "${target}" is not a direct child of "${parent.id}"`);
    return index + 1;
  }
  return parent.children.length;
}

function operationTopology(node, parentId = null, entries = []) {
  entries.push({ id: node.id, type: node.type, parentId, childIds: (node.children ?? []).map((child) => child.id) });
  for (const child of node.children ?? []) operationTopology(child, node.id, entries);
  return entries;
}

function applyOperation(spec, operation, path, context, replay) {
  if (context.enforceGenerationPermissions) {
    const qualified = (node) => {
      const descriptor = context.capabilities?.types?.[node.type] ?? context.catalog?.getDescriptor?.(node.type);
      if (!descriptor?.generation) throw new Error(`${path}: component "${node.type}" is not generation-qualified`);
    };
    if (operation.op === 'insert' || operation.op === 'move') qualified(requireNode(spec, operation.parentId, `${path}.parentId`).node);
    if (operation.op === 'insert') {
      for (const { node } of walk(operation.node)) qualified(node);
    } else {
      const target = requireNode(spec, operation.id, `${path}.id`).node;
      for (const { node } of ['set', 'unset'].includes(operation.op) ? [{ node: target }] : walk(target)) qualified(node);
    }
  }
  if (operation.op === 'set') {
    const { node } = requireNode(spec, operation.id, `${path}.id`);
    replay.apply({ op: 'set', id: operation.id });
    for (const [key, value] of Object.entries(operation.props)) node[key] = value;
    return;
  }
  if (operation.op === 'unset') {
    const { node } = requireNode(spec, operation.id, `${path}.id`);
    replay.apply({ op: 'set', id: operation.id });
    for (const key of operation.properties) {
      if (!own(node, key)) throw new Error(`${path}.properties: property "${key}" is not present`);
      delete node[key];
    }
    return;
  }
  if (operation.op === 'insert') {
    const { node: parent } = requireContainer(spec, operation.parentId, `${path}.parentId`, context);
    const index = insertionIndex(parent, operation, path);
    replay.apply({ op: 'insert', parentId: operation.parentId, nodes: operationTopology(operation.node),
      ...(own(operation, 'beforeId') ? { beforeId: operation.beforeId } : {}),
      ...(own(operation, 'afterId') ? { afterId: operation.afterId } : {}) });
    parent.children.splice(index, 0, cloneJson(operation.node, `${path}.node`));
    return;
  }

  const entry = requireNode(spec, operation.id, `${path}.id`);
  if (!entry.parent) throw new Error(`${path}: root node cannot be ${operation.op === 'remove' ? 'removed' : 'moved'}`);
  const oldIndex = entry.parent.children.indexOf(entry.node);
  if (operation.op === 'remove') {
    replay.apply({ op: 'remove', id: operation.id });
    entry.parent.children.splice(oldIndex, 1);
    return;
  }

  if (operation.beforeId === operation.id) throw new Error(`${path}.beforeId cannot equal the moved node id`);
  if (operation.afterId === operation.id) throw new Error(`${path}.afterId cannot equal the moved node id`);
  const destination = requireContainer(spec, operation.parentId, `${path}.parentId`, context);
  if (walk(entry.node).some(({ node }) => node === destination.node)) {
    throw new Error(`${path}: moving "${operation.id}" below "${operation.parentId}" would create a cycle`);
  }
  replay.apply({ op: 'move', id: operation.id, parentId: operation.parentId,
    ...(own(operation, 'beforeId') ? { beforeId: operation.beforeId } : {}),
    ...(own(operation, 'afterId') ? { afterId: operation.afterId } : {}) });
  entry.parent.children.splice(oldIndex, 1);
  const index = insertionIndex(destination.node, operation, path);
  destination.node.children.splice(index, 0, entry.node);
}

export function parseEditOperations(text, options = {}) {
  if (typeof text !== 'string') throw new Error('edit operations must be JSON text');
  let cleanText = text.trim();
  if (cleanText.startsWith('```')) {
    const match = cleanText.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
    if (!match) throw new Error('invalid edit operations JSON: malformed markdown code fence');
    cleanText = match[1].trim();
  }
  const parseErrors = [];
  const tree = parseTree(cleanText, parseErrors, { allowTrailingComma: false, disallowComments: true });
  if (parseErrors.length > 0 || !tree) throw new Error('invalid edit operations JSON');
  assertNoDuplicateJsonKeys(tree);
  let envelope;
  try {
    envelope = JSON.parse(cleanText);
  } catch (error) {
    throw new Error(`invalid edit operations JSON: ${error.message}`);
  }
  return validateEnvelope(envelope, options.maxOperations ?? MAX_OPERATIONS);
}

export function applyEditOperations(initialSpec, envelope, context = {}) {
  const maxOperations = context.capabilities?.limits?.maxOperations ?? context.catalog?.limits?.maxOperations ?? MAX_OPERATIONS;
  const checkedEnvelope = typeof envelope === 'string' ? parseEditOperations(envelope, { maxOperations }) : validateEnvelope(envelope, maxOperations);
  assertValidSpec(initialSpec, context, 'initial spec');
  const originalCanonical = canonical(initialSpec);
  const result = cloneJson(initialSpec, 'initial spec');
  const replay = createTopologyReplay(indexSceneTopology(result));
  const operations = cloneJson(checkedEnvelope.ops, 'edit envelope.ops');
  operations.forEach((operation, index) => {
    applyOperation(result, operation, `edit envelope.ops[${index}]`, context, replay);
    assertValidSpec(result, context, `result after operation ${index}`);
  });
  if (canonical(result) === originalCanonical) throw new Error('edit operations produce an exact canonical no-op');
  return result;
}
