import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRenderer } from '../src/library/index.js';
import { createDefaultCatalog } from '../src/library/index.js';

function scene(children) {
  return { version: '1', root: { id: 'root', type: 'column', children } };
}

test('parent state replacement refreshes descendant controls without touching unrelated subscriptions', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const calls = { settings: 0, unrelated: 0 };
  const catalog = createDefaultCatalog();
  catalog.register('observer', {
    properties: ['bind'],
    mount(node, context) {
      const element = context.document.createElement('span');
      element.dataset.satsukiId = node.id;
      element._unsubscribe = context.subscribeKey(node.bind, () => { calls[node.id]++; });
      return element;
    },
    unmount(element) { element._unsubscribe(); },
  });
  const renderer = createRenderer(target, {
    catalog, state: { settings: { volume: 10 }, other: 'unchanged' },
  });
  renderer.render(scene([
    { id: 'volume', type: 'slider', bind: 'settings.volume', label: 'Volume' },
    { id: 'settings', type: 'observer', bind: 'settings' },
    { id: 'unrelated', type: 'observer', bind: 'other' },
  ]));
  const slider = target.querySelector('input[type="range"]');
  assert.equal(slider.value, '10');
  renderer.setState({ settings: { volume: 80 } });
  assert.equal(slider.value, '80');
  assert.equal(renderer.getState().settings.volume, 80);
  assert.deepEqual(calls, { settings: 1, unrelated: 0 });
  renderer.setState('settings.volume', 90);
  assert.equal(slider.value, '90');
  assert.deepEqual(calls, { settings: 2, unrelated: 0 });
  renderer.destroy();
  dom.window.close();
});

test('accordion updates retain the summary, content wrapper and child DOM identity', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const renderer = createRenderer(target);
  const spec = scene([{ id: 'section', type: 'accordion', title: 'Original', open: true,
    children: [{ id: 'description', type: 'text', text: 'Before' }] }]);
  renderer.render(spec);
  const details = target.querySelector('details');
  const summary = details.querySelector('summary');
  const content = details.querySelector('.satsuki-accordion-content');
  const child = content.firstElementChild;
  const next = structuredClone(spec);
  next.root.children[0].title = 'Renamed';
  next.root.children[0].children[0].text = 'After';
  renderer.update(next);
  assert.equal(target.querySelector('details'), details);
  assert.equal(details.children[0], summary);
  assert.equal(details.children[1], content);
  assert.equal(content.firstElementChild, child);
  assert.equal(summary.querySelector('.satsuki-accordion-title').textContent, 'Renamed');
  assert.equal(child.textContent, 'After');
  renderer.destroy();
  dom.window.close();
});

test('removing a container disposes descendants once and rejects state writes after destruction', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const catalog = createDefaultCatalog();
  const disposed = [];
  let updates = 0;
  catalog.register('observer', {
    properties: ['bind'],
    mount(node, context) {
      const element = context.document.createElement('span');
      element.dataset.satsukiId = node.id;
      element._unsubscribe = context.subscribeKey(node.bind, () => { updates++; });
      return element;
    },
    unmount(element) { disposed.push(element.dataset.satsukiId); element._unsubscribe(); },
  });
  const renderer = createRenderer(target, { catalog, state: { value: 'before' } });
  renderer.render(scene([{ id: 'group', type: 'card', children: [
    { id: 'nested', type: 'observer', bind: 'value' },
  ] }]));
  renderer.update(scene([]));
  assert.deepEqual(disposed, ['nested']);
  renderer.setState({ value: 'after' });
  assert.equal(updates, 0);
  renderer.destroy();
  renderer.destroy();
  assert.deepEqual(disposed, ['nested']);
  assert.throws(() => renderer.setState({ value: 'late' }), /destroyed/);
  dom.window.close();
});
