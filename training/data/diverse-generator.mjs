import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLineCodec } from '../../packages/compiler/compiler/line-codec.js';
import { buildCapabilitySnapshot, defaultCatalog, defaultPlanRecipes } from '../../packages/facade/library/index.js';
import {
  DOMAINS,
  SATSUKI_LEAF_TYPES,
  SATSUKI_QUALIFICATION,
  SATSUKI_SYSTEM_PROMPT,
  SATSUKI_VARIANTS,
  UNSUPPORTED_REQUESTS,
  buildSatsukiMessages,
} from './satsuki-vocab.mjs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const chance = (rng, p) => rng() < p;
const shuffle = (rng, arr) => {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

export function topologySignature(plan) {
  const sigItem = (it) =>
    it.items ? `${it.type}(${it.items.map(sigItem).join(',')})` : it.type;
  return `${plan.layout}(${(plan.items ?? []).map(sigItem).join(',')})`;
}

export function fieldFormSignature(plan) {
  const sigItem = (it) => {
    const keys = Object.keys(it).filter((k) => k !== 'type' && k !== 'items').sort().join('+');
    return it.items ? `${it.type}[${keys}](${it.items.map(sigItem).join(',')})` : `${it.type}[${keys}]`;
  };
  return `${plan.layout}(${(plan.items ?? []).map(sigItem).join(',')})`;
}

function isHoldoutTopology(sig) {
  const h = createHash('sha256').update(sig).digest();
  // ~18% of all structural topologies are strictly reserved for Holdout A (0% train overlap)
  return h[0] < 46;
}

function setNested(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

let _cachedSuperset = null;
function getSupersetCodec() {
  if (_cachedSuperset) return _cachedSuperset;
  const state = { ui: { unusedFlag: false } };
  const actions = { noopAction: () => {} };
  for (const d of DOMAINS) {
    for (const x of d.inputs) setNested(state, x.bind, '');
    for (const x of d.selects) setNested(state, x.bind, x.options[0]);
    for (const x of d.toggles) setNested(state, x.bind, false);
    for (const x of d.sliders) setNested(state, x.bind, x.value);
    for (const x of d.buttons) actions[x.action] = () => {};
  }
  const capabilities = buildCapabilitySnapshot({ state, data: {}, actions, catalog: defaultCatalog });
  _cachedSuperset = {
    capabilities,
    state,
    actions,
    codec: createLineCodec({ capabilities, recipes: defaultPlanRecipes, qualification: SATSUKI_QUALIFICATION }),
  };
  return _cachedSuperset;
}

function makeCodec(_context) {
  return getSupersetCodec();
}

function sampleLeaf(rng, domain, ctxState, ctxActions, usedLabels, forceType = null) {
  const type = forceType ?? pick(rng, SATSUKI_LEAF_TYPES);
  const item = { type };
  const suffix = usedLabels.size > 0 && chance(rng, 0.25) ? ` ${usedLabels.size + 1}` : '';

  if (type === 'heading') {
    item.text = pick(rng, domain.headings) + suffix;
    if (chance(rng, 0.25)) item.variant = pick(rng, SATSUKI_VARIANTS);
  } else if (type === 'text') {
    item.text = pick(rng, domain.texts);
    if (chance(rng, 0.3)) item.variant = pick(rng, SATSUKI_VARIANTS);
  } else if (type === 'input') {
    const spec = pick(rng, domain.inputs);
    item.label = spec.label + suffix;
    if (chance(rng, 0.6)) item.placeholder = spec.placeholder;
    if (chance(rng, 0.65)) {
      item.bind = spec.bind;
      setNested(ctxState, spec.bind, '');
    } else if (chance(rng, 0.35)) {
      item.value = pick(rng, ['alpha', 'default', 'active', 'draft']);
    }
    if (chance(rng, 0.2)) item.variant = pick(rng, SATSUKI_VARIANTS);
  } else if (type === 'select') {
    const spec = pick(rng, domain.selects);
    item.label = spec.label + suffix;
    const opts = chance(rng, 0.7) ? spec.options : spec.options.slice(0, 3);
    item.options = [...opts];
    if (chance(rng, 0.65)) {
      item.bind = spec.bind;
      setNested(ctxState, spec.bind, opts[0]);
    } else if (chance(rng, 0.45)) {
      item.value = pick(rng, opts);
    }
    if (chance(rng, 0.2)) item.variant = pick(rng, SATSUKI_VARIANTS);
  } else if (type === 'toggle') {
    const spec = pick(rng, domain.toggles);
    item.label = spec.label + suffix;
    if (chance(rng, 0.65)) {
      item.bind = spec.bind;
      setNested(ctxState, spec.bind, chance(rng, 0.5));
    } else if (chance(rng, 0.45)) {
      item.value = chance(rng, 0.5);
    }
    if (chance(rng, 0.2)) item.variant = pick(rng, SATSUKI_VARIANTS);
  } else if (type === 'slider') {
    const spec = pick(rng, domain.sliders);
    item.label = spec.label + suffix;
    if (chance(rng, 0.6)) {
      item.bind = spec.bind;
      setNested(ctxState, spec.bind, spec.value);
    } else if (chance(rng, 0.65)) {
      item.value = spec.value;
    }
    if (chance(rng, 0.75)) {
      item.min = spec.min;
      item.max = spec.max;
      if (chance(rng, 0.6)) item.step = spec.step;
    }
    if (chance(rng, 0.2)) item.variant = pick(rng, SATSUKI_VARIANTS);
  } else if (type === 'button') {
    const spec = pick(rng, domain.buttons);
    item.label = spec.label + suffix;
    if (chance(rng, 0.75)) {
      item.action = spec.action;
      ctxActions.add(spec.action);
    }
    if (chance(rng, 0.35)) item.variant = pick(rng, SATSUKI_VARIANTS);
  }
  usedLabels.add(item.label ?? item.text ?? type);
  return item;
}

function describeLeaf(rng, it) {
  const details = [];
  if (it.placeholder) details.push(pick(rng, [`placeholder "${it.placeholder}"`, `with placeholder "${it.placeholder}"`]));
  if (it.options) details.push(pick(rng, [`options [${it.options.join(', ')}]`, `with options ${it.options.join(', ')}`]));
  if (it.min !== undefined && it.max !== undefined) {
    details.push(it.step !== undefined ? `range ${it.min} to ${it.max} step ${it.step}` : `from ${it.min} to ${it.max}`);
  }
  if (it.value !== undefined) details.push(pick(rng, [`value ${JSON.stringify(it.value)}`, `starting at ${JSON.stringify(it.value)}`]));
  if (it.bind) details.push(pick(rng, [`bound to ${it.bind}`, `binding ${it.bind}`]));
  if (it.action) details.push(pick(rng, [`triggering ${it.action}`, `running ${it.action}`, `action ${it.action}`]));
  // 50% of the time phrase variant as a natural leading adjective ("strong button", "quiet text")
  let adj = '';
  if (it.variant) {
    if (chance(rng, 0.55)) adj = `${it.variant} `;
    else details.push(`variant ${it.variant}`);
  }
  const tail = details.length ? ` (${shuffle(rng, details).join(', ')})` : '';

  if (it.type === 'heading') return pick(rng, [`${adj}heading "${it.text}"${tail}`, `a ${adj}"${it.text}" heading${tail}`]);
  if (it.type === 'text') return pick(rng, [`${adj}text "${it.text}"${tail}`, `a ${adj}text note "${it.text}"${tail}`]);
  if (it.type === 'input') return pick(rng, [`${adj}input "${it.label}"${tail}`, `a ${adj}"${it.label}" text input${tail}`]);
  if (it.type === 'select') return pick(rng, [`${adj}select "${it.label}"${tail}`, `a ${adj}"${it.label}" dropdown${tail}`]);
  if (it.type === 'toggle') return pick(rng, [`${adj}toggle "${it.label}"${tail}`, `a ${adj}"${it.label}" switch${tail}`]);
  if (it.type === 'slider') return pick(rng, [`${adj}slider "${it.label}"${tail}`, `a ${adj}"${it.label}" slider${tail}`]);
  if (it.type === 'button') return pick(rng, [`${adj}button "${it.label}"${tail}`, `a ${adj}"${it.label}" button${tail}`]);
  return it.type;
}

function describeItem(rng, it) {
  if (!it.items) return describeLeaf(rng, it);
  const children = it.items.map((c) => describeItem(rng, c)).join(pick(rng, ['; ', ', and ']));
  const v = it.variant ? ` (variant ${it.variant})` : '';
  if (it.type === 'card') {
    const t = it.title ? ` titled "${it.title}"` : '';
    return pick(rng, [
      `a card${t}${v} containing: ${children}`,
      `card${t}${v} having ${children}`,
      `a card${t}${v} with ${children}`,
    ]);
  }
  return pick(rng, [
    `a ${it.type}${v} containing: ${children}`,
    `a ${it.type}${v} holding ${children}`,
  ]);
}

function sampleContainer(rng, domain, ctxState, ctxActions, usedLabels, budget, depth) {
  const cType = pick(rng, ['card', 'row', 'column', 'grid']);
  const count = Math.min(budget.left, 1 + Math.floor(rng() * 3));
  budget.left -= count;
  const items = [];
  for (let i = 0; i < count; i++) {
    if (depth < 2 && budget.left >= 2 && chance(rng, 0.2)) {
      items.push(sampleContainer(rng, domain, ctxState, ctxActions, usedLabels, budget, depth + 1));
    } else {
      items.push(sampleLeaf(rng, domain, ctxState, ctxActions, usedLabels));
    }
  }
  const container = { type: cType, items };
  if (cType === 'card' && chance(rng, 0.75)) container.title = pick(rng, domain.cardTitles);
  if (chance(rng, 0.15)) container.variant = pick(rng, SATSUKI_VARIANTS);
  return container;
}

export function sampleCreateCase(rng, { wantHoldout = false, idPrefix = 'cr' } = {}) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const domain = pick(rng, DOMAINS);
    const layout = pick(rng, ['column', 'row', 'card', 'grid']);
    const ctxState = {};
    const ctxActions = new Set();
    const usedLabels = new Set();
    const totalLeaves = 2 + Math.floor(rng() * 6); // 2..7 leaves
    const budget = { left: totalLeaves };
    const items = [];

    // Decide top-level structure independently
    const style = rng();
    if (style < 0.35) {
      // Flat layout
      while (budget.left > 0) {
        budget.left -= 1;
        items.push(sampleLeaf(rng, domain, ctxState, ctxActions, usedLabels));
      }
    } else {
      // Mixed / nested containers (1-3 top-level slots)
      if (chance(rng, 0.5) && budget.left > 1) {
        budget.left -= 1;
        items.push(sampleLeaf(rng, domain, ctxState, ctxActions, usedLabels, 'heading'));
      }
      while (budget.left > 0) {
        if (budget.left >= 2 && chance(rng, 0.55)) {
          items.push(sampleContainer(rng, domain, ctxState, ctxActions, usedLabels, budget, 1));
        } else {
          budget.left -= 1;
          items.push(sampleLeaf(rng, domain, ctxState, ctxActions, usedLabels));
        }
      }
    }

    const plan = { version: 'satsuki-compact-plan/1', outcome: 'create', layout, items };
    const sig = topologySignature(plan);
    if (isHoldoutTopology(sig) !== wantHoldout) continue;

    // Add 0-2 distractor state/actions in context so model learns to use only requested ones
    const extraState = structuredClone(ctxState);
    if (chance(rng, 0.4)) setNested(extraState, 'ui.unusedFlag', false);
    const actions = [...ctxActions];
    if (chance(rng, 0.4) && !actions.includes('noopAction')) actions.push('noopAction');
    actions.sort();

    const context = { state: extraState, actions };
    const { codec } = makeCodec(context);
    let target;
    try {
      target = codec.serialize(plan);
      codec.parse(target);
      codec.compile(target, {
        state: context.state,
        data: {},
        actions: Object.fromEntries(actions.map((a) => [a, () => {}])),
      });
    } catch {
      continue;
    }

    const opener = pick(rng, [
      `Create a ${layout} UI with`,
      `Build a ${layout} layout containing`,
      `Make a ${layout} interface with`,
      `Design a ${layout} panel featuring`,
      `Set up a ${layout} view with`,
    ]);
    const request = `${opener} ${items.map((it) => describeItem(rng, it)).join(', then ')}.`;
    return {
      id: `${idPrefix}-${Math.floor(rng() * 1e9)}`,
      kind: 'create',
      topology: sig,
      fieldForm: fieldFormSignature(plan),
      context,
      request,
      target,
      messages: buildSatsukiMessages({ request, state: context.state, actions: context.actions }),
    };
  }
  throw new Error('Failed to sample create case');
}

const NUM_WORDS = { 1: ['one', 'a', '1'], 2: ['two', '2'], 3: ['three', '3'], 4: ['four', '4'] };
const TERSE_SINGULAR = {
  heading: ['heading', 'title'],
  text: ['text note', 'caption', 'label'],
  input: ['text input', 'input', 'text box', 'search box'],
  select: ['dropdown', 'select'],
  toggle: ['toggle', 'switch'],
  slider: ['slider', 'range slider'],
  button: ['button'],
};
const TERSE_PLURAL = {
  heading: ['headings'],
  text: ['text notes'],
  input: ['inputs', 'text fields'],
  select: ['dropdowns', 'selects'],
  toggle: ['toggles', 'switches'],
  slider: ['sliders'],
  button: ['buttons'],
};
const TERSE_LABELS = {
  heading: ['Overview', 'Controls', 'Workspace', 'Quick Panel', 'Settings'],
  text: ['Adjust controls below.', 'Ready for input.', 'Changes update live.'],
  input: ['Search', 'Name', 'Email', 'Query', 'Input'],
  select: ['Status', 'Mode', 'Category', 'Theme', 'Option'],
  toggle: ['Enabled', 'Active', 'Dark Mode', 'Auto Save', 'Notifications'],
  slider: ['Level', 'Volume', 'Brightness', 'Threshold', 'Value'],
  button: ['Submit', 'Apply', 'Reset', 'Save', 'Cancel', 'Run', 'Export'],
};

export function sampleTerseCreateCase(rng, { idPrefix = 'tr-terse' } = {}) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const mentionLayout = chance(rng, 0.35);
    const layout = mentionLayout ? pick(rng, ['column', 'row', 'card', 'grid']) : 'column';
    const items = [];
    const phrases = [];
    const ctxState = {};
    const ctxActions = new Set();

    // 45%: realistic background showcase state/actions as distractors (model should NOT invent invalid binds)
    if (chance(rng, 0.45)) {
      setNested(ctxState, 'filters.query', '');
      setNested(ctxState, 'filters.status', 'All');
      setNested(ctxState, 'filters.minScore', 50);
      ctxActions.add('applyFilters');
      ctxActions.add('resetFilters');
    }

    const numGroups = 1 + Math.floor(rng() * 3); // 1..3 groups
    const availableTypes = shuffle(rng, ['button', 'slider', 'toggle', 'input', 'select', 'heading', 'text']);
    const chosenTypes = availableTypes.slice(0, numGroups);
    let totalItems = 0;

    for (const t of chosenTypes) {
      const maxCount = t === 'heading' || t === 'text' ? 1 : Math.min(4, 7 - totalItems);
      if (maxCount < 1) break;
      const count = 1 + Math.floor(rng() * maxCount);
      totalItems += count;

      const countWord = pick(rng, NUM_WORDS[count]);
      const noun = count === 1 ? pick(rng, TERSE_SINGULAR[t]) : pick(rng, TERSE_PLURAL[t]);
      phrases.push(`${countWord} ${noun}`);

      const baseLabel = pick(rng, TERSE_LABELS[t]);
      for (let k = 0; k < count; k++) {
        const suffix = count > 1 ? ` ${k + 1}` : '';
        const item = { type: t };
        if (t === 'heading' || t === 'text') {
          item.text = baseLabel + suffix;
        } else if (t === 'select') {
          item.label = `${baseLabel}${suffix}`;
          item.options = ['Option 1', 'Option 2', 'Option 3'];
        } else if (t === 'slider') {
          item.label = count > 1 ? `Slider ${k + 1}` : baseLabel;
          item.min = 0;
          item.max = 100;
          item.value = 50;
        } else if (t === 'button') {
          item.label = count > 1 ? `Button ${k + 1}` : baseLabel;
        } else {
          item.label = `${baseLabel}${suffix}`;
        }
        items.push(item);
      }
    }

    if (items.length === 0) continue;
    const plan = { version: 'satsuki-compact-plan/1', outcome: 'create', layout, items };
    const sig = topologySignature(plan);
    if (isHoldoutTopology(sig)) continue;

    const actions = [...ctxActions].sort();
    const context = { state: ctxState, actions };
    const { codec } = makeCodec(context);
    let target;
    try {
      target = codec.serialize(plan);
      codec.parse(target);
      codec.compile(target, {
        state: context.state,
        data: {},
        actions: Object.fromEntries(actions.map((a) => [a, () => {}])),
      });
    } catch {
      continue;
    }

    const joined =
      phrases.length === 1
        ? phrases[0]
        : phrases.length === 2
          ? `${phrases[0]} and ${phrases[1]}`
          : `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`;

    const opener = mentionLayout
      ? pick(rng, [`${layout} with `, `a ${layout} with `, `make a ${layout} with `, `create a ${layout}: `])
      : pick(rng, ['', '', '', 'make ', 'create ', 'build ', 'show ', 'simple UI with ', 'panel with ']);
    const request = `${opener}${joined}`;

    return {
      id: `${idPrefix}-${Math.floor(rng() * 1e9)}`,
      kind: 'create',
      topology: sig,
      fieldForm: fieldFormSignature(plan),
      context,
      request,
      target,
      messages: buildSatsukiMessages({ request, state: context.state, actions: context.actions }),
    };
  }
  throw new Error('Failed to sample terse create case');
}

function collectNodes(node, parentId = null, out = []) {
  out.push({ node, parentId });
  if (Array.isArray(node.children)) {
    for (const c of node.children) collectNodes(c, node.id, out);
  }
  return out;
}

function refNode(rng, node, allNodes = []) {
  // Check if label/text is unique among siblings/scene so ID-free reference is unambiguous!
  const textKey = node.label ?? node.text ?? null;
  const isUniqueText =
    textKey !== null &&
    allNodes.filter((n) => n.node.type === node.type && (n.node.label ?? n.node.text) === textKey).length <= 1;

  // 55% ID-free natural reference when unambiguous (teaches exact scene ID lookup!)
  if (isUniqueText && chance(rng, 0.55)) {
    return pick(rng, [
      `the "${textKey}" ${node.type}`,
      `the ${node.type} "${textKey}"`,
    ]);
  }
  if (chance(rng, 0.4)) return `${node.type} "${node.id}"`;
  if (node.label) return `the "${node.label}" ${node.type} (${node.id})`;
  if (node.text) return `the "${node.text}" ${node.type} (${node.id})`;
  return `${node.type} ${node.id}`;
}

export function sampleEditCase(rng, { idPrefix = 'ed' } = {}) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const base = sampleCreateCase(rng, { wantHoldout: chance(rng, 0.5), idPrefix: 'base' });
    const actionsObj = Object.fromEntries(base.context.actions.map((a) => [a, () => {}]));
    const { codec: baseCodec } = makeCodec(base.context);
    const compiled = baseCodec.compile(base.target, { state: base.context.state, data: {}, actions: actionsObj });
    const scene = compiled.transaction.spec;
    const allNodes = collectNodes(scene.root);
    const containers = allNodes.filter((n) => Array.isArray(n.node.children));
    const leaves = allNodes.filter((n) => !Array.isArray(n.node.children));
    if (!leaves.length || !containers.length) continue;

    const domain = pick(rng, DOMAINS);
    const editContext = {
      state: structuredClone(base.context.state),
      actions: [...base.context.actions],
      currentSpec: scene,
    };
    const op = pick(rng, ['set', 'set', 'add', 'add', 'remove', 'replace', 'move', 'unset']);
    const planActions = [];
    const reqParts = [];

    if (op === 'set') {
      const target = pick(rng, leaves).node;
      if (target.type === 'heading' || target.type === 'text') {
        const nextText = target.type === 'heading' ? pick(rng, domain.headings) : pick(rng, domain.texts);
        planActions.push({ action: 'set', target: { id: target.id }, props: { text: nextText } });
        reqParts.push(`Change the text of ${refNode(rng, target, allNodes)} to "${nextText}"`);
      } else if (target.type === 'slider') {
        const nextMax = pick(rng, [100, 200, 500]);
        const nextStep = pick(rng, [5, 10, 25]);
        planActions.push({ action: 'set', target: { id: target.id }, props: { max: nextMax, step: nextStep } });
        reqParts.push(`Update ${refNode(rng, target, allNodes)} so max is ${nextMax} and step is ${nextStep}`);
      } else {
        const nextLabel = pick(rng, ['Updated Control', 'Quick Action', 'Primary Filter', 'Custom Field', 'Apply Now']);
        planActions.push({ action: 'set', target: { id: target.id }, props: { label: nextLabel } });
        reqParts.push(`Rename ${refNode(rng, target, allNodes)} to "${nextLabel}"`);
      }
    } else if (op === 'unset') {
      const withOpt = leaves.filter((l) => l.node.variant || l.node.placeholder);
      if (!withOpt.length) continue;
      const target = pick(rng, withOpt).node;
      const field = target.placeholder ? 'placeholder' : 'variant';
      planActions.push({ action: 'unset', target: { id: target.id }, properties: [field] });
      reqParts.push(`Remove the ${field} from ${refNode(rng, target, allNodes)}`);
    } else if (op === 'add') {
      const parent = pick(rng, containers).node;
      const newLeaf = sampleLeaf(rng, domain, editContext.state, new Set(editContext.actions), new Set());
      if (newLeaf.action && !editContext.actions.includes(newLeaf.action)) {
        editContext.actions.push(newLeaf.action);
        editContext.actions.sort();
      }
      const hasSibs = parent.children.length > 0;
      const pos = hasSibs && chance(rng, 0.5) ? pick(rng, ['before', 'after']) : null;
      const anchor = pos ? pick(rng, parent.children) : null;
      const act = { action: 'add', parent: { id: parent.id }, items: [newLeaf] };
      if (pos && anchor) {
        act[pos === 'before' ? 'beforeId' : 'afterId'] = anchor.id;
        reqParts.push(`Add ${describeLeaf(rng, newLeaf)} ${pos} ${refNode(rng, anchor, allNodes)} inside ${parent.id}`);
      } else {
        reqParts.push(`Add ${describeLeaf(rng, newLeaf)} to ${parent.id}`);
      }
      planActions.push(act);
    } else if (op === 'remove') {
      const removable = leaves.filter((l) => {
        const p = allNodes.find((x) => x.node.id === l.parentId)?.node;
        return p && p.children.length > 1;
      });
      if (!removable.length) continue;
      const target = pick(rng, removable).node;
      planActions.push({ action: 'remove', target: { id: target.id } });
      reqParts.push(`Remove ${refNode(rng, target, allNodes)} and keep everything else unchanged`);
    } else if (op === 'move') {
      const multiParent = containers.filter((c) => c.node.children.length >= 2);
      if (!multiParent.length) continue;
      const parent = pick(rng, multiParent).node;
      const [a, b] = shuffle(rng, parent.children).slice(0, 2);
      const dir = pick(rng, ['before', 'after']);
      planActions.push({
        action: 'move',
        target: { id: a.id },
        parent: { id: parent.id },
        [dir === 'before' ? 'beforeId' : 'afterId']: b.id,
      });
      reqParts.push(`Move ${refNode(rng, a, allNodes)} ${dir} ${refNode(rng, b, allNodes)} in ${parent.id}`);
    } else if (op === 'replace') {
      const target = pick(rng, leaves).node;
      const newLeaf = sampleLeaf(rng, domain, editContext.state, new Set(editContext.actions), new Set());
      if (newLeaf.action && !editContext.actions.includes(newLeaf.action)) {
        editContext.actions.push(newLeaf.action);
        editContext.actions.sort();
      }
      planActions.push({ action: 'replace', target: { id: target.id }, item: newLeaf });
      reqParts.push(`Replace ${refNode(rng, target, allNodes)} with ${describeLeaf(rng, newLeaf)}`);
    }

    const plan = { version: 'satsuki-compact-plan/1', outcome: 'edit', actions: planActions };
    const { codec } = makeCodec(editContext);
    let target;
    try {
      target = codec.serialize(plan);
      codec.parse(target);
      codec.compile(target, {
        state: editContext.state,
        data: {},
        actions: Object.fromEntries(editContext.actions.map((a) => [a, () => {}])),
        currentSpec: scene,
      });
    } catch {
      continue;
    }

    const request = `${reqParts.join(' and ')}.`;
    return {
      id: `${idPrefix}-${Math.floor(rng() * 1e9)}`,
      kind: 'edit',
      editOp: op,
      context: editContext,
      request,
      target,
      messages: buildSatsukiMessages({
        request,
        state: editContext.state,
        actions: editContext.actions,
        currentSpec: scene,
      }),
    };
  }
  throw new Error('Failed to sample edit case');
}

export function sampleUnsupportedCase(rng, { idPrefix = 'un' } = {}) {
  const item = pick(rng, UNSUPPORTED_REQUESTS);
  const plan = { version: 'satsuki-compact-plan/1', outcome: 'unsupported', reason: item.reason };
  const context = { state: { 'filters.query': '' }, actions: ['applyFilters'] };
  const { codec } = makeCodec(context);
  const target = codec.serialize(plan);
  return {
    id: `${idPrefix}-${Math.floor(rng() * 1e9)}`,
    kind: 'unsupported',
    context,
    request: item.req,
    target,
    messages: buildSatsukiMessages({ request: item.req, state: context.state, actions: context.actions }),
  };
}

export function sampleAmbiguousCase(rng, { idPrefix = 'am' } = {}) {
  const pairPlan = {
    version: 'satsuki-compact-plan/1',
    outcome: 'create',
    layout: 'row',
    items: [
      { type: 'button', label: 'Apply', action: 'applyFilters' },
      { type: 'button', label: 'Apply', action: 'applyFilters' },
    ],
  };
  const baseCtx = { state: {}, actions: ['applyFilters'] };
  const { codec: baseCodec } = makeCodec(baseCtx);
  const scene = baseCodec.compile(baseCodec.serialize(pairPlan), {
    state: {},
    data: {},
    actions: { applyFilters: () => {} },
  }).transaction.spec;
  const ids = scene.root.children.map((c) => c.id);
  const question = `Which Apply button should I update: ${ids[0]} or ${ids[1]}?`;
  const plan = { version: 'satsuki-compact-plan/1', outcome: 'ambiguous', question, candidates: ids };
  const context = { state: {}, actions: ['applyFilters'], candidateIds: ids, currentSpec: scene };
  const { codec } = makeCodec(context);
  const target = codec.serialize(plan);
  const request = pick(rng, [
    'Rename the Apply button to Submit.',
    'Remove the Apply button.',
    'Change the Apply button variant to strong.',
  ]);
  return {
    id: `${idPrefix}-${Math.floor(rng() * 1e9)}`,
    kind: 'ambiguous',
    context,
    request,
    target,
    messages: buildSatsukiMessages({
      request,
      state: context.state,
      actions: context.actions,
      candidateIds: ids,
      currentSpec: scene,
    }),
  };
}

function parseCliArgs(argv) {
  const opts = {
    out: null,
    holdout: null,
    outDir: 'artifacts/datasets/satsuki-dsl',
    count: 18000,
    holdoutCount: 800,
    seed: 424242,
    positional: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && i + 1 < argv.length) {
      opts.out = argv[++i];
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length);
    } else if (arg === '--holdout' && i + 1 < argv.length) {
      opts.holdout = argv[++i];
    } else if (arg.startsWith('--holdout=')) {
      opts.holdout = arg.slice('--holdout='.length);
    } else if (arg === '--out-dir' && i + 1 < argv.length) {
      opts.outDir = argv[++i];
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = arg.slice('--out-dir='.length);
    } else if (arg === '--count' && i + 1 < argv.length) {
      opts.count = Number(argv[++i]);
    } else if (arg.startsWith('--count=')) {
      opts.count = Number(arg.slice('--count='.length));
    } else if (arg === '--holdout-count' && i + 1 < argv.length) {
      opts.holdoutCount = Number(argv[++i]);
    } else if (arg.startsWith('--holdout-count=')) {
      opts.holdoutCount = Number(arg.slice('--holdout-count='.length));
    } else if (arg === '--seed' && i + 1 < argv.length) {
      opts.seed = Number(argv[++i]);
    } else if (arg.startsWith('--seed=')) {
      opts.seed = Number(arg.slice('--seed='.length));
    } else if (!arg.startsWith('-')) {
      opts.positional.push(arg);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  // Backward-compatible positional args: [totalTrain] [customOut]
  if (opts.positional[0] !== undefined) opts.count = Number(opts.positional[0]);
  if (opts.positional[1] !== undefined && !opts.out) opts.out = opts.positional[1];

  if (!Number.isInteger(opts.count) || opts.count <= 0) {
    throw new Error(`Invalid --count value: ${opts.count}`);
  }
  if (!Number.isInteger(opts.holdoutCount) || opts.holdoutCount <= 0) {
    throw new Error(`Invalid --holdout-count value: ${opts.holdoutCount}`);
  }
  if (!Number.isFinite(opts.seed)) {
    throw new Error(`Invalid --seed value: ${opts.seed}`);
  }
  return opts;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const outDir = resolve(cli.outDir);
  const rng = mulberry32(cli.seed >>> 0);

  // Build Holdout A (default 800: 500 create with disjoint topologies + 250 edit + 30 unsupported + 20 ambiguous)
  const nCreate = Math.round((cli.holdoutCount * 500) / 800);
  const nEdit = Math.round((cli.holdoutCount * 250) / 800);
  const nUnsup = Math.round((cli.holdoutCount * 30) / 800);
  const nAmbig = Math.max(0, cli.holdoutCount - nCreate - nEdit - nUnsup);

  const holdoutA = [];
  const holdoutTopos = new Set();
  for (let i = 0; i < nCreate; i++) {
    const r = sampleCreateCase(rng, { wantHoldout: true, idPrefix: `ha-cr-${i}` });
    holdoutTopos.add(r.topology);
    holdoutA.push(r);
  }
  for (let i = 0; i < nEdit; i++) holdoutA.push(sampleEditCase(rng, { idPrefix: `ha-ed-${i}` }));
  for (let i = 0; i < nUnsup; i++) holdoutA.push(sampleUnsupportedCase(rng, { idPrefix: `ha-un-${i}` }));
  for (let i = 0; i < nAmbig; i++) holdoutA.push(sampleAmbiguousCase(rng, { idPrefix: `ha-am-${i}` }));

  // Build training split
  // Mix: 42% structured create, 16% terse/free-form create, 36% edit, 4% unsupported, 2% ambiguous
  const totalTrain = cli.count;
  const trainAll = [];
  const trainTopos = new Set();
  const trainFieldForms = new Set();
  for (let i = 0; i < totalTrain; i++) {
    const u = rng();
    let row;
    if (u < 0.42) {
      row = sampleCreateCase(rng, { wantHoldout: false, idPrefix: `tr-cr-${i}` });
      trainTopos.add(row.topology);
      trainFieldForms.add(row.fieldForm);
    } else if (u < 0.58) {
      row = sampleTerseCreateCase(rng, { idPrefix: `tr-ts-${i}` });
      trainTopos.add(row.topology);
      trainFieldForms.add(row.fieldForm);
    } else if (u < 0.94) {
      row = sampleEditCase(rng, { idPrefix: `tr-ed-${i}` });
    } else if (u < 0.98) {
      row = sampleUnsupportedCase(rng, { idPrefix: `tr-un-${i}` });
    } else {
      row = sampleAmbiguousCase(rng, { idPrefix: `tr-am-${i}` });
    }
    trainAll.push(row);
  }

  // Verify 0% topology overlap between train and Holdout A
  let overlap = 0;
  for (const t of holdoutTopos) if (trainTopos.has(t)) overlap++;
  if (overlap !== 0) throw new Error(`Topology leakage detected: ${overlap}`);

  const toJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  if (cli.out || cli.holdout) {
    const written = {};
    if (cli.out) {
      const trainPath = cli.positional[1] && !cli.out.includes('/') && !cli.out.includes('\\')
        ? resolve(outDir, cli.out)
        : resolve(cli.out);
      await mkdir(dirname(trainPath), { recursive: true });
      await writeFile(trainPath, toJsonl(trainAll), 'utf8');
      written.train = trainPath;
    }
    if (cli.holdout) {
      const holdoutPath = resolve(cli.holdout);
      await mkdir(dirname(holdoutPath), { recursive: true });
      await writeFile(holdoutPath, toJsonl(holdoutA), 'utf8');
      written.holdoutA = holdoutPath;
    }
    console.log(JSON.stringify({
      version: 'satsuki-dsl-v3',
      seed: cli.seed,
      written,
      train: { total: trainAll.length, uniqueCreateTopologies: trainTopos.size, uniqueFieldForms: trainFieldForms.size },
      holdoutA: { count: holdoutA.length, uniqueCreateTopologies: holdoutTopos.size },
      overlapWithHoldoutA: overlap,
    }, null, 2));
    return;
  }

  await mkdir(outDir, { recursive: true });
  await writeFile(resolve(outDir, 'holdout_a.jsonl'), toJsonl(holdoutA), 'utf8');
  await writeFile(resolve(outDir, 'train.jsonl'), toJsonl(trainAll), 'utf8');
  if (totalTrain >= 2000) await writeFile(resolve(outDir, 'train_2k.jsonl'), toJsonl(trainAll.slice(0, 2000)), 'utf8');
  if (totalTrain >= 10000) await writeFile(resolve(outDir, 'train_10k.jsonl'), toJsonl(trainAll.slice(0, 10000)), 'utf8');

  const summary = {
    version: 'satsuki-dsl-v3',
    seed: cli.seed,
    systemPrompt: SATSUKI_SYSTEM_PROMPT,
    holdoutA: { count: holdoutA.length, uniqueCreateTopologies: holdoutTopos.size },
    train: {
      total: trainAll.length,
      uniqueCreateTopologies: trainTopos.size,
      uniqueFieldForms: trainFieldForms.size,
      topologyOverlapWithHoldoutA: overlap,
    },
  };
  await writeFile(resolve(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
