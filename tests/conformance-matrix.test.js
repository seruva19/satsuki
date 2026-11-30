import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createSatsuki, createDefaultCatalog } from '../packages/facade/index.js';
import { defaultPlanRecipes } from '../packages/components/ui/plan-recipes.js';
import { defaultUiDescriptors } from '../packages/components/ui/descriptors.js';
import { buildCapabilitySnapshot } from '../packages/facade/library/capabilities.js';
import { validateSpec } from '../packages/ir/contracts/schema.js';
import { parseResponseEnvelope } from '../packages/ir/contracts/response.js';
import { SatsukiCompiler } from '../packages/compiler/compiler/index.js';
import { applyEditOperations } from '../packages/compiler/experimental/edit-operations.js';
import { buildUIConstraints } from '../packages/inference/inference/ui-constraints.js';
import { createSatsukiPrefixChecker } from '../packages/inference/inference/satsuki-prefix.js';
import { SATSUKI_EVENT_PAYLOAD_SCHEMA } from '../packages/ir/contracts/events.js';

const state = { first: 'one', second: 'two', enabled: false, level: 20, choice: 'A' };
const data = { records: [{ name: 'Alpha', score: 1 }] };
const actions = { save() {}, other() {} };
const catalog = createDefaultCatalog();
const capabilities = buildCapabilitySnapshot({ catalog, state, data, actions });
const context = { catalog, capabilities, state, data, actions, recipes: defaultPlanRecipes };
const compiler = new SatsukiCompiler();
const scene = { version: '1', root: { id: 'root', type: 'column', children: [
  { id: 'title', type: 'text', text: 'Before' },
  { id: 'field', type: 'input', bind: 'first' },
  { id: 'save', type: 'button', label: 'Save', action: 'save' },
] } };
const envelope = (kind, fields) => ({ version: 'satsuki-response/1', kind,
  catalog: { id: capabilities.catalogId, revision: capabilities.revision }, ...fields });
const check = (format, value, currentSpec = null, recipes = defaultPlanRecipes) =>
  createSatsukiPrefixChecker(buildUIConstraints({ capabilities, format, currentSpec, recipes }))(JSON.stringify(value));
const mock = (value, format) => ({
  async generate(_messages, options) {
    assert.equal(options.uiConstraints.format, format);
    const output = format === 'satsuki-response/1' ? { ...value, catalog: {
      id: options.uiConstraints.capabilities.catalogId, revision: options.uiConstraints.capabilities.revision,
    } } : value;
    assert.deepEqual(createSatsukiPrefixChecker(options.uiConstraints)(JSON.stringify(output)), { valid: true, complete: true });
    return { text: JSON.stringify(output), metrics: {} };
  }, interruptGeneration() {}, cancel() {}, async dispose() {},
});
const nodeFor = (type) => ({ type, ...({
  input: { bind: 'first' }, toggle: { bind: 'enabled' }, slider: { bind: 'level' },
  select: { bind: 'choice', options: ['A', 'B'] }, tabs: { bind: 'choice', items: ['A', 'B'] },
  table: { bind: 'records', columns: ['name', 'score'] }, list: { bind: 'records' },
}[type] ?? {}) });

for (const [type, descriptor] of Object.entries(defaultUiDescriptors)) {
  test(`type matrix: ${type} is ${descriptor.generation ? 'generation-enabled' : 'manual-only'}`, async () => {
    const ast = { version: '1', root: { id: 'node', ...nodeFor(type), ...(descriptor.children === 'ordered' ? { children: [] } : {}) } };
    assert.equal(validateSpec(ast, context).valid, true);
    assert.equal(check('satsuki-ast/1', ast).valid, descriptor.generation);
    const plan = { op: 'create', layout: 'column', items: [nodeFor(type)] };
    assert.equal(check('satsuki-ir/1', plan).valid, descriptor.generation);
    if (descriptor.generation) {
      const tx = compiler.compileTransaction(plan, context);
      assert.equal(validateSpec(tx.spec, context).valid, true);
      assert.equal(tx.spec.root.children[0].type, type);
    } else assert.throws(() => compiler.compileTransaction(plan, context), { code: 'unsupported_type' });
    const dom = new JSDOM('<main></main>');
    const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data, actions });
    try { app.render(ast); assert.equal(app.getSpec().root.type, type); }
    finally { await app.destroy(); dom.window.close(); }
  });
}

for (const format of ['satsuki-ast/1', 'satsuki-ir/1', 'satsuki-response/1']) {
  test(`format matrix: ${format} create reaches decoder, validator and public commit`, async () => {
    const plan = { op: 'create', layout: 'column', items: [{ type: 'text', text: 'Created' }] };
    const value = format === 'satsuki-ast/1' ? { version: '1', root: { id: 'created', type: 'text', text: 'Created' } }
      : format === 'satsuki-response/1' ? envelope('create', { plan }) : plan;
    assert.deepEqual(check(format, value), { valid: true, complete: true });
    if (format === 'satsuki-response/1') assert.equal(parseResponseEnvelope(value, context).kind, 'create');
    const dom = new JSDOM('<main></main>');
    const app = createSatsuki({ target: dom.window.document.querySelector('main'), inference: mock(value, format) });
    try {
      const result = await app.generate('Show text', { responseFormat: format, maxRetries: 0 });
      assert.equal(result.status, 'ready');
      assert.equal(validateSpec(result.spec, app.ui.getContext()).valid, true);
      assert.deepEqual(app.getSpec(), result.spec);
      assert.equal(dom.window.document.querySelector('main').textContent, 'Created');
    } finally { await app.destroy(); dom.window.close(); }
  });
}

for (const format of ['satsuki-ir/1', 'satsuki-edit/1', 'satsuki-response/1']) {
  test(`format matrix: ${format} property, binding and event edits commit once`, async () => {
    const operations = [
      { op: 'set', id: 'title', props: { text: 'After' } },
      { op: 'set', id: 'field', props: { bind: 'second' } },
      { op: 'set', id: 'save', props: { action: 'other' } },
    ];
    const plan = { op: 'edit', actions: operations.map(({ id, props }) => ({ action: 'set', target: { id }, props })) };
    const value = format === 'satsuki-edit/1' ? { version: format, ops: operations }
      : format === 'satsuki-response/1' ? envelope('edit', { plan }) : plan;
    assert.deepEqual(check(format, value, scene), { valid: true, complete: true });
    const expected = format === 'satsuki-edit/1' ? applyEditOperations(scene, value, context)
      : compiler.compileTransaction(plan, { ...context, currentSpec: scene }).spec;
    assert.equal(validateSpec(expected, context).valid, true);
    const dom = new JSDOM('<main></main>'); let called = 0;
    const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data,
      actions: { save() { assert.fail('old action fired'); }, other(payload) { called++; assert.equal(payload.state.second, 'two'); assert.equal(payload.node.id, 'save'); } },
      inference: mock(value, format) });
    try {
      app.render(scene); let commits = 0; app.subscribe(() => commits++);
      const result = await app.update('Change text, binding and action', { responseFormat: format, maxRetries: 0 });
      assert.deepEqual(result.spec, expected); assert.equal(commits, 1); assert.equal(called, 0);
      assert.equal(dom.window.document.querySelector('input').value, 'two');
      dom.window.document.querySelector('button').click(); assert.equal(called, 1);
    } finally { await app.destroy(); dom.window.close(); }
  });
}

test('custom recipes define the default layout and reject undeclared layouts across decoder/compiler/public commit', async () => {
  const recipes = { version: 'satsuki-plan-recipes/1', defaultLayout: 'stack', layouts: { stack: { rootType: 'column' } }, types: {} };
  const plan = { op: 'create', items: [{ type: 'text', text: 'Custom' }] };
  assert.deepEqual(check('satsuki-ir/1', plan, null, recipes), { valid: true, complete: true });
  assert.equal(compiler.compileTransaction(plan, { ...context, recipes }).spec.root.type, 'column');
  assert.equal(check('satsuki-ir/1', { ...plan, layout: 'card' }, null, recipes).valid, false);
  assert.throws(() => compiler.compileTransaction({ ...plan, layout: 'card' }, { ...context, recipes }), { code: 'unsupported_layout' });
  const value = envelope('create', { plan }); const dom = new JSDOM('<main></main>');
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), recipes, inference: mock(value, 'satsuki-response/1') });
  try { assert.equal((await app.generate('Show custom text', { responseFormat: 'satsuki-response/1', maxRetries: 0 })).spec.root.type, 'column'); }
  finally { await app.destroy(); dom.window.close(); }
});

test('metadata declares events and serializable payload schemas, while callbacks retain the trusted legacy object ABI', async () => {
  const called = [];
  const dom = new JSDOM('<main></main>');
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data,
    actions: { save(...args) { called.push(args); } }, inference: mock(null, 'unused') });
  try {
    const snapshot = app.ui.getContext().capabilities;
    assert.deepEqual(snapshot.actions.save, { event: 'activate', payloadType: SATSUKI_EVENT_PAYLOAD_SCHEMA });
    assert.deepEqual(snapshot.types.button.events.action, snapshot.actions.save);
    assert.doesNotThrow(() => structuredClone(snapshot));
    app.render({ version: '1', root: { id: 'root', type: 'column', children: [
      { id: 'button', type: 'button', action: 'save' },
      { id: 'toggle', type: 'toggle', bind: 'enabled', action: 'save' },
      { id: 'slider', type: 'slider', bind: 'level', action: 'save' },
      { id: 'select', type: 'select', bind: 'choice', options: ['A', 'B'], action: 'save' },
      { id: 'tabs', type: 'tabs', bind: 'choice', items: ['A', 'B'], action: 'save' },
    ] } });
    assert.equal(called.length, 0);
    dom.window.document.querySelector('[data-satsuki-id="button"]').click();
    const toggle = dom.window.document.querySelector('[data-satsuki-id="toggle"]'); toggle.checked = true; toggle.dispatchEvent(new dom.window.Event('change'));
    const slider = dom.window.document.querySelector('[data-satsuki-id="slider"]'); slider.value = '35'; slider.dispatchEvent(new dom.window.Event('input'));
    const select = dom.window.document.querySelector('select'); select.value = 'B'; select.dispatchEvent(new dom.window.Event('change'));
    dom.window.document.querySelectorAll('[role="tab"]')[0].click();
    assert.equal(called.length, 5);
    for (const args of called) { assert.equal(args.length, 1); assert.equal(typeof args[0], 'object'); assert.ok(args[0].state && args[0].data && args[0].node); assert.equal('event' in args[0], false); }
    assert.deepEqual(called.map(([payload]) => Object.keys(payload).sort()), [
      ['data', 'node', 'state'], ['checked', 'data', 'node', 'state'], ['data', 'node', 'state', 'value'],
      ['data', 'node', 'state', 'value'], ['active', 'data', 'index', 'node', 'state'],
    ]);
    assert.equal(called[1][0].checked, true); assert.equal(called[2][0].value, 35); assert.equal(called[3][0].value, 'B'); assert.equal(called[4][0].active, 'A');
    assert.equal(called[0][0].state, called[4][0].state);
    assert.equal(called[0][0].state.enabled, true);
    assert.equal(called[0][0].state.level, 35);
  } finally { await app.destroy(); dom.window.close(); }
});

for (const outcome of ['unsupported', 'ambiguous', 'no_change']) {
  test(`outcome matrix: ${outcome} agrees with completed decoder and preserves public snapshots`, async () => {
    const value = outcome === 'unsupported' ? envelope(outcome, { reason: 'Unavailable capability' })
      : outcome === 'ambiguous' ? envelope(outcome, { question: 'Which?', candidates: ['title'] })
        : envelope('edit', { plan: { op: 'edit', actions: [{ action: 'set', target: { id: 'title' }, props: { text: 'Before' } }] } });
    assert.deepEqual(check('satsuki-response/1', value, scene), { valid: true, complete: true });
    assert.equal(parseResponseEnvelope(value, { ...context, currentSpec: scene }).kind, outcome === 'no_change' ? 'edit' : outcome);
    const dom = new JSDOM('<main></main>');
    const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data, actions,
      inference: mock(value, 'satsuki-response/1') });
    try {
      app.render(scene); const before = { spec: app.getSpec(), state: app.getState(), revision: app.ui.getRevisions(), html: dom.window.document.querySelector('main').innerHTML };
      const input = dom.window.document.querySelector('input'); let commits = 0; app.subscribe(() => commits++);
      const result = await app.update('Review the interface', { responseFormat: 'satsuki-response/1', maxRetries: 0 });
      assert.equal(result.status, outcome); assert.equal('spec' in result, false); assert.equal(commits, 0);
      assert.deepEqual(app.getSpec(), before.spec); assert.deepEqual(app.getState(), before.state); assert.deepEqual(app.ui.getRevisions(), before.revision);
      assert.equal(dom.window.document.querySelector('main').innerHTML, before.html); assert.equal(dom.window.document.querySelector('input'), input);
    } finally { await app.destroy(); dom.window.close(); }
  });
}

test('legacy operations replay sequential IDs and anchors consistently through decoder, executor and public commit', async () => {
  const value = { version: 'satsuki-edit/1', ops: [
    { op: 'insert', parentId: 'root', afterId: 'title', node: { id: 'new', type: 'text', text: 'Added' } },
    { op: 'set', id: 'new', props: { text: 'Changed' } },
    { op: 'move', id: 'new', parentId: 'root', beforeId: 'title' },
    { op: 'insert', parentId: 'root', afterId: 'new', node: { id: 'second-new', type: 'text', text: 'Second' } },
  ] };
  assert.deepEqual(check('satsuki-edit/1', value, scene), { valid: true, complete: true });
  const expected = applyEditOperations(scene, value, context);
  assert.deepEqual(expected.root.children.map((node) => node.id), ['new', 'second-new', 'title', 'field', 'save']);
  const invalid = structuredClone(value); invalid.ops.push({ op: 'remove', id: 'new' }, { op: 'set', id: 'new', props: { text: 'Missing' } });
  assert.equal(check('satsuki-edit/1', invalid, scene).valid, false);
  assert.throws(() => applyEditOperations(scene, invalid, context));
  const dom = new JSDOM('<main></main>');
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), actions, data,
    inference: mock(value, 'satsuki-edit/1') });
  try { app.render(scene); assert.deepEqual((await app.update('Insert and arrange text', { maxRetries: 0, responseFormat: 'satsuki-edit/1' })).spec, expected); }
  finally { await app.destroy(); dom.window.close(); }
});

test('canonical sequential newly allocated IDs and evolving anchors agree across decoder, compiler and public commit', async () => {
  const plan = { op: 'edit', actions: [
    { action: 'add', parent: { id: 'root' }, items: [{ id: 'new', type: 'text', text: 'Added' }] },
    { action: 'set', target: { id: 'new' }, props: { text: 'Changed' } },
    { action: 'add', parent: { id: 'root' }, afterId: 'new', items: [{ id: 'second-new', type: 'text', text: 'Second' }] },
  ] };
  const tx = compiler.compileTransaction(plan, { ...context, currentSpec: scene });
  assert.deepEqual(tx.spec.root.children.slice(-2).map((node) => [node.id, node.text]), [['new', 'Changed'], ['second-new', 'Second']]);
  assert.equal(validateSpec(tx.spec, context).valid, true);
  assert.deepEqual(check('satsuki-ir/1', plan, scene), { valid: true, complete: true });
  assert.deepEqual(check('satsuki-response/1', envelope('edit', { plan }), scene), { valid: true, complete: true });
  const dom = new JSDOM('<main></main>');
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data, actions,
    inference: mock(plan, 'satsuki-ir/1') });
  try {
    app.render(scene);
    const result = await app.update('Add then edit text', { responseFormat: 'satsuki-ir/1', maxRetries: 0 });
    assert.deepEqual(result.spec, tx.spec);
    assert.deepEqual(app.getSpec().root.children.slice(-2).map((node) => [node.id, node.text]), [['new', 'Changed'], ['second-new', 'Second']]);
  } finally { await app.destroy(); dom.window.close(); }
});

test('canonical id allocation, repeat expansion, evolving semantic selectors and replacement agree through public commit', async () => {
  const plan = { op: 'edit', actions: [
    { action: 'add', parent: { id: 'root' }, items: [{ type: 'button', label: 'Generated', repeat: 2 }] },
    { action: 'set', target: { type: 'button', label: 'Generated 2', cardinality: 'one' }, props: { label: 'Renamed' } },
    { action: 'replace', target: { type: 'button', label: 'Renamed', cardinality: 'one' }, item: { type: 'text', text: 'Replacement' } },
  ] };
  const tx = compiler.compileTransaction(plan, { ...context, currentSpec: scene });
  assert.deepEqual(check('satsuki-ir/1', plan, scene), { valid: true, complete: true });
  const dom = new JSDOM('<main></main>');
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data, actions,
    inference: mock(plan, 'satsuki-ir/1') });
  try {
    app.render(scene);
    const result = await app.update('Add repeated controls and replace one', { responseFormat: 'satsuki-ir/1', maxRetries: 0 });
    assert.deepEqual(result.spec, tx.spec);
    assert.deepEqual(result.spec.root.children.slice(-2).map(({ id, type, label, text }) => ({ id, type, label, text })), [
      { id: 'generated-1-button', type: 'button', label: 'Generated 1', text: undefined },
      { id: 'replacement-text', type: 'text', label: undefined, text: 'Replacement' },
    ]);
  } finally { await app.destroy(); dom.window.close(); }
});

test('canonical scoped selectors follow newly inserted topology and evolving labels through public commit', async () => {
  const initial = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'other', type: 'card', children: [{ id: 'other-button', type: 'button', label: 'Scoped' }] },
  ] } };
  const plan = { op: 'edit', actions: [
    { action: 'add', parent: { id: 'root' }, items: [
      { id: 'new-scope', type: 'card', items: [{ type: 'button', label: 'Scoped' }] },
    ] },
    { action: 'set', target: { type: 'button', label: 'Scoped', scopeId: 'new-scope', cardinality: 'one' }, props: { label: 'Changed' } },
    { action: 'set', target: { type: 'button', label: 'Changed', scopeId: 'new-scope', cardinality: 'one' }, props: { label: 'Final' } },
  ] };
  const tx = compiler.compileTransaction(plan, { ...context, currentSpec: initial });
  assert.deepEqual(check('satsuki-ir/1', plan, initial), { valid: true, complete: true });
  const dom = new JSDOM('<main></main>');
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data, actions,
    inference: mock(plan, 'satsuki-ir/1') });
  try {
    app.render(initial);
    const result = await app.update('Add and edit one scoped button', { responseFormat: 'satsuki-ir/1', maxRetries: 0 });
    assert.deepEqual(result.spec, tx.spec);
    assert.equal(result.spec.root.children[1].children[0].label, 'Final');
    assert.equal(result.spec.root.children[0].children[0].label, 'Scoped');
  } finally { await app.destroy(); dom.window.close(); }
});

test('canonical decoder and compiler agree on expanded operation, final node and final depth limits', () => {
  const cases = [
    { limit: ['maxOperations', 2], plan: { op: 'edit', actions: [
      { action: 'add', parent: { id: 'root' }, items: [{ type: 'button', label: 'Many', repeat: 3 }] },
    ] } },
    { limit: ['maxNodes', 5], plan: { op: 'edit', actions: [
      { action: 'add', parent: { id: 'root' }, items: [{ type: 'text', text: 'One' }, { type: 'text', text: 'Two' }] },
    ] } },
    { limit: ['maxDepth', 2], plan: { op: 'edit', actions: [
      { action: 'add', parent: { id: 'root' }, items: [{ type: 'card', items: [{ type: 'text', text: 'Too deep' }] }] },
    ] } },
  ];
  for (const { limit: [name, value], plan } of cases) {
    const limited = structuredClone(capabilities);
    limited.limits[name] = value;
    const limitedContext = { ...context, capabilities: limited, currentSpec: scene };
    assert.throws(() => compiler.compileTransaction(plan, limitedContext), { code: 'resource_limit' });
    const constraints = buildUIConstraints({ capabilities: limited, format: 'satsuki-ir/1', currentSpec: scene, recipes: defaultPlanRecipes });
    assert.equal(createSatsukiPrefixChecker(constraints)(JSON.stringify(plan)).valid, false, name);
  }
});

test('canonical exact-ID invalid props, anchors and removed targets agree across decoder/compiler/public rejection', async () => {
  const cases = [
    { actions: [{ action: 'set', target: { id: 'title' }, props: { invented: true } }], code: 'unknown_property' },
    { actions: [{ action: 'add', parent: { id: 'root' }, beforeId: 'missing', items: [{ type: 'text', text: 'Added' }] }], code: 'invalid_anchor' },
    { actions: [{ action: 'remove', target: { id: 'title' } }, { action: 'set', target: { id: 'title' }, props: { text: 'Missing' } }], code: 'target_not_found' },
  ];
  for (const { actions: edits, code } of cases) {
    const plan = { op: 'edit', actions: edits };
    assert.equal(check('satsuki-ir/1', plan, scene).valid, false);
    assert.equal(check('satsuki-response/1', envelope('edit', { plan }), scene).valid, false);
    assert.throws(() => compiler.compileTransaction(plan, { ...context, currentSpec: scene }), { code });
    const value = envelope('edit', { plan }); const dom = new JSDOM('<main></main>');
    const app = createSatsuki({ target: dom.window.document.querySelector('main'), state: structuredClone(state), data, actions,
      inference: { async generate(_messages, options) { return { text: JSON.stringify({ ...value, catalog: {
        id: options.uiConstraints.capabilities.catalogId, revision: options.uiConstraints.capabilities.revision,
      } }) }; }, interruptGeneration() {}, cancel() {}, async dispose() {} } });
    try {
      app.render(scene); const input = dom.window.document.querySelector('input'), before = app.ui.getRevisions(); let commits = 0; app.subscribe(() => commits++);
      await assert.rejects(app.update('Change text', { responseFormat: 'satsuki-response/1', maxRetries: 0 }), { code });
      assert.deepEqual(app.getSpec(), scene); assert.deepEqual(app.getState(), state); assert.deepEqual(app.ui.getRevisions(), before);
      assert.equal(dom.window.document.querySelector('input'), input); assert.equal(commits, 0);
    } finally { await app.destroy(); dom.window.close(); }
  }
});

test('payload schema and event mismatches reject decoder, compiler or final validation', () => {
  const changed = structuredClone(capabilities);
  changed.actions.other.payloadType = { type: 'string', required: false };
  const ast = { version: '1', root: { id: 'b', type: 'button', action: 'other' } };
  const metadataContext = { ...context, capabilities: changed };
  assert.equal(validateSpec(ast, metadataContext).valid, false);
  const plan = { op: 'create', layout: 'column', items: [{ type: 'button', action: 'other' }] };
  const compiled = compiler.compileTransaction(plan, metadataContext);
  assert.equal(validateSpec(compiled.spec, metadataContext).valid, false);
  assert.equal(createSatsukiPrefixChecker(buildUIConstraints({ capabilities: changed, format: 'satsuki-ir/1', recipes: defaultPlanRecipes }))(JSON.stringify(plan)).valid, false);
  changed.actions.other.event = 'change';
  assert.equal(validateSpec(ast, { ...context, capabilities: changed }).valid, false);
  assert.throws(() => compiler.compileTransaction(plan, { ...context, capabilities: changed }), { code: 'unknown_action' });
  assert.equal(createSatsukiPrefixChecker(buildUIConstraints({ capabilities: changed, format: 'satsuki-ir/1', recipes: defaultPlanRecipes }))(JSON.stringify(plan)).valid, false);
});

test('canonical exact-ID manual touches, root removal and foreign-child anchors reject before compilation', () => {
  const initial = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'manual', type: 'badge', text: 'Manual' },
    { id: 'box', type: 'card', children: [{ id: 'foreign', type: 'text', text: 'Nested' }] },
  ] } };
  const cases = [
    [{ action: 'set', target: { id: 'manual' }, props: { text: 'Changed' } }, 'unsupported_type'],
    [{ action: 'remove', target: { id: 'manual' } }, 'unsupported_type'],
    [{ action: 'remove', target: { id: 'root' } }, 'unsupported_type'],
    [{ action: 'add', parent: { id: 'root' }, afterId: 'foreign', items: [{ type: 'text', text: 'Added' }] }, 'invalid_anchor'],
    [{ action: 'add', parent: { id: 'manual' }, items: [{ type: 'text', text: 'Added' }] }, 'unsupported_type'],
  ];
  for (const [action, code] of cases) {
    const plan = { op: 'edit', actions: [action] };
    assert.equal(check('satsuki-ir/1', plan, initial).valid, false);
    assert.equal(check('satsuki-response/1', envelope('edit', { plan }), initial).valid, false);
    assert.throws(() => compiler.compileTransaction(plan, { ...context, currentSpec: initial }), { code });
  }
  const rootRemoval = { op: 'edit', actions: [{ action: 'remove', target: { id: 'root' } }] };
  assert.throws(() => compiler.compileTransaction(rootRemoval, { ...context, currentSpec: scene }), { code: 'root_removal' });
  assert.equal(check('satsuki-ir/1', rootRemoval, scene).valid, false);
});
