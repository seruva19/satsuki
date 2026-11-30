import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createDefaultCatalog, createRenderer } from '../src/library/index.js';

function scene(children) {
  return { version: '1', root: { id: 'root', type: 'column', children } };
}

function setup(options = {}) {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const catalog = options.catalog ?? createDefaultCatalog();
  const renderer = createRenderer(target, { ...options, catalog });
  return { dom, target, catalog, renderer };
}

test('nested adapter wrappers survive reorder while removal and type replacement dispose once', () => {
  const catalog = createDefaultCatalog();
  const unmounted = [];
  const adapter = (type) => ({
    properties: ['text'],
    mount(node, context) {
      const element = context.document.createElement('span');
      element.dataset.satsukiId = node.id;
      element.textContent = node.text;
      return element;
    },
    update(element, node) { element.textContent = node.text; },
    unmount(element) { unmounted.push(`${type}:${element.dataset.satsukiId}`); },
  });
  catalog.register('life-a', adapter('a'));
  catalog.register('life-b', adapter('b'));
  const { dom, target, renderer } = setup({ catalog });

  renderer.render(scene([
    { id: 'section', type: 'accordion', title: 'Before', open: true, children: [
      { id: 'a', type: 'life-a', text: 'A' },
      { id: 'card', type: 'card', children: [{ id: 'replace-me', type: 'life-a', text: 'old' }] },
    ] },
  ]));
  const details = target.querySelector('details');
  const summary = details.querySelector('summary');
  const content = details.querySelector('.satsuki-accordion-content');
  const a = target.querySelector('[data-satsuki-id="a"]');
  const card = target.querySelector('[data-satsuki-id="card"]');
  const oldReplacement = target.querySelector('[data-satsuki-id="replace-me"]');

  renderer.update(scene([
    { id: 'section', type: 'accordion', title: 'After', open: true, children: [
      { id: 'card', type: 'card', children: [{ id: 'replace-me', type: 'life-b', text: 'new' }] },
      { id: 'a', type: 'life-a', text: 'A moved' },
    ] },
  ]));

  assert.equal(target.querySelector('details'), details);
  assert.equal(details.querySelector('summary'), summary);
  assert.equal(details.querySelector('.satsuki-accordion-content'), content);
  assert.equal(content.children[0], card);
  assert.equal(content.children[1], a);
  assert.equal(card.firstElementChild.dataset.satsukiId, 'replace-me');
  assert.notEqual(card.firstElementChild, oldReplacement);
  assert.deepEqual(unmounted, ['a:replace-me']);

  renderer.update(scene([]));
  assert.deepEqual(unmounted, ['a:replace-me', 'b:replace-me', 'a:a']);
  renderer.destroy();
  renderer.destroy();
  assert.deepEqual(unmounted, ['a:replace-me', 'b:replace-me', 'a:a']);
  dom.window.close();
});

test('repeated render and update own listeners and subscriptions until removal or destroy', () => {
  let actions = 0;
  let probeEvents = 0;
  let probeSubscriptions = 0;
  const catalog = createDefaultCatalog();
  catalog.register('probe', {
    properties: [],
    mount(node, context) {
      const element = context.document.createElement('span');
      element.dataset.satsukiId = node.id;
      context.listen(element, 'probe', () => { probeEvents++; });
      context.subscribeKey('signal', () => { probeSubscriptions++; });
      return element;
    },
  });
  const { dom, target, renderer } = setup({
    catalog,
    state: { signal: 0 },
    actions: { save() { actions++; } },
  });
  const spec = scene([
    { id: 'save', type: 'button', text: 'Save', action: 'save' },
    { id: 'probe', type: 'probe' },
  ]);

  renderer.render(spec);
  const firstButton = target.querySelector('button');
  const firstProbe = target.querySelector('[data-satsuki-id="probe"]');
  for (let index = 0; index < 3; index++) renderer.update(structuredClone(spec));
  firstButton.dispatchEvent(new dom.window.Event('click'));
  assert.equal(actions, 1, 'updates must not duplicate the mounted click listener');

  renderer.render(structuredClone(spec));
  const secondButton = target.querySelector('button');
  const secondProbe = target.querySelector('[data-satsuki-id="probe"]');
  firstButton.dispatchEvent(new dom.window.Event('click'));
  firstProbe.dispatchEvent(new dom.window.Event('probe'));
  renderer.setState('signal', 1);
  assert.equal(actions, 1);
  assert.equal(probeEvents, 0);
  assert.equal(probeSubscriptions, 1, 'only the current mount remains subscribed');

  secondButton.dispatchEvent(new dom.window.Event('click'));
  secondProbe.dispatchEvent(new dom.window.Event('probe'));
  assert.equal(actions, 2);
  assert.equal(probeEvents, 1);
  renderer.destroy();
  secondButton.dispatchEvent(new dom.window.Event('click'));
  secondProbe.dispatchEvent(new dom.window.Event('probe'));
  assert.equal(actions, 2);
  assert.equal(probeEvents, 1);
  renderer.destroy();
  dom.window.close();
});

test('jsdom preserves unchanged focus, selection and scroll and leaves removed focus unfocused', () => {
  const { dom, target, renderer } = setup({ state: { query: 'abcdef' } });
  renderer.render(scene([
    { id: 'section', type: 'accordion', title: 'Search', open: true, children: [
      { id: 'query', type: 'input', label: 'Query', bind: 'query' },
    ] },
    { id: 'status', type: 'text', text: 'Ready' },
  ]));
  const details = target.querySelector('details');
  const content = details.querySelector('.satsuki-accordion-content');
  const input = target.querySelector('input');
  details.scrollTop = 17;
  details.scrollLeft = 3;
  content.scrollTop = 29;
  input.focus();
  input.setSelectionRange(1, 4);

  renderer.update(scene([
    { id: 'status', type: 'text', text: 'Moved' },
    { id: 'section', type: 'accordion', title: 'Renamed', open: true, children: [
      { id: 'query', type: 'input', label: 'Query', bind: 'query' },
    ] },
  ]));
  assert.equal(target.querySelector('details'), details);
  assert.equal(details.querySelector('.satsuki-accordion-content'), content);
  assert.equal(target.querySelector('input'), input);
  assert.equal(dom.window.document.activeElement, input);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [1, 4]);
  assert.deepEqual([details.scrollTop, details.scrollLeft, content.scrollTop], [17, 3, 29]);

  renderer.update(scene([{ id: 'status', type: 'text', text: 'Input removed' }]));
  assert.equal(target.contains(input), false);
  assert.notEqual(dom.window.document.activeElement, input);
  assert.equal(target.contains(dom.window.document.activeElement), false);
  renderer.destroy();
  dom.window.close();
});

test('renderer restores focus when a native-style DOM move blurs the same preserved node', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const renderer = createRenderer(target, {
    catalog: createDefaultCatalog(),
    state: { memo: 'work' },
  });
  const spec = (children) => ({ version: '1', root: { id: 'root', type: 'column', children } });
  renderer.render(spec([
    { id: 'first', type: 'text', text: 'First' },
    { id: 'field"[]🙂', type: 'input', label: 'Memo', bind: 'memo' },
    { id: 'second', type: 'text', text: 'Second' },
  ]));
  const input = target.querySelector('input');
  input.focus();
  input.setSelectionRange(1, 3);
  target.scrollTop = 11;
  const originalFocus = input.focus.bind(input);
  input.focus = () => { originalFocus(); target.scrollTop = 99; };
  const originalInsertBefore = target.firstElementChild.insertBefore;
  target.firstElementChild.insertBefore = function nativeStyleInsertBefore(node, reference) {
    if (node === dom.window.document.activeElement) node.blur();
    return originalInsertBefore.call(this, node, reference);
  };
  renderer.update(spec([
    { id: 'second', type: 'text', text: 'Second' },
    { id: 'field"[]🙂', type: 'input', label: 'Memo', bind: 'memo' },
    { id: 'first', type: 'text', text: 'First' },
  ]));
  assert.equal(target.querySelector('input'), input);
  assert.equal(dom.window.document.activeElement, input);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [1, 3]);
  assert.equal(target.scrollTop, 11);
  renderer.destroy();
});

test('throwing mount and update restore the prior scene without leaking owned resources', () => {
  const catalog = createDefaultCatalog();
  let leakedElement;
  let leakedEvents = 0;
  let leakedSubscriptions = 0;
  catalog.register('mount-fail', {
    properties: [],
    mount(node, context) {
      leakedElement = context.document.createElement('span');
      context.listen(leakedElement, 'leak', () => { leakedEvents++; });
      context.subscribeKey('signal', () => { leakedSubscriptions++; });
      throw new Error('mount failed');
    },
  });
  catalog.register('update-fail', {
    properties: ['text'],
    mount(node, context) {
      const element = context.document.createElement('span');
      element.dataset.satsukiId = node.id;
      element.textContent = node.text;
      return element;
    },
    update(element, node, context) {
      if (node.text === 'crash') {
        element.textContent = 'partial';
        context.listen(element, 'leak', () => { leakedEvents++; });
        context.subscribeKey('signal', () => { leakedSubscriptions++; });
        throw new Error('update failed');
      }
      element.textContent = node.text;
    },
  });
  const { dom, target, renderer } = setup({ catalog, state: { signal: 0 } });
  const previous = scene([
    { id: 'stable', type: 'text', text: 'Stable' },
    { id: 'fragile', type: 'update-fail', text: 'Fine' },
  ]);
  renderer.render(previous);
  const stable = target.querySelector('[data-satsuki-id="stable"]');
  const fragile = target.querySelector('[data-satsuki-id="fragile"]');

  assert.throws(() => renderer.update(scene([
    ...previous.root.children,
    { id: 'bad-mount', type: 'mount-fail' },
  ])), /mount failed/);
  assert.equal(target.querySelector('[data-satsuki-id="stable"]'), stable);
  leakedElement.dispatchEvent(new dom.window.Event('leak'));
  renderer.setState('signal', 1);
  assert.deepEqual([leakedEvents, leakedSubscriptions], [0, 0]);

  const failedUpdate = structuredClone(previous);
  failedUpdate.root.children[1].text = 'crash';
  assert.throws(() => renderer.update(failedUpdate), /update failed/);
  assert.equal(target.querySelector('[data-satsuki-id="fragile"]'), fragile);
  assert.equal(fragile.textContent, 'Fine');
  fragile.dispatchEvent(new dom.window.Event('leak'));
  renderer.setState('signal', 2);
  assert.deepEqual([leakedEvents, leakedSubscriptions], [0, 0]);
  renderer.destroy();
  dom.window.close();
});

test('throwing unmount still disposes resources, restores on update, and finishes destroy', () => {
  let events = 0;
  let subscriptions = 0;
  const catalog = createDefaultCatalog();
  catalog.register('unmount-fail', {
    properties: [],
    mount(node, context) {
      const element = context.document.createElement('span');
      element.dataset.satsukiId = node.id;
      context.listen(element, 'probe', () => { events++; });
      context.subscribeKey('signal', () => { subscriptions++; });
      return element;
    },
    unmount() { throw new Error('unmount failed'); },
  });
  const { dom, target, renderer } = setup({ catalog, state: { signal: 0 } });
  renderer.render(scene([{ id: 'fragile', type: 'unmount-fail' }]));
  const first = target.querySelector('[data-satsuki-id="fragile"]');

  assert.throws(() => renderer.update(scene([])), /unmount failed/);
  const restored = target.querySelector('[data-satsuki-id="fragile"]');
  assert.ok(restored);
  assert.notEqual(restored, first);
  first.dispatchEvent(new dom.window.Event('probe'));
  renderer.setState('signal', 1);
  assert.deepEqual([events, subscriptions], [0, 1]);
  restored.dispatchEvent(new dom.window.Event('probe'));
  assert.equal(events, 1);

  assert.throws(() => renderer.destroy(), /unmount failed/);
  assert.equal(target.childElementCount, 0);
  restored.dispatchEvent(new dom.window.Event('probe'));
  assert.equal(events, 1);
  assert.throws(() => renderer.setState('signal', 2), /destroyed/);
  assert.doesNotThrow(() => renderer.destroy());
  dom.window.close();
});

test('scoped container context remains complete for reconciled additions and replacements', () => {
  const catalog = createDefaultCatalog();
  let actions = 0;
  const reader = (type) => ({
    properties: [],
    mount(node, context) {
      const element = context.document.createElement('button');
      element.type = 'button';
      element.dataset.satsukiId = node.id;
      element.dataset.readerType = type;
      element.textContent = `${context.data.scope}:${context.state.status}`;
      context.listen(element, 'click', () => context.actions.run());
      return element;
    },
    update(element, node, context) {
      element.textContent = `${context.data.scope}:${context.state.status}`;
    },
  });
  catalog.register('scope-reader-a', reader('a'));
  catalog.register('scope-reader-b', reader('b'));
  catalog.register('scoped-container', {
    properties: ['children'],
    isContainer: true,
    mount(node, context, visitChild) {
      const element = context.document.createElement('section');
      element.dataset.satsukiId = node.id;
      const childContext = { ...context, data: { ...context.data, scope: 'item-scope' } };
      for (const child of node.children ?? []) element.append(visitChild(child, childContext));
      return element;
    },
    update() {},
  });
  const { dom, target, renderer } = setup({
    catalog,
    data: { scope: 'root-scope' },
    state: { status: 'ready' },
    actions: { run() { actions++; } },
  });
  renderer.render({ version: '1', root: { id: 'scope', type: 'scoped-container', children: [
    { id: 'first', type: 'scope-reader-a' },
  ] } });

  renderer.update({ version: '1', root: { id: 'scope', type: 'scoped-container', children: [
    { id: 'first', type: 'scope-reader-a' },
    { id: 'added', type: 'scope-reader-a' },
  ] } });
  assert.equal(target.querySelector('[data-satsuki-id="added"]').textContent, 'item-scope:ready');

  renderer.update({ version: '1', root: { id: 'scope', type: 'scoped-container', children: [
    { id: 'first', type: 'scope-reader-b' },
    { id: 'added', type: 'scope-reader-a' },
  ] } });
  const replacement = target.querySelector('[data-satsuki-id="first"]');
  assert.equal(replacement.dataset.readerType, 'b');
  assert.equal(replacement.textContent, 'item-scope:ready');
  replacement.dispatchEvent(new dom.window.Event('click'));
  assert.equal(actions, 1);
  renderer.destroy();
  dom.window.close();
});

test('list and table template refreshes dispose every renderer-owned child exactly once', () => {
  for (const collectionType of ['list', 'table']) {
    const catalog = createDefaultCatalog();
    let instance = 0;
    let events = 0;
    let subscriptions = 0;
    const unmounts = new Map();
    catalog.register('template-probe', {
      properties: [],
      mount(node, context) {
        const element = context.document.createElement('button');
        element.type = 'button';
        element.className = 'template-probe';
        element.dataset.satsukiId = node.id;
        element.dataset.instance = String(++instance);
        context.listen(element, 'probe', () => { events++; });
        context.subscribeKey('signal', () => { subscriptions++; });
        return element;
      },
      unmount(element) {
        const token = element.dataset.instance;
        unmounts.set(token, (unmounts.get(token) ?? 0) + 1);
      },
    });
    const { dom, target, renderer } = setup({
      catalog,
      state: { items: [{ value: 'a' }, { value: 'b' }], signal: 0 },
    });
    const collection = {
      id: 'collection',
      type: collectionType,
      bind: 'items',
      itemTemplate: { id: 'probe', type: 'template-probe' },
    };
    if (collectionType === 'table') collection.columns = ['value'];
    const spec = { version: '1', root: collection };

    renderer.render(spec);
    const firstGeneration = Array.from(target.querySelectorAll('.template-probe'));
    assert.equal(firstGeneration.length, 2, collectionType);
    renderer.setState('items', [{ value: 'c' }]);
    const secondGeneration = Array.from(target.querySelectorAll('.template-probe'));
    assert.equal(secondGeneration.length, 1, collectionType);
    for (const element of firstGeneration) element.dispatchEvent(new dom.window.Event('probe'));
    assert.equal(events, 0, `${collectionType} refresh must detach old listeners`);
    renderer.setState('signal', 1);
    assert.equal(subscriptions, 1, `${collectionType} refresh must retain only the live subscription`);

    renderer.update(structuredClone(spec));
    const thirdGeneration = Array.from(target.querySelectorAll('.template-probe'));
    assert.equal(thirdGeneration.length, 1, collectionType);
    secondGeneration[0].dispatchEvent(new dom.window.Event('probe'));
    assert.equal(events, 0, `${collectionType} update must detach replaced listeners`);

    renderer.render(scene([]));
    thirdGeneration[0].dispatchEvent(new dom.window.Event('probe'));
    assert.equal(events, 0, `${collectionType} removal must detach current listeners`);
    assert.equal(unmounts.size, instance, `${collectionType} must unmount every template instance`);
    assert.ok(Array.from(unmounts.values()).every((count) => count === 1), `${collectionType} must unmount exactly once`);
    renderer.destroy();
    dom.window.close();
  }
});
