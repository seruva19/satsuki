import {
  assertJsonData,
  canonicalJson,
  resolveCapabilityBinding,
  validateCapabilitySnapshot,
  validatePropertyValue,
  validBindingPath,
} from '@satsuki/ir/contracts/capabilities.js';
import { eventDescriptorsCompatible } from '@satsuki/ir/contracts/events.js';
import { createTopologyReplay } from '@satsuki/ir/contracts/replay.js';

export const MODEL_IR_VERSION = 'satsuki-model/0';

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const CREATE_FIELDS = ['layout', 'title', 'columns', 'ratio'];
const STRUCTURAL_NODE_KEYS = new Set(['id', 'type', 'items', 'children']);
const SAFE_ATOM = /^[A-Za-z_][A-Za-z0-9_.:/-]*$/;

export class ModelIrError extends SyntaxError {
  constructor(code, message, path = '$', line) {
    super(message);
    this.name = 'ModelIrError';
    this.code = code;
    this.path = path;
    if (line !== undefined) this.line = line;
  }
}

function fail(code, message, path = '$', line) {
  throw new ModelIrError(code, message, path, line);
}

function own(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function literal(value) {
  return { kind: 'literal', value };
}

function semantic(kind, value) {
  return { kind, value };
}

function isModelValue(value) {
  return plainObject(value)
    && ['literal', 'binding', 'action'].includes(value.kind)
    && own(value, 'value')
    && Object.keys(value).length === 2;
}

function byteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

function sourceLines(source) {
  const lines = [];
  for (const [index, raw] of source.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    if (raw.includes('\t')) fail('invalid_indent', `Line ${index + 1}: tabs are not allowed`, '$', index + 1);
    const indent = raw.length - raw.trimStart().length;
    if (indent % 2 !== 0) fail('invalid_indent', `Line ${index + 1}: indentation must use pairs of spaces`, '$', index + 1);
    lines.push({ number: index + 1, indent, text: raw.trim() });
  }
  return lines;
}

function splitTokens(text, line) {
  const tokens = [];
  let start = -1;
  let quoted = false;
  let escaped = false;
  const stack = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (start < 0) {
      if (/\s/.test(char)) continue;
      start = index;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === '{' || char === '[') stack.push(char);
    else if (char === '}' || char === ']') {
      const expected = char === '}' ? '{' : '[';
      if (stack.pop() !== expected) fail('invalid_token', `Line ${line}: unbalanced JSON token`, '$', line);
    } else if (/\s/.test(char) && stack.length === 0) {
      tokens.push(text.slice(start, index));
      start = -1;
    }
  }
  if (quoted || stack.length) fail('invalid_token', `Line ${line}: unterminated JSON token`, '$', line);
  if (start >= 0) tokens.push(text.slice(start));
  return tokens;
}

function duplicateJsonKeys(value, line) {
  let index = 0;
  const whitespace = () => { while (/\s/.test(value[index] ?? '')) index += 1; };
  const string = () => {
    const start = index++;
    while (index < value.length) {
      if (value[index] === '\\') index += 2;
      else if (value[index++] === '"') return JSON.parse(value.slice(start, index));
    }
    fail('invalid_json', `Line ${line}: unterminated JSON string`, '$', line);
  };
  const visit = (path = '$') => {
    whitespace();
    if (value[index] === '"') { string(); return; }
    if (value[index] === '[') {
      index += 1; whitespace();
      let item = 0;
      while (value[index] !== ']') {
        visit(`${path}[${item++}]`); whitespace();
        if (value[index] === ',') { index += 1; whitespace(); } else break;
      }
      index += 1; return;
    }
    if (value[index] === '{') {
      index += 1; whitespace();
      const keys = new Set();
      while (value[index] !== '}') {
        const key = string();
        if (keys.has(key)) fail('duplicate_key', `Line ${line}: duplicate JSON key "${key}"`, `${path}.${key}`, line);
        keys.add(key); whitespace(); index += 1; visit(`${path}.${key}`); whitespace();
        if (value[index] === ',') { index += 1; whitespace(); } else break;
      }
      index += 1; return;
    }
    while (index < value.length && !/[\s,}\]]/.test(value[index])) index += 1;
  };
  visit();
}

function parseJson(source, line, path) {
  duplicateJsonKeys(source, line);
  try {
    const value = JSON.parse(source);
    assertJsonData(value, path);
    return value;
  } catch (error) {
    if (error instanceof ModelIrError) throw error;
    fail('invalid_json', `Line ${line}: invalid JSON literal: ${error.message}`, path, line);
  }
}

function decodeAtom(source, line, path) {
  if (source.startsWith('"')) {
    const value = parseJson(source, line, path);
    if (typeof value !== 'string' || !value) fail('invalid_atom', `Line ${line}: expected a non-empty string`, path, line);
    return value;
  }
  if (!SAFE_ATOM.test(source)) fail('invalid_atom', `Line ${line}: invalid atom "${source}"`, path, line);
  return source;
}

function decodeRef(source, line, path) {
  if (!source.startsWith('#')) fail('exact_id_required', `Line ${line}: ${path} must be an exact #id`, path, line);
  return decodeAtom(source.slice(1), line, path);
}

function assignmentParts(token, line, path) {
  let quoted = false;
  let escaped = false;
  let depth = 0;
  for (let index = 0; index < token.length; index += 1) {
    const char = token[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (char === '=' && depth === 0) {
      const keySource = token.slice(0, index);
      let key;
      let escaped = false;
      if (keySource.startsWith('[')) {
        if (!keySource.endsWith(']')) fail('invalid_assignment', `Line ${line}: invalid escaped property`, `${path}.key`, line);
        key = parseJson(keySource.slice(1, -1), line, `${path}.key`);
        if (typeof key !== 'string' || !key) fail('invalid_atom', `Line ${line}: expected a non-empty property name`, `${path}.key`, line);
        escaped = true;
      } else key = decodeAtom(keySource, line, `${path}.key`);
      const value = token.slice(index + 1);
      if (!value) fail('missing_value', `Line ${line}: ${key} needs a value`, `${path}.${key}`, line);
      return [key, value, escaped];
    }
  }
  fail('invalid_assignment', `Line ${line}: expected key=value`, path, line);
}

function parseValue(source, line, path) {
  if (source.startsWith('&')) return semantic('binding', decodeAtom(source.slice(1), line, path));
  if (source.startsWith('!')) return semantic('action', decodeAtom(source.slice(1), line, path));
  return literal(parseJson(source, line, path));
}

function assignments(tokens, line, path, { literalsOnly = false, structuralEscapes = false } = {}) {
  const result = {};
  for (const [index, token] of tokens.entries()) {
    const [key, source, escaped] = assignmentParts(token, line, `${path}[${index}]`);
    if (FORBIDDEN_KEYS.has(key)) fail('forbidden_property', `Line ${line}: forbidden property "${key}"`, `${path}.${key}`, line);
    if (structuralEscapes && STRUCTURAL_NODE_KEYS.has(key) && !escaped) {
      fail('forbidden_property', `Line ${line}: structural property "${key}" must use [${JSON.stringify(key)}]=...`, `${path}.${key}`, line);
    }
    if (own(result, key)) fail('duplicate_key', `Line ${line}: duplicate property "${key}"`, `${path}.${key}`, line);
    const value = parseValue(source, line, `${path}.${key}`);
    if (literalsOnly && value.kind !== 'literal') fail('invalid_marker', `Line ${line}: ${key} requires a JSON literal`, `${path}.${key}`, line);
    result[key] = value;
  }
  return result;
}

function unwrap(value) {
  return value.value;
}

function parseNodeLine(line, path) {
  const tokens = splitTokens(line.text, line.number);
  if (tokens[0] !== '+' || tokens.length < 2) fail('invalid_node', `Line ${line.number}: expected + type`, path, line.number);
  const node = { type: decodeAtom(tokens[1], line.number, `${path}.type`), props: {}, items: [] };
  let at = 2;
  if (tokens[at]?.startsWith('#')) node.id = decodeRef(tokens[at++], line.number, `${path}.id`);
  node.props = assignments(tokens.slice(at), line.number, `${path}.props`, { structuralEscapes: true });
  return node;
}

function parseNodeForest(lines, baseIndent, path) {
  let index = 0;
  const parseLevel = (indent, parentPath) => {
    const nodes = [];
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent < indent) break;
      if (line.indent > indent) fail('invalid_indent', `Line ${line.number}: unexpected indentation`, parentPath, line.number);
      const nodePath = `${parentPath}[${nodes.length}]`;
      const node = parseNodeLine(line, nodePath);
      nodes.push(node); index += 1;
      if (index < lines.length && lines[index].indent > indent) {
        if (lines[index].indent !== indent + 2) fail('invalid_indent', `Line ${lines[index].number}: node children must indent by two spaces`, `${nodePath}.items`, lines[index].number);
        node.items = parseLevel(indent + 2, `${nodePath}.items`);
      }
    }
    return nodes;
  };
  if (lines.some((line) => line.indent < baseIndent)) fail('invalid_indent', 'Node block escaped its parent indentation', path);
  const nodes = parseLevel(baseIndent, path);
  if (index !== lines.length) fail('invalid_indent', `Line ${lines[index].number}: invalid node block`, path, lines[index].number);
  return nodes;
}

function specialAssignments(tokens, line, path, allowed) {
  const result = {};
  for (const token of tokens) {
    const [key, source] = assignmentParts(token, line, path);
    if (!allowed.has(key)) fail('unknown_property', `Line ${line}: unknown ${path} property "${key}"`, `${path}.${key}`, line);
    if (own(result, key)) fail('duplicate_key', `Line ${line}: duplicate ${key}`, `${path}.${key}`, line);
    result[key] = decodeRef(source, line, `${path}.${key}`);
  }
  return result;
}

function parseAction(line, block, index) {
  const path = `$.plan.actions[${index}]`;
  const tokens = splitTokens(line.text, line.number);
  const action = tokens.shift();
  if (!['set', 'unset', 'remove', 'add', 'move', 'replace'].includes(action)) {
    fail('unsupported_action', `Line ${line.number}: unsupported edit action "${action}"`, `${path}.action`, line.number);
  }
  if (!tokens[0]) fail('exact_id_required', `Line ${line.number}: ${action} requires an exact #id`, path, line.number);
  const target = decodeRef(tokens.shift(), line.number, `${path}.${action === 'add' ? 'parent' : 'target'}`);
  if (action === 'set') {
    const props = assignments(tokens, line.number, `${path}.props`, { structuralEscapes: true });
    if (!Object.keys(props).length || block.length) fail('invalid_action', `Line ${line.number}: set needs properties and no node block`, path, line.number);
    return { action, target, props };
  }
  if (action === 'unset') {
    if (tokens.length !== 1 || block.length) fail('invalid_action', `Line ${line.number}: unset syntax is unset #id ["property"]`, path, line.number);
    const properties = parseJson(tokens[0], line.number, `${path}.properties`);
    if (!Array.isArray(properties) || !properties.length || properties.some((key) => typeof key !== 'string' || !key)
      || new Set(properties).size !== properties.length) fail('invalid_action', `Line ${line.number}: unset needs unique property names`, `${path}.properties`, line.number);
    return { action, target, properties };
  }
  if (action === 'remove') {
    if (tokens.length || block.length) fail('invalid_action', `Line ${line.number}: remove takes only #id`, path, line.number);
    return { action, target };
  }
  if (action === 'add') {
    const anchors = specialAssignments(tokens, line.number, path, new Set(['before', 'after']));
    if (own(anchors, 'before') && own(anchors, 'after')) fail('invalid_anchor', `Line ${line.number}: use only one anchor`, path, line.number);
    const items = parseNodeForest(block, line.indent + 2, `${path}.items`);
    if (!items.length) fail('invalid_action', `Line ${line.number}: add needs an indented node block`, `${path}.items`, line.number);
    return { action, parent: target, items, ...anchors };
  }
  if (action === 'move') {
    const fields = specialAssignments(tokens, line.number, path, new Set(['parent', 'before', 'after']));
    if (!own(fields, 'parent')) fail('invalid_action', `Line ${line.number}: move needs parent=#id`, `${path}.parent`, line.number);
    if (own(fields, 'before') && own(fields, 'after')) fail('invalid_anchor', `Line ${line.number}: use only one anchor`, path, line.number);
    if (block.length) fail('invalid_action', `Line ${line.number}: move cannot have a node block`, path, line.number);
    return { action, target, ...fields };
  }
  if (tokens.length) fail('invalid_action', `Line ${line.number}: replace takes only #id`, path, line.number);
  const items = parseNodeForest(block, line.indent + 2, `${path}.item`);
  if (items.length !== 1) fail('invalid_action', `Line ${line.number}: replace needs exactly one indented node`, `${path}.item`, line.number);
  return { action, target, item: items[0] };
}

export function parseModelIr(input, options = {}) {
  if (typeof input !== 'string') throw new TypeError('Model IR input must be text');
  const maxBytes = options.maxBytes ?? 262144;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('maxBytes must be a positive integer');
  if (byteLength(input) > maxBytes) fail('resource_limit', `Model IR exceeds ${maxBytes} bytes`);
  const lines = sourceLines(input);
  if (!lines.length) fail('invalid_magic', 'Expected S0 model IR');
  const header = lines.shift();
  if (header.indent !== 0) fail('invalid_magic', `Line ${header.number}: S0 header must not be indented`, '$', header.number);
  const tokens = splitTokens(header.text, header.number);
  if (tokens.shift() !== 'S0') fail('invalid_magic', `Line ${header.number}: expected S0 magic`, '$', header.number);
  const kind = tokens.shift();
  if (!['create', 'edit', 'unsupported', 'ambiguous'].includes(kind)) {
    fail('invalid_kind', `Line ${header.number}: unsupported outcome "${String(kind)}"`, '$.kind', header.number);
  }
  const document = { version: MODEL_IR_VERSION, kind };
  if (kind === 'create') {
    const fields = assignments(tokens, header.number, '$.plan', { literalsOnly: true });
    for (const key of Object.keys(fields)) if (!CREATE_FIELDS.includes(key)) fail('unknown_property', `Line ${header.number}: unknown create field "${key}"`, `$.plan.${key}`, header.number);
    if (lines.some((line) => line.indent < 0)) fail('invalid_indent', 'Invalid create node indentation');
    document.plan = { op: 'create', ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, unwrap(value)])), items: parseNodeForest(lines, 0, '$.plan.items') };
    return document;
  }
  if (kind === 'edit') {
    if (tokens.length) fail('unknown_property', `Line ${header.number}: edit header takes no fields`, '$.plan', header.number);
    const actions = [];
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent !== 0) fail('invalid_indent', `Line ${line.number}: edit actions must not be indented`, `$.plan.actions[${actions.length}]`, line.number);
      let end = index + 1;
      while (end < lines.length && lines[end].indent > 0) end += 1;
      actions.push(parseAction(line, lines.slice(index + 1, end), actions.length));
      index = end;
    }
    if (!actions.length) fail('invalid_action', 'Edit needs at least one action', '$.plan.actions');
    document.plan = { op: 'edit', actions };
    return document;
  }
  const fields = assignments(tokens, header.number, '$', { literalsOnly: true });
  if (lines.length) fail('trailing_content', `Line ${lines[0].number}: ${kind} cannot have body lines`, '$', lines[0].number);
  if (kind === 'unsupported') {
    if (Object.keys(fields).length !== 1 || !own(fields, 'reason') || typeof unwrap(fields.reason) !== 'string' || !unwrap(fields.reason).trim()) {
      fail('invalid_reason', `Line ${header.number}: unsupported needs reason="..."`, '$.reason', header.number);
    }
    document.reason = unwrap(fields.reason);
  } else {
    if (Object.keys(fields).some((key) => !['question', 'candidates'].includes(key)) || !own(fields, 'question') || !own(fields, 'candidates')
      || typeof unwrap(fields.question) !== 'string' || !unwrap(fields.question).trim()
      || !Array.isArray(unwrap(fields.candidates)) || new Set(unwrap(fields.candidates)).size !== unwrap(fields.candidates).length
      || unwrap(fields.candidates).some((id) => typeof id !== 'string' || !id)) {
      fail('invalid_ambiguity', `Line ${header.number}: ambiguous needs question="..." candidates=["id"]`, '$', header.number);
    }
    document.question = unwrap(fields.question);
    document.candidates = unwrap(fields.candidates);
  }
  return document;
}

function encodeAtom(value) {
  if (typeof value !== 'string' || !value) throw new TypeError('Model IR atoms must be non-empty strings');
  return SAFE_ATOM.test(value) ? value : JSON.stringify(value);
}

function encodeRef(value) {
  return `#${encodeAtom(value)}`;
}

function encodeValue(value) {
  if (!isModelValue(value)) throw new TypeError('Expected a parsed Model IR property value');
  if (value.kind === 'binding') return `&${encodeAtom(value.value)}`;
  if (value.kind === 'action') return `!${encodeAtom(value.value)}`;
  assertJsonData(value.value, 'property');
  return canonicalJson(value.value);
}

function encodeAssignments(props) {
  return Object.keys(props).sort().map((key) => {
    const encodedKey = STRUCTURAL_NODE_KEYS.has(key) ? `[${canonicalJson(key)}]` : encodeAtom(key);
    return `${encodedKey}=${encodeValue(props[key])}`;
  });
}

function serializeNodes(nodes, indent, lines) {
  for (const node of nodes) {
    const tokens = ['+', encodeAtom(node.type)];
    if (node.id !== undefined) tokens.push(encodeRef(node.id));
    tokens.push(...encodeAssignments(node.props));
    lines.push(`${' '.repeat(indent)}${tokens.join(' ')}`);
    serializeNodes(node.items, indent + 2, lines);
  }
}

function descriptorFor(capabilities, type) {
  return capabilities?.types?.[type] ?? null;
}

function wrapProperty(value, descriptor, key) {
  if (descriptor?.bindings?.[key]) return semantic('binding', value);
  if (descriptor?.events?.[key]) return semantic('action', value);
  return literal(value);
}

function modelNode(node, capabilities) {
  if (!plainObject(node) || typeof node.type !== 'string') throw new TypeError('Canonical plan nodes need a type');
  const descriptor = descriptorFor(capabilities, node.type);
  const hasOrderedChildren = descriptor ? descriptor.children === 'ordered' : true;
  const props = {};
  for (const [key, value] of Object.entries(node)) {
    if (['type', 'id'].includes(key) || (key === 'items' && hasOrderedChildren)) continue;
    props[key] = wrapProperty(value, descriptor, key);
  }
  return { type: node.type, ...(node.id !== undefined ? { id: node.id } : {}), props,
    items: (hasOrderedChildren ? (node.items ?? []) : []).map((child) => modelNode(child, capabilities)) };
}

function createTypeTracker(spec, capabilities) {
  const types = new Map();
  const parents = new Map();
  const children = new Map();
  const add = (node, parentId = null, effectiveId = node?.id) => {
    if (!plainObject(node)) return;
    const nodeId = typeof effectiveId === 'string' && effectiveId ? effectiveId : null;
    if (nodeId) {
      types.set(nodeId, node.type);
      parents.set(nodeId, parentId);
      children.set(nodeId, new Set());
      if (parentId && children.has(parentId)) children.get(parentId).add(nodeId);
    }
    const descriptor = descriptorFor(capabilities, node.type);
    const topology = node.children ?? (descriptor ? (descriptor.children === 'ordered' ? node.items : undefined) : node.items) ?? [];
    for (const child of topology) add(child, nodeId);
  };
  const remove = (id) => {
    for (const childId of children.get(id) ?? []) remove(childId);
    const parentId = parents.get(id);
    if (parentId && children.has(parentId)) children.get(parentId).delete(id);
    types.delete(id); parents.delete(id); children.delete(id);
  };
  const move = (id, parentId) => {
    const previous = parents.get(id);
    if (previous && children.has(previous)) children.get(previous).delete(id);
    parents.set(id, parentId);
    if (children.has(parentId)) children.get(parentId).add(id);
  };
  if (spec?.root) add(spec.root);
  return { types, parents, add, remove, move };
}

function exactId(selector, path) {
  if (!plainObject(selector) || Object.keys(selector).length !== 1 || typeof selector.id !== 'string' || !selector.id) {
    throw new TypeError(`${path} must be an exact id selector`);
  }
  return selector.id;
}

function asModelDocument(input, options) {
  if (typeof input === 'string') return parseModelIr(input, options);
  if (input?.version === MODEL_IR_VERSION) return input;
  const envelope = input?.version === 'satsuki-response/1' ? input : null;
  const kind = envelope?.kind ?? input?.op;
  const plan = envelope?.plan ?? input;
  if (kind === 'unsupported') return { version: MODEL_IR_VERSION, kind, reason: envelope.reason };
  if (kind === 'ambiguous') return { version: MODEL_IR_VERSION, kind, question: envelope.question, candidates: envelope.candidates };
  if (kind === 'create') return { version: MODEL_IR_VERSION, kind, plan: { ...plan, items: (plan.items ?? []).map((node) => modelNode(node, options.capabilities)) } };
  if (kind !== 'edit') throw new TypeError('Expected parsed Model IR, canonical Plan IR, or canonical response envelope');
  const tracker = createTypeTracker(options.currentSpec, options.capabilities);
  const actions = [];
  for (const [index, action] of plan.actions.entries()) {
    if (action.action === 'set') {
      const id = exactId(action.target, `actions[${index}].target`);
      const descriptor = descriptorFor(options.capabilities, tracker.types.get(id));
      actions.push({ action: 'set', target: id, props: Object.fromEntries(Object.entries(action.props).map(([key, value]) => [key, wrapProperty(value, descriptor, key)])) });
    } else if (action.action === 'unset') {
      actions.push({ ...action, target: exactId(action.target, `actions[${index}].target`) });
    } else if (action.action === 'remove') {
      const id = exactId(action.target, `actions[${index}].target`);
      actions.push({ ...action, target: id });
      tracker.remove(id);
    } else if (action.action === 'add') {
      const parent = exactId(action.parent, `actions[${index}].parent`);
      actions.push({ ...action, parent, items: action.items.map((node) => modelNode(node, options.capabilities)), before: action.beforeId, after: action.afterId });
      for (const node of action.items) tracker.add(node, parent);
    } else if (action.action === 'move') {
      const target = exactId(action.target, `actions[${index}].target`);
      const parent = exactId(action.parent, `actions[${index}].parent`);
      actions.push({ action: 'move', target, parent,
        ...(action.beforeId !== undefined ? { before: action.beforeId } : {}), ...(action.afterId !== undefined ? { after: action.afterId } : {}) });
      tracker.move(target, parent);
    } else if (action.action === 'replace') {
      const target = exactId(action.target, `actions[${index}].target`);
      const parent = tracker.parents.get(target) ?? null;
      const preservesId = tracker.types.get(target) === action.item.type;
      actions.push({ action: 'replace', target, item: modelNode(action.item, options.capabilities) });
      tracker.remove(target);
      tracker.add(action.item, parent, preservesId ? target : action.item.id);
    } else {
      throw new TypeError(`Unsupported action: ${String(action.action)}`);
    }
  }
  return { version: MODEL_IR_VERSION, kind, plan: { op: 'edit', actions } };
}

export function serializeModelIr(input, options = {}) {
  const document = asModelDocument(input, options);
  if (document.version !== MODEL_IR_VERSION) throw new TypeError(`Model IR version must be ${MODEL_IR_VERSION}`);
  const lines = [];
  if (document.kind === 'create') {
    const header = ['S0', 'create'];
    for (const key of CREATE_FIELDS) if (own(document.plan, key)) header.push(`${key}=${canonicalJson(document.plan[key])}`);
    lines.push(header.join(' '));
    serializeNodes(document.plan.items, 0, lines);
  } else if (document.kind === 'edit') {
    lines.push('S0 edit');
    for (const action of document.plan.actions) {
      if (action.action === 'set') lines.push(['set', encodeRef(action.target), ...encodeAssignments(action.props)].join(' '));
      else if (action.action === 'unset') lines.push(`unset ${encodeRef(action.target)} ${canonicalJson([...action.properties].sort())}`);
      else if (action.action === 'remove') lines.push(`remove ${encodeRef(action.target)}`);
      else if (action.action === 'add') {
        const tokens = ['add', encodeRef(action.parent)];
        if (action.before !== undefined) tokens.push(`before=${encodeRef(action.before)}`);
        if (action.after !== undefined) tokens.push(`after=${encodeRef(action.after)}`);
        lines.push(tokens.join(' ')); serializeNodes(action.items, 2, lines);
      } else if (action.action === 'move') {
        const tokens = ['move', encodeRef(action.target), `parent=${encodeRef(action.parent)}`];
        if (action.before !== undefined) tokens.push(`before=${encodeRef(action.before)}`);
        if (action.after !== undefined) tokens.push(`after=${encodeRef(action.after)}`);
        lines.push(tokens.join(' '));
      } else if (action.action === 'replace') {
        lines.push(`replace ${encodeRef(action.target)}`); serializeNodes([action.item], 2, lines);
      } else throw new TypeError(`Unsupported action: ${String(action.action)}`);
    }
  } else if (document.kind === 'unsupported') {
    lines.push(`S0 unsupported reason=${canonicalJson(document.reason)}`);
  } else if (document.kind === 'ambiguous') {
    lines.push(`S0 ambiguous question=${canonicalJson(document.question)} candidates=${canonicalJson([...document.candidates].sort())}`);
  } else throw new TypeError(`Unsupported Model IR kind: ${String(document.kind)}`);
  return lines.join('\n');
}

function bindingMatches(declared, expected) {
  if (expected === 'scalar') return ['scalar', 'string', 'number', 'integer', 'boolean', 'null'].includes(declared);
  return declared === expected || (expected === 'number' && declared === 'integer');
}

function validateField(modelValue, descriptor, key, capabilities, path) {
  if (!capabilities) return;
  const property = descriptor.properties?.[key];
  const binding = descriptor.bindings?.[key];
  const event = descriptor.events?.[key];
  if (binding) {
    if (modelValue.kind !== 'binding') fail('binding_marker_required', `${path} must use =&binding syntax`, path);
    if (!validBindingPath(modelValue.value)) fail('unknown_binding', `${path}: invalid binding path`, path);
    const declared = resolveCapabilityBinding(capabilities, modelValue.value, binding.direction);
    if (!declared || !bindingMatches(declared.type, binding.type) || (binding.direction === 'readWrite' && !declared.writable)) {
      fail('unknown_binding', `${path}: binding "${modelValue.value}" is undeclared or incompatible`, path);
    }
  } else if (event) {
    if (modelValue.kind !== 'action') fail('action_marker_required', `${path} must use =!action syntax`, path);
    if (!eventDescriptorsCompatible(event, capabilities.actions?.[modelValue.value])) fail('unknown_action', `${path}: action "${modelValue.value}" is undeclared or incompatible`, path);
  } else if (property) {
    if (modelValue.kind !== 'literal') fail('json_literal_required', `${path} must use a JSON literal`, path);
    const errors = validatePropertyValue(modelValue.value, property, path);
    if (errors.length) fail('invalid_property', errors.join('; '), path);
  } else if (key === 'repeat') {
    if (modelValue.kind !== 'literal' || !descriptor.repeat || !Number.isSafeInteger(modelValue.value)
      || modelValue.value < 1 || modelValue.value > capabilities.limits.maxRepeat) fail('invalid_repeat', `${path}: invalid repeat`, path);
  } else if (key === 'labels') {
    if (modelValue.kind !== 'literal' || !Array.isArray(modelValue.value)
      || modelValue.value.some((label) => typeof label !== 'string' || label.length > capabilities.limits.maxStringLength)) fail('invalid_repeat', `${path}: invalid labels`, path);
  } else fail('unknown_property', `${path}: unknown property`, path);
}

function lowerNode(model, capabilities, state, path, depth = 1, multiplier = 1) {
  const descriptor = capabilities?.types?.[model.type];
  if (capabilities && !descriptor?.generation) fail('unsupported_type', `${path}.type: unsupported type "${model.type}"`, `${path}.type`);
  if (model.id !== undefined && (typeof model.id !== 'string' || !model.id)) fail('invalid_id', `${path}.id must be non-empty`, `${path}.id`);
  for (const key of ['id', 'type', 'children']) {
    if (own(model.props, key)) fail('forbidden_property', `${path}.${key}: structural field cannot be a property`, `${path}.${key}`);
  }
  if (model.items.length && own(model.props, 'items')) fail('invalid_property', `${path}.items cannot be both a property and child topology`, `${path}.items`);
  const repeatValue = model.props.repeat?.value ?? 1;
  if (capabilities) {
    if (depth > capabilities.limits.maxDepth) fail('resource_limit', `${path}: maximum depth exceeded`, path);
    state.nodes += multiplier * repeatValue;
    if (state.nodes > capabilities.limits.maxNodes) fail('resource_limit', `${path}: maximum node count exceeded`, path);
    for (const [key, value] of Object.entries(model.props)) validateField(value, descriptor, key, capabilities, `${path}.${key}`);
    if (model.props.labels && (!model.props.repeat || model.props.labels.value.length !== model.props.repeat.value)) fail('invalid_repeat', `${path}.labels must match repeat`, `${path}.labels`);
    for (const [key, schema] of Object.entries(descriptor.properties ?? {})) {
      const supplied = own(model.props, key) || Object.entries(descriptor.bindings ?? {}).some(([bindingKey, rule]) => rule.valueProperty === key && own(model.props, bindingKey));
      if (schema.required && !supplied && !own(schema, 'default')) fail('missing_property', `${path}.${key}: required`, `${path}.${key}`);
    }
    for (const [bindingKey, rule] of Object.entries(descriptor.bindings ?? {})) {
      if (own(model.props, bindingKey) && rule.valueProperty && own(model.props, rule.valueProperty)) fail('binding_conflict', `${path} combines binding and literal value`, `${path}.${bindingKey}`);
    }
    if (model.items.length && descriptor.children !== 'ordered') fail('invalid_children', `${path}: type "${model.type}" does not accept children`, `${path}.items`);
  }
  const node = { type: model.type, ...(model.id !== undefined ? { id: model.id } : {}) };
  for (const [key, value] of Object.entries(model.props)) node[key] = unwrap(value);
  if (model.items.length) node.items = model.items.map((child, index) => lowerNode(child, capabilities, state, `${path}.items[${index}]`, depth + 1, multiplier * repeatValue));
  return node;
}

function sceneIndex(spec) {
  const entries = [];
  const ids = new Set();
  const visit = (node, parentId = null) => {
    if (!plainObject(node) || typeof node.id !== 'string' || !node.id) fail('invalid_scene', 'currentSpec contains a node without an id', 'currentSpec');
    if (ids.has(node.id)) fail('duplicate_id', `currentSpec has duplicate id "${node.id}"`, 'currentSpec');
    ids.add(node.id);
    entries.push({ id: node.id, type: node.type, parentId, childIds: (node.children ?? []).map((child) => child.id),
      propertyKeys: Object.keys(node).filter((key) => !['id', 'type', 'children'].includes(key)) });
    for (const child of node.children ?? []) visit(child, node.id);
  };
  if (!spec?.root) fail('missing_current_spec', 'Edit and ambiguity outcomes require currentSpec', 'currentSpec');
  visit(spec.root);
  return { entries };
}

function topologyForPlanNode(node, ids, path, capabilities, parentId = null, entries = []) {
  let id = node.id;
  if (id) {
    if (ids.has(id)) fail('duplicate_id', `${path}.id duplicates "${id}"`, `${path}.id`);
  } else {
    do { id = `@model-${ids.counter++}`; } while (ids.has(id));
  }
  ids.add(id);
  const childStart = entries.length + 1;
  entries.push(null);
  const descriptor = descriptorFor(capabilities, node.type);
  const hasOrderedChildren = descriptor ? descriptor.children === 'ordered' : true;
  const children = hasOrderedChildren ? (node.items ?? []) : [];
  const childIds = [];
  for (const [index, child] of children.entries()) {
    const before = entries.length;
    topologyForPlanNode(child, ids, `${path}.items[${index}]`, capabilities, id, entries);
    childIds.push(entries[before].id);
  }
  entries[childStart - 1] = { id, type: node.type, parentId, childIds,
    propertyKeys: Object.keys(node).filter((key) => !['id', 'type', 'repeat', 'labels'].includes(key)
      && !(key === 'items' && hasOrderedChildren)) };
  return entries;
}

function validateEdit(plan, modelPlan, capabilities, currentSpec) {
  const { entries } = sceneIndex(currentSpec);
  let replay = createTopologyReplay(entries);
  const ids = new Set(entries.map(({ id }) => id));
  ids.counter = 1;
  let expanded = 0;
  const requireTarget = (id, path) => {
    const target = replay.get(id);
    if (!target) fail('target_not_found', `${path}: unknown id "${id}"`, path);
    return target;
  };
  for (const [index, action] of plan.actions.entries()) {
    const modelAction = modelPlan.actions[index];
    const path = `$.plan.actions[${index}]`;
    if (action.action === 'set') {
      const target = requireTarget(action.target.id, `${path}.target`);
      const descriptor = capabilities?.types?.[target.type];
      if (capabilities && !descriptor?.generation) fail('unsupported_type', `${path}: target type is not generation-qualified`, path);
      for (const [key, value] of Object.entries(modelAction.props)) validateField(value, descriptor, key, capabilities, `${path}.props.${key}`);
      if (capabilities) for (const [bindingKey, rule] of Object.entries(descriptor.bindings ?? {})) {
        if (rule.valueProperty && (target.propertyKeys?.includes(bindingKey) || own(action.props, bindingKey))
          && (target.propertyKeys?.includes(rule.valueProperty) || own(action.props, rule.valueProperty))) {
          fail('binding_conflict', `${path}.props combines binding and literal value`, `${path}.props.${bindingKey}`);
        }
      }
      replay.apply({ op: 'set', id: target.id, changes: action.props });
      expanded += 1;
    } else if (action.action === 'unset') {
      const target = requireTarget(action.target.id, `${path}.target`);
      const descriptor = capabilities?.types?.[target.type];
      for (const key of action.properties) {
        if (['id', 'type', 'children'].includes(key) || FORBIDDEN_KEYS.has(key)) fail('forbidden_property', `${path}.properties: forbidden property "${key}"`, `${path}.properties`);
        if (!target.propertyKeys?.includes(key)) fail('missing_property', `${path}.properties: "${key}" is absent`, `${path}.properties`);
        if (capabilities && (!descriptor?.generation || (!descriptor.properties?.[key] && !descriptor.bindings?.[key] && !descriptor.events?.[key]) || descriptor.properties?.[key]?.required)) {
          fail('invalid_property', `${path}.properties: "${key}" cannot be unset`, `${path}.properties`);
        }
      }
      replay.apply({ op: 'set', id: target.id, unset: action.properties }); expanded += 1;
    } else if (action.action === 'remove') {
      const target = requireTarget(action.target.id, `${path}.target`);
      if (!target.parentId) fail('root_removal', `${path}: root cannot be removed`, path);
      if (capabilities && replay.subtree(target.id).some((entry) => !capabilities.types?.[entry.type]?.generation)) fail('unsupported_type', `${path}: subtree is not generation-qualified`, path);
      replay.apply({ op: 'remove', id: target.id }); expanded += 1;
    } else if (action.action === 'add') {
      const parent = requireTarget(action.parent.id, `${path}.parent`);
      if (capabilities && (capabilities.types?.[parent.type]?.children !== 'ordered' || !capabilities.types[parent.type].generation)) fail('invalid_parent', `${path}.parent is not a generation-qualified container`, `${path}.parent`);
      let afterId = action.afterId;
      for (const [itemIndex, item] of action.items.entries()) {
        const topology = topologyForPlanNode(item, ids, `${path}.items[${itemIndex}]`, capabilities);
        replay.apply({ op: 'insert', parentId: parent.id, nodes: topology,
          ...(action.beforeId !== undefined ? { beforeId: action.beforeId } : {}), ...(afterId !== undefined ? { afterId } : {}) });
        if (afterId !== undefined) afterId = topology[0].id;
        expanded += 1;
      }
    } else if (action.action === 'move') {
      const target = requireTarget(action.target.id, `${path}.target`);
      const parent = requireTarget(action.parent.id, `${path}.parent`);
      if (capabilities && (capabilities.types?.[parent.type]?.children !== 'ordered' || !capabilities.types[parent.type].generation
        || replay.subtree(target.id).some((entry) => !capabilities.types?.[entry.type]?.generation))) fail('invalid_parent', `${path}: move is not generation-qualified`, path);
      replay.apply({ op: 'move', id: target.id, parentId: parent.id,
        ...(action.beforeId !== undefined ? { beforeId: action.beforeId } : {}), ...(action.afterId !== undefined ? { afterId: action.afterId } : {}) });
      expanded += 1;
    } else {
      const target = requireTarget(action.target.id, `${path}.target`);
      if (capabilities && replay.subtree(target.id).some((entry) => !capabilities.types?.[entry.type]?.generation)) fail('unsupported_type', `${path}: replaced subtree is not generation-qualified`, path);
      let topologyInput = action.item;
      if (target.type === action.item.type) {
        if (action.item.id !== undefined && action.item.id !== target.id) fail('invalid_id', `${path}.item.id must preserve the same-type target id`, `${path}.item.id`);
        ids.delete(target.id);
        topologyInput = { ...action.item, id: target.id };
      }
      const replacement = topologyForPlanNode(topologyInput, ids, `${path}.item`, capabilities);
      if (target.parentId) {
        const parent = replay.get(target.parentId);
        const next = parent.childIds[parent.childIds.indexOf(target.id) + 1];
        replay.apply({ op: 'remove', id: target.id });
        replay.apply({ op: 'insert', parentId: parent.id, nodes: replacement, ...(next ? { beforeId: next } : {}) });
        expanded += 2;
      } else {
        replacement[0].parentId = null;
        replay = createTopologyReplay(replacement); expanded += 1;
      }
    }
    if (capabilities && expanded > capabilities.limits.maxOperations) fail('resource_limit', `${path}: maximum operation count exceeded`, path);
  }
}

function response(kind, fields, capabilities) {
  return { version: 'satsuki-response/1', kind,
    catalog: { id: capabilities.catalogId, revision: capabilities.revision }, ...fields };
}

export function lowerModelIr(input, options = {}) {
  const capabilities = options.capabilities;
  if (capabilities) {
    const checked = validateCapabilitySnapshot(capabilities);
    if (!checked.valid) fail('invalid_capabilities', `Invalid capabilities: ${checked.errors.join('; ')}`, 'capabilities');
  }
  const document = typeof input === 'string'
    ? parseModelIr(input, { maxBytes: capabilities?.limits?.maxResponseBytes ?? options.maxBytes })
    : input;
  if (!plainObject(document) || document.version !== MODEL_IR_VERSION) throw new TypeError(`Expected parsed ${MODEL_IR_VERSION} document`);
  const maxStringLength = capabilities?.limits?.maxStringLength ?? 4096;
  if (document.kind === 'unsupported') {
    if (typeof document.reason !== 'string' || !document.reason.trim() || document.reason.length > maxStringLength) fail('invalid_reason', '$.reason is invalid', '$.reason');
    if (!capabilities) return { kind: 'unsupported', reason: document.reason };
    return response('unsupported', { reason: document.reason }, capabilities);
  }
  if (document.kind === 'ambiguous') {
    if (typeof document.question !== 'string' || !document.question.trim() || document.question.length > maxStringLength) fail('invalid_question', '$.question is invalid', '$.question');
    const available = new Set(sceneIndex(options.currentSpec).entries.map(({ id }) => id));
    if (!Array.isArray(document.candidates) || new Set(document.candidates).size !== document.candidates.length
      || document.candidates.some((id) => typeof id !== 'string' || !available.has(id))) fail('invalid_candidates', '$.candidates must be unique current scene ids', '$.candidates');
    if (!capabilities) return { kind: 'ambiguous', question: document.question, candidates: document.candidates.slice() };
    return response('ambiguous', { question: document.question, candidates: document.candidates.slice() }, capabilities);
  }
  if (!document.plan || document.plan.op !== document.kind || !['create', 'edit'].includes(document.kind)) fail('invalid_kind', 'Model IR plan and kind do not match', '$.kind');
  const state = { nodes: 0 };
  if (document.kind === 'create') {
    const plan = { op: 'create' };
    for (const key of CREATE_FIELDS) if (own(document.plan, key)) plan[key] = structuredClone(document.plan[key]);
    plan.items = document.plan.items.map((node, index) => lowerNode(node, capabilities, state, `$.plan.items[${index}]`));
    if (options.recipes) {
      const layout = plan.layout ?? options.recipes.defaultLayout;
      if (!options.recipes.layouts?.[layout]) fail('unsupported_layout', `Unsupported layout "${layout}"`, '$.plan.layout');
    }
    return capabilities ? response('create', { plan }, capabilities) : plan;
  }
  const plan = { op: 'edit', actions: [] };
  for (const [index, action] of document.plan.actions.entries()) {
    const path = `$.plan.actions[${index}]`;
    if (action.action === 'set') plan.actions.push({ action: 'set', target: { id: action.target },
      props: Object.fromEntries(Object.entries(action.props).map(([key, value]) => [key, unwrap(value)])) });
    else if (action.action === 'unset') plan.actions.push({ action: 'unset', target: { id: action.target }, properties: action.properties.slice() });
    else if (action.action === 'remove') plan.actions.push({ action: 'remove', target: { id: action.target } });
    else if (action.action === 'add') plan.actions.push({ action: 'add', parent: { id: action.parent },
      items: action.items.map((node, itemIndex) => lowerNode(node, capabilities, state, `${path}.items[${itemIndex}]`)),
      ...(action.before !== undefined ? { beforeId: action.before } : {}), ...(action.after !== undefined ? { afterId: action.after } : {}) });
    else if (action.action === 'move') plan.actions.push({ action: 'move', target: { id: action.target }, parent: { id: action.parent },
      ...(action.before !== undefined ? { beforeId: action.before } : {}), ...(action.after !== undefined ? { afterId: action.after } : {}) });
    else if (action.action === 'replace') plan.actions.push({ action: 'replace', target: { id: action.target }, item: lowerNode(action.item, capabilities, state, `${path}.item`) });
    else fail('unsupported_action', `${path}: unsupported action`, `${path}.action`);
  }
  if (capabilities && plan.actions.length > capabilities.limits.maxOperations) fail('resource_limit', 'Maximum operation count exceeded', '$.plan.actions');
  if (options.currentSpec) validateEdit(plan, document.plan, capabilities, options.currentSpec);
  else if (capabilities) fail('missing_current_spec', 'Edit lowering with capabilities requires currentSpec', 'currentSpec');
  return capabilities ? response('edit', { plan }, capabilities) : plan;
}
