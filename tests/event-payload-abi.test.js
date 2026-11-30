import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { SatsukiCompiler } from '@satsuki/compiler';
import { createRenderer } from '@satsuki/renderer';
import { ComponentCatalog } from '@satsuki/renderer/core/catalog.js';
import { createDefaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import {
  SATSUKI_EVENT_PAYLOAD_SCHEMA,
  SATSUKI_EVENT_VERSION,
} from '@satsuki/ir/contracts/events.js';
import { buildCapabilitySnapshot, createSatsukiUi } from 'satsuki-ui/library/index.js';

const actionDescriptor = () => ({
  event: 'activate',
  payloadType: structuredClone(SATSUKI_EVENT_PAYLOAD_SCHEMA),
});

test('compile and render are action-free, while a committed event invokes its typed action once', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const catalog = createDefaultCatalog();
  let calls = 0;
  const actions = { save() { calls += 1; } };
  const actionDescriptors = { save: actionDescriptor() };
  const capabilities = buildCapabilitySnapshot({ catalog, actions, actionDescriptors });
  const compiler = new SatsukiCompiler();

  const transaction = compiler.compileTransaction({
    op: 'create', layout: 'column', items: [{ type: 'button', label: 'Save', action: 'save' }],
  }, { catalog, capabilities, recipes: defaultPlanRecipes, data: {}, state: {}, actions, format: 'legacy' });
  assert.equal(calls, 0);

  const renderer = createRenderer(target, { catalog, actions, actionDescriptors });
  renderer.render(transaction.spec);
  assert.equal(calls, 0);
  target.querySelector('button').click();
  assert.equal(calls, 1);
  renderer.destroy();
  dom.window.close();
});

test('all five built-in action adapters emit the same immutable detached event ABI', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const state = { enabled: false, amount: 1, choice: 'a', tab: 'one', callbackWrites: 0 };
  const data = { stable: true };
  const received = [];
  const actions = Object.fromEntries(['button', 'toggle', 'slider', 'select', 'tabs'].map((name) => [name, (payload, context) => {
    received.push({ name, payload, context });
    context.state.callbackWrites += 1;
  }]));
  const actionDescriptors = Object.fromEntries(Object.keys(actions).map((name) => [name, actionDescriptor()]));
  const renderer = createRenderer(target, { catalog: createDefaultCatalog(), state, data, actions, actionDescriptors });
  const spec = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'button', type: 'button', label: 'Run', action: 'button' },
    { id: 'toggle', type: 'toggle', label: 'Enabled', bind: 'enabled', action: 'toggle' },
    { id: 'slider', type: 'slider', label: 'Amount', bind: 'amount', min: 0, max: 10, action: 'slider' },
    { id: 'select', type: 'select', label: 'Choice', bind: 'choice', options: ['a', 'b'], action: 'select' },
    { id: 'tabs', type: 'tabs', bind: 'tab', items: [{ key: 'one', label: 'One' }, { key: 'two', label: 'Two' }], action: 'tabs' },
  ] } };

  renderer.render(spec);
  assert.equal(received.length, 0);
  target.querySelector('[data-satsuki-id="button"]').click();
  const toggle = target.querySelector('[data-satsuki-id="toggle"]');
  toggle.checked = true;
  toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const slider = target.querySelector('[data-satsuki-id="slider"]');
  slider.value = '7';
  slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const select = target.querySelector('[data-satsuki-id="select"]');
  select.value = 'b';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  target.querySelectorAll('[data-satsuki-id="tabs"] [role="tab"]')[1].click();

  assert.equal(received.length, 5);
  assert.deepEqual(received.map(({ name, payload }) => [name, payload.value]), [
    ['button', null], ['toggle', true], ['slider', 7], ['select', 'b'], ['tabs', 'two'],
  ]);
  for (const { name, payload, context } of received) {
    assert.deepEqual(Object.keys(payload), ['version', 'event', 'source', 'value']);
    assert.equal(payload.version, SATSUKI_EVENT_VERSION);
    assert.equal(payload.event, 'activate');
    assert.deepEqual(payload.source, { id: name, type: name });
    assert.equal(Object.isFrozen(payload), true);
    assert.equal(Object.isFrozen(payload.source), true);
    assert.deepEqual(JSON.parse(JSON.stringify(payload)), payload);
    assert.equal(Object.hasOwn(payload, 'state'), false);
    assert.equal(Object.hasOwn(payload, 'data'), false);
    assert.equal(Object.hasOwn(payload, 'node'), false);
    assert.equal(context.state, state);
    assert.equal(context.data, data);
    assert.throws(() => { payload.source.id = 'changed'; }, TypeError);
  }
  spec.root.children[0].id = 'mutated-after-event';
  assert.equal(received[0].payload.source.id, 'button');
  assert.equal(state.callbackWrites, 5);
  renderer.destroy();
  dom.window.close();
});

test('component and host action descriptors must agree on both event and payload schema', () => {
  const dom = new JSDOM('<main></main>');
  const scene = { version: '1', root: { id: 'button', type: 'button', label: 'Run', action: 'run' } };
  const actions = { run() { assert.fail('incompatible action ran'); } };
  for (const descriptor of [
    { event: 'change', payloadType: structuredClone(SATSUKI_EVENT_PAYLOAD_SCHEMA) },
    { event: 'activate', payloadType: { type: 'null', required: false } },
  ]) {
    const target = dom.window.document.createElement('main');
    const renderer = createRenderer(target, {
      catalog: createDefaultCatalog(), actions, actionDescriptors: { run: descriptor },
    });
    assert.throws(() => renderer.render(scene), /incompatible event payload descriptor/);
    assert.equal(target.childElementCount, 0);
  }
  dom.window.close();
});

test('renderer validates an emitted payload before invoking the callback', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const numericSchema = structuredClone(SATSUKI_EVENT_PAYLOAD_SCHEMA);
  numericSchema.properties.value.type = 'number';
  const descriptor = { event: 'activate', payloadType: numericSchema };
  let emit;
  let calls = 0;
  const catalog = new ComponentCatalog();
  catalog.register('emitter', {
    properties: ['action'],
    mount(node, context) {
      emit = () => context.dispatchAction(node, 'action', { event: 'activate', value: 'wrong' });
      const element = context.document.createElement('button');
      element.dataset.satsukiId = node.id;
      return element;
    },
  }, {
    version: 1, description: 'Test emitter', generation: false, lowering: 'identity',
    properties: {}, children: 'none', bindings: {}, events: { action: descriptor }, repeat: false,
  });
  const renderer = createRenderer(target, {
    catalog, actions: { run() { calls += 1; } }, actionDescriptors: { run: structuredClone(descriptor) },
  });
  renderer.render({ version: '1', root: { id: 'source', type: 'emitter', action: 'run' } });
  assert.throws(() => emit(), /Invalid Satsuki event payload/);
  assert.equal(calls, 0);
  renderer.destroy();
  dom.window.close();
});

test('facade publishes typed descriptors and keeps callback-only registration as the explicit legacy bridge', async () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  let typed;
  let legacy;
  const state = { count: 0 };
  const ui = createSatsukiUi({
    target,
    state,
    actions: {
      typed(payload, context) { typed = { payload, context }; },
      legacy(payload) { legacy = payload; },
    },
    actionDescriptors: { typed: actionDescriptor() },
  });
  const context = ui.getContext();
  assert.deepEqual(context.capabilities.actions.typed, actionDescriptor());
  assert.deepEqual(context.capabilities.actions.legacy, actionDescriptor());
  ui.render({ version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'typed', type: 'button', label: 'Typed', action: 'typed' },
    { id: 'legacy', type: 'button', label: 'Legacy', action: 'legacy' },
  ] } });
  target.querySelector('[data-satsuki-id="typed"]').click();
  target.querySelector('[data-satsuki-id="legacy"]').click();
  assert.equal(typed.payload.version, SATSUKI_EVENT_VERSION);
  assert.equal(typed.context.state, state);
  assert.equal(legacy.state, state);
  assert.equal(legacy.node.id, 'legacy');
  assert.equal(legacy.version, undefined);
  await ui.destroy();
  dom.window.close();
});
