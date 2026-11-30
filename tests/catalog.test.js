import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { ComponentCatalog, createDefaultCatalog, defaultCatalog, createRenderer, validateSpec } from '../src/library/index.js';
import { createSatsuki } from '../src/index.js';

test('ComponentCatalog validates registration arguments and manages adapters', () => {
  const catalog = new ComponentCatalog();
  assert.throws(() => catalog.register('', {}), /non-empty string/);
  assert.throws(() => catalog.register('test', null), /Adapter must be an object/);
  assert.throws(() => catalog.register('test', {}), /must provide a mount function/);

  catalog.register('stat', {
    properties: ['value', 'label'],
    isContainer: false,
    mount(node, context) {
      const el = context.document.createElement('div');
      el.className = 'custom-stat';
      return el;
    },
  });

  assert.equal(catalog.has('stat'), true);
  assert.equal(catalog.has('unknown'), false);
  assert.equal(catalog.isContainer('stat'), false);
  assert.deepEqual(Array.from(catalog.getAllowedProperties('stat')), ['value', 'label']);
  assert.deepEqual(catalog.getTypes(), ['stat']);

  const cloned = catalog.clone();
  assert.equal(cloned.has('stat'), true);
  cloned.register('pill', { mount: () => {} });
  assert.equal(cloned.has('pill'), true);
  assert.equal(catalog.has('pill'), false);
});

test('defaultCatalog contains all 9 core types plus metric, badge, table, and toggle', () => {
  const expected = [
    'column', 'row', 'grid', 'card', 'heading', 'text', 'button', 'input', 'list',
    'metric', 'badge', 'table', 'toggle',
  ];
  for (const type of expected) {
    assert.equal(defaultCatalog.has(type), true, `defaultCatalog should contain ${type}`);
  }
  assert.equal(defaultCatalog.isContainer('column'), true);
  assert.equal(defaultCatalog.isContainer('card'), true);
  assert.equal(defaultCatalog.isContainer('metric'), false);
  assert.equal(defaultCatalog.isContainer('toggle'), false);
});

test('validateSpec supports custom components with allowed properties and custom validator', () => {
  const catalog = createDefaultCatalog();
  catalog.register('chart', {
    properties: ['bind', 'chartType'],
    validate(node) {
      if (node.chartType && !['bar', 'line', 'pie'].includes(node.chartType)) {
        return ['chartType must be "bar", "line", or "pie"'];
      }
      return [];
    },
    mount() {},
  });

  const validSpec = {
    version: '1',
    root: { id: 'c1', type: 'chart', bind: 'series', chartType: 'bar' },
  };
  const context = { data: { series: [10, 20, 30] }, catalog };
  assert.equal(validateSpec(validSpec, context).valid, true);

  const invalidSpec = {
    version: '1',
    root: { id: 'c1', type: 'chart', bind: 'series', chartType: 'scatter' },
  };
  const result = validateSpec(invalidSpec, context);
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /chartType must be "bar", "line", or "pie"/);
});

test('renderer renders and updates new built-in primitives: metric, badge, table, toggle', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const data = {
    kpi: 1420,
    statusText: 'Active',
    records: [
      { name: 'Alpha', score: 98 },
      { name: 'Beta', score: 85 },
    ],
  };
  const state = { enabled: false };
  let toggleActionChecked;
  const actions = {
    onToggle(payload) {
      toggleActionChecked = payload.checked;
    },
  };

  const renderer = createRenderer(target, { data, state, actions });

  const spec = {
    version: '1',
    root: {
      id: 'dash',
      type: 'column',
      children: [
        { id: 'm1', type: 'metric', label: 'Revenue', bind: 'kpi', unit: 'USD', trend: '+14%' },
        { id: 'b1', type: 'badge', bind: 'statusText', variant: 'success' },
        { id: 't1', type: 'table', bind: 'records' },
        { id: 's1', type: 'toggle', label: 'Dark Mode', bind: 'enabled', action: 'onToggle' },
      ],
    },
  };

  renderer.render(spec);

  // Check Metric
  const metric = target.querySelector('[data-satsuki-id="m1"]');
  assert.ok(metric);
  assert.equal(metric.querySelector('.satsuki-metric-label').textContent, 'Revenue');
  assert.equal(metric.querySelector('.satsuki-metric-value').textContent, '1420');
  assert.equal(metric.querySelector('.satsuki-metric-unit').textContent, 'USD');
  assert.equal(metric.querySelector('.satsuki-metric-trend').textContent, '↑ +14%');
  assert.equal(metric.querySelector('.satsuki-metric-trend').classList.contains('satsuki-trend-up'), true);

  // Check Badge
  const badge = target.querySelector('[data-satsuki-id="b1"]');
  assert.ok(badge);
  assert.equal(badge.textContent, 'Active');
  assert.equal(badge.classList.contains('satsuki-variant-success'), true);

  // Check Table
  const table = target.querySelector('[data-satsuki-id="t1"]');
  assert.ok(table);
  const headers = [...table.querySelectorAll('th')].map((th) => th.textContent);
  assert.deepEqual(headers, ['name', 'score']);
  const rows = [...table.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.querySelectorAll('td')].map((td) => td.textContent),
  );
  assert.deepEqual(rows, [
    ['Alpha', '98'],
    ['Beta', '85'],
  ]);

  // Check Toggle
  const toggle = target.querySelector('[data-satsuki-id="s1"]');
  assert.ok(toggle);
  assert.equal(toggle.checked, false);
  const toggleWrapper = toggle.closest('.satsuki-toggle-label');
  assert.ok(toggleWrapper);
  assert.equal(toggleWrapper.querySelector('.satsuki-toggle-text').textContent, 'Dark Mode');

  // Toggle interaction
  toggle.checked = true;
  toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(state.enabled, true);
  assert.equal(toggleActionChecked, true);

  // Update in place
  data.kpi = 1890;
  data.statusText = 'Archived';
  spec.root.children[0].trend = '-2.5%';
  spec.root.children[1].variant = 'warning';

  renderer.update(spec);
  assert.equal(metric.querySelector('.satsuki-metric-value').textContent, '1890');
  assert.equal(metric.querySelector('.satsuki-metric-trend').textContent, '↓ -2.5%');
  assert.equal(metric.querySelector('.satsuki-metric-trend').classList.contains('satsuki-trend-down'), true);
  assert.equal(badge.textContent, 'Archived');
  assert.equal(badge.classList.contains('satsuki-variant-warning'), true);
  assert.equal(badge.classList.contains('satsuki-variant-success'), false);
});

test('satsuki instance supports custom component registration via registerComponent', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const satsuki = createSatsuki({ target });

  satsuki.registerComponent('avatar', {
    properties: ['src', 'alt'],
    mount(node, context) {
      const img = context.document.createElement('img');
      img.className = 'satsuki-avatar';
      img.dataset.satsukiId = node.id;
      img.src = node.src ?? '';
      img.alt = node.alt ?? '';
      return img;
    },
    update(element, node) {
      element.src = node.src ?? '';
      element.alt = node.alt ?? '';
    },
  });

  const spec = {
    version: '1',
    root: { id: 'u1', type: 'avatar', src: '/avatar.png', alt: 'User' },
  };

  satsuki.render(spec);
  const img = target.querySelector('[data-satsuki-id="u1"]');
  assert.ok(img);
  assert.equal(img.src, '/avatar.png');
  assert.equal(img.alt, 'User');

  satsuki.render({
    version: '1',
    root: { id: 'u1', type: 'avatar', src: '/avatar-updated.png', alt: 'Updated' },
  });
  assert.equal(img.src, '/avatar-updated.png');
  assert.equal(img.alt, 'Updated');
});
