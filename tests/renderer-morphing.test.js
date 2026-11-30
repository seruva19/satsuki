import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createRenderer } from '../src/library/index.js';
import { createSatsuki } from '../src/index.js';

test('reconciler preserves DOM element identities across updates', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const renderer = createRenderer(target, {
    data: { counter: 10, title: 'Original Title' },
    state: { memo: 'draft' },
  });

  const spec1 = {
    version: '1',
    root: {
      id: 'root-card',
      type: 'card',
      children: [
        { id: 'h1', type: 'heading', bind: 'title' },
        { id: 'p1', type: 'text', text: 'Static description' },
        { id: 'm1', type: 'input', label: 'Memo', bind: 'memo' },
      ],
    },
  };

  renderer.render(spec1);

  const initialRoot = target.querySelector('[data-satsuki-id="root-card"]');
  const initialHeading = target.querySelector('[data-satsuki-id="h1"]');
  const initialText = target.querySelector('[data-satsuki-id="p1"]');
  const initialInput = target.querySelector('[data-satsuki-id="m1"]');

  assert.ok(initialRoot);
  assert.ok(initialHeading);
  assert.ok(initialText);
  assert.ok(initialInput);

  // Perform an in-place update
  const spec2 = {
    version: '1',
    root: {
      id: 'root-card',
      type: 'card',
      children: [
        { id: 'h1', type: 'heading', bind: 'title', variant: 'prominent' },
        { id: 'p1', type: 'text', text: 'Updated description' },
        { id: 'm1', type: 'input', label: 'Updated Memo Label', bind: 'memo' },
      ],
    },
  };

  renderer.update(spec2);

  const updatedRoot = target.querySelector('[data-satsuki-id="root-card"]');
  const updatedHeading = target.querySelector('[data-satsuki-id="h1"]');
  const updatedText = target.querySelector('[data-satsuki-id="p1"]');
  const updatedInput = target.querySelector('[data-satsuki-id="m1"]');

  // DOM node identity MUST be strictly preserved (no element recreation!)
  assert.equal(updatedRoot, initialRoot, 'Root element reference must be identical');
  assert.equal(updatedHeading, initialHeading, 'Heading element reference must be identical');
  assert.equal(updatedText, initialText, 'Text element reference must be identical');
  assert.equal(updatedInput, initialInput, 'Input element reference must be identical');

  // Content must be properly updated
  assert.equal(updatedHeading.classList.contains('satsuki-variant-prominent'), true);
  assert.equal(updatedText.textContent, 'Updated description');
  assert.equal(updatedInput.closest('.satsuki-input-label').querySelector('.satsuki-input-label-text').textContent, 'Updated Memo Label');
});

test('reconciler reorders children without destroying existing DOM nodes and fires unmount', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  let unmountedId = null;

  const catalog = createRenderer(target).catalog.clone();
  catalog.register('custom-item', {
    properties: ['label'],
    mount(node, context) {
      const el = context.document.createElement('div');
      el.className = 'custom-item';
      el.dataset.satsukiId = node.id;
      el.textContent = node.label;
      return el;
    },
    update(element, node) {
      element.textContent = node.label;
    },
    unmount(element) {
      unmountedId = element.dataset.satsukiId;
    },
  });

  const renderer = createRenderer(target, { catalog });

  const spec1 = {
    version: '1',
    root: {
      id: 'list-box',
      type: 'column',
      children: [
        { id: 'a', type: 'custom-item', label: 'Item A' },
        { id: 'b', type: 'custom-item', label: 'Item B' },
        { id: 'c', type: 'custom-item', label: 'Item C' },
      ],
    },
  };

  renderer.render(spec1);

  const elA = target.querySelector('[data-satsuki-id="a"]');
  const elB = target.querySelector('[data-satsuki-id="b"]');
  const elC = target.querySelector('[data-satsuki-id="c"]');

  // Reorder and remove B, add D: [C, A, D]
  const spec2 = {
    version: '1',
    root: {
      id: 'list-box',
      type: 'column',
      children: [
        { id: 'c', type: 'custom-item', label: 'Item C (moved)' },
        { id: 'a', type: 'custom-item', label: 'Item A (moved)' },
        { id: 'd', type: 'custom-item', label: 'Item D (new)' },
      ],
    },
  };

  renderer.update(spec2);

  const children = Array.from(target.querySelector('[data-satsuki-id="list-box"]').children);
  assert.equal(children.length, 3);
  assert.equal(children[0], elC, 'C should be first child and same DOM node');
  assert.equal(children[1], elA, 'A should be second child and same DOM node');
  assert.equal(children[0].textContent, 'Item C (moved)');
  assert.equal(children[1].textContent, 'Item A (moved)');
  assert.equal(children[2].dataset.satsukiId, 'd');
  assert.equal(unmountedId, 'b', 'Removed item B must trigger unmount hook');
});

test('reconciler preserves active element focus and selection across updates', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const state = { query: 'search keywords' };

  const renderer = createRenderer(target, { state });

  const spec1 = {
    version: '1',
    root: {
      id: 'search-card',
      type: 'card',
      children: [
        { id: 'search-input', type: 'input', label: 'Search', bind: 'query' },
        { id: 'status', type: 'text', text: 'Ready' },
      ],
    },
  };

  renderer.render(spec1);

  const input = target.querySelector('[data-satsuki-id="search-input"]');
  input.focus();
  input.setSelectionRange(2, 6);

  assert.equal(dom.window.document.activeElement, input);
  assert.equal(input.selectionStart, 2);
  assert.equal(input.selectionEnd, 6);

  // Update spec while typing
  const spec2 = {
    version: '1',
    root: {
      id: 'search-card',
      type: 'card',
      children: [
        { id: 'search-input', type: 'input', label: 'Search', bind: 'query' },
        { id: 'status', type: 'text', text: 'Typing...' },
      ],
    },
  };

  renderer.update(spec2);

  const currentActive = dom.window.document.activeElement;
  assert.equal(currentActive, input, 'Input must retain active focus after update');
  assert.equal(currentActive.selectionStart, 2, 'Selection start must be preserved');
  assert.equal(currentActive.selectionEnd, 6, 'Selection end must be preserved');
  assert.equal(target.querySelector('[data-satsuki-id="status"]').textContent, 'Typing...');
});

test('satsuki setState and subscribe provide smooth reactive updates', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const state = { count: 1 };
  const satsuki = createSatsuki({ target, state, data: {} });

  const events = [];
  const unsubscribe = satsuki.subscribe((payload) => {
    events.push(payload);
  });

  const spec = {
    version: '1',
    root: {
      id: 'card',
      type: 'card',
      children: [
        { id: 'val', type: 'input', label: 'Count', bind: 'count' },
      ],
    },
  };

  satsuki.render(spec);
  assert.equal(events.length, 1);
  assert.equal(target.querySelector('input').value, '1');

  // Trigger reactive setState
  satsuki.setState({ count: 42 });
  assert.equal(events.length, 2);
  assert.equal(satsuki.getState().count, 42);
  assert.equal(target.querySelector('input').value, '42');

  // Test functional updater
  satsuki.setState((prev) => ({ count: prev.count + 8 }));
  assert.equal(events.length, 3);
  assert.equal(satsuki.getState().count, 50);
  assert.equal(target.querySelector('input').value, '50');

  // Test unsubscribe
  unsubscribe();
  satsuki.setState({ count: 100 });
  assert.equal(events.length, 3, 'Unsubscribed listener should not receive updates');
});
