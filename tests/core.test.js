import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createRenderer, validateSpec } from '../src/library/index.js';

const leaf = (overrides = {}) => ({ id: 'text', type: 'text', text: 'hello', ...overrides });
const spec = (root) => ({ version: '1', root });

test('validates strict shape, unique ids, actions and bindings', () => {
  const context = { data: { name: 'Umaru', items: [1, { ok: true }] }, state: { form: { name: '' } }, actions: { save() {} } };
  assert.equal(validateSpec(spec({ id: 'root', type: 'column', children: [
    { id: 'text', type: 'text', bind: 'name' },
    { id: 'items', type: 'list', bind: 'items' },
    { id: 'name', type: 'input', bind: 'form.name' },
    { id: 'save', type: 'button', label: 'Save', action: 'save' },
  ] }), context).valid, true);

  const invalid = validateSpec(spec({ id: 'x', type: 'button', action: 'missing', onclick: 'evil' }), context);
  assert.equal(invalid.valid, false);
  assert.match(invalid.errors.join('\n'), /unknown action/);
  assert.match(invalid.errors.join('\n'), /unknown property/);
});

test('rejects prototype paths and invalid binding value types', () => {
  const context = { data: { nested: {}, object: {} }, state: { object: {} } };
  for (const bind of ['__proto__.x', 'nested.constructor.x', 'nested.prototype']) {
    assert.equal(validateSpec(spec({ id: 'text', type: 'text', bind }), context).valid, false);
  }
  assert.equal(validateSpec(spec({ id: 'text', type: 'text', bind: 'missing' }), context).valid, false);
  assert.equal(validateSpec(spec({ id: 'list', type: 'list', bind: 'object' }), context).valid, false);
  assert.equal(validateSpec(spec({ id: 'list', type: 'list' }), context).valid, false);
  assert.equal(validateSpec(spec({ id: 'input', type: 'input', bind: 'object' }), context).valid, false);
  assert.equal(validateSpec(spec({ id: 'grid', type: 'grid', columns: 7 }), context).valid, false);
});

test('enforces node and depth limits', () => {
  const many = spec({ id: 'root', type: 'column', children: Array.from({ length: 150 }, (_, index) => leaf({ id: `n${index}` })) });
  assert.match(validateSpec(many).errors.join('\n'), /150 nodes/);
  let root = leaf({ id: 'd13' });
  for (let depth = 12; depth >= 1; depth -= 1) root = { id: `d${depth}`, type: 'column', children: [root] };
  assert.match(validateSpec(spec(root)).errors.join('\n'), /maximum depth/);
});

test('renders safely, updates inputs by stable id, and invokes actions', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const state = { form: { name: 'initial' }, clicks: 0 };
  let received;
  const renderer = createRenderer(target, { data: { title: '<img src=x onerror=1>', items: [1, { x: 2 }] }, state, actions: {
    save(payload) { received = payload; payload.state.clicks += 1; },
  } });
  const first = spec({ id: 'root', type: 'column', children: [
    { id: 'title', type: 'text', bind: 'title' },
    { id: 'free', type: 'input', value: 'free' },
    { id: 'bound', type: 'input', bind: 'form.name' },
    { id: 'items', type: 'list', bind: 'items' },
    { id: 'save', type: 'button', label: 'Save', action: 'save' },
  ] });
  renderer.render(first);
  assert.equal(target.querySelector('#app img'), null);
  assert.equal(target.querySelector('[data-satsuki-id="title"]').textContent, '<img src=x onerror=1>');
  assert.deepEqual([...target.querySelectorAll('li')].map((item) => item.textContent), ['1', '{"x":2}']);

  const free = target.querySelector('[data-satsuki-id="free"]');
  free.value = 'edited';
  free.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const bound = target.querySelector('[data-satsuki-id="bound"]');
  bound.value = 'new name';
  bound.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(state.form.name, 'new name');
  renderer.update(first);
  assert.equal(target.querySelector('[data-satsuki-id="free"]').value, 'edited');
  assert.equal(target.querySelector('[data-satsuki-id="bound"]').value, 'new name');

  target.querySelector('[data-satsuki-id="save"]').click();
  assert.equal(state.clicks, 1);
  assert.equal(received.state, state);
  assert.equal(received.node.id, 'save');
  assert.equal(renderer.getState(), state);
});

test('invalid update does not mutate existing DOM and destroy is final', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const renderer = createRenderer(target);
  renderer.render(spec(leaf()));
  const previous = target.firstElementChild;
  assert.throws(() => renderer.update(spec({ id: 'bad', type: 'script' })), /Invalid Satsuki spec/);
  assert.equal(target.firstElementChild, previous);
  renderer.destroy();
  assert.equal(target.childElementCount, 0);
  assert.throws(() => renderer.render(spec(leaf())), /destroyed/);
});

test('rejects nonserializable list items before mutating the DOM', () => {
  const circular = {};
  circular.self = circular;
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const data = { good: ['kept'], circular: [circular], bigint: [{ value: 1n }] };
  const renderer = createRenderer(target, { data });
  renderer.render(spec({ id: 'list', type: 'list', bind: 'good' }));
  const previous = target.firstElementChild;

  for (const bind of ['circular', 'bigint']) {
    assert.throws(
      () => renderer.update(spec({ id: 'list', type: 'list', bind })),
      /JSON scalar or JSON-serializable object/,
    );
    assert.equal(target.firstElementChild, previous);
    assert.equal(target.textContent, 'kept');
  }
});

test('bound inputs follow current state when a stable id changes binding', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const state = { first: 'one', second: 'two' };
  const renderer = createRenderer(target, { state });
  renderer.render(spec({ id: 'field', type: 'input', label: 'Value', bind: 'first' }));
  const first = target.querySelector('input');
  assert.equal(first.value, 'one');
  assert.equal(first.parentElement.className, 'satsuki-input-label');
  assert.equal(first.parentElement.hasAttribute('data-satsuki-id'), false);

  first.value = 'edited';
  first.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  state.second = 'current';
  renderer.update(spec({ id: 'field', type: 'input', label: 'Other', bind: 'second' }));
  assert.equal(target.querySelector('input').value, 'current');
});
