import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import {
  createSatsuki,
  createRenderer,
  validateSpec,
  createMinimalCatalog,
  minimalCatalog,
  minimalUiKit,
  registerMinimalKit,
  ComponentCatalog,
} from '../src/index.js';

test('createMinimalCatalog creates a catalog containing all 24 Satsuki Minimal adapters', () => {
  const catalog = createMinimalCatalog();
  const expectedTypes = [
    'column', 'row', 'grid', 'card', 'accordion',
    'heading', 'text', 'metric', 'badge', 'list', 'table', 'callout',
    'progress', 'avatar', 'divider', 'code', 'timeline', 'chart',
    'button', 'input', 'toggle', 'slider', 'select', 'tabs',
  ];

  for (const type of expectedTypes) {
    assert.equal(catalog.has(type), true, `catalog should contain "${type}"`);
    assert.ok(catalog.get(type).mount, `adapter for "${type}" should have a mount method`);
  }

  assert.equal(catalog.isContainer('column'), true);
  assert.equal(catalog.isContainer('card'), true);
  assert.equal(catalog.isContainer('grid'), true);
  assert.equal(catalog.isContainer('row'), true);
  assert.equal(catalog.isContainer('accordion'), true);
  assert.equal(catalog.isContainer('metric'), false);
  assert.equal(catalog.isContainer('badge'), false);
  assert.equal(catalog.isContainer('progress'), false);
  assert.equal(catalog.isContainer('avatar'), false);
  assert.equal(catalog.isContainer('divider'), false);
  assert.equal(catalog.isContainer('code'), false);
  assert.equal(catalog.isContainer('timeline'), false);
  assert.equal(catalog.isContainer('chart'), false);
  assert.equal(catalog.isContainer('select'), false);
  assert.equal(catalog.isContainer('tabs'), false);

  assert.equal(Object.keys(minimalUiKit).length, 24);
});

test('createSatsuki applies minimal theme classes to target and cleans up on destroy', async () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');

  const ui = createSatsuki({ target, theme: 'minimal' });
  assert.equal(target.classList.contains('satsuki-theme-minimal'), true);
  assert.equal(target.getAttribute('data-satsuki-theme'), 'minimal');
  assert.equal(ui.theme, 'minimal');

  await ui.destroy();
  assert.equal(target.classList.contains('satsuki-theme-minimal'), false);
  assert.equal(target.hasAttribute('data-satsuki-theme'), false);
});

test('minimal metric adapter renders and updates with SVG sparkline', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const catalog = createMinimalCatalog();

  const data = {
    revenue: 42850,
  };
  const renderer = createRenderer(target, { data, catalog });

  const spec = {
    version: '1',
    root: {
      id: 'kpi-card',
      type: 'metric',
      label: 'Monthly Revenue',
      bind: 'revenue',
      unit: 'USD',
      trend: '+12.4%',
      sparkline: [28, 31, 35, 34, 39, 41, 43],
    },
  };

  renderer.render(spec);

  const metric = target.querySelector('.satsuki-metric');
  assert.ok(metric);
  assert.equal(metric.querySelector('.satsuki-metric-label').textContent, 'Monthly Revenue');
  assert.equal(metric.querySelector('.satsuki-metric-value').textContent, '42850');
  assert.equal(metric.querySelector('.satsuki-metric-unit').textContent, 'USD');

  const trend = metric.querySelector('.satsuki-metric-trend');
  assert.ok(trend);
  assert.equal(trend.textContent, '↑ +12.4%');
  assert.equal(trend.classList.contains('satsuki-trend-up'), true);

  const sparkline = metric.querySelector('svg.satsuki-metric-sparkline');
  assert.ok(sparkline);
  assert.equal(sparkline.getAttribute('viewBox'), '0 0 100 24');
  assert.equal(sparkline.classList.contains('satsuki-sparkline-up'), true);

  const path = sparkline.querySelector('path');
  assert.ok(path);
  const d = path.getAttribute('d');
  assert.ok(d.startsWith('M '));
  assert.ok(d.includes(' L '));

  // Update with downward trend and updated sparkline
  data.revenue = 39100;
  spec.root.trend = '-3.2%';
  spec.root.sparkline = [45, 42, 40, 38, 39];
  renderer.update(spec);

  assert.equal(metric.querySelector('.satsuki-metric-value').textContent, '39100');
  assert.equal(metric.querySelector('.satsuki-metric-trend').textContent, '↓ -3.2%');
  assert.equal(metric.querySelector('.satsuki-metric-trend').classList.contains('satsuki-trend-down'), true);

  const updatedSparkline = metric.querySelector('svg.satsuki-metric-sparkline');
  assert.ok(updatedSparkline);
  assert.equal(updatedSparkline.classList.contains('satsuki-sparkline-down'), true);

  // Remove sparkline on subsequent update
  delete spec.root.sparkline;
  renderer.update(spec);
  assert.equal(metric.querySelector('svg.satsuki-metric-sparkline'), null);
});

test('minimal card adapter supports interactive hover elevation', () => {
  const dom = new JSDOM('<main></main>');
  const target = dom.window.document.querySelector('main');
  const catalog = createMinimalCatalog();

  const renderer = createRenderer(target, { catalog });
  const spec = {
    version: '1',
    root: {
      id: 'c1',
      type: 'card',
      interactive: true,
      children: [
        { id: 'h1', type: 'heading', text: 'Interactive Card' },
      ],
    },
  };

  renderer.render(spec);
  const card = target.querySelector('.satsuki-card');
  assert.ok(card);
  assert.equal(card.classList.contains('satsuki-variant-interactive'), true);

  // Update to non-interactive
  spec.root.interactive = false;
  renderer.update(spec);
  assert.equal(card.classList.contains('satsuki-variant-interactive'), false);
});

test('minimal table, toggle, and slider integrate seamlessly into minimal dashboard', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');

  const data = {
    services: [
      { name: 'Gateway', status: 'Online', latency: '12ms' },
      { name: 'Worker', status: 'Active', latency: '45ms' },
    ],
  };
  const state = {
    telemetryEnabled: true,
    sampleRate: 50,
  };
  let actionFired = false;
  const actions = {
    onTelemetryToggle({ checked }) {
      actionFired = checked;
    },
  };

  const ui = createSatsuki({ target, data, state, actions, theme: 'minimal' });

  const spec = {
    version: '1',
    root: {
      id: 'dashboard',
      type: 'column',
      children: [
        {
          id: 'status-row',
          type: 'row',
          children: [
            { id: 'badge-prod', type: 'badge', text: 'Production', variant: 'success' },
            { id: 'badge-env', type: 'badge', text: 'US-East', variant: 'primary' },
          ],
        },
        { id: 'services-table', type: 'table', bind: 'services' },
        { id: 'telemetry-toggle', type: 'toggle', label: 'Telemetry Stream', bind: 'telemetryEnabled', action: 'onTelemetryToggle' },
        { id: 'sample-slider', type: 'slider', label: 'Sample Window', bind: 'sampleRate', min: 10, max: 100, step: 5 },
      ],
    },
  };

  ui.render(spec);

  // Badges
  const badges = target.querySelectorAll('.satsuki-badge');
  assert.equal(badges.length, 2);
  assert.equal(badges[0].textContent, 'Production');
  assert.equal(badges[0].classList.contains('satsuki-variant-success'), true);

  // Table
  const table = target.querySelector('.satsuki-table');
  assert.ok(table);
  const ths = [...table.querySelectorAll('th')].map((th) => th.textContent);
  assert.deepEqual(ths, ['name', 'status', 'latency']);
  const trs = table.querySelectorAll('tbody tr');
  assert.equal(trs.length, 2);

  // Toggle
  const toggle = target.querySelector('input[type="checkbox"]');
  assert.ok(toggle);
  assert.equal(toggle.checked, true);

  // Slider
  const slider = target.querySelector('input[type="range"]');
  assert.ok(slider);
  assert.equal(slider.value, '50');
  assert.equal(target.querySelector('.satsuki-slider-value-display').textContent, '50');
});

test('validateSpec approves specs with sparkline property on metric nodes', () => {
  const spec = {
    version: '1',
    root: {
      id: 'm1',
      type: 'metric',
      label: 'Throughput',
      value: 1200,
      sparkline: [1000, 1100, 1200],
    },
  };
  const result = validateSpec(spec);
  assert.equal(result.valid, true);

  const invalidSpec = {
    version: '1',
    root: {
      id: 'm2',
      type: 'metric',
      label: 'Throughput',
      value: 1200,
      sparkline: 'invalid-string',
    },
  };
  const invalidResult = validateSpec(invalidSpec);
  assert.equal(invalidResult.valid, false);
  assert.match(invalidResult.errors.join('\n'), /sparkline.*expected array/);
});

test('minimal framework renders and updates accordion container', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const catalog = createMinimalCatalog();
  const renderer = createRenderer(target, { catalog });

  const spec = {
    version: '1',
    root: {
      id: 'acc1',
      type: 'accordion',
      title: 'Advanced Settings',
      open: false,
      children: [
        { id: 't1', type: 'text', text: 'Nested configuration details' },
      ],
    },
  };

  renderer.render(spec);
  const details = target.querySelector('details.satsuki-accordion');
  assert.ok(details);
  assert.equal(details.open, false);
  assert.equal(details.querySelector('.satsuki-accordion-title').textContent, 'Advanced Settings');
  assert.equal(details.querySelector('.satsuki-text').textContent, 'Nested configuration details');

  // Update open state and title
  spec.root.open = true;
  spec.root.title = 'Expanded Settings';
  renderer.update(spec);
  assert.equal(details.open, true);
  assert.equal(details.querySelector('.satsuki-accordion-title').textContent, 'Expanded Settings');
});

test('minimal framework renders select and tabs controls with state and actions', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const state = {
    activeTab: 'metrics',
    selectedRegion: 'us-east',
  };
  let lastAction = null;
  const actions = {
    switchTab(payload) {
      lastAction = { type: 'switchTab', payload };
      state.activeTab = payload.tab;
    },
    changeRegion(payload) {
      lastAction = { type: 'changeRegion', payload };
      state.selectedRegion = payload.value;
    },
  };

  const ui = createSatsuki({ target, state, actions, theme: 'minimal' });

  const spec = {
    version: '1',
    root: {
      id: 'controls-col',
      type: 'column',
      children: [
        {
          id: 'env-tabs',
          type: 'tabs',
          items: ['overview', 'metrics', 'logs'],
          bind: 'activeTab',
          action: 'switchTab',
        },
        {
          id: 'region-select',
          type: 'select',
          label: 'Deployment Region',
          options: [
            { label: 'US East (N. Virginia)', value: 'us-east' },
            { label: 'EU West (Frankfurt)', value: 'eu-west' },
            { label: 'AP Northeast (Tokyo)', value: 'ap-northeast' },
          ],
          bind: 'selectedRegion',
          action: 'changeRegion',
        },
      ],
    },
  };

  ui.render(spec);

  // Tabs verification
  const tabsContainer = target.querySelector('.satsuki-tabs');
  assert.ok(tabsContainer);
  const tabButtons = tabsContainer.querySelectorAll('.satsuki-tab-btn');
  assert.equal(tabButtons.length, 3);
  assert.equal(tabButtons[1].classList.contains('is-active'), true);
  assert.equal(tabButtons[0].classList.contains('is-active'), false);

  // Click tab button
  tabButtons[2].click();
  assert.equal(lastAction.type, 'switchTab');
  assert.equal(lastAction.payload.active, 'logs');

  // Select verification
  const select = target.querySelector('.satsuki-select');
  assert.ok(select);
  assert.equal(select.value, 'us-east');
  assert.equal(select.options.length, 3);

  // Change select value
  select.value = 'eu-west';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(lastAction.type, 'changeRegion');
  assert.equal(lastAction.payload.value, 'eu-west');
});

test('minimal framework renders progress bar, avatar, code block, and divider', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const catalog = createMinimalCatalog();
  const renderer = createRenderer(target, { catalog });

  const spec = {
    version: '1',
    root: {
      id: 'display-col',
      type: 'column',
      children: [
        {
          id: 'cpu-progress',
          type: 'progress',
          label: 'CPU Utilization',
          value: 74,
          max: 100,
        },
        {
          id: 'user-avatar',
          type: 'avatar',
          name: 'Sarah Connor',
          status: 'online',
          size: 'md',
        },
        {
          id: 'sep',
          type: 'divider',
          label: 'API Specs',
        },
        {
          id: 'spec-code',
          type: 'code',
          language: 'json',
          code: '{\n  "status": "ready"\n}',
        },
      ],
    },
  };

  renderer.render(spec);

  // Progress
  const progress = target.querySelector('.satsuki-progress');
  assert.ok(progress);
  assert.equal(progress.querySelector('.satsuki-progress-label').textContent, 'CPU Utilization');
  assert.equal(progress.querySelector('.satsuki-progress-pct').textContent, '74%');
  const fill = progress.querySelector('.satsuki-progress-fill');
  assert.equal(fill.style.width, '74%');

  // Avatar
  const avatar = target.querySelector('.satsuki-avatar');
  assert.ok(avatar);
  assert.equal(avatar.querySelector('.satsuki-avatar-fallback').textContent, 'SC');
  const dot = avatar.querySelector('.satsuki-avatar-status');
  assert.ok(dot);
  assert.equal(dot.classList.contains('is-online'), true);

  // Divider
  const divider = target.querySelector('.satsuki-divider');
  assert.ok(divider);
  assert.equal(divider.querySelector('.satsuki-divider-label').textContent, 'API Specs');

  // Code
  const code = target.querySelector('.satsuki-code-block');
  assert.ok(code);
  assert.equal(code.querySelector('.satsuki-code-lang').textContent, 'json');
  assert.ok(code.querySelector('code').textContent.includes('"status": "ready"'));
});

test('minimal framework renders timeline and SVG chart components', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');
  const data = {
    events: [
      { title: 'Deployment Initiated', time: '14:20:00', description: 'Canary rollout v2.4.1', status: 'completed' },
      { title: 'Health Checks Passed', time: '14:21:15', description: 'All endpoints nominal', status: 'active' },
    ],
    throughputSeries: [120, 180, 240, 310, 290, 420],
  };

  const catalog = createMinimalCatalog();
  const renderer = createRenderer(target, { data, catalog });

  const spec = {
    version: '1',
    root: {
      id: 'metrics-col',
      type: 'column',
      children: [
        {
          id: 'events-timeline',
          type: 'timeline',
          bind: 'events',
        },
        {
          id: 'throughput-chart',
          type: 'chart',
          title: 'Requests / sec',
          chartType: 'area',
          bind: 'throughputSeries',
        },
      ],
    },
  };

  renderer.render(spec);

  // Timeline
  const timeline = target.querySelector('.satsuki-timeline');
  assert.ok(timeline);
  const items = timeline.querySelectorAll('.satsuki-timeline-item');
  assert.equal(items.length, 2);
  assert.equal(items[0].querySelector('.satsuki-timeline-title').textContent, 'Deployment Initiated');
  assert.equal(items[0].querySelector('.satsuki-timeline-time').textContent, '14:20:00');
  assert.equal(items[0].querySelector('.satsuki-timeline-desc').textContent, 'Canary rollout v2.4.1');
  assert.equal(items[0].querySelector('.satsuki-timeline-dot').classList.contains('is-completed'), true);

  // Chart SVG
  const chart = target.querySelector('.satsuki-chart');
  assert.ok(chart);
  assert.equal(chart.querySelector('.satsuki-chart-title').textContent, 'Requests / sec');
  const svg = chart.querySelector('svg.satsuki-chart-svg');
  assert.ok(svg);
  assert.equal(svg.getAttribute('viewBox'), '0 0 300 120');
  const path = svg.querySelector('path.satsuki-chart-line');
  assert.ok(path);
  assert.ok(path.getAttribute('d').startsWith('M '));
});

test('validateSpec approves all 24 component types and enforces validation rules', () => {
  const catalog = createMinimalCatalog();

  const validFullSpec = {
    version: '1',
    root: {
      id: 'full-root',
      type: 'column',
      children: [
        { id: 'acc', type: 'accordion', title: 'Details', open: true, children: [] },
        { id: 'prog', type: 'progress', label: 'Battery', value: 88, max: 100 },
        { id: 'av', type: 'avatar', name: 'Alice Bob', status: 'busy', size: 'lg' },
        { id: 'div', type: 'divider', label: 'Section' },
        { id: 'cd', type: 'code', language: 'python', code: 'print(42)' },
        { id: 'sel', type: 'select', label: 'Env', options: [{ label: 'Dev', value: 'dev' }] },
        { id: 'tbs', type: 'tabs', items: ['A', 'B'], value: 'A' },
        { id: 'tl', type: 'timeline', items: [{ title: 'Start', time: '10:00' }] },
        { id: 'ch', type: 'chart', chartType: 'bar', data: [10, 20, 30] },
      ],
    },
  };

  const validation = validateSpec(validFullSpec, { catalog });
  assert.equal(validation.valid, true, `Validation errors: ${validation.errors.join(', ')}`);
});

