const MAX_NODES = 128;
const MAX_DEPTH = 64;
const ALLOWED_NODE_KEYS = new Set(['type', 'props', 'bind', 'on', 'children', 'id']);
const ROOT_SENTINEL = '__ROOT__';

function fail(msg) {
  throw new Error(msg);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyEnumerableStringKeys(obj, path) {
  const symbols = Object.getOwnPropertySymbols(obj);
  if (symbols.length) fail(path + ' must not contain symbol keys');
  const descs = Object.getOwnPropertyDescriptors(obj);
  const isArray = Array.isArray(obj);
  for (const key of Reflect.ownKeys(descs)) {
    if (typeof key !== 'string') fail(path + ' must not contain non-string keys');
    const d = descs[key];
    if (isArray) {
      if (key === 'length') {
        if (d.enumerable) fail(path + ' must not contain enumerable length');
        continue;
      }
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= obj.length) fail(path + ' arrays must not contain non-index own properties');
    }
    if (!d.enumerable) fail(path + ' must not contain non-enumerable properties');
    if ('get' in d && typeof d.get === 'function') fail(path + ' must not contain getters');
    if ('set' in d && typeof d.set === 'function') fail(path + ' must not contain setters');
  }
}

function stableJsonKey(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) fail('invalid non-finite number');
    return String(value === 0 ? 0 : value);
  }
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i++) {
      if (i) out += ',';
      out += stableJsonKey(value[i]);
    }
    return out + ']';
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    let out = '{';
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (i) out += ',';
      out += JSON.stringify(k) + ':' + stableJsonKey(value[k]);
    }
    return out + '}';
  }
  fail('invalid JSON-like value');
}

function deepEqualJson(a, b) {
  return stableJsonKey(a) === stableJsonKey(b);
}

function cloneJson(value) {
  if (value === null || typeof value !== 'object') return value === 0 ? 0 : value;
  if (Array.isArray(value)) {
    const arr = new Array(value.length);
    for (let i = 0; i < value.length; i++) arr[i] = cloneJson(value[i]);
    return arr;
  }
  const out = Object.create(null);
  for (const key of Object.keys(value)) out[key] = cloneJson(value[key]);
  return out;
}

function validateJsonLike(value, path, seen, depth) {
  if (depth > MAX_DEPTH) fail(path + ' exceeds maximum depth');
  if (value === null) return;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return;
  if (t === 'number') {
    if (!Number.isFinite(value)) fail(path + ' must contain only finite numbers');
    return;
  }
  if (t !== 'object') fail(path + ' must be JSON-serializable data');
  if (seen.has(value)) fail(path + ' contains a cycle or shared reference');
  seen.add(value);
  if (Array.isArray(value)) {
    hasOnlyEnumerableStringKeys(value, path);
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) fail(path + ' must not contain sparse array holes');
      validateJsonLike(value[i], path + '[' + i + ']', seen, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) fail(path + ' must be a plain object');
  hasOnlyEnumerableStringKeys(value, path);
  for (const key of Object.keys(value)) validateJsonLike(value[key], path + '.' + key, seen, depth + 1);
}

function validateNodeShape(node, path, seenNodes, depth, countRef) {
  if (!isPlainObject(node)) fail(path + ' must be a plain object');
  hasOnlyEnumerableStringKeys(node, path);
  if (seenNodes.has(node)) fail(path + ' contains a cycle or shared node reference');
  seenNodes.add(node);
  if (depth > MAX_DEPTH) fail(path + ' exceeds maximum depth');
  countRef.count += 1;
  if (countRef.count > MAX_NODES) fail(path + ' exceeds maximum nodes');

  const keys = Object.keys(node);
  for (const key of keys) {
    if (!ALLOWED_NODE_KEYS.has(key)) fail(path + ' has unknown field ' + key);
  }
  if (typeof node.type !== 'string' || node.type.length === 0) fail(path + '.type must be a non-empty string');

  if ('props' in node) {
    if (!isPlainObject(node.props)) fail(path + '.props must be a plain object');
    validateJsonLike(node.props, path + '.props', new WeakSet(), depth + 1);
  }
  if ('bind' in node) {
    if (!isPlainObject(node.bind)) fail(path + '.bind must be a plain object');
    validateJsonLike(node.bind, path + '.bind', new WeakSet(), depth + 1);
  }
  if ('on' in node) {
    if (!isPlainObject(node.on)) fail(path + '.on must be a plain object');
    validateJsonLike(node.on, path + '.on', new WeakSet(), depth + 1);
  }
  if ('id' in node) validateJsonLike(node.id, path + '.id', new WeakSet(), depth + 1);
  if ('children' in node) {
    if (!Array.isArray(node.children)) fail(path + '.children must be an array');
    hasOnlyEnumerableStringKeys(node.children, path + '.children');
    for (let i = 0; i < node.children.length; i++) {
      if (!(i in node.children)) fail(path + '.children must not contain sparse array holes');
      validateNodeShape(node.children[i], path + '.children[' + i + ']', seenNodes, depth + 1, countRef);
    }
  }
}

function cloneNode(node) {
  const out = { type: node.type };
  if ('id' in node) out.id = cloneJson(node.id);
  if ('props' in node) out.props = cloneJson(node.props);
  if ('bind' in node) out.bind = cloneJson(node.bind);
  if ('on' in node) out.on = cloneJson(node.on);
  if ('children' in node) out.children = node.children.map(cloneNode);
  return out;
}

function mapNodeTree(node, fn, path, state = { count: 0 }, depth = 0) {
  if (depth > MAX_DEPTH) fail(path + " exceeds maximum depth");
  if (state.count >= MAX_NODES) fail(path + ' exceeds maximum nodes');
  const cloned = cloneNode(node);
  const normalized = fn(cloned);
  validateNodeShape(normalized, path, new WeakSet(), 0, { count: 0 });
  const normalizedClone = cloneNode(normalized);
  state.count += 1;
  if (state.count > MAX_NODES) fail(path + ' exceeds maximum nodes');
  const out = {};
  for (const key of Object.keys(normalizedClone)) {
    if (key === 'children') continue;
    out[key] = normalizedClone[key];
  }
  const srcChildren = 'children' in normalizedClone ? normalizedClone.children : undefined;
  if (srcChildren !== undefined) {
    if (!Array.isArray(srcChildren)) fail(path + '.children must be an array after normalization');
    out.children = srcChildren.map((child, i) => {
      if (depth + 1 > MAX_DEPTH) fail(path + '.children[' + i + '] exceeds maximum depth');
      return mapNodeTree(child, fn, path + '.children[' + i + ']', state, depth + 1);
    });
  }
  return out;
}

function normalizeRoots(goldRoot, predictedRoot, normalizeNode) {
  if (typeof normalizeNode !== 'function') {
    return { gold: cloneNode(goldRoot), predicted: predictedRoot === null ? null : cloneNode(predictedRoot), applied: false };
  }
  const gold = mapNodeTree(goldRoot, normalizeNode, 'goldRoot');
  const predicted = predictedRoot === null ? null : mapNodeTree(predictedRoot, normalizeNode, 'predictedRoot');
  validateNodeShape(gold, 'goldRoot', new WeakSet(), 0, { count: 0 });
  if (predicted !== null) validateNodeShape(predicted, 'predictedRoot', new WeakSet(), 0, { count: 0 });
  return { gold, predicted, applied: true };
}

function buildTree(root) {
  const nodes = [];
  const parents = [];
  const siblingOrders = [];
  (function walk(node, parent, depth) {
    if (depth > MAX_DEPTH) fail('tree exceeds maximum depth');
    const idx = nodes.length;
    nodes.push(node);
    parents.push(parent);
    siblingOrders.push([]);
    if (nodes.length > MAX_NODES) fail('tree exceeds maximum nodes');
    const children = node.children || [];
    for (let i = 0; i < children.length; i++) {
      const childIndex = nodes.length;
      siblingOrders[idx].push(childIndex);
      walk(children[i], idx, depth + 1);
    }
  })(root, -1, 0);
  return { nodes, parents, siblingOrders };
}

function objectFacts(obj) {
  if (!obj) return [];
  const keys = Object.keys(obj).sort();
  const out = [];
  for (const key of keys) out.push(JSON.stringify([key, stableJsonKey(obj[key])]));
  return out;
}

function visibleIdentity(node) {
  if (!node.props) return null;
  for (const key of ['label', 'text', 'title']) {
    if (Object.prototype.hasOwnProperty.call(node.props, key)) return [key, stableJsonKey(node.props[key])];
  }
  return null;
}

function parentIdentityScore(tree, index) {
  const p = tree.parents[index];
  if (p < 0) return ROOT_SENTINEL;
  const parent = tree.nodes[p];
  const vis = visibleIdentity(parent);
  return vis ? parent.type + '|' + vis[0] + '|' + vis[1] : parent.type;
}

function pairScore(gTree, pTree, gi, pi, goldPropFacts, predPropFacts, goldBindFacts, predBindFacts, goldOnFacts, predOnFacts) {
  const gNode = gTree.nodes[gi];
  const pNode = pTree.nodes[pi];
  if (gNode.type !== pNode.type) return null;
  let score = 10;

  const gVis = visibleIdentity(gNode);
  const pVis = visibleIdentity(pNode);
  if (gVis && pVis) {
    if (gVis[0] === pVis[0] && gVis[1] === pVis[1]) score += 1000;
    else score -= 150;
  } else if (gVis || pVis) {
    score -= 25;
  }

  if ('bind' in gNode && 'bind' in pNode && deepEqualJson(gNode.bind, pNode.bind)) score += 400;
  else if ('bind' in gNode || 'bind' in pNode) {
    const gs = new Set(goldBindFacts[gi]);
    const ps = predBindFacts[pi];
    for (const f of ps) if (gs.has(f)) score += 40;
  }

  if ('on' in gNode && 'on' in pNode && deepEqualJson(gNode.on, pNode.on)) score += 350;
  else if ('on' in gNode || 'on' in pNode) {
    const gs = new Set(goldOnFacts[gi]);
    const ps = predOnFacts[pi];
    for (const f of ps) if (gs.has(f)) score += 35;
  }

  const gp = new Set(goldPropFacts[gi]);
  const pp = predPropFacts[pi];
  for (const f of pp) if (gp.has(f)) score += 15;

  if (parentIdentityScore(gTree, gi) === parentIdentityScore(pTree, pi)) score += 30;
  if (gTree.parents[gi] < 0 && pTree.parents[pi] < 0) score += 200;

  return score;
}

function hungarianMaxSquare(weights) {
  const n = weights.length;
  const u = new Array(n + 1).fill(0);
  const v = new Array(n + 1).fill(0);
  const p = new Array(n + 1).fill(0);
  const way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(n + 1).fill(Infinity);
    const used = new Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = -weights[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }
  const assignment = new Array(n).fill(-1);
  for (let j = 1; j <= n; j++) if (p[j] > 0) assignment[p[j] - 1] = j - 1;
  return assignment;
}

function computeAlignment(gTree, pTree) {
  const gCount = gTree.nodes.length;
  const pCount = pTree.nodes.length;
  const goldPropFacts = gTree.nodes.map(n => objectFacts(n.props));
  const predPropFacts = pTree.nodes.map(n => objectFacts(n.props));
  const goldBindFacts = gTree.nodes.map(n => objectFacts(n.bind));
  const predBindFacts = pTree.nodes.map(n => objectFacts(n.bind));
  const goldOnFacts = gTree.nodes.map(n => objectFacts(n.on));
  const predOnFacts = pTree.nodes.map(n => objectFacts(n.on));

  const size = gCount + pCount;
  const weights = Array.from({ length: size }, () => Array(size).fill(0));
  const rawScores = Array.from({ length: gCount }, () => Array(pCount).fill(null));

  for (let gi = 0; gi < gCount; gi++) {
    for (let pi = 0; pi < pCount; pi++) {
      const score = pairScore(gTree, pTree, gi, pi, goldPropFacts, predPropFacts, goldBindFacts, predBindFacts, goldOnFacts, predOnFacts);
      rawScores[gi][pi] = score;
      if (score !== null) weights[gi][pi] = score;
    }
  }

  const assignment = hungarianMaxSquare(weights);
  const goldToPred = new Array(gCount).fill(-1);
  const predToGold = new Array(pCount).fill(-1);
  for (let gi = 0; gi < gCount; gi++) {
    const col = assignment[gi];
    if (col >= 0 && col < pCount && rawScores[gi][col] !== null) {
      goldToPred[gi] = col;
      predToGold[col] = gi;
    }
  }

  let ambiguous = false;
  for (let gi = 0; gi < gCount && !ambiguous; gi++) {
    let best = -Infinity;
    let bestCount = 0;
    for (let pi = 0; pi < pCount; pi++) {
      const s = rawScores[gi][pi];
      if (s === null) continue;
      if (s > best + 1e-12) {
        best = s;
        bestCount = 1;
      } else if (Math.abs(s - best) <= 1e-12) {
        bestCount++;
      }
    }
    if (bestCount > 1) ambiguous = true;
  }
  for (let pi = 0; pi < pCount && !ambiguous; pi++) {
    let best = -Infinity;
    let bestCount = 0;
    for (let gi = 0; gi < gCount; gi++) {
      const s = rawScores[gi][pi];
      if (s === null) continue;
      if (s > best + 1e-12) {
        best = s;
        bestCount = 1;
      } else if (Math.abs(s - best) <= 1e-12) {
        bestCount++;
      }
    }
    if (bestCount > 1) ambiguous = true;
  }

  return { goldToPred, predToGold, ambiguous };
}

function makeStats(tp, fp, fn) {
  const precision = tp + fp === 0 ? (fn === 0 ? 1 : 0) : tp / (tp + fp);
  const recall = tp + fn === 0 ? (fp === 0 ? 1 : 0) : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { tp, fp, fn, precision, recall, f1 };
}

function setDiffCounts(a, b) {
  let tp = 0;
  let fn = 0;
  for (const item of a) {
    if (b.has(item)) tp++;
    else fn++;
  }
  let fp = 0;
  for (const item of b) if (!a.has(item)) fp++;
  return { tp, fp, fn };
}

function scoreCreation(goldRoot, predictedRoot, options = {}) {
  if (!isPlainObject(options)) fail('options must be a plain object');
  const normalizeNode = Object.prototype.hasOwnProperty.call(options, 'normalizeNode') ? options.normalizeNode : undefined;
  if (normalizeNode !== undefined && typeof normalizeNode !== 'function') fail('normalizeNode must be a function when provided');

  if (!isPlainObject(goldRoot)) fail('goldRoot must be a plain object node');
  validateNodeShape(goldRoot, 'goldRoot', new WeakSet(), 0, { count: 0 });

  if (predictedRoot !== null && !isPlainObject(predictedRoot)) fail('predictedRoot must be null or a plain object node');
  if (predictedRoot !== null) validateNodeShape(predictedRoot, 'predictedRoot', new WeakSet(), 0, { count: 0 });

  const normalized = normalizeRoots(goldRoot, predictedRoot, normalizeNode);
  const gTree = buildTree(normalized.gold);
  const pTree = normalized.predicted === null ? { nodes: [], parents: [], siblingOrders: [] } : buildTree(normalized.predicted);

  const alignment = computeAlignment(gTree, pTree);
  const goldToPred = alignment.goldToPred;
  const predToGold = alignment.predToGold;

  const nodeTP = goldToPred.reduce((n, pi) => n + (pi >= 0 ? 1 : 0), 0);
  const nodes = makeStats(nodeTP, pTree.nodes.length - nodeTP, gTree.nodes.length - nodeTP);

  let propTP = 0, propFP = 0, propFN = 0;
  let bindTP = 0, bindFP = 0, bindFN = 0;
  let actTP = 0, actFP = 0, actFN = 0;

  for (let gi = 0; gi < gTree.nodes.length; gi++) {
    const pi = goldToPred[gi];
    const gProp = new Set(objectFacts(gTree.nodes[gi].props));
    const gBind = new Set(objectFacts(gTree.nodes[gi].bind));
    const gOn = new Set(objectFacts(gTree.nodes[gi].on));
    if (pi < 0) {
      propFN += gProp.size;
      bindFN += gBind.size;
      actFN += gOn.size;
      continue;
    }
    const pProp = new Set(objectFacts(pTree.nodes[pi].props));
    const pBind = new Set(objectFacts(pTree.nodes[pi].bind));
    const pOn = new Set(objectFacts(pTree.nodes[pi].on));
    let r = setDiffCounts(gProp, pProp); propTP += r.tp; propFP += r.fp; propFN += r.fn;
    r = setDiffCounts(gBind, pBind); bindTP += r.tp; bindFP += r.fp; bindFN += r.fn;
    r = setDiffCounts(gOn, pOn); actTP += r.tp; actFP += r.fp; actFN += r.fn;
  }
  for (let pi = 0; pi < pTree.nodes.length; pi++) {
    if (predToGold[pi] >= 0) continue;
    propFP += objectFacts(pTree.nodes[pi].props).length;
    bindFP += objectFacts(pTree.nodes[pi].bind).length;
    actFP += objectFacts(pTree.nodes[pi].on).length;
  }

  const goldParentFacts = new Set();
  const predParentFacts = new Set();
  for (let gi = 0; gi < gTree.nodes.length; gi++) {
    const childPred = goldToPred[gi];
    const mappedChild = 'g:' + gi;
    const gp = gTree.parents[gi];
    const mappedParent = gp < 0 ? ROOT_SENTINEL : 'g:' + gp;
    goldParentFacts.add(JSON.stringify([mappedParent, mappedChild]));
    if (childPred >= 0) {
      const pp = pTree.parents[childPred];
      const predParentMapped = pp < 0 ? ROOT_SENTINEL : (predToGold[pp] >= 0 ? 'g:' + predToGold[pp] : 'p-only:' + pp);
      predParentFacts.add(JSON.stringify([predParentMapped, mappedChild]));
    }
  }
  for (let pi = 0; pi < pTree.nodes.length; pi++) {
    if (predToGold[pi] >= 0) continue;
    const pp = pTree.parents[pi];
    const child = 'p-only:' + pi;
    const parent = pp < 0 ? ROOT_SENTINEL : (predToGold[pp] >= 0 ? 'g:' + predToGold[pp] : 'p-only:' + pp);
    predParentFacts.add(JSON.stringify([parent, child]));
  }
  const parentCounts = setDiffCounts(goldParentFacts, predParentFacts);

  const goldOrderFacts = new Set();
  const predOrderFacts = new Set();
  for (let parent = 0; parent < gTree.nodes.length; parent++) {
    const goldChildren = [];
    for (let i = 0; i < gTree.nodes.length; i++) if (gTree.parents[i] === parent) goldChildren.push(i);
    for (let a = 0; a < goldChildren.length; a++) {
      for (let b = a + 1; b < goldChildren.length; b++) {
        goldOrderFacts.add(JSON.stringify(['g:' + parent, 'g:' + goldChildren[a], 'g:' + goldChildren[b]]));
      }
    }
  }
  const predChildrenByParent = new Map();
  for (let pi = 0; pi < pTree.nodes.length; pi++) {
    const pp = pTree.parents[pi];
    const parentKey = pp < 0 ? ROOT_SENTINEL : (predToGold[pp] >= 0 ? 'g:' + predToGold[pp] : 'p-only:' + pp);
    const childKey = predToGold[pi] >= 0 ? 'g:' + predToGold[pi] : 'p-only:' + pi;
    if (!predChildrenByParent.has(parentKey)) predChildrenByParent.set(parentKey, []);
    predChildrenByParent.get(parentKey).push(childKey);
  }
  for (const [parentKey, children] of predChildrenByParent.entries()) {
    for (let a = 0; a < children.length; a++) {
      for (let b = a + 1; b < children.length; b++) {
        predOrderFacts.add(JSON.stringify([parentKey, children[a], children[b]]));
      }
    }
  }
  const orderCounts = setDiffCounts(goldOrderFacts, predOrderFacts);

  const categories = {
    nodes,
    parents: makeStats(parentCounts.tp, parentCounts.fp, parentCounts.fn),
    properties: makeStats(propTP, propFP, propFN),
    bindings: makeStats(bindTP, bindFP, bindFN),
    actions: makeStats(actTP, actFP, actFN),
    order: makeStats(orderCounts.tp, orderCounts.fp, orderCounts.fn)
  };

  const wholeInterface = Object.values(categories).every(c => c.tp >= 0 && c.fp === 0 && c.fn === 0);

  return {
    categories,
    wholeInterface,
    alignment: {
      appliedNormalization: normalized.applied,
      goldNodeCount: gTree.nodes.length,
      predictedNodeCount: pTree.nodes.length,
      pairs: goldToPred.map((predictedIndex, goldIndex) => ({ goldIndex, predictedIndex })),
      ambiguous: alignment.ambiguous,
      note: alignment.ambiguous
        ? 'Alignment is heuristic and ambiguous for repeated indistinguishable controls.'
        : 'Alignment is deterministic under the current heuristic.'
    }
  };
}

export { scoreCreation };
export default scoreCreation;
