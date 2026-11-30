import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import {
  defaultUiKit,
  registerDefaultKit,
  ComponentCatalog,
  createDefaultCatalog,
  createRenderer,
  validateSpec,
} from '../src/index.js';

test('defaultUiKit contains modular adapters for all 15 base elements', () => {
  const expectedTypes = [
    'column', 'row', 'grid', 'card',
    'heading', 'text', 'metric', 'badge', 'list', 'table', 'callout',
    'button', 'input', 'toggle', 'slider',
  ];
  for (const type of expectedTypes) {
    assert.ok(defaultUiKit[type], `defaultUiKit.${type} should exist`);
    assert.equal(typeof defaultUiKit[type].mount, 'function');
  }

  const catalog = new ComponentCatalog();
  registerDefaultKit(catalog);
  for (const type of expectedTypes) {
    assert.equal(catalog.has(type), true);
  }
});

test('base elements can be individually replaced or extended', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');

  const customCatalog = createDefaultCatalog();

  // Replace default button with a custom button adapter (e.g. uppercase text & custom class)
  customCatalog.register('button', {
    name: 'button',
    tag: 'button',
    isContainer: false,
    properties: ['text', 'label', 'action'],
    mount(node, context) {
      const btn = context.document.createElement('button');
      btn.className = 'my-custom-btn';
      btn.dataset.satsukiId = node.id;
      btn.textContent = `⚡ ${(node.label ?? node.text ?? '').toUpperCase()}`;
      return btn;
    },
    update(element, node) {
      element.textContent = `⚡ ${(node.label ?? node.text ?? '').toUpperCase()}`;
    },
  });

  const renderer = createRenderer(target, { catalog: customCatalog });
  const spec = {
    version: '1',
    root: {
      id: 'box',
      type: 'card',
      children: [
        { id: 't1', type: 'text', text: 'Card with custom button' },
        { id: 'b1', type: 'button', label: 'Submit intention' },
      ],
    },
  };

  renderer.render(spec);

  // Card is default Satsuki card
  const card = target.querySelector('[data-satsuki-id="box"]');
  assert.equal(card.classList.contains('satsuki-card'), true);

  // Button is custom replaced implementation
  const button = target.querySelector('[data-satsuki-id="b1"]');
  assert.equal(button.className, 'my-custom-btn');
  assert.equal(button.textContent, '⚡ SUBMIT INTENTION');

  // Update in place
  spec.root.children[1].label = 'Save now';
  renderer.update(spec);
  assert.equal(button.textContent, '⚡ SAVE NOW');
});

test('callout and slider base elements render, update, and bind correctly', () => {
  const dom = new JSDOM('<main id="app"></main>');
  const target = dom.window.document.querySelector('#app');

  const data = { notice: 'System operating at peak efficiency.' };
  const state = { volume: 75 };
  let sliderActionPayload;
  const actions = {
    onVolume(payload) {
      sliderActionPayload = payload;
    },
  };

  const renderer = createRenderer(target, { data, state, actions });

  const spec = {
    version: '1',
    root: {
      id: 'controls-card',
      type: 'card',
      children: [
        { id: 'c1', type: 'callout', title: 'Status Notice', bind: 'notice', variant: 'success' },
        { id: 's1', type: 'slider', label: 'Volume', bind: 'volume', min: 0, max: 100, step: 5, action: 'onVolume' },
      ],
    },
  };

  assert.equal(validateSpec(spec, { data, state, actions }).valid, true);

  renderer.render(spec);

  // Check Callout
  const callout = target.querySelector('[data-satsuki-id="c1"]');
  assert.ok(callout);
  assert.equal(callout.querySelector('.satsuki-callout-title').textContent, 'Status Notice');
  assert.equal(callout.querySelector('.satsuki-callout-text').textContent, 'System operating at peak efficiency.');
  assert.equal(callout.classList.contains('satsuki-variant-success'), true);

  // Check Slider
  const slider = target.querySelector('[data-satsuki-id="s1"]');
  assert.ok(slider);
  assert.equal(slider.value, '75');
  assert.equal(slider.min, '0');
  assert.equal(slider.max, '100');
  assert.equal(slider.step, '5');

  const sliderWrapper = slider.closest('.satsuki-slider-label');
  assert.equal(sliderWrapper.querySelector('.satsuki-slider-text').textContent, 'Volume');
  assert.equal(sliderWrapper.querySelector('.satsuki-slider-value-display').textContent, '75');

  // Test slider interaction
  slider.value = '85';
  slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(state.volume, 85);
  assert.equal(sliderActionPayload.value, 85);
  assert.equal(sliderWrapper.querySelector('.satsuki-slider-value-display').textContent, '85');

  // Test in-place update
  data.notice = 'Warning: high volume selected.';
  spec.root.children[0].variant = 'warning';
  renderer.update(spec);

  assert.equal(callout.querySelector('.satsuki-callout-text').textContent, 'Warning: high volume selected.');
  assert.equal(callout.classList.contains('satsuki-variant-warning'), true);
  assert.equal(target.querySelector('[data-satsuki-id="s1"]').value, '85');
});
