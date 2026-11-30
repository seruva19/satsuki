import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {scoreCreation} from './creation-obligations.mjs';

const MAX_NODES = 128;
const MAX_DEPTH = 64;
const SLOT_PREFIX = '@satsuki-slot:';
const CATEGORIES = ['nodes', 'parents', 'properties', 'bindings', 'actions', 'order'];
const has = (object, key) => Object.hasOwn(object, key);

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Inspect descriptors rather than reading properties: accessors must never execute.
function objectFields(value, label) {
  if (!isPlainObject(value)) fail(`${label} must be a plain object`);
  const fields = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== 'string') fail(`${label} must not contain symbol keys`);
    const field = fields[key];
    if (!field.enumerable) fail(`${label}.${key} must be enumerable`);
    if (!has(field, 'value')) fail(`${label}.${key} must not be an accessor`);
  }
  return fields;
}

function arrayFields(value, label) {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  const fields = Object.getOwnPropertyDescriptors(value);
  const length = fields.length.value;
  let indices = 0;
  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== 'string') fail(`${label} must not contain symbol keys`);
    if (key === 'length') continue;
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length) {
      fail(`${label} must not contain non-index array properties`);
    }
    const field = fields[key];
    if (!field.enumerable) fail(`${label}[${key}] must be enumerable`);
    if (!has(field, 'value')) fail(`${label}[${key}] must not be an accessor`);
    indices += 1;
  }
  if (indices !== length) fail(`${label} must not contain sparse array holes`);
  return {fields, length};
}

function setOwn(object, key, value) {
  Object.defineProperty(object, key, {value, enumerable: true, writable: true, configurable: true});
}

// Depth uses the core's root-at-zero convention. Active ancestors detect cycles;
// shared non-node JSON values are copied independently.
function cloneJson(value, label, depth, active) {
  if (depth > MAX_DEPTH) fail(`${label} exceeds maximum depth`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`${label} must contain finite numbers`);
    return value;
  }
  if (typeof value !== 'object') fail(`${label} must contain JSON data`);
  if (active.has(value)) fail(`${label} contains a cycle`);
  active.add(value);
  try {
    if (Array.isArray(value)) {
      const {fields, length} = arrayFields(value, label);
      if (length && depth + 1 > MAX_DEPTH) fail(`${label} exceeds maximum depth`);
      const out = new Array(length);
      for (let i = 0; i < length; i += 1) {
        out[i] = cloneJson(fields[String(i)].value, `${label}[${i}]`, depth + 1, active);
      }
      return out;
    }
    const fields = objectFields(value, label);
    const keys = Object.keys(fields);
    if (keys.length && depth + 1 > MAX_DEPTH) fail(`${label} exceeds maximum depth`);
    const out = {};
    for (const key of keys) {
      setOwn(out, key, cloneJson(fields[key].value, `${label}.${key}`, depth + 1, active));
    }
    return out;
  } finally {
    active.delete(value);
  }
}

function isNodeSchema(schema, label) {
  if (schema === null || (typeof schema !== 'object' && typeof schema !== 'function')) return false;
  const ref = Object.getOwnPropertyDescriptor(schema, '$ref');
  if (!ref) return false;
  if (!has(ref, 'value')) fail(`${label}.$ref must not be an accessor`);
  return ref.value === 'node';
}

function inspectDescriptors(descriptors) {
  const catalog = objectFields(descriptors, 'descriptors');
  const result = new Map();
  const structural = key => key === 'type' || key === 'id' || key === 'children';
  for (const type of Object.keys(catalog)) {
    if (!type || type.startsWith(SLOT_PREFIX)) fail(`Invalid or reserved descriptor type ${type}`);
    const descriptor = objectFields(catalog[type].value, `descriptor ${type}`);
    for (const key of ['properties', 'bindings', 'events', 'children']) {
      if (!has(descriptor, key)) fail(`Descriptor ${type} is missing ${key}`);
    }
    const properties = objectFields(descriptor.properties.value, `descriptor ${type}.properties`);
    const bindingFields = objectFields(descriptor.bindings.value, `descriptor ${type}.bindings`);
    const eventFields = objectFields(descriptor.events.value, `descriptor ${type}.events`);
    const bindings = new Set(Object.keys(bindingFields));
    const events = new Set(Object.keys(eventFields));
    const children = descriptor.children.value;
    if (children !== 'ordered' && children !== 'none') fail(`Descriptor ${type}.children is invalid`);
    for (const field of bindings) {
      if (events.has(field)) fail(`Descriptor ${type} has binding/event overlap at ${field}`);
      if (!has(properties, field)) fail(`Descriptor ${type} has undeclared binding ${field}`);
      if (structural(field)) fail(`Descriptor ${type} has structural binding ${field}`);
    }
    for (const field of events) {
      if (!has(properties, field)) fail(`Descriptor ${type} has undeclared event ${field}`);
      if (structural(field)) fail(`Descriptor ${type} has structural event ${field}`);
    }
    const slots = new Set();
    for (const field of Object.keys(properties)) {
      if (!isNodeSchema(properties[field].value, `descriptor ${type}.${field}`)) continue;
      if (structural(field) || bindings.has(field) || events.has(field)) {
        fail(`Descriptor ${type} has conflicting node reference ${field}`);
      }
      slots.add(field);
    }
    result.set(type, {properties, bindings, events, children, slots});
  }
  return result;
}

export function projectCreationIR(root, descriptors) {
  const catalog = inspectDescriptors(descriptors);
  const seenNodes = new WeakSet();
  const active = new WeakSet();
  let nativeNodes = 0;
  let virtualSlots = 0;

  function visit(node, depth, label) {
    if (depth > MAX_DEPTH) fail(`${label} exceeds maximum depth`);
    if (!isPlainObject(node)) fail(`${label} must be a plain object node`);
    if (seenNodes.has(node) || active.has(node)) fail(`${label} contains a cycle or shared node reference`);
    if (nativeNodes + virtualSlots >= MAX_NODES) fail(`${label} exceeds maximum nodes`);
    seenNodes.add(node);
    active.add(node);
    nativeNodes += 1;
    try {
      const fields = objectFields(node, label);
      if (!has(fields, 'type') || typeof fields.type.value !== 'string' || !fields.type.value.length) {
        fail(`${label}.type must be a non-empty string`);
      }
      const type = fields.type.value;
      if (!Object.hasOwn(descriptors, type)) fail(`Unknown type ${type} at ${label}`);
      const info = catalog.get(type);
      for (const key of Object.keys(fields)) {
        if (key !== 'type' && key !== 'id' && key !== 'children' && !has(info.properties, key)) {
          fail(`Unknown field ${key} for ${type} at ${label}`);
        }
      }
      if (has(fields, 'id')) {
        if (depth + 1 > MAX_DEPTH) fail(`${label}.id exceeds maximum depth`);
        cloneJson(fields.id.value, `${label}.id`, depth + 1, active);
      }
      const props = {};
      const bind = {};
      const on = {};
      const slotFields = [];
      for (const key of Object.keys(fields).sort()) {
        if (key === 'type' || key === 'id' || key === 'children') continue;
        if (info.slots.has(key)) {
          slotFields.push(key);
          continue;
        }
        // The normalized fact bucket adds one level before the field value.
        if (depth + 2 > MAX_DEPTH) fail(`${label}.${key} exceeds maximum depth`);
        const value = cloneJson(fields[key].value, `${label}.${key}`, depth + 2, active);
        const bucket = info.bindings.has(key) ? bind : info.events.has(key) ? on : props;
        setOwn(bucket, key, value);
      }

      const children = [];
      if (has(fields, 'children')) {
        if (info.children !== 'ordered') fail(`${label}.children is forbidden for ${type}`);
        const array = fields.children.value;
        const inspected = arrayFields(array, `${label}.children`);
        if (active.has(array)) fail(`${label}.children contains a cycle`);
        if (inspected.length && depth + 1 > MAX_DEPTH) fail(`${label}.children exceeds maximum depth`);
        active.add(array);
        try {
          for (let i = 0; i < inspected.length; i += 1) {
            children.push(visit(inspected.fields[String(i)].value, depth + 1, `${label}.children[${i}]`));
          }
        } finally {
          active.delete(array);
        }
      }
      // Wrappers are structural metric nodes, not DOM elements or repeated rows.
      // Their slot fact also consumes JSON depth in the normalized core.
      for (const key of slotFields) {
        if (depth + 3 > MAX_DEPTH) fail(`${label}.${key} exceeds maximum depth`);
        if (nativeNodes + virtualSlots >= MAX_NODES) fail(`${label}.${key} exceeds maximum nodes`);
        virtualSlots += 1;
        const child = visit(fields[key].value, depth + 2, `${label}.${key}`);
        children.push({type: SLOT_PREFIX + key, props: {slot: key}, children: [child]});
      }
      const tree = {type};
      if (Object.keys(props).length) tree.props = props;
      if (Object.keys(bind).length) tree.bind = bind;
      if (Object.keys(on).length) tree.on = on;
      if (children.length) tree.children = children;
      return tree;
    } finally {
      active.delete(node);
    }
  }

  const tree = visit(root, 0, 'root');
  return {tree, nativeNodes, virtualSlots};
}

export function scoreCreationIR(goldRoot, predictedRoot, descriptors, options = {}) {
  const gold = projectCreationIR(goldRoot, descriptors);
  const predicted = predictedRoot === null ? null : projectCreationIR(predictedRoot, descriptors);
  return {
    ...scoreCreation(gold.tree, predicted === null ? null : predicted.tree, options),
    projection: {
      gold: {nativeNodes: gold.nativeNodes, virtualSlots: gold.virtualSlots},
      predicted: predicted === null ? null : {nativeNodes: predicted.nativeNodes, virtualSlots: predicted.virtualSlots},
    },
    rendererEquivalenceQualified: false,
  };
}

// Only call this after projection has validated the entire input graph.
function copyValidated(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(copyValidated);
  const out = {};
  for (const key of Object.keys(value)) setOwn(out, key, copyValidated(value[key]));
  return out;
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function topology(node) {
  return [node.type, (node.children || []).map(topology)];
}

function collectNativeTypes(node, counts) {
  if (!node.type.startsWith(SLOT_PREFIX)) counts.set(node.type, (counts.get(node.type) || 0) + 1);
  for (const child of node.children || []) collectNativeTypes(child, counts);
}

function collectNodes(root) {
  const nodes = [];
  function walk(node, parent, index, depth) {
    nodes.push({node, parent, index, depth});
    (node.children || []).forEach((child, i) => walk(child, node, i, depth + 1));
  }
  walk(root, null, 0, 0);
  return nodes;
}

function removeLeaf(root) {
  const copy = copyValidated(root);
  const leaf = collectNodes(copy).find(item => item.parent && !(item.node.children || []).length);
  if (!leaf) return null;
  leaf.parent.children.splice(leaf.index, 1);
  return copy;
}

function removeFact(root, bucketName) {
  const copy = copyValidated(root);
  for (const {node} of collectNodes(copy)) {
    const bucket = node[bucketName];
    if (!bucket) continue;
    const keys = Object.keys(bucket).sort();
    if (!keys.length) continue;
    delete bucket[keys[0]];
    if (!Object.keys(bucket).length) delete node[bucketName];
    return copy;
  }
  return null;
}

// These are only the core alignment's visible anchors, not projection aliases.
function visibleAnchor(node) {
  if (!node.props) return null;
  for (const key of ['label', 'text', 'title']) {
    if (has(node.props, key)) return JSON.stringify([key, stableJson(node.props[key])]);
  }
  return null;
}

function identity(node) {
  return JSON.stringify([node.type, visibleAnchor(node)]);
}

function jsonHeight(value) {
  if (value === null || typeof value !== 'object') return 0;
  let height = 0;
  for (const key of Object.keys(value)) height = Math.max(height, 1 + jsonHeight(value[key]));
  return height;
}

function leafFactDepth(node) {
  let extra = 0;
  for (const bucket of ['props', 'bind', 'on']) {
    if (has(node, bucket)) extra = Math.max(extra, 1 + jsonHeight(node[bucket]));
  }
  return extra;
}

function moveLeaf(root) {
  const copy = copyValidated(root);
  const nodes = collectNodes(copy);
  const frequencies = new Map();
  for (const {node} of nodes) frequencies.set(identity(node), (frequencies.get(identity(node)) || 0) + 1);
  const leaves = nodes.filter(item => item.parent && !(item.node.children || []).length);
  const containers = nodes.filter(item => (item.node.children || []).length);
  let best = null;
  let bestRank = -1;
  for (const leaf of leaves) {
    for (const target of containers) {
      if (target.node === leaf.parent || target.node === leaf.node) continue;
      if (target.depth + 1 + leafFactDepth(leaf.node) > MAX_DEPTH) continue;
      const leafId = identity(leaf.node);
      const parentId = identity(leaf.parent);
      const targetId = identity(target.node);
      const rank = (frequencies.get(leafId) === 1 ? 8 : 0)
        + (frequencies.get(parentId) === 1 ? 4 : 0)
        + (frequencies.get(targetId) === 1 ? 4 : 0)
        + (parentId !== targetId ? 2 : 0);
      if (rank > bestRank) {
        best = {leaf, target};
        bestRank = rank;
      }
    }
  }
  if (!best) return null;
  const moved = best.leaf.parent.children.splice(best.leaf.index, 1)[0];
  best.target.node.children.push(moved);
  return copy;
}

function meaning(node) {
  return [node.type, node.props || {}, node.bind || {}, node.on || {}, (node.children || []).map(meaning)];
}

function swapSiblings(root) {
  const copy = copyValidated(root);
  let fallback = null;
  for (const {node} of collectNodes(copy)) {
    const children = node.children || [];
    for (let i = 0; i < children.length; i += 1) {
      for (let j = i + 1; j < children.length; j += 1) {
        const a = children[i];
        const b = children[j];
        if (stableJson(meaning(a)) === stableJson(meaning(b))) continue;
        const aa = visibleAnchor(a);
        const ab = visibleAnchor(b);
        if (a.type !== b.type || (aa !== null && ab !== null && aa !== ab)) {
          [children[i], children[j]] = [children[j], children[i]];
          return copy;
        }
        if (!fallback) fallback = {children, i, j};
      }
    }
  }
  if (!fallback) return null;
  const {children, i, j} = fallback;
  [children[i], children[j]] = [children[j], children[i]];
  return copy;
}

const MUTATORS = {
  nodes: removeLeaf,
  parents: moveLeaf,
  properties: root => removeFact(root, 'props'),
  bindings: root => removeFact(root, 'bind'),
  actions: root => removeFact(root, 'on'),
  order: swapSiblings,
};

function parseArguments(argv) {
  if (!Array.isArray(argv) || argv.some(arg => typeof arg !== 'string')) fail('argv must be an array of strings');
  let count = 500;
  let output;
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag !== '--count' && flag !== '--output') fail(`Unknown argument ${flag}`);
    if (seen.has(flag)) fail(`Duplicate argument ${flag}`);
    seen.add(flag);
    const value = argv[++i];
    if (value === undefined || !value.length || value.startsWith('--')) fail(`Missing value for ${flag}`);
    if (flag === '--count') {
      if (!/^\d+$/.test(value)) fail('--count must be an integer from 1 to 1000');
      count = Number(value);
    } else {
      output = value;
    }
  }
  if (!Number.isInteger(count) || count < 1 || count > 1000) fail('--count must be an integer from 1 to 1000');
  if (!output) fail('--output is required');
  return {count, output};
}

async function reserveReceipt(output) {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = await fs.realpath(path.resolve(moduleDir, '../..'));
  const allowedRoot = path.join(projectRoot, '.private', 'tmp');
  const target = path.resolve(output);
  const relative = path.relative(allowedRoot, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    fail('Output must be a file under project/.private/tmp');
  }
  const parent = path.dirname(target);
  let current = projectRoot;
  for (const part of path.relative(projectRoot, parent).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      await fs.mkdir(current, {mode: 0o700});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail('Refuse symbolic link or non-directory in output path');
  }
  if (await fs.realpath(parent) !== parent) fail('Output parent must not resolve through a symbolic link');
  try {
    return {handle: await fs.open(target, 'wx', 0o600), projectRoot};
  } catch (error) {
    if (error.code === 'EEXIST') fail('Refuse to overwrite an existing receipt');
    throw error;
  }
}

async function writeReceipt(handle, receipt) {
  const buffer = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
  let position = 0;
  while (position < buffer.length) {
    const {bytesWritten} = await handle.write(buffer, position, buffer.length - position, position);
    if (!bytesWritten) fail('Receipt write made no progress');
    position += bytesWritten;
  }
  await handle.truncate(buffer.length);
  await handle.sync();
}

export async function runCreationMetricCheck(argv) {
  const {count, output} = parseArguments(argv);
  // Reserve before hashing sources, importing the generator, or compiling cases.
  const {handle, projectRoot} = await reserveReceipt(output);
  const receipt = {
    status: 'running',
    total: count,
    requested: count,
    processed: 0,
    projected: 0,
    completed: 0,
    goldPassed: 0,
    percategory: Object.fromEntries(CATEGORIES.map(category => [category, {attempted: 0, detected: 0, inapplicable: 0}])),
    typedTopologyDistinct: 0,
    distinctTopologies: 0,
    nativeTypeCoverage: {},
    sourceHashes: {core: null, adapter: null, generator: null, runner: null},
    noTraining: true,
    noModelCalls: true,
    independentHoldout: false,
    domEquivalenceQualified: false,
    scope: 'Existing generator gold sanity fixtures, not a composition-independent holdout.',
    counters: 'total/requested are requested cases; processed are begun cases; completed finished all mutation checks.',
    slots: 'Virtual wrappers count as structural metric nodes and facts, not DOM elements or repeated rendered rows.',
    cases: [],
  };
  const topologies = new Set();
  const typeCoverage = new Map();
  let stage = 'initialization';
  let caseIndex = null;
  try {
    await writeReceipt(handle, receipt);
    try {
      const sources = {
        core: path.join(projectRoot, 'training/benchmarks/creation-obligations.mjs'),
        adapter: fileURLToPath(import.meta.url),
        generator: path.join(projectRoot, 'training/data/production-scaleup.mjs'),
        runner: path.join(projectRoot, 'scripts/check-creation-obligations.mjs'),
      };
      for (const [name, source] of Object.entries(sources)) {
        stage = `sourceHashes.${name}`;
        receipt.sourceHashes[name] = sha256(await fs.readFile(source));
      }
      stage = 'imports';
      const {generateScaleupRow} = await import('../data/production-scaleup.mjs');
      const {createDefaultCatalog} = await import('@satsuki/components/ui/catalog.js');
      const {SatsukiCompiler} = await import('@satsuki/compiler/compiler/index.js');
      const {defaultPlanRecipes} = await import('@satsuki/components/ui/plan-recipes.js');
      stage = 'compiler';
      const compiler = new SatsukiCompiler({recipes: defaultPlanRecipes});
      const descriptors = createDefaultCatalog().getDescriptors();

      for (let i = 0; i < count; i += 1) {
        caseIndex = i;
        receipt.processed += 1;
        const summary = {index: i, hash: null, status: 'failed', mutations: {}};
        receipt.cases.push(summary);
        stage = 'generate';
        const row = generateScaleupRow({split: 'dev', kind: 'create', index: i, seed: 'satsuki-metric-gold-v1'});
        const actions = Object.fromEntries(row.context.actions.map(name => [name, () => {}]));
        stage = 'compile';
        const root = compiler.compileTransaction(row.target.plan, {...row.context, actions}).spec.root;
        stage = 'projection';
        const projected = projectCreationIR(root, descriptors);
        receipt.projected += 1;
        summary.hash = sha256(stableJson(projected.tree));
        topologies.add(JSON.stringify(topology(projected.tree)));
        collectNativeTypes(projected.tree, typeCoverage);

        stage = 'gold';
        const cloned = copyValidated(root);
        const cloneProjection = projectCreationIR(cloned, descriptors);
        const exact = scoreCreation(projected.tree, cloneProjection.tree);
        if (exact.wholeInterface !== true) fail(`Exact gold mismatch at case ${i}`);
        for (const category of CATEGORIES) {
          if (exact.categories[category].f1 !== 1) fail(`Exact gold ${category} mismatch at case ${i}`);
        }
        receipt.goldPassed += 1;

        for (const category of CATEGORIES) {
          stage = `mutation.${category}`;
          summary.mutations[category] = 'error';
          const mutated = MUTATORS[category](projected.tree);
          const stats = receipt.percategory[category];
          if (mutated === null) {
            stats.inapplicable += 1;
            summary.mutations[category] = 'inapplicable';
            continue;
          }
          stats.attempted += 1;
          const result = scoreCreation(projected.tree, mutated);
          if (!(result.categories[category].recall < 1)) {
            summary.mutations[category] = 'undetected';
            fail(`Undetected ${category} mutation at case ${i}`);
          }
          stats.detected += 1;
          summary.mutations[category] = 'detected';
        }
        summary.status = 'passed';
        receipt.completed += 1;
      }
      caseIndex = null;
      stage = 'sensitivitySummary';
      for (const category of CATEGORIES) {
        const stats = receipt.percategory[category];
        if (!stats.attempted) fail(`No attempted ${category} mutation`);
        if (stats.detected !== stats.attempted) fail(`Undetected ${category} mutation`);
      }
      if (receipt.goldPassed !== count || receipt.completed !== count) fail('Not all requested cases completed');
      receipt.status = 'passed';
    } catch (error) {
      receipt.status = 'failed';
      const message = error && typeof error.message === 'string' ? error.message : String(error);
      receipt.error = {
        stage,
        ...(caseIndex === null ? {} : {index: caseIndex}),
        name: error && typeof error.name === 'string' ? error.name : 'Error',
        message: message.replace(/\s+/g, ' ').slice(0, 240),
      };
    } finally {
      receipt.typedTopologyDistinct = topologies.size;
      receipt.distinctTopologies = topologies.size;
      receipt.nativeTypeCoverage = Object.fromEntries([...typeCoverage].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
      await writeReceipt(handle, receipt);
    }
    return {ok: receipt.status === 'passed', receipt};
  } finally {
    await handle.close();
  }
}
