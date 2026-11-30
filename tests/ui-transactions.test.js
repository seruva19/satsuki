import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createSatsuki } from '../src/index.js';

function app(inference, options = {}) {
  const dom = new JSDOM('<main></main>');
  const instance = createSatsuki({ target: dom.window.document.querySelector('main'), inference, ...options });
  return { dom, instance, target: dom.window.document.querySelector('main') };
}
const scene = { version: '1', root: { id: 'root', type: 'card', children: [
  { id: 'memo', type: 'input', label: 'Memo', bind: 'memo' },
] } };

test('facade commits local defaults once and invokes the actual registered host action', async () => {
  let saved = null;
  const inference = { async generate() { return { text: JSON.stringify({ op: 'create', layout: 'column', items: [
    { type: 'input', label: 'Draft' }, { type: 'button', label: 'Save', action: 'save' },
  ] }), metrics: {} }; }, cancel() {}, async dispose() {} };
  const { dom, instance, target } = app(inference, { state: { hostValue: 'keep' }, actions: { save({ state }) { saved = structuredClone(state); } } });
  let notifications = 0;
  instance.subscribe(() => { notifications++; });
  const result = await instance.generate('Create draft editor', { maxRetries: 0 });
  const field = result.spec.root.children[0];
  assert.match(field.bind, /^uiLocal\./);
  assert.equal(instance.getState().hostValue, 'keep');
  assert.equal(notifications, 1);
  const input = target.querySelector('input');
  input.value = 'typed'; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  target.querySelector('button').click();
  assert.equal(saved.uiLocal[field.bind.slice('uiLocal.'.length)], 'typed');
  await instance.destroy(); dom.window.close();
});

test('failed plan does not leak local defaults, callbacks, data or success notifications', async () => {
  const hostState = { memo: 'entered' }; const data = { records: ['original'] }; const actions = {};
  const inference = { async generate() { return { text: JSON.stringify({ op: 'create', layout: 'column', items: [
    { type: 'input', label: 'New' }, { type: 'button', label: 'Unknown', action: 'invented' },
  ] }), metrics: {} }; }, cancel() {}, async dispose() {} };
  const { dom, instance, target } = app(inference, { state: hostState, data, actions });
  instance.render(scene);
  const before = target.innerHTML; const input = target.querySelector('input');
  let notifications = 0; instance.subscribe(() => { notifications++; });
  await assert.rejects(instance.generate('Create new editor', { maxRetries: 0 }), /Generated output failed validation/);
  assert.equal(target.innerHTML, before); assert.equal(target.querySelector('input'), input);
  assert.deepEqual(instance.getState(), { memo: 'entered' });
  assert.deepEqual(hostState, { memo: 'entered' }); assert.deepEqual(actions, {}); assert.deepEqual(data, { records: ['original'] });
  assert.equal(notifications, 0);
  await instance.destroy(); dom.window.close();
});

test('user input during inference invalidates the candidate without overwriting work', async () => {
  let resolveOutput;
  const inference = { generate() { return new Promise((resolve) => { resolveOutput = resolve; }); }, cancel() {}, async dispose() {} };
  const { dom, instance, target } = app(inference, { state: { memo: 'before' } });
  instance.render(scene);
  const request = instance.generate('Rename editor', { maxRetries: 0 });
  const input = target.querySelector('input');
  input.value = 'new work'; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  resolveOutput({ text: JSON.stringify({ version: '1', root: { id: 'other', type: 'text', text: 'stale' } }), metrics: {} });
  await assert.rejects(request, { name: 'StaleGenerationError' });
  assert.equal(target.querySelector('input'), input); assert.equal(input.value, 'new work');
  assert.equal(instance.getState().memo, 'new work'); assert.deepEqual(instance.getSpec(), scene);
  await instance.destroy(); dom.window.close();
});

test('catalog revision changes invalidate in-flight generation', async () => {
  let resolveOutput;
  const inference = { generate() { return new Promise((resolve) => { resolveOutput = resolve; }); }, cancel() {}, async dispose() {} };
  const { dom, instance } = app(inference);
  const request = instance.generate('Create a caption', { maxRetries: 0 });
  instance.registerComponent('custom', { properties: [], mount(node, context) { return context.document.createElement('span'); } });
  resolveOutput({ text: JSON.stringify({ version: '1', root: { id: 'text', type: 'text', text: 'caption' } }), metrics: {} });
  await assert.rejects(request, { name: 'StaleGenerationError' });
  assert.equal(instance.getSpec(), null);
  await instance.destroy(); dom.window.close();
});

test('failed adapter commit restores the previous scene and local state without success notification', async () => {
  const inference = { cancel() {}, async dispose() {} };
  const { dom, instance, target } = app(inference, { state: { uiLocal: { draft: 'entered' } } });
  instance.registerComponent('fragile', {
    properties: ['text'],
    mount(node, context) {
      const element = context.document.createElement('span'); element.dataset.satsukiId = node.id; element.textContent = node.text; return element;
    },
    update(element, node) { if (node.text === 'throw') throw new Error('adapter failed'); element.textContent = node.text; },
  });
  const previous = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'caption', type: 'text', text: 'Original' },
    { id: 'fragile', type: 'fragile', text: 'Fine' },
    { id: 'memo', type: 'input', label: 'Memo', bind: 'uiLocal.draft' },
  ] } };
  instance.render(previous);
  const before = target.innerHTML; const input = target.querySelector('input');
  const revisions = instance.ui.getRevisions(); let notifications = 0;
  instance.subscribe(() => { notifications++; });
  const candidate = structuredClone(previous); candidate.root.children[0].text = 'Partial'; candidate.root.children[1].text = 'throw';
  assert.throws(() => instance.ui.commitPrepared({ spec: candidate, localDefaults: { 'uiLocal.temporary': 'new' } }, revisions), /adapter failed/);
  assert.equal(target.innerHTML, before); assert.equal(target.querySelector('input'), input);
  assert.deepEqual(instance.getState(), { uiLocal: { draft: 'entered' } });
  assert.deepEqual(instance.getSpec(), previous); assert.deepEqual(instance.ui.getRevisions(), revisions); assert.equal(notifications, 0);
  await instance.destroy(); dom.window.close();
});

test('replacement generation interrupts the previous request and only commits the new candidate', async () => {
  let pending; let interrupts = 0;
  const inference = {
    generate() { return new Promise((resolve, reject) => { pending = { resolve, reject }; }); },
    interruptGeneration() { if (!pending) return false; interrupts++; pending.reject(new DOMException('Interrupted', 'AbortError')); pending = null; return true; },
    cancel() {}, async dispose() {},
  };
  const { dom, instance, target } = app(inference);
  const first = instance.generate('First scene', { maxRetries: 0 });
  const firstRejected = assert.rejects(first, { name: 'AbortError' });
  const second = instance.generate('Second scene', { maxRetries: 0 });
  pending.resolve({ text: JSON.stringify({ version: '1', root: { id: 'new', type: 'text', text: 'Second' } }), metrics: {} });
  await second; await firstRejected;
  assert.equal(interrupts, 1); assert.equal(target.textContent, 'Second');
  assert.equal(instance.ui.getRevisions().uiRevision, 1);
  await instance.destroy(); dom.window.close();
});
