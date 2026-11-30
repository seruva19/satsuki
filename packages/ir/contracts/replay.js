/**
 * Pure, descriptor-free topology replay for sequential Satsuki edits.
 *
 * The replay deliberately knows nothing about components, properties, the DOM,
 * model backends, or compiler recipes. Callers validate those concerns before
 * applying a transition. Each transition is atomic: an invalid transition
 * leaves the replay unchanged.
 */

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function id(value, path) {
  if (typeof value !== 'string' || value.length === 0) fail('invalid_id', `${path} must be a non-empty string`);
  return value;
}

function normalizeIndex(sceneIndex) {
  if (!Array.isArray(sceneIndex)) fail('invalid_index', 'sceneIndex must be an array');
  const nodes = new Map();
  for (const [index, source] of sceneIndex.entries()) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) fail('invalid_index', `sceneIndex[${index}] must be an object`);
    const nodeId = id(source.id, `sceneIndex[${index}].id`);
    if (nodes.has(nodeId)) fail('duplicate_id', `duplicate id "${nodeId}"`);
    if (!Array.isArray(source.childIds)) fail('invalid_index', `sceneIndex[${index}].childIds must be an array`);
    const childIds = source.childIds.map((childId, childIndex) => id(childId, `sceneIndex[${index}].childIds[${childIndex}]`));
    if (new Set(childIds).size !== childIds.length) fail('duplicate_child', `Node "${nodeId}" has duplicate children`);
    nodes.set(nodeId, {
      id: nodeId,
      type: typeof source.type === 'string' ? source.type : null,
      parentId: source.parentId == null ? null : id(source.parentId, `sceneIndex[${index}].parentId`),
      childIds,
      ...(Array.isArray(source.propertyKeys) ? { propertyKeys: source.propertyKeys.map((key, keyIndex) => id(key, `sceneIndex[${index}].propertyKeys[${keyIndex}]`)) } : {}),
      ...(typeof source.label === 'string' ? { label: source.label } : {}),
      ...(typeof source.text === 'string' ? { text: source.text } : {}),
    });
  }
  const roots = [];
  for (const node of nodes.values()) {
    if (node.parentId === null) roots.push(node.id);
    else {
      const parent = nodes.get(node.parentId);
      if (!parent || !parent.childIds.includes(node.id)) fail('invalid_index', `Parent relation for "${node.id}" is inconsistent`);
    }
    for (const childId of node.childIds) {
      const child = nodes.get(childId);
      if (!child || child.parentId !== node.id) fail('invalid_index', `Child relation from "${node.id}" to "${childId}" is inconsistent`);
    }
  }
  if (nodes.size && roots.length !== 1) fail('invalid_root', 'sceneIndex must contain exactly one root');
  const seen = new Set();
  const visit = (nodeId, stack) => {
    if (stack.has(nodeId)) fail('cycle', `Topology contains a cycle at "${nodeId}"`);
    if (seen.has(nodeId)) return;
    stack.add(nodeId); seen.add(nodeId);
    for (const childId of nodes.get(nodeId).childIds) visit(childId, stack);
    stack.delete(nodeId);
  };
  if (roots[0]) visit(roots[0], new Set());
  if (seen.size !== nodes.size) fail('invalid_index', 'sceneIndex contains unreachable nodes');
  return nodes;
}

function snapshot(nodes) {
  const result = [];
  const root = [...nodes.values()].find((node) => node.parentId === null);
  const visit = (node) => {
    result.push({ ...node, childIds: node.childIds.slice(), ...(node.propertyKeys ? { propertyKeys: node.propertyKeys.slice() } : {}) });
    node.childIds.forEach((childId) => visit(nodes.get(childId)));
  };
  if (root) visit(root);
  return result;
}

function insertionIndex(parent, transition) {
  if (transition.beforeId !== undefined && transition.afterId !== undefined) fail('invalid_anchor', 'Only one insertion anchor is allowed');
  const anchorId = transition.beforeId ?? transition.afterId;
  if (anchorId === undefined) return parent.childIds.length;
  id(anchorId, transition.beforeId !== undefined ? 'beforeId' : 'afterId');
  const index = parent.childIds.indexOf(anchorId);
  if (index < 0) fail('invalid_anchor', `Anchor "${anchorId}" is not a direct child of "${parent.id}"`);
  return index + (transition.afterId !== undefined ? 1 : 0);
}

function descendants(nodes, nodeId) {
  const result = [];
  const visit = (key) => { const node = nodes.get(key); if (!node) return; result.push(node); node.childIds.forEach(visit); };
  visit(nodeId);
  return result;
}

function applyMutable(nodes, transition) {
  if (!transition || typeof transition !== 'object' || Array.isArray(transition)) fail('invalid_transition', 'transition must be an object');
  const op = transition.op;
  if (op === 'set') {
    const targetId = id(transition.id, 'id');
    if (!nodes.has(targetId)) fail('unknown_id', `Unknown node id "${targetId}"`);
    const target = nodes.get(targetId);
    if (transition.changes && typeof transition.changes === 'object') {
      for (const key of ['label', 'text']) {
        if (Object.hasOwn(transition.changes, key)) target[key] = transition.changes[key];
      }
      if (target.propertyKeys) for (const key of Object.keys(transition.changes)) if (!target.propertyKeys.includes(key)) target.propertyKeys.push(key);
    }
    if (Array.isArray(transition.unset) && target.propertyKeys) target.propertyKeys = target.propertyKeys.filter((key) => !transition.unset.includes(key));
    return;
  }
  if (op === 'insert') {
    const parentId = id(transition.parentId, 'parentId');
    const parent = nodes.get(parentId);
    if (!parent) fail('unknown_id', `Unknown parent id "${parentId}"`);
    const additions = normalizeIndex(transition.nodes);
    if (!additions.size) fail('invalid_transition', 'insert nodes must not be empty');
    const roots = [...additions.values()].filter((node) => node.parentId === null);
    if (roots.length !== 1) fail('invalid_root', 'Inserted topology must have exactly one root');
    for (const nodeId of additions.keys()) if (nodes.has(nodeId)) fail('duplicate_id', `duplicate id "${nodeId}"`);
    const at = insertionIndex(parent, transition);
    additions.get(roots[0].id).parentId = parentId;
    for (const node of additions.values()) nodes.set(node.id, { ...node, childIds: node.childIds.slice(), ...(node.propertyKeys ? { propertyKeys: node.propertyKeys.slice() } : {}) });
    parent.childIds.splice(at, 0, roots[0].id);
    return;
  }
  const targetId = id(transition.id, 'id');
  const target = nodes.get(targetId);
  if (!target) fail('unknown_id', `Unknown node id "${targetId}"`);
  if (target.parentId === null) fail('root_operation', `Root node cannot be ${op === 'remove' ? 'removed' : 'moved'}`);
  const oldParent = nodes.get(target.parentId);
  if (op === 'remove') {
    oldParent.childIds.splice(oldParent.childIds.indexOf(targetId), 1);
    for (const node of descendants(nodes, targetId)) nodes.delete(node.id);
    return;
  }
  if (op === 'move') {
    const parentId = id(transition.parentId, 'parentId');
    const parent = nodes.get(parentId);
    if (!parent) fail('unknown_id', `Unknown parent id "${parentId}"`);
    if (targetId === parentId || descendants(nodes, targetId).some((node) => node.id === parentId)) fail('cycle', `Moving "${targetId}" below "${parentId}" would create a cycle`);
    if (transition.beforeId === targetId || transition.afterId === targetId) fail('invalid_anchor', 'A moved node cannot anchor itself');
    // Resolve against the topology after detachment, matching actual replay.
    oldParent.childIds.splice(oldParent.childIds.indexOf(targetId), 1);
    const at = insertionIndex(parent, transition);
    parent.childIds.splice(at, 0, targetId);
    target.parentId = parentId;
    return;
  }
  fail('invalid_transition', `Unsupported transition "${String(op)}"`);
}

export function createTopologyReplay(sceneIndex = []) {
  let nodes = normalizeIndex(sceneIndex);
  return Object.freeze({
    has(nodeId) { return nodes.has(nodeId); },
    get(nodeId) { const node = nodes.get(nodeId); return node ? { ...node, childIds: node.childIds.slice() } : null; },
    subtree(nodeId) { return descendants(nodes, nodeId).map((node) => ({ ...node, childIds: node.childIds.slice() })); },
    snapshot() { return snapshot(nodes); },
    apply(transition) {
      const candidate = normalizeIndex(snapshot(nodes));
      applyMutable(candidate, transition);
      nodes = candidate;
      return this;
    },
    applyAll(transitions) {
      if (!Array.isArray(transitions)) fail('invalid_transition', 'transitions must be an array');
      const candidate = normalizeIndex(snapshot(nodes));
      for (const transition of transitions) applyMutable(candidate, transition);
      nodes = candidate;
      return this;
    },
  });
}

export function indexSceneTopology(spec) {
  const index = [];
  const ids = new Set();
  const visit = (node, parentId = null) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) fail('invalid_scene', 'Scene nodes must be objects');
    const nodeId = id(node.id, 'node.id');
    if (ids.has(nodeId)) fail('duplicate_id', `Duplicate id "${nodeId}"`);
    ids.add(nodeId);
    const children = node.children === undefined ? [] : node.children;
    if (!Array.isArray(children)) fail('invalid_scene', `Node "${nodeId}" children must be an array`);
    index.push({ id: nodeId, type: typeof node.type === 'string' ? node.type : null, parentId, childIds: children.map((child) => id(child?.id, 'child.id')),
      ...(typeof node.label === 'string' ? { label: node.label } : {}),
      ...(typeof node.text === 'string' ? { text: node.text } : {}) });
    children.forEach((child) => visit(child, nodeId));
  };
  if (!spec || typeof spec !== 'object' || !spec.root) fail('invalid_scene', 'Scene must contain a root');
  visit(spec.root);
  normalizeIndex(index);
  return index;
}

/** The collision-free allocator used by compiler lowering and decoder replay. */
export class TopologyIdAllocator {
  constructor(existingIds = []) { this.seen = new Set(existingIds); }
  allocate(base = 'node', suffix = '') {
    let slug = String(base).toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
    if (!slug) slug = 'node';
    if (suffix) {
      const cleanSuffix = String(suffix).toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (cleanSuffix && !slug.endsWith(cleanSuffix)) slug = `${slug}-${cleanSuffix}`;
    }
    let candidate = slug;
    let counter = 2;
    while (this.seen.has(candidate)) candidate = `${slug}-${counter++}`;
    this.seen.add(candidate);
    return candidate;
  }
  has(nodeId) { return this.seen.has(nodeId); }
  record(nodeId) { this.seen.add(nodeId); }
}
