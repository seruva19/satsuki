import { assertJsonData, canonicalJson, resolveCapabilityBinding, validateCapabilitySnapshot, validatePropertyValue, validBindingPath } from '@satsuki/ir/contracts/capabilities.js';
import { eventDescriptorsCompatible } from '@satsuki/ir/contracts/events.js';
import { createTopologyReplay, TopologyIdAllocator } from '@satsuki/ir/contracts/replay.js';
import { resolveLayoutTitleChild, validatePlanRecipes } from '@satsuki/ir/contracts/recipes.js';
import { isJsonObjectPrefix } from './json-prefix.js';

const STRUCTURAL_AST_KEYS = new Set(['id', 'type', 'children']);
const STRUCTURAL_PLAN_KEYS = new Set(['id', 'type', 'items', 'repeat', 'labels']);
const INVALID = Symbol('invalid');
const INCOMPLETE = Symbol('incomplete');

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value, allowed) {
  return plainObject(value) && Object.keys(value).every((key) => allowed.has(key));
}

function hasDuplicateKeys(text) {
  let index = 0;
  const whitespace = () => { while (/\s/.test(text[index] ?? '')) index += 1; };
  const string = () => {
    const start = index++;
    for (; index < text.length; index += 1) {
      if (text[index] === '\\') index += 1;
      else if (text[index] === '"') return JSON.parse(text.slice(start, ++index));
    }
    return '';
  };
  const value = () => {
    whitespace();
    if (text[index] === '"') { string(); return false; }
    if (text[index] === '[') {
      index += 1; whitespace();
      while (text[index] !== ']') { if (value()) return true; whitespace(); if (text[index] === ',') index += 1; }
      index += 1; return false;
    }
    if (text[index] === '{') {
      index += 1; whitespace();
      const keys = new Set();
      while (text[index] !== '}') {
        const key = string();
        if (keys.has(key)) return true;
        keys.add(key); whitespace(); index += 1;
        if (value()) return true;
        whitespace(); if (text[index] === ',') { index += 1; whitespace(); }
      }
      index += 1; return false;
    }
    while (index < text.length && !/[\s,}\]]/.test(text[index])) index += 1;
    return false;
  };
  return value();
}

function bindingMatches(declared, expected) {
  return expected === 'scalar'
    ? ['scalar', 'string', 'number', 'integer', 'boolean', 'null'].includes(declared)
    : declared === expected || (expected === 'number' && declared === 'integer');
}

function hasCollectionScope(node, descriptor, property, capabilities, scopedBindings) {
  const collection = descriptor.collection;
  if (!collection || collection.template !== property || !Object.hasOwn(node, collection.source)) return false;
  const sourceBinding = descriptor.bindings[collection.source];
  if (!sourceBinding || sourceBinding.type !== 'array') return false;
  const declaration = resolveCapabilityBinding(capabilities, node[collection.source], sourceBinding.direction);
  return declaration?.type === 'array' || (scopedBindings && !declaration);
}

function validateDescriptorNode(node, capabilities, {
  ast = false,
  depth = 1,
  counts = { nodes: 0 },
  ids = new Set(),
  scopedBindings = false,
  multiplier = 1,
} = {}) {
  const limits = capabilities.limits;
  if (!plainObject(node) || depth > limits.maxDepth) return false;
  const copies = ast ? 1 : (node.repeat ?? 1);
  counts.nodes += multiplier * copies;
  if (counts.nodes > limits.maxNodes) return false;
  if (typeof node.type !== 'string') return false;
  const descriptor = capabilities.types[node.type];
  if (!descriptor?.generation) return false;

  if (ast) {
    if (typeof node.id !== 'string' || !node.id || ids.has(node.id)) return false;
    ids.add(node.id);
  } else if (node.id !== undefined && (typeof node.id !== 'string' || !node.id)) return false;

  const allowed = new Set(ast ? STRUCTURAL_AST_KEYS : STRUCTURAL_PLAN_KEYS);
  Object.keys(descriptor.properties).forEach((key) => allowed.add(key));
  Object.keys(descriptor.bindings).forEach((key) => allowed.add(key));
  Object.keys(descriptor.events).forEach((key) => allowed.add(key));
  if (!exactKeys(node, allowed)) return false;

  for (const [key, schema] of Object.entries(descriptor.properties)) {
    const suppliedByBinding = Object.entries(descriptor.bindings)
      .some(([bindingKey, binding]) => binding.valueProperty === key && Object.hasOwn(node, bindingKey));
    if (schema.required && !Object.hasOwn(node, key) && !suppliedByBinding) return false;
    if (Object.hasOwn(node, key)) {
      if (schema.$ref === 'node') {
        const collectionScope = hasCollectionScope(node, descriptor, key, capabilities, scopedBindings);
        if ((descriptor.collection?.template === key && !collectionScope)
            || !validateDescriptorNode(node[key], capabilities, {
              ast: true, depth: depth + 1, counts, ids, scopedBindings: scopedBindings || collectionScope,
              multiplier: multiplier * copies,
            })) return false;
      } else if (validatePropertyValue(node[key], schema, `$.${key}`).length) return false;
    }
  }

  for (const [key, binding] of Object.entries(descriptor.bindings)) {
    if (!Object.hasOwn(node, key)) continue;
    const path = node[key];
    if (!validBindingPath(path)) return false;
    const declaration = resolveCapabilityBinding(capabilities, path, binding.direction);
    if (!declaration && scopedBindings && binding.direction === 'read') continue;
    if (!declaration || !bindingMatches(declaration.type, binding.type)) return false;
    if (binding.direction === 'readWrite' && !declaration.writable) return false;
    if (Object.hasOwn(node, binding.valueProperty) && declaration.namespace !== 'local') return false;
  }

  for (const [key, event] of Object.entries(descriptor.events)) {
    if (!Object.hasOwn(node, key)) continue;
    const action = capabilities.actions[node[key]];
    if (typeof node[key] !== 'string' || !action || !eventDescriptorsCompatible(event, action)) return false;
  }

  const children = ast ? node.children : (descriptor.children === 'ordered' ? node.items : undefined);
  if (children !== undefined) {
    if (descriptor.children !== 'ordered' || !Array.isArray(children)) return false;
    for (const child of children) {
      if (!validateDescriptorNode(child, capabilities, {
        ast, depth: depth + 1, counts, ids, scopedBindings, multiplier: multiplier * copies,
      })) return false;
    }
  }
  if (descriptor.children === 'none' && children !== undefined) return false;

  if (!ast && node.repeat !== undefined) {
    if (!descriptor.repeat || !Number.isSafeInteger(node.repeat)
        || node.repeat < 1 || node.repeat > limits.maxRepeat) return false;
    if (node.labels !== undefined
        && (!Array.isArray(node.labels) || node.labels.length !== node.repeat
          || node.labels.some((label) => typeof label !== 'string' || label.length > limits.maxStringLength))) return false;
  } else if (!ast && node.labels !== undefined) return false;
  return true;
}

function validateAst(value, capabilities) {
  return exactKeys(value, new Set(['version', 'root']))
    && value.version === '1'
    && validateDescriptorNode(value.root, capabilities, { ast: true });
}

function normalizeLegacyPlanNode(node, recipes) {
  if (!plainObject(node) || typeof node.type !== 'string') return node;
  const canonical = node.type.toLowerCase().trim();
  const type = recipes.legacyAdapter?.typeAliases?.[canonical] ?? canonical;
  const recipe = recipes.types?.[type];
  if (!recipe) return node;
  const normalized = { ...node, type: recipe.astType ?? type };
  for (const [from, to] of Object.entries(recipes.legacyAdapter?.fieldAliases ?? {})) {
    if (Object.hasOwn(normalized, from) && !Object.hasOwn(normalized, to)) normalized[to] = normalized[from];
    delete normalized[from];
  }
  if (Array.isArray(normalized.items)) {
    normalized.items = normalized.items.map((child) => normalizeLegacyPlanNode(child, recipes));
  }
  return { ...(recipe.output ?? {}), ...normalized };
}

function validateCreatePlan(value, capabilities, planProfile) {
  if (!plainObject(value) || value.op !== 'create') return false;
  const recipes = planProfile?.recipes;
  if (!recipes) return false;
  const layoutName = value.layout ?? recipes.defaultLayout;
  const layout = recipes.layouts?.[layoutName];
  const titleChild = resolveLayoutTitleChild(recipes.version, layout);
  if (!layout || !capabilities.types[layout.rootType]?.generation) return false;
  if (planProfile.compatibility === 'legacy') {
    value = { ...value };
    if (!value.items && Array.isArray(value.children)) value.items = value.children;
    delete value.children;
    const fields = layout.legacyItemFields ?? [];
    if (!value.items && fields.length && fields.every((field) => Object.hasOwn(value, field)))
      value.items = fields.map((field) => value[field]);
    for (const field of fields) delete value[field];
  }
  const allowed = new Set(['op', 'layout', 'title', 'columns', 'ratio', 'items']);
  if (!exactKeys(value, allowed) || !Array.isArray(value.items)) return false;
  if (value.title !== undefined && (typeof value.title !== 'string' || value.title.length > capabilities.limits.maxStringLength)) return false;
  if (value.title !== undefined && !titleChild) return false;
  if (value.title !== undefined) {
    const titleDescriptor = capabilities.types[titleChild.type];
    const titleSchema = titleDescriptor?.properties?.[titleChild.property];
    if (!titleDescriptor?.generation || !titleSchema
        || validatePropertyValue(value.title, titleSchema, `$.${titleChild.property}`).length) return false;
  }
  if (value.columns !== undefined && (!layout.columnsProperty
      || !capabilities.types[layout.rootType].properties[layout.columnsProperty]
      || validatePropertyValue(value.columns, capabilities.types[layout.rootType].properties[layout.columnsProperty]).length)) return false;
  if (value.ratio !== undefined && (!layout.ratioProperty || !layout.arity
      || !Array.isArray(value.ratio) || value.ratio.length !== layout.arity
      || value.ratio.some((part) => typeof part !== 'number' || !Number.isFinite(part) || part <= 0))) return false;
  if (layout.arity && (value.items.length !== layout.arity || value.ratio === undefined)) return false;
  // Compilation materializes a layout root and, when configured, a title node.
  // Count those generated nodes and validate plan items at their final depth.
  const counts = { nodes: 1 + (value.title !== undefined ? 1 : 0) };
  if (counts.nodes > capabilities.limits.maxNodes || capabilities.limits.maxDepth < 1) return false;
  if (value.title !== undefined && capabilities.limits.maxDepth < 2) return false;
  const items = planProfile.compatibility === 'legacy'
    ? value.items.map((node) => normalizeLegacyPlanNode(node, recipes)) : value.items;
  return items.every((node) => validateDescriptorNode(node, capabilities, { counts, depth: 2 }));
}

function validateSelector(selector, capabilities, sceneIds) {
  if (!plainObject(selector)) return false;
  if (Object.hasOwn(selector, 'id')) return exactKeys(selector, new Set(['id']))
    && typeof selector.id === 'string' && sceneIds.has(selector.id);
  const allowed = new Set(['type', 'label', 'text', 'scopeId', 'cardinality', 'index']);
  if (!exactKeys(selector, allowed) || !capabilities.types[selector.type]?.generation) return false;
  if (selector.label !== undefined && typeof selector.label !== 'string') return false;
  if (selector.text !== undefined && typeof selector.text !== 'string') return false;
  if (selector.scopeId !== undefined && !sceneIds.has(selector.scopeId)) return false;
  if (!['one', 'all', 'index'].includes(selector.cardinality)) return false;
  if ((selector.cardinality === 'index') !== Object.hasOwn(selector, 'index')) return false;
  return selector.index === undefined || (Number.isSafeInteger(selector.index) && selector.index >= 0);
}

function validateChangedFields(props, descriptor, capabilities) {
  if (!descriptor?.generation) return false;
  for (const [key, value] of Object.entries(props)) {
    if (['id', 'type', 'children'].includes(key) || (key === 'items' && descriptor.children === 'ordered')) return false;
    const binding = descriptor.bindings?.[key];
    const event = descriptor.events?.[key];
    if (binding) {
      const declaration = resolveCapabilityBinding(capabilities, value, binding.direction);
      if (!validBindingPath(value) || !declaration || !bindingMatches(declaration.type, binding.type)
          || (binding.direction === 'readWrite' && !declaration.writable)) return false;
    } else if (event) {
      if (typeof value !== 'string' || !eventDescriptorsCompatible(event, capabilities.actions[value])) return false;
    } else if (!descriptor.properties[key] || validatePropertyValue(value, descriptor.properties[key]).length) return false;
  }
  return true;
}

function replayEntriesForRoot(entries, rootId, replacementId = rootId) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const result = [];
  const visit = (nodeId, parentId = null) => {
    const source = byId.get(nodeId);
    if (!source) return;
    const id = nodeId === rootId ? replacementId : nodeId;
    const entry = { ...source, id, parentId, childIds: source.childIds.slice() };
    result.push(entry);
    for (const childId of source.childIds) visit(childId, id);
  };
  visit(rootId);
  return result;
}

function validateEditPlan(value, capabilities, sceneIds, sceneIndex = []) {
  if (!exactKeys(value, new Set(['op', 'actions'])) || value.op !== 'edit'
      || !Array.isArray(value.actions) || !value.actions.length
      || value.actions.length > capabilities.limits.maxOperations) return false;
  let replay;
  try { replay = createTopologyReplay(sceneIndex); } catch { return false; }
  const ids = new TopologyIdAllocator(sceneIds);
  const pending = new Set();
  const reserve = (node, allowExisting = false) => {
    if (!plainObject(node)) return true;
    if (node.id) {
      if (pending.has(node.id) || (!allowExisting && ids.has(node.id))) return false;
      if (!ids.has(node.id)) { pending.add(node.id); ids.record(node.id); }
    }
    const descriptor = capabilities.types[node.type];
    return (descriptor?.children === 'ordered' ? (node.items ?? []) : []).every((child) => reserve(child));
  };
  for (const action of value.actions) {
    if (action.item && !reserve(action.item, action.action === 'replace')) return false;
    for (const item of action.items ?? []) if (!reserve(item)) return false;
  }
  const lower = (node, parentId = null) => {
    const copies = [];
    const repeat = node.repeat ?? 1;
    for (let index = 0; index < repeat; index += 1) {
      const source = repeat === 1 ? node : { ...node,
        label: node.labels?.[index] ?? (node.label ? `${node.label} ${index + 1}` : `${node.type[0].toUpperCase()}${node.type.slice(1)} ${index + 1}`) };
      if (repeat !== 1) {
        delete source.repeat;
        delete source.labels;
        if (!validateDescriptorNode(source, capabilities)) throw new Error('invalid repeat expansion');
      }
      if (source.id && !pending.has(source.id)) throw new Error('duplicate lowered id');
      const nodeId = source.id
        ? (pending.delete(source.id), source.id)
        : ids.allocate(source.label ?? source.text ?? source.title ?? source.type, source.type);
      const descriptor = capabilities.types[source.type];
      const children = [];
      for (const child of descriptor?.children === 'ordered' ? (source.items ?? []) : []) children.push(...lower(child, nodeId));
      const entry = { id: nodeId, type: source.type, parentId, childIds: children.filter((entry) => entry.parentId === nodeId).map((entry) => entry.id),
        propertyKeys: Object.keys(source).filter((key) => !['id', 'type', 'repeat', 'labels'].includes(key)
          && !(key === 'items' && descriptor?.children === 'ordered')),
        ...(typeof source.label === 'string' ? { label: source.label } : {}),
        ...(typeof source.text === 'string' ? { text: source.text } : {}) };
      copies.push(entry, ...children);
    }
    return copies;
  };
  const idsNow = () => new Set(replay.snapshot().map(({ id }) => id));
  const resolve = (selector) => {
    if (!validateSelector(selector, capabilities, idsNow())) return null;
    if (selector.id) return [replay.get(selector.id)];
    let pool = replay.snapshot();
    if (selector.scopeId) pool = replay.subtree(selector.scopeId).slice(1);
    const hits = pool.filter((entry) => entry.type === selector.type
      && (selector.label === undefined || entry.label === selector.label)
      && (selector.text === undefined || entry.text === selector.text));
    if (!hits.length) return null;
    if (selector.cardinality === 'one') return hits.length === 1 ? hits : null;
    if (selector.cardinality === 'index') return hits[selector.index] ? [hits[selector.index]] : null;
    return hits;
  };
  let expandedOperations = 0;
  const enforce = () => {
    const snapshot = replay.snapshot();
    if (snapshot.length > capabilities.limits.maxNodes) return false;
    let depth = 0;
    for (const entry of snapshot) {
      let current = entry; let value = 1;
      while (current.parentId) { current = replay.get(current.parentId); value += 1; }
      depth = Math.max(depth, value);
    }
    return depth <= capabilities.limits.maxDepth && expandedOperations <= capabilities.limits.maxOperations;
  };
  for (const action of value.actions) {
    if (!plainObject(action) || !['set', 'unset', 'remove', 'add', 'move', 'replace'].includes(action.action)) return false;
    if (action.action === 'set') {
      if (!exactKeys(action, new Set(['action', 'target', 'props']))
          || !plainObject(action.props)
          || !Object.keys(action.props).length) return false;
      const hits = resolve(action.target);
      if (!hits?.length) return false;
      for (const target of hits) {
        if (!validateChangedFields(action.props, capabilities.types[target.type], capabilities)) return false;
        try { replay.apply({ op: 'set', id: target.id, changes: action.props }); } catch { return false; }
      }
      expandedOperations += hits.length;
    } else if (action.action === 'unset') {
      if (!exactKeys(action, new Set(['action', 'target', 'properties']))
          || !plainObject(action.target) || !exactKeys(action.target, new Set(['id']))
          || !Array.isArray(action.properties) || !action.properties.length
          || new Set(action.properties).size !== action.properties.length) return false;
      const hits = resolve(action.target);
      if (!hits || hits.length !== 1) return false;
      const target = hits[0];
      const descriptor = capabilities.types[target.type];
      if (!descriptor?.generation || action.properties.some((key) => typeof key !== 'string' || !key
          || !target.propertyKeys?.includes(key)
          || (!descriptor.properties?.[key] && !descriptor.bindings?.[key] && !descriptor.events?.[key])
          || descriptor.properties?.[key]?.required)) return false;
      try { replay.apply({ op: 'set', id: target.id, unset: action.properties }); } catch { return false; }
      expandedOperations += 1;
    } else if (action.action === 'remove') {
      if (!exactKeys(action, new Set(['action', 'target']))) return false;
      const hits = resolve(action.target);
      if (!hits?.length) return false;
      const selected = new Set(hits.map(({ id }) => id));
      for (const target of hits) {
        const removed = replay.subtree(target.id);
        if (!target.parentId || removed.some((entry) => !capabilities.types[entry.type]?.generation)
            || removed.slice(1).some((entry) => selected.has(entry.id))) return false;
      }
      for (const target of hits) {
        try { replay.apply({ op: 'remove', id: target.id }); } catch { return false; }
      }
      expandedOperations += hits.length;
    } else if (action.action === 'add') {
      if (!exactKeys(action, new Set(['action', 'parent', 'items', 'beforeId', 'afterId']))
          || !Array.isArray(action.items) || !action.items.length
          || (action.beforeId !== undefined && action.afterId !== undefined)
          || !action.items.every((item) => validateDescriptorNode(item, capabilities))) return false;
      const parents = resolve(action.parent);
      if (!parents || parents.length !== 1) return false;
      const parent = parents[0];
      if (parent && (!capabilities.types[parent.type]?.generation
          || capabilities.types[parent.type].children !== 'ordered')) return false;
      for (const anchor of [action.beforeId, action.afterId]) {
        if (anchor !== undefined && (typeof anchor !== 'string' || !parent?.childIds.includes(anchor))) return false;
      }
      let previousAfter = action.afterId;
      for (const item of action.items) {
        let lowered;
        try { lowered = lower(item); } catch { return false; }
        const roots = lowered.filter((entry) => entry.parentId === null);
        for (const root of roots) {
          const entries = replayEntriesForRoot(lowered, root.id);
          try { replay.apply({ op: 'insert', parentId: parent.id, nodes: entries,
            ...(action.beforeId !== undefined ? { beforeId: action.beforeId } : {}),
            ...(previousAfter !== undefined ? { afterId: previousAfter } : {}) });
          } catch { return false; }
          if (previousAfter !== undefined) previousAfter = root.id;
          expandedOperations += 1;
        }
      }
    } else if (action.action === 'move') {
      if (!exactKeys(action, new Set(['action', 'target', 'parent', 'beforeId', 'afterId']))
          || !plainObject(action.target) || !exactKeys(action.target, new Set(['id']))
          || !plainObject(action.parent) || !exactKeys(action.parent, new Set(['id']))
          || (action.beforeId !== undefined && action.afterId !== undefined)) return false;
      const targets = resolve(action.target);
      const parents = resolve(action.parent);
      if (!targets || targets.length !== 1 || !parents || parents.length !== 1) return false;
      const target = targets[0]; const parent = parents[0];
      if (!target.parentId || !capabilities.types[parent.type]?.generation
          || capabilities.types[parent.type]?.children !== 'ordered'
          || replay.subtree(target.id).some((entry) => !capabilities.types[entry.type]?.generation)) return false;
      try { replay.apply({ op: 'move', id: target.id, parentId: parent.id,
        ...(action.beforeId !== undefined ? { beforeId: action.beforeId } : {}),
        ...(action.afterId !== undefined ? { afterId: action.afterId } : {}) }); } catch { return false; }
      expandedOperations += 1;
    } else {
      if (!exactKeys(action, new Set(['action', 'target', 'item'])) || !validateDescriptorNode(action.item, capabilities)) return false;
      const hits = resolve(action.target);
      if (!hits || hits.length !== 1) return false;
      const target = hits[0];
      if (replay.subtree(target.id).some((entry) => !capabilities.types[entry.type]?.generation)) return false;
      const replacementInput = action.item.id === target.id ? { ...action.item } : action.item;
      if (replacementInput !== action.item) delete replacementInput.id;
      let lowered;
      try { lowered = lower(replacementInput); } catch { return false; }
      const roots = lowered.filter((entry) => entry.parentId === null);
      if (roots.length !== 1) return false;
      const replacement = roots[0];
      if (replacement.type === target.type && action.item.id && action.item.id !== target.id) return false;
      const replacementId = replacement.type === target.type ? target.id : replacement.id;
      const entries = replayEntriesForRoot(lowered, roots[0].id, replacementId);
      if (!target.parentId) {
        entries[0].parentId = null;
        try { replay = createTopologyReplay(entries); } catch { return false; }
      } else {
        const parent = replay.get(target.parentId);
        const at = parent.childIds.indexOf(target.id);
        const next = parent.childIds[at + 1];
        try {
          replay.apply({ op: 'remove', id: target.id });
          replay.apply({ op: 'insert', parentId: parent.id, nodes: entries, ...(next ? { beforeId: next } : {}) });
        } catch { return false; }
        expandedOperations += 2;
      }
    }
    if (!enforce()) return false;
  }
  return true;
}

function validateResponse(value, capabilities, sceneIds, planProfile, sceneIndex) {
  if (!plainObject(value) || value.version !== 'satsuki-response/1'
      || !plainObject(value.catalog) || value.catalog.id !== capabilities.catalogId
      || value.catalog.revision !== capabilities.revision) return false;
  const common = ['version', 'kind', 'catalog'];
  if (value.kind === 'create' || value.kind === 'edit') {
    return exactKeys(value, new Set([...common, 'plan']))
      && value.plan?.op === value.kind
      && (value.kind === 'create' ? validateCreatePlan(value.plan, capabilities, planProfile) : validateEditPlan(value.plan, capabilities, sceneIds, sceneIndex));
  }
  if (value.kind === 'unsupported') return exactKeys(value, new Set([...common, 'reason']))
    && typeof value.reason === 'string' && value.reason.trim().length > 0 && value.reason.length <= capabilities.limits.maxStringLength;
  if (value.kind === 'ambiguous') return exactKeys(value, new Set([...common, 'question', 'candidates']))
    && typeof value.question === 'string' && value.question.trim().length > 0 && value.question.length <= capabilities.limits.maxStringLength
    && Array.isArray(value.candidates) && new Set(value.candidates).size === value.candidates.length
    && value.candidates.every((id) => sceneIds.has(id));
  return false;
}

function validateLegacyEdit(value, capabilities, sceneIndex) {
  if (!exactKeys(value, new Set(['version', 'ops'])) || value.version !== 'satsuki-edit/1'
      || !Array.isArray(value.ops) || !value.ops.length
      || value.ops.length > capabilities.limits.maxOperations) return false;
  let replay;
  try { replay = createTopologyReplay(sceneIndex); } catch { return false; }
  const qualified = (id) => Boolean(capabilities.types[replay.get(id)?.type]?.generation);
  const astTopology = (node, parentId = null, entries = []) => {
    entries.push({ id: node.id, type: node.type, parentId, childIds: (node.children ?? []).map((child) => child.id),
      propertyKeys: Object.keys(node).filter((key) => !['id', 'type', 'children'].includes(key)) });
    for (const child of node.children ?? []) astTopology(child, node.id, entries);
    return entries;
  };
  for (const operation of value.ops) {
    if (!plainObject(operation) || !['set', 'unset', 'insert', 'remove', 'move'].includes(operation.op)) return false;
    if (operation.op === 'set') {
      const target = replay.get(operation.id);
      const descriptor = capabilities.types[target?.type];
      if (!target || !descriptor?.generation || !exactKeys(operation, new Set(['op', 'id', 'props']))
          || !plainObject(operation.props) || !Object.keys(operation.props).length) return false;
      if (!validateChangedFields(operation.props, descriptor, capabilities)) return false;
      try { replay.apply({ op: 'set', id: operation.id, changes: operation.props }); } catch { return false; }
    } else if (operation.op === 'unset') {
      const target = replay.get(operation.id);
      const descriptor = capabilities.types[target?.type];
      if (!target || !descriptor?.generation || !exactKeys(operation, new Set(['op', 'id', 'properties']))
          || !Array.isArray(operation.properties) || !operation.properties.length
          || new Set(operation.properties).size !== operation.properties.length
          || operation.properties.some((key) => typeof key !== 'string' || !key
            || !target.propertyKeys?.includes(key)
            || (!descriptor.properties?.[key] && !descriptor.bindings?.[key] && !descriptor.events?.[key])
            || descriptor.properties?.[key]?.required)) return false;
      try { replay.apply({ op: 'set', id: operation.id, unset: operation.properties }); } catch { return false; }
    } else if (operation.op === 'insert') {
      const parent = replay.get(operation.parentId);
      if (!parent || !qualified(parent.id) || capabilities.types[parent.type]?.children !== 'ordered'
          || !exactKeys(operation, new Set(['op', 'parentId', 'beforeId', 'afterId', 'node']))
          || (operation.beforeId !== undefined && operation.afterId !== undefined)
          || !validateDescriptorNode(operation.node, capabilities, { ast: true, ids: new Set(replay.snapshot().map(({ id }) => id)) })) return false;
      try { replay.apply({ op: 'insert', parentId: parent.id, nodes: astTopology(operation.node),
        ...(operation.beforeId !== undefined ? { beforeId: operation.beforeId } : {}),
        ...(operation.afterId !== undefined ? { afterId: operation.afterId } : {}) }); } catch { return false; }
    } else if (operation.op === 'remove') {
      if (!exactKeys(operation, new Set(['op', 'id'])) || !replay.get(operation.id)?.parentId
          || replay.subtree(operation.id).some((entry) => !qualified(entry.id))) return false;
      try { replay.apply({ op: 'remove', id: operation.id }); } catch { return false; }
    } else {
      const target = replay.get(operation.id);
      const parent = replay.get(operation.parentId);
      if (!target?.parentId || !parent || !qualified(parent.id)
          || replay.subtree(operation.id).some((entry) => !qualified(entry.id)) || capabilities.types[parent.type]?.children !== 'ordered'
          || !exactKeys(operation, new Set(['op', 'id', 'parentId', 'beforeId', 'afterId']))
          || (operation.beforeId !== undefined && operation.afterId !== undefined)
          || operation.beforeId === operation.id || operation.afterId === operation.id) return false;
      try { replay.apply({ op: 'move', id: operation.id, parentId: operation.parentId,
        ...(operation.beforeId !== undefined ? { beforeId: operation.beforeId } : {}),
        ...(operation.afterId !== undefined ? { afterId: operation.afterId } : {}) }); } catch { return false; }
    }
  }
  return true;
}

function validateCompleted(value, constraints) {
  const { format, capabilities } = constraints;
  const sceneIds = new Set(constraints.sceneIds ?? []);
  if (format === 'satsuki-ast/1') return validateAst(value, capabilities);
  if (format === 'satsuki-ir/1') return value?.op === 'create'
    ? validateCreatePlan(value, capabilities, constraints.planProfile) : validateEditPlan(value, capabilities, sceneIds, constraints.sceneIndex);
  if (format === 'satsuki-response/1') return validateResponse(value, capabilities, sceneIds, constraints.planProfile, constraints.sceneIndex);
  if (format === 'satsuki-edit/1') return validateLegacyEdit(value, capabilities, constraints.sceneIndex ?? []);
  return false;
}

function createAstPrefixChecker(capabilities) {
  return function checkAstPrefix(text) {
    let index = 0;
    let nodeCount = 0;
    const ids = new Set();
    const fail = () => { throw INVALID; };
    const unfinished = () => { throw INCOMPLETE; };
    const whitespace = () => { while (/\s/.test(text[index] ?? '')) index += 1; };
    const take = (char) => { whitespace(); if (index === text.length) unfinished(); if (text[index++] !== char) fail(); };

    function string(allowed = null, nonempty = false) {
      whitespace();
      if (index === text.length) unfinished();
      if (text[index] !== '"') fail();
      const start = index;
      if (allowed) {
        const spellings = [...allowed].map((value) => JSON.stringify(value));
        if (!spellings.length) fail();
        for (; index < text.length; index += 1) {
          const prefix = text.slice(start, index + 1);
          if (!spellings.some((candidate) => candidate.startsWith(prefix))) fail();
          if (spellings.includes(prefix)) { index += 1; return JSON.parse(prefix); }
        }
        unfinished();
      }
      index += 1;
      let escaped = false;
      for (; index < text.length; index += 1) {
        if (escaped) { escaped = false; if (text[index] === 'u') index += 4; continue; }
        if (text[index] === '\\') { escaped = true; continue; }
        if (text[index] === '"') {
          let value;
          try { value = JSON.parse(text.slice(start, ++index)); } catch { fail(); }
          if (nonempty && !value) fail();
          return value;
        }
      }
      unfinished();
    }

    function schemaValue(schema) {
      whitespace();
      if (index === text.length) unfinished();
      const start = index;
      let quoted = false;
      let escaped = false;
      let depth = 0;
      for (; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') quoted = false;
          continue;
        }
        if (char === '"') quoted = true;
        else if (char === '{' || char === '[') depth += 1;
        else if (char === '}' || char === ']') {
          if (depth === 0) break;
          depth -= 1;
        } else if (char === ',' && depth === 0) break;
      }
      const raw = text.slice(start, index).trimEnd();
      let value;
      try { value = JSON.parse(raw); } catch { if (index === text.length) unfinished(); fail(); }
      if (validatePropertyValue(value, schema).length) fail();
    }

    function node(depth, scopedBindings = false) {
      if (depth > capabilities.limits.maxDepth || ++nodeCount > capabilities.limits.maxNodes) fail();
      take('{');
      const first = string(new Set(['id', 'type'])); take(':');
      let id; let type;
      if (first === 'id') {
        id = string(null, true); take(','); string(new Set(['type'])); take(':');
        type = string(new Set(Object.entries(capabilities.types).filter(([, descriptor]) => descriptor.generation).map(([name]) => name)));
      } else {
        type = string(new Set(Object.entries(capabilities.types).filter(([, descriptor]) => descriptor.generation).map(([name]) => name)));
        take(','); string(new Set(['id'])); take(':'); id = string(null, true);
      }
      if (ids.has(id)) fail(); ids.add(id);
      const descriptor = capabilities.types[type];
      const allowed = new Set(['children', ...Object.keys(descriptor.properties),
        ...Object.keys(descriptor.bindings), ...Object.keys(descriptor.events)]);
      if (descriptor.children !== 'ordered') allowed.delete('children');
      const seen = new Set();
      while (true) {
        whitespace(); if (index === text.length) unfinished();
        if (text[index] === '}') {
          for (const [key, schema] of Object.entries(descriptor.properties)) {
            const suppliedByBinding = Object.entries(descriptor.bindings)
              .some(([bindingKey, binding]) => binding.valueProperty === key && seen.has(bindingKey));
            if (schema.required && !seen.has(key) && !suppliedByBinding) fail();
          }
          index += 1; return;
        }
        take(',');
        const key = string(new Set([...allowed].filter((candidate) => !seen.has(candidate))));
        seen.add(key); take(':');
        if (key === 'children') {
          take('['); whitespace(); if (index === text.length) unfinished();
          if (text[index] === ']') { index += 1; continue; }
          while (true) {
            node(depth + 1, scopedBindings); whitespace(); if (index === text.length) unfinished();
            if (text[index] === ']') { index += 1; break; }
            take(',');
          }
        } else if (descriptor.bindings[key]) {
          const binding = descriptor.bindings[key];
          if (scopedBindings && binding.direction === 'read') {
            const path = string(null, true);
            if (!validBindingPath(path)) fail();
            continue;
          }
          const paths = capabilities.bindings.filter((candidate) => resolveCapabilityBinding(capabilities, candidate.path, binding.direction) === candidate
            && bindingMatches(candidate.type, binding.type)
            && (binding.direction !== 'readWrite' || candidate.writable)).map((candidate) => candidate.path);
          string(new Set(paths));
        } else if (descriptor.events[key]) {
          const event = descriptor.events[key];
          string(new Set(Object.entries(capabilities.actions).filter(([, action]) => eventDescriptorsCompatible(event, action)).map(([name]) => name)));
        } else if (descriptor.properties[key].$ref === 'node') {
          node(depth + 1, scopedBindings || descriptor.collection?.template === key);
        } else schemaValue(descriptor.properties[key]);
      }
    }

    try {
      take('{'); string(new Set(['version'])); take(':'); string(new Set(['1']));
      take(','); string(new Set(['root'])); take(':'); node(1); take('}'); whitespace();
      if (index !== text.length) fail();
      return { valid: true, complete: true };
    } catch (error) {
      if (error === INCOMPLETE) return { valid: true, complete: false };
      if (error === INVALID) return { valid: false, complete: false };
      throw error;
    }
  };
}

/**
 * Build a descriptor-driven checker. Incomplete output is constrained as exact
 * JSON; descriptor semantics are applied once a complete object is available.
 */
export function createSatsukiPrefixChecker(constraints = {}) {
  if (constraints.version !== 'satsuki-decoding-constraints/1') {
    throw new TypeError('Satsuki decoding constraints version is required');
  }
  const checked = validateCapabilitySnapshot(constraints.capabilities);
  if (!checked.valid) throw new TypeError(`Invalid decoding capabilities: ${checked.errors.join('; ')}`);
  const snapshot = structuredClone(constraints);
  const maxDepth = snapshot.capabilities.limits.maxDepth + 8;
  const maxBytes = snapshot.capabilities.limits.maxResponseBytes;
  const checkAstPrefix = snapshot.format === 'satsuki-ast/1' ? createAstPrefixChecker(snapshot.capabilities) : null;

  return function checkSatsukiPrefix(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > maxBytes) {
      return { valid: false, complete: false };
    }
    const syntax = isJsonObjectPrefix(text, { maxDepth });
    if (!syntax.valid) return syntax;
    if (!syntax.complete) return checkAstPrefix ? checkAstPrefix(text) : syntax;
    if (hasDuplicateKeys(text)) return { valid: false, complete: false };
    let value;
    try { value = JSON.parse(text); } catch { return { valid: false, complete: false }; }
    return validateCompleted(value, snapshot)
      ? { valid: true, complete: true }
      : { valid: false, complete: false };
  };
}

const MODEL_IR_FORMAT = 'satsuki-model/0';
const MODEL_IR_SAFE_ATOM = /^[A-Za-z_][A-Za-z0-9_.:/-]*$/;
const MODEL_IR_CREATE_FIELDS = ['layout', 'title', 'columns', 'ratio'];
const MODEL_IR_ACTIONS = ['set', 'unset', 'remove', 'add', 'move', 'replace'];
const MODEL_IR_STRUCTURAL_NODE_KEYS = new Set(['id', 'type', 'items', 'children']);
const MODEL_IR_NODE_ITEMS = Symbol('model-ir-node-items');
const MODEL_IR_INCOMPLETE = Symbol('model-ir-incomplete');
const MODEL_IR_INVALID = Symbol('model-ir-invalid');

function modelIrFail() { throw MODEL_IR_INVALID; }
function modelIrIncomplete() { throw MODEL_IR_INCOMPLETE; }

function modelIrAtom(value) {
  return MODEL_IR_SAFE_ATOM.test(value) ? value : JSON.stringify(value);
}

function modelIrAssignmentKey(value) {
  return MODEL_IR_STRUCTURAL_NODE_KEYS.has(value) ? `[${JSON.stringify(value)}]` : modelIrAtom(value);
}

function modelIrUnicodePrefix(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xdc00 && code <= 0xdfff) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      if (index + 1 === text.length) return true;
      const low = text.charCodeAt(++index);
      if (low < 0xdc00 || low > 0xdfff) return false;
    }
  }
  return true;
}

class ModelIrCursor {
  constructor(text, maxDepth, partial = false) {
    this.text = text;
    this.index = 0;
    this.maxDepth = maxDepth;
    this.partial = partial;
  }

  get done() { return this.index === this.text.length; }
  get rest() { return this.text.slice(this.index); }

  fixed(expected) {
    const remaining = this.rest;
    if (expected.startsWith(remaining) && remaining.length < expected.length) modelIrIncomplete();
    if (!remaining.startsWith(expected)) modelIrFail();
    this.index += expected.length;
  }

  choice(values) {
    const remaining = this.rest;
    const exact = values.find((value) => remaining.startsWith(value));
    if (exact !== undefined) { this.index += exact.length; return exact; }
    if (values.some((value) => value.startsWith(remaining))) modelIrIncomplete();
    modelIrFail();
  }

  atom(allowed = null) {
    const start = this.index;
    if (this.done) modelIrIncomplete();
    if (this.text[this.index] === '"') {
      let escaped = false;
      let unicode = 0;
      this.index += 1;
      while (!this.done) {
        const char = this.text[this.index++];
        if (unicode > 0) {
          if (!/[0-9a-fA-F]/.test(char)) modelIrFail();
          unicode -= 1;
        } else if (escaped) {
          escaped = false;
          if (char === 'u') unicode = 4;
          else if (!'"\\/bfnrt'.includes(char)) modelIrFail();
        } else if (char === '\\') escaped = true;
        else if (char === '"') {
          const source = this.text.slice(start, this.index);
          let value;
          try { value = JSON.parse(source); } catch { modelIrFail(); }
          if (typeof value !== 'string' || !value || modelIrAtom(value) !== source) modelIrFail();
          if (allowed && !allowed.includes(value)) modelIrFail();
          return value;
        } else if (char.charCodeAt(0) <= 0x1f) modelIrFail();
      }
      modelIrIncomplete();
    }
    while (!this.done && /[A-Za-z0-9_.:/-]/.test(this.text[this.index])) this.index += 1;
    const source = this.text.slice(start, this.index);
    if (!MODEL_IR_SAFE_ATOM.test(source)) modelIrFail();
    if (allowed) {
      if (allowed.includes(source)) return source;
      if (this.done && allowed.some((value) => modelIrAtom(value).startsWith(source))) modelIrIncomplete();
      modelIrFail();
    }
    return source;
  }

  ref(allowed = null) {
    this.fixed('#');
    return this.atom(allowed);
  }

  json() {
    const start = this.index;
    if (this.done) modelIrIncomplete();
    for (let end = start + 1; end <= this.text.length; end += 1) {
      if (end !== this.text.length && this.text[end] !== ' ') continue;
      const source = this.text.slice(start, end);
      try {
        const value = JSON.parse(source);
        if (canonicalJson(value) !== source) {
          if (this.partial && end === this.text.length && typeof value === 'number'
              && /^-?(?:0|[1-9]\d*)(?:\.\d*)?(?:e[+-]?\d*)?$/.test(source)) modelIrIncomplete();
          modelIrFail();
        }
        this.index = end;
        return value;
      } catch (error) {
        if (error === MODEL_IR_INVALID) throw error;
      }
    }
    const fragment = this.text.slice(start);
    if (!isJsonObjectPrefix(`{"value":${fragment}`, { maxDepth: this.maxDepth + 2 }).valid) modelIrFail();
    modelIrIncomplete();
  }
}

function modelIrCompatibleBindings(capabilities, binding) {
  return capabilities.bindings
    .filter((candidate) => resolveCapabilityBinding(capabilities, candidate.path, binding.direction) === candidate
      && bindingMatches(candidate.type, binding.type)
      && (binding.direction !== 'readWrite' || candidate.writable))
    .map(({ path }) => path);
}

function parseModelIrProperty(cursor, key, descriptor, capabilities) {
  const binding = descriptor.bindings?.[key];
  const event = descriptor.events?.[key];
  if (binding) {
    cursor.fixed('&');
    return cursor.atom(modelIrCompatibleBindings(capabilities, binding));
  }
  if (event) {
    cursor.fixed('!');
    const actions = Object.entries(capabilities.actions)
      .filter(([, action]) => eventDescriptorsCompatible(event, action))
      .map(([name]) => name);
    return cursor.atom(actions);
  }
  const value = cursor.json();
  if (key === 'repeat') {
    if (!descriptor.repeat || !Number.isSafeInteger(value)
        || value < 1 || value > capabilities.limits.maxRepeat) modelIrFail();
  } else if (key === 'labels') {
    if (!descriptor.repeat || !Array.isArray(value)
        || value.some((label) => typeof label !== 'string' || label.length > capabilities.limits.maxStringLength)) modelIrFail();
  } else if (validatePropertyValue(value, descriptor.properties[key], `$.${key}`).length) {
    if (cursor.partial && cursor.done && typeof value === 'number') modelIrIncomplete();
    modelIrFail();
  }
  return value;
}

function modelIrPropertyKeys(descriptor) {
  const keys = [
    ...Object.keys(descriptor.properties ?? {}),
    ...Object.keys(descriptor.bindings ?? {}),
    ...Object.keys(descriptor.events ?? {}),
  ];
  if (descriptor.repeat) keys.push('repeat', 'labels');
  return [...new Set(keys)].sort();
}

function parseModelIrProperties(cursor, descriptor, capabilities, { requireOne = false, strictRequired = false } = {}) {
  const allowed = modelIrPropertyKeys(descriptor);
  const props = {};
  let last = -1;
  while (!cursor.done) {
    cursor.fixed(' ');
    const remaining = allowed.filter((key, index) => index > last && !Object.hasOwn(props, key));
    if (!remaining.length) modelIrFail();
    const encoded = cursor.choice(remaining.map(modelIrAssignmentKey));
    const key = remaining.find((candidate) => modelIrAssignmentKey(candidate) === encoded);
    const keyIndex = allowed.indexOf(key);
    if (keyIndex <= last) modelIrFail();
    last = keyIndex;
    cursor.fixed('=');
    props[key] = parseModelIrProperty(cursor, key, descriptor, capabilities);
  }
  if (requireOne && !Object.keys(props).length) modelIrFail();
  if (strictRequired) {
    for (const [key, schema] of Object.entries(descriptor.properties ?? {})) {
      const suppliedByBinding = Object.entries(descriptor.bindings ?? {})
        .some(([bindingKey, rule]) => rule.valueProperty === key && Object.hasOwn(props, bindingKey));
      if (schema.required && !Object.hasOwn(schema, 'default')
          && !Object.hasOwn(props, key) && !suppliedByBinding) modelIrFail();
    }
    for (const [bindingKey, rule] of Object.entries(descriptor.bindings ?? {})) {
      if (rule.valueProperty && Object.hasOwn(props, bindingKey) && Object.hasOwn(props, rule.valueProperty)) modelIrFail();
    }
    if (Object.hasOwn(props, 'labels')
        && (!Object.hasOwn(props, 'repeat') || props.labels.length !== props.repeat)) modelIrFail();
  }
  return props;
}

function parseModelIrNodeLine(content, snapshot, { strict = false } = {}) {
  const { capabilities } = snapshot;
  const cursor = new ModelIrCursor(content, capabilities.limits.maxDepth, !strict);
  cursor.fixed('+ ');
  const types = Object.entries(capabilities.types)
    .filter(([, descriptor]) => descriptor.generation)
    .map(([name]) => name);
  const type = cursor.atom(types);
  const descriptor = capabilities.types[type];
  let id;
  if (cursor.rest.startsWith(' #')) {
    cursor.fixed(' ');
    id = cursor.ref();
  }
  if (cursor.rest === ' ' && !strict) modelIrIncomplete();
  const props = parseModelIrProperties(cursor, descriptor, capabilities, { strictRequired: strict });
  return { type, ...(id !== undefined ? { id } : {}), ...props, [MODEL_IR_NODE_ITEMS]: [], descriptor };
}

function parseModelIrHeader(line, snapshot, { strict = false } = {}) {
  const cursor = new ModelIrCursor(line, snapshot.capabilities.limits.maxDepth, !strict);
  cursor.fixed('S0 ');
  const kind = cursor.choice(['create', 'edit', 'unsupported', 'ambiguous']);
  if (kind === 'edit') {
    if (!cursor.done) modelIrFail();
    return { kind, plan: { op: 'edit', actions: [] } };
  }
  if (kind === 'unsupported') {
    cursor.fixed(' reason=');
    const reason = cursor.json();
    if (typeof reason !== 'string' || !reason.trim()
        || reason.length > snapshot.capabilities.limits.maxStringLength || !cursor.done) modelIrFail();
    return { kind, reason };
  }
  if (kind === 'ambiguous') {
    cursor.fixed(' question=');
    const question = cursor.json();
    cursor.fixed(' candidates=');
    const candidates = cursor.json();
    const sceneIds = new Set(snapshot.sceneIds ?? []);
    if (typeof question !== 'string' || !question.trim()
        || question.length > snapshot.capabilities.limits.maxStringLength
        || !Array.isArray(candidates) || new Set(candidates).size !== candidates.length
        || candidates.some((id) => typeof id !== 'string' || !sceneIds.has(id))
        || canonicalJson(candidates.slice().sort()) !== canonicalJson(candidates) || !cursor.done) modelIrFail();
    return { kind, question, candidates };
  }

  const plan = { op: 'create', items: [] };
  let last = -1;
  while (!cursor.done) {
    cursor.fixed(' ');
    const remaining = MODEL_IR_CREATE_FIELDS.filter((key, index) => index > last);
    const key = cursor.atom(remaining);
    last = MODEL_IR_CREATE_FIELDS.indexOf(key);
    cursor.fixed('=');
    plan[key] = cursor.json();
    if (key === 'layout' && (typeof plan[key] !== 'string' || !snapshot.planProfile.recipes.layouts[plan[key]])) modelIrFail();
    const layoutName = plan.layout ?? snapshot.planProfile.recipes.defaultLayout;
    const layout = snapshot.planProfile.recipes.layouts[layoutName];
    if (key === 'title') {
      const titleChild = resolveLayoutTitleChild(snapshot.planProfile.recipes.version, layout);
      const titleSchema = snapshot.capabilities.types[titleChild?.type]?.properties?.[titleChild?.property];
      if (typeof plan[key] !== 'string' || plan[key].length > snapshot.capabilities.limits.maxStringLength
          || !titleSchema || validatePropertyValue(plan[key], titleSchema).length
          || snapshot.capabilities.limits.maxDepth < 2) modelIrFail();
    }
    if (key === 'columns' && (!layout.columnsProperty
        || validatePropertyValue(plan[key], snapshot.capabilities.types[layout.rootType]?.properties?.[layout.columnsProperty]).length)) modelIrFail();
    if (key === 'ratio' && (!layout.ratioProperty || !layout.arity
        || !Array.isArray(plan[key]) || plan[key].length !== layout.arity
        || plan[key].some((part) => typeof part !== 'number' || !Number.isFinite(part) || part <= 0))) modelIrFail();
  }
  if (strict) {
    const layoutName = plan.layout ?? snapshot.planProfile.recipes.defaultLayout;
    if (!snapshot.planProfile.recipes.layouts[layoutName]) modelIrFail();
  }
  return { kind, plan };
}

function modelIrScene(snapshot) {
  const scene = new Map((snapshot.sceneIndex ?? []).map((entry) => [entry.id, {
    ...structuredClone(entry),
    childIds: [...(entry.childIds ?? [])],
  }]));
  scene.modelCounter = 1;
  return scene;
}

function parseModelIrActionLine(content, snapshot, scene, { strict = false } = {}) {
  const cursor = new ModelIrCursor(content, snapshot.capabilities.limits.maxDepth, !strict);
  const action = cursor.choice(MODEL_IR_ACTIONS);
  cursor.fixed(' ');
  const ids = [...scene.entries()]
    .filter(([, entry]) => entry.modelSelectable !== false)
    .map(([id]) => id);
  const target = cursor.ref(ids);
  const targetEntry = scene.get(target);
  const descriptor = snapshot.capabilities.types[targetEntry?.type];
  if (!descriptor?.generation) modelIrFail();

  if (action === 'set') {
    const props = parseModelIrProperties(cursor, descriptor, snapshot.capabilities, { requireOne: strict });
    for (const [bindingKey, rule] of Object.entries(descriptor.bindings ?? {})) {
      if (rule.valueProperty && (targetEntry.propertyKeys?.includes(bindingKey) || Object.hasOwn(props, bindingKey))
          && (targetEntry.propertyKeys?.includes(rule.valueProperty) || Object.hasOwn(props, rule.valueProperty))) modelIrFail();
    }
    return { action, target: { id: target }, props };
  }
  if (action === 'unset') {
    cursor.fixed(' ');
    const properties = cursor.json();
    const sorted = Array.isArray(properties) ? properties.slice().sort() : [];
    if (!Array.isArray(properties) || !properties.length || new Set(properties).size !== properties.length
        || properties.some((key) => typeof key !== 'string' || !key
          || !targetEntry.propertyKeys?.includes(key)
          || (!descriptor.properties?.[key] && !descriptor.bindings?.[key] && !descriptor.events?.[key])
          || descriptor.properties?.[key]?.required)
        || canonicalJson(sorted) !== canonicalJson(properties) || !cursor.done) modelIrFail();
    return { action, target: { id: target }, properties };
  }
  if (action === 'remove') {
    if (!targetEntry.parentId) modelIrFail();
    if (!cursor.done) modelIrFail();
    return { action, target: { id: target } };
  }
  if (action === 'replace') {
    if (!cursor.done) modelIrFail();
    return { action, target: { id: target }, item: null };
  }
  if (action === 'add') {
    if (descriptor.children !== 'ordered') modelIrFail();
    const result = { action, parent: { id: target }, items: [] };
    if (!cursor.done) {
      cursor.fixed(' ');
      const key = cursor.choice(['before', 'after']);
      cursor.fixed('=');
      const anchor = cursor.ref(targetEntry.childIds ?? []);
      result[`${key}Id`] = anchor;
    }
    if (!cursor.done) modelIrFail();
    return result;
  }
  cursor.fixed(' parent=');
  if (!targetEntry.parentId) modelIrFail();
  const parent = cursor.ref(ids);
  if (snapshot.capabilities.types[scene.get(parent)?.type]?.children !== 'ordered') modelIrFail();
  const result = { action, target: { id: target }, parent: { id: parent } };
  if (!cursor.done) {
    cursor.fixed(' ');
    const key = cursor.choice(['before', 'after']);
    cursor.fixed('=');
    result[`${key}Id`] = cursor.ref(scene.get(parent)?.childIds ?? []);
  }
  if (!cursor.done) modelIrFail();
  return result;
}

function modelIrIndent(line) {
  let indent = 0;
  while (line[indent] === ' ') indent += 1;
  return indent;
}

function addModelIrNode(forest, stack, indent, node, baseIndent, maxDepth) {
  if (indent < baseIndent || indent % 2 !== 0) modelIrFail();
  while (stack.length && stack.at(-1).indent >= indent) stack.pop();
  let parent = null;
  if (indent === baseIndent) forest.push(node);
  else {
    parent = stack.at(-1);
    if (!parent || parent.indent !== indent - 2 || parent.node.descriptor.children !== 'ordered') modelIrFail();
    parent.node[MODEL_IR_NODE_ITEMS].push(node);
  }
  const depth = ((indent - baseIndent) / 2) + 1;
  if (depth > maxDepth) modelIrFail();
  stack.push({ indent, node, multiplier: (parent?.multiplier ?? 1) * (node.repeat ?? 1) });
}

function stripModelIrDescriptors(node) {
  const { descriptor, [MODEL_IR_NODE_ITEMS]: items, ...fields } = node;
  if (items.length && Object.hasOwn(fields, 'items')) modelIrFail();
  return { ...fields, ...(items.length ? { items: items.map(stripModelIrDescriptors) } : {}) };
}

function modelIrExpandedNodeCount(nodes, multiplier = 1) {
  let count = 0;
  for (const node of nodes) {
    const copies = node.repeat ?? 1;
    const nextMultiplier = multiplier * copies;
    count += nextMultiplier;
    count += modelIrExpandedNodeCount(node[MODEL_IR_NODE_ITEMS] ?? [], nextMultiplier);
  }
  return count;
}

function modelIrNodeDepth(nodes, depth = 0) {
  let maximum = depth;
  for (const node of nodes) maximum = Math.max(maximum, modelIrNodeDepth(node[MODEL_IR_NODE_ITEMS] ?? [], depth + 1));
  return maximum;
}

function modelIrActionCost(scene, action, forest = []) {
  if (action.action === 'add') return forest.length;
  if (action.action === 'replace') return scene.get(action.target.id)?.parentId ? 2 : 1;
  return 1;
}

function modelIrSceneSubtreeSize(scene, id, visited = new Set()) {
  if (visited.has(id) || !scene.has(id)) return 0;
  visited.add(id);
  return 1 + (scene.get(id).childIds ?? [])
    .reduce((total, childId) => total + modelIrSceneSubtreeSize(scene, childId, visited), 0);
}

function applyModelIrSceneAction(scene, action, forest = []) {
  const remove = (id) => {
    const entry = scene.get(id);
    for (const childId of entry?.childIds ?? []) remove(childId);
    if (entry?.parentId && scene.has(entry.parentId)) {
      const parent = scene.get(entry.parentId);
      parent.childIds = parent.childIds.filter((childId) => childId !== id);
    }
    scene.delete(id);
  };
  const add = (node, parentId, effectiveId = node.id) => {
    const explicit = typeof effectiveId === 'string' && effectiveId;
    const id = explicit ? effectiveId : `\u0000model-prefix-${scene.modelCounter++}`;
    if (scene.has(id)) modelIrFail();
    const entry = {
      id,
      type: node.type,
      parentId,
      childIds: [],
      propertyKeys: Object.keys(node).filter((key) => !['id', 'type', 'descriptor'].includes(key)),
      modelSelectable: Boolean(explicit),
    };
    scene.set(id, entry);
    if (parentId && scene.has(parentId)) scene.get(parentId).childIds.push(id);
    for (const child of node[MODEL_IR_NODE_ITEMS]) add(child, id);
  };

  if (action.action === 'set') {
    const entry = scene.get(action.target.id);
    for (const key of Object.keys(action.props)) if (!entry.propertyKeys.includes(key)) entry.propertyKeys.push(key);
  } else if (action.action === 'unset') {
    const entry = scene.get(action.target.id);
    entry.propertyKeys = entry.propertyKeys.filter((key) => !action.properties.includes(key));
  } else if (action.action === 'remove') remove(action.target.id);
  else if (action.action === 'add') {
    for (const node of forest) add(node, action.parent.id);
  } else if (action.action === 'move') {
    const entry = scene.get(action.target.id);
    if (!entry?.parentId || !scene.has(action.parent.id)) modelIrFail();
    let ancestor = scene.get(action.parent.id);
    while (ancestor) {
      if (ancestor.id === entry.id) modelIrFail();
      ancestor = ancestor.parentId ? scene.get(ancestor.parentId) : null;
    }
    if (entry.parentId && scene.has(entry.parentId)) {
      const previous = scene.get(entry.parentId);
      previous.childIds = previous.childIds.filter((id) => id !== entry.id);
    }
    entry.parentId = action.parent.id;
    if (!scene.get(action.parent.id).childIds.includes(entry.id)) scene.get(action.parent.id).childIds.push(entry.id);
  } else if (action.action === 'replace') {
    const target = scene.get(action.target.id);
    const replacement = forest[0];
    const parentId = target?.parentId ?? null;
    const effectiveId = replacement?.type === target?.type ? target.id : replacement?.id;
    remove(action.target.id);
    if (replacement && effectiveId) add(replacement, parentId, effectiveId);
  }
}

function parseModelIrComplete(text, snapshot) {
  if (!text || text.endsWith('\n')) modelIrFail();
  const lines = text.split('\n');
  const document = parseModelIrHeader(lines[0], snapshot, { strict: true });
  if (document.kind === 'unsupported' || document.kind === 'ambiguous') {
    if (lines.length !== 1) modelIrFail();
  } else if (document.kind === 'create') {
    const stack = [];
    for (const line of lines.slice(1)) {
      const indent = modelIrIndent(line);
      const node = parseModelIrNodeLine(line.slice(indent), snapshot, { strict: true });
      addModelIrNode(document.plan.items, stack, indent, node, 0, snapshot.capabilities.limits.maxDepth);
    }
    document.plan.items = document.plan.items.map(stripModelIrDescriptors);
  } else {
    const scene = modelIrScene(snapshot);
    let expandedOperations = 0;
    let index = 1;
    while (index < lines.length) {
      if (modelIrIndent(lines[index]) !== 0) modelIrFail();
      const parsed = parseModelIrActionLine(lines[index], snapshot, scene, { strict: true });
      index += 1;
      let blockForest = [];
      if (parsed.action === 'add' || parsed.action === 'replace') {
        const forest = [];
        const stack = [];
        while (index < lines.length && modelIrIndent(lines[index]) > 0) {
          const indent = modelIrIndent(lines[index]);
          const node = parseModelIrNodeLine(lines[index].slice(indent), snapshot, { strict: true });
          addModelIrNode(forest, stack, indent, node, 2, snapshot.capabilities.limits.maxDepth);
          index += 1;
        }
        if (parsed.action === 'add') {
          if (!forest.length) modelIrFail();
          parsed.items = forest.map(stripModelIrDescriptors);
        } else {
          if (forest.length !== 1) modelIrFail();
          parsed.item = stripModelIrDescriptors(forest[0]);
        }
        blockForest = forest;
      }
      expandedOperations += modelIrActionCost(scene, parsed, blockForest);
      if (document.plan.actions.length + 1 > snapshot.capabilities.limits.maxOperations
          || expandedOperations > snapshot.capabilities.limits.maxOperations) modelIrFail();
      applyModelIrSceneAction(scene, parsed, blockForest);
      document.plan.actions.push(parsed);
    }
    if (!document.plan.actions.length) modelIrFail();
  }
  const envelope = document.kind === 'create' || document.kind === 'edit'
    ? { version: 'satsuki-response/1', kind: document.kind,
      catalog: { id: snapshot.capabilities.catalogId, revision: snapshot.capabilities.revision }, plan: document.plan }
    : { version: 'satsuki-response/1', kind: document.kind,
      catalog: { id: snapshot.capabilities.catalogId, revision: snapshot.capabilities.revision },
      ...(document.kind === 'unsupported' ? { reason: document.reason }
        : { question: document.question, candidates: document.candidates }) };
  if (!validateCompleted(envelope, { ...snapshot, format: 'satsuki-response/1' })) modelIrFail();
  return document;
}

function modelIrAllowedNodeIndents(stack, baseIndent) {
  const allowed = new Set([baseIndent]);
  for (const entry of stack) allowed.add(entry.indent);
  const last = stack.at(-1);
  if (last?.node.descriptor.children === 'ordered') allowed.add(last.indent + 2);
  return [...allowed].sort((left, right) => left - right);
}

function parseModelIrFullNodeLines(lines, snapshot, baseIndent) {
  const forest = [];
  const stack = [];
  for (const line of lines) {
    const indent = modelIrIndent(line);
    const node = parseModelIrNodeLine(line.slice(indent), snapshot, { strict: true });
    addModelIrNode(forest, stack, indent, node, baseIndent, snapshot.capabilities.limits.maxDepth);
  }
  return { forest, stack };
}

function modelIrPartialNodeLine(line, snapshot, stack, baseIndent, existingCount = 0, depthOffset = 0) {
  const indent = modelIrIndent(line);
  const allowed = modelIrAllowedNodeIndents(stack, baseIndent);
  if (indent === line.length) {
    return allowed.some((candidate) => candidate >= indent
      && (candidate === indent || ' '.repeat(candidate).startsWith(line)));
  }
  if (!allowed.includes(indent)) return false;
  try {
    const node = parseModelIrNodeLine(line.slice(indent), snapshot, { strict: false });
    const parent = [...stack].reverse().find((entry) => entry.indent === indent - 2);
    const multiplier = (parent?.multiplier ?? 1) * (node.repeat ?? 1);
    if (existingCount + multiplier > snapshot.capabilities.limits.maxNodes
        || ((indent - baseIndent) / 2) + 1 + depthOffset > snapshot.capabilities.limits.maxDepth) return false;
    return true;
  } catch (error) {
    if (error === MODEL_IR_INCOMPLETE) return true;
    if (error === MODEL_IR_INVALID) return false;
    throw error;
  }
}

function modelIrPrefixValid(text, snapshot) {
  const lines = text.split('\n');
  const partial = lines.pop();
  if (!lines.length) {
    try { parseModelIrHeader(partial, snapshot); return true; }
    catch (error) {
      if (error === MODEL_IR_INCOMPLETE) return true;
      if (error === MODEL_IR_INVALID) return false;
      throw error;
    }
  }

  let header;
  try { header = parseModelIrHeader(lines.shift(), snapshot, { strict: true }); }
  catch (error) {
    if (error === MODEL_IR_INCOMPLETE || error === MODEL_IR_INVALID) return false;
    throw error;
  }
  if (header.kind === 'unsupported' || header.kind === 'ambiguous') return false;

  if (header.kind === 'create') {
    let state;
    try { state = parseModelIrFullNodeLines(lines, snapshot, 0); }
    catch (error) {
      if (error === MODEL_IR_INCOMPLETE || error === MODEL_IR_INVALID) return false;
      throw error;
    }
    const generated = 1 + (header.plan.title !== undefined ? 1 : 0);
    const count = generated + modelIrExpandedNodeCount(state.forest);
    if (count > snapshot.capabilities.limits.maxNodes
        || modelIrNodeDepth(state.forest) + 1 > snapshot.capabilities.limits.maxDepth) return false;
    return modelIrPartialNodeLine(partial, snapshot, state.stack, 0, count, 1);
  }

  const scene = modelIrScene(snapshot);
  let pending = null;
  const actions = [];
  let forest = [];
  let stack = [];
  let expandedOperations = 0;
  const finishPending = () => {
    if (!pending) return;
    if (pending.action === 'add' && !forest.length) modelIrFail();
    if (pending.action === 'replace' && forest.length !== 1) modelIrFail();
    expandedOperations += modelIrActionCost(scene, pending, forest);
    if (actions.length + 1 > snapshot.capabilities.limits.maxOperations
        || expandedOperations > snapshot.capabilities.limits.maxOperations) modelIrFail();
    applyModelIrSceneAction(scene, pending, forest);
    if (scene.size > snapshot.capabilities.limits.maxNodes) modelIrFail();
    actions.push(pending);
    pending = null; forest = []; stack = [];
  };
  try {
    for (const line of lines) {
      const indent = modelIrIndent(line);
      if (indent === 0) {
        finishPending();
        const action = parseModelIrActionLine(line, snapshot, scene, { strict: true });
        if (action.action === 'add' || action.action === 'replace') pending = action;
        else {
          expandedOperations += modelIrActionCost(scene, action);
          if (actions.length + 1 > snapshot.capabilities.limits.maxOperations
              || expandedOperations > snapshot.capabilities.limits.maxOperations) modelIrFail();
          applyModelIrSceneAction(scene, action); actions.push(action);
        }
      } else {
        if (!pending) modelIrFail();
        const node = parseModelIrNodeLine(line.slice(indent), snapshot, { strict: true });
        addModelIrNode(forest, stack, indent, node, 2, snapshot.capabilities.limits.maxDepth);
      }
    }

    const indent = modelIrIndent(partial);
    if (indent > 0 || (indent === partial.length && pending)) {
      if (!pending) return false;
      const prospectiveRoots = forest.length + (pending.action === 'add' && indent === 2 && partial.trim() ? 1 : 0);
      const pendingCost = pending.action === 'replace'
        ? modelIrActionCost(scene, pending, forest)
        : Math.max(1, prospectiveRoots);
      if (actions.length + 1 > snapshot.capabilities.limits.maxOperations
          || expandedOperations + pendingCost > snapshot.capabilities.limits.maxOperations) return false;
      const replaced = pending.action === 'replace' ? modelIrSceneSubtreeSize(scene, pending.target.id) : 0;
      const count = scene.size - replaced + modelIrExpandedNodeCount(forest);
      return modelIrPartialNodeLine(partial, snapshot, stack, 2, count, 0);
    }
    if (pending) finishPending();
    if (actions.length >= snapshot.capabilities.limits.maxOperations
        || expandedOperations >= snapshot.capabilities.limits.maxOperations) return false;
    try {
      const action = parseModelIrActionLine(partial, snapshot, scene);
      return actions.length + 1 <= snapshot.capabilities.limits.maxOperations
        && expandedOperations + modelIrActionCost(scene, action) <= snapshot.capabilities.limits.maxOperations;
    }
    catch (error) {
      if (error === MODEL_IR_INCOMPLETE) return true;
      if (error === MODEL_IR_INVALID) return false;
      throw error;
    }
  } catch (error) {
    if (error === MODEL_IR_INCOMPLETE || error === MODEL_IR_INVALID) return false;
    throw error;
  }
}

/**
 * Build the experimental satsuki-model/0 prefix checker from a structured-clone
 * safe request snapshot. The checker owns only model-boundary syntax; completed
 * documents are validated by the same descriptor/topology rules as JSON output.
 */
export function createModelIrPrefixChecker(constraints = {}) {
  try { assertJsonData(constraints, 'constraints'); }
  catch (error) { throw new TypeError(`Serializable Model IR constraints are required: ${error.message}`); }
  if (constraints.version !== 'satsuki-decoding-constraints/1'
      || constraints.format !== MODEL_IR_FORMAT) {
    throw new TypeError(`Model IR decoding constraints must select ${MODEL_IR_FORMAT}`);
  }
  const checked = validateCapabilitySnapshot(constraints.capabilities);
  if (!checked.valid) throw new TypeError(`Invalid decoding capabilities: ${checked.errors.join('; ')}`);
  if (constraints.planProfile?.version !== 'satsuki-plan-decoding/1'
      || constraints.planProfile.compatibility !== 'canonical') {
    throw new TypeError('Canonical plan decoding profile is required for Model IR');
  }
  const recipes = validatePlanRecipes(constraints.planProfile.recipes, constraints.capabilities);
  if (!recipes.valid) throw new TypeError(`Invalid Model IR plan recipes: ${recipes.errors.join('; ')}`);
  const snapshot = structuredClone(constraints);
  const maxBytes = snapshot.capabilities.limits.maxResponseBytes;

  return function checkModelIrPrefix(text) {
    if (typeof text !== 'string' || text.includes('\r') || text.includes('\t')
        || text.startsWith('\uFEFF') || !modelIrUnicodePrefix(text)
        || new TextEncoder().encode(text).length > maxBytes) {
      return { valid: false, complete: false };
    }
    try {
      parseModelIrComplete(text, snapshot);
      return { valid: true, complete: true };
    } catch (error) {
      if (error !== MODEL_IR_INVALID && error !== MODEL_IR_INCOMPLETE) throw error;
    }
    return modelIrPrefixValid(text, snapshot)
      ? { valid: true, complete: false }
      : { valid: false, complete: false };
  };
}
