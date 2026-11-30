import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createRenderer, validateSpec, sanitizeSpec } from '../src/library/index.js';
import { createSatsukiUi } from '../src/library/index.js';

test('validateSpec approves showIf, disabled, loading, inputType, and placeholder', () => {
  const spec = {
    version: '1',
    root: {
      type: 'card',
      id: 'main-card',
      children: [
        { type: 'button', id: 'btn', label: 'Submit', disabled: false, loading: true },
        { type: 'input', id: 'email-in', label: 'Email', bind: 'user.email', inputType: 'email', placeholder: 'Enter email', required: true },
        { type: 'callout', id: 'alert', text: 'Error occurred', showIf: 'hasError' },
        { type: 'badge', id: 'status-badge', text: 'Active', showIf: '!hasError' },
      ],
    },
  };
  const context = { state: { user: { email: 'a@b.com' }, hasError: false } };
  const res = validateSpec(spec, context);
  assert.equal(res.valid, true, res.errors?.join('; '));
});

test('sanitizeSpec coerces string booleans and removes invalid inputType and showIf', () => {
  const spec = {
    version: '1',
    root: {
      id: 'root',
      type: 'column',
      children: [
        { id: 'b1', type: 'button', label: 'Go', disabled: 'true', loading: '1' },
        { id: 'i1', type: 'input', inputType: 'invalid-type', placeholder: 123 },
        { id: 'c1', type: 'callout', text: 'Msg', showIf: 456 },
      ],
    },
  };
  sanitizeSpec(spec);
  assert.equal(spec.root.children[0].disabled, true);
  assert.equal(spec.root.children[0].loading, true);
  assert.equal(spec.root.children[1].inputType, undefined);
  assert.equal(spec.root.children[1].placeholder, '123');
  assert.equal(spec.root.children[2].showIf, undefined);
});

test('renderer conditionally displays nodes with showIf and reactive toggling', () => {
  const dom = new JSDOM('<div id="app"></div>');
  const target = dom.window.document.getElementById('app');
  const state = { isVip: false };

  const renderer = createRenderer(target, {
    state,
    document: dom.window.document,
  });

  const spec = {
    version: '1',
    root: {
      id: 'container',
      type: 'column',
      children: [
        { id: 'toggle-btn', type: 'toggle', label: 'VIP Status', bind: 'isVip' },
        { id: 'vip-card', type: 'card', showIf: 'isVip', children: [
          { id: 'vip-text', type: 'text', text: 'Exclusive VIP Offer' },
        ] },
        { id: 'standard-text', type: 'text', text: 'Regular Member', showIf: '!isVip' },
      ],
    },
  };

  renderer.render(spec);

  const vipCard = target.querySelector('[data-satsuki-id="vip-card"]');
  const standardText = target.querySelector('[data-satsuki-id="standard-text"]');

  assert.equal(vipCard.style.display, 'none');
  assert.ok(vipCard.classList.contains('satsuki-hidden'));
  assert.notEqual(standardText.style.display, 'none');
  assert.ok(!standardText.classList.contains('satsuki-hidden'));

  // Toggle switch in DOM
  const toggleInput = target.querySelector('input[type="checkbox"]');
  toggleInput.checked = true;
  toggleInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));

  assert.equal(state.isVip, true);
  assert.notEqual(vipCard.style.display, 'none');
  assert.ok(!vipCard.classList.contains('satsuki-hidden'));
  assert.equal(standardText.style.display, 'none');
  assert.ok(standardText.classList.contains('satsuki-hidden'));
});

test('renderer provides live reactive synchronization across bound components', () => {
  const dom = new JSDOM('<div id="app"></div>');
  const target = dom.window.document.getElementById('app');
  const state = { username: 'Alice', score: 42 };

  const renderer = createRenderer(target, {
    state,
    document: dom.window.document,
  });

  const spec = {
    version: '1',
    root: {
      id: 'profile',
      type: 'column',
      children: [
        { id: 'name-input', type: 'input', label: 'Name', bind: 'username' },
        { id: 'name-heading', type: 'heading', bind: 'username' },
        { id: 'name-badge', type: 'badge', bind: 'username' },
        { id: 'score-slider', type: 'slider', label: 'Score', bind: 'score', min: 0, max: 100 },
        { id: 'score-metric', type: 'metric', label: 'Live Score', bind: 'score', unit: 'pts' },
      ],
    },
  };

  renderer.render(spec);

  const heading = target.querySelector('[data-satsuki-id="name-heading"]');
  const badge = target.querySelector('[data-satsuki-id="name-badge"]');
  const metricVal = target.querySelector('.satsuki-metric-value');

  assert.equal(heading.textContent, 'Alice');
  assert.equal(badge.textContent, 'Alice');
  assert.equal(metricVal.textContent, '42');

  // Type in input
  const input = target.querySelector('input.satsuki-input');
  input.value = 'Bob';
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));

  assert.equal(state.username, 'Bob');
  assert.equal(heading.textContent, 'Bob');
  assert.equal(badge.textContent, 'Bob');

  // Change slider
  const slider = target.querySelector('input[type="range"]');
  slider.value = '88';
  slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));

  assert.equal(state.score, 88);
  assert.equal(metricVal.textContent, '88');

  // Direct setState
  renderer.setState({ username: 'Charlie', score: 99 });
  assert.equal(input.value, 'Charlie');
  assert.equal(heading.textContent, 'Charlie');
  assert.equal(metricVal.textContent, '99');
});

test('button handles disabled and loading states correctly', () => {
  const dom = new JSDOM('<div id="app"></div>');
  const target = dom.window.document.getElementById('app');
  let clicked = false;

  const renderer = createRenderer(target, {
    actions: { doWork() { clicked = true; } },
    document: dom.window.document,
  });

  const spec = {
    version: '1',
    root: {
      id: 'actions',
      type: 'row',
      children: [
        { id: 'disabled-btn', type: 'button', label: 'Disabled', disabled: true, action: 'doWork' },
        { id: 'loading-btn', type: 'button', label: 'Saving', loading: true, action: 'doWork' },
      ],
    },
  };

  renderer.render(spec);

  const dBtn = target.querySelector('[data-satsuki-id="disabled-btn"]');
  const lBtn = target.querySelector('[data-satsuki-id="loading-btn"]');

  assert.equal(dBtn.disabled, true);
  assert.equal(lBtn.disabled, true);
  assert.ok(lBtn.classList.contains('satsuki-loading'));
  assert.ok(lBtn.querySelector('.satsuki-spinner') !== null);

  dBtn.click();
  assert.equal(clicked, false);
  lBtn.click();
  assert.equal(clicked, false);
});
