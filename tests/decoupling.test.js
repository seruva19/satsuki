import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createSatsukiUi, createMinimalCatalog } from '../src/library/index.js';
import { createInferenceClient, createSatsukiAiAdapter } from '../src/adapter/index.js';
import { createSatsuki } from '../src/index.js';

test('createSatsukiUi runs in pure DOM without any Worker or WebGPU inference dependencies', () => {
  const dom = new JSDOM('<div id="root"></div>');
  const target = dom.window.document.getElementById('root');

  const ui = createSatsukiUi({
    target,
    state: { counter: 0 },
    actions: {
      increment: ({ state }) => { state.counter += 1; },
    },
  });

  assert.equal(target.classList.contains('satsuki-theme-minimal'), true);
  assert.equal(target.getAttribute('data-satsuki-palette'), 'meadow');

  ui.render({
    version: '1',
    root: {
      id: 'box',
      type: 'card',
      children: [
        { id: 'h1', type: 'heading', text: 'Pure Satsuki UI' },
        { id: 'btn', type: 'button', label: 'Click me', action: 'increment' },
      ],
    },
  });

  assert.equal(target.querySelector('.satsuki-heading').textContent, 'Pure Satsuki UI');
  assert.equal(target.querySelector('button').textContent, 'Click me');

  // Verify state manipulation
  assert.equal(ui.getState().counter, 0);
  ui.setState({ counter: 5 });
  assert.equal(ui.getState().counter, 5);

  ui.destroy();
  assert.equal(target.childElementCount, 0);
});

test('createSatsukiAiAdapter generates specs and updates decoupled SatsukiUi instance', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const target = dom.window.document.getElementById('root');

  const ui = createSatsukiUi({ target, state: { focus: 'initial' } });

  const mockInference = {
    async load(key) { return { modelKey: key }; },
    async generate(messages) {
      return {
        text: JSON.stringify({
          version: '1',
          root: {
            id: 'generated-card',
            type: 'card',
            children: [
              { id: 'gen-title', type: 'heading', text: 'Generated via Adapter' },
              { id: 'gen-input', type: 'input', label: 'Your note', bind: 'focus' },
            ],
          },
        }),
        metrics: { generationMs: 10 },
      };
    },
    cancel() {},
    async dispose() {},
  };

  const adapter = createSatsukiAiAdapter({
    inference: mockInference,
    model: 'fixture-model',
  });

  await adapter.load();
  assert.equal(adapter.isReady(), true);

  const result = await adapter.generate('Make a note card', { ui });
  assert.equal(result.spec.root.id, 'generated-card');

  // UI should have automatically rendered the spec
  assert.equal(target.querySelector('.satsuki-heading').textContent, 'Generated via Adapter');
  assert.equal(target.querySelector('input').value, 'initial');

  await ui.destroy();
  await adapter.dispose();
});

test('facade stays UI-only until neural inference is requested and then reports missing registry clearly', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const app = createSatsuki({ target: dom.window.document.getElementById('root') });
  app.render({ version: '1', root: { id: 'text', type: 'text', text: 'UI only' } });
  assert.equal(dom.window.document.querySelector('.satsuki-text').textContent, 'UI only');
  await assert.rejects(app.load(), /modelRegistry must be a non-empty array/);
  assert.throws(() => createInferenceClient(), /modelRegistry must be a non-empty array/);
  await app.destroy();
});

test('createSatsuki accepts decoupled { ui, adapter } instances and orchestrates them', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const target = dom.window.document.getElementById('root');

  const customUi = createSatsukiUi({ target, state: { count: 42 } });
  const mockInference = {
    async load(key) { return { key }; },
    async generate() {
      return {
        text: JSON.stringify({
          version: '1',
          root: {
            id: 'orch-card',
            type: 'card',
            children: [
              { id: 'orch-text', type: 'text', text: 'Orchestrated successfully' },
            ],
          },
        }),
        metrics: { generationMs: 5 },
      };
    },
    cancel() {},
    async dispose() {},
  };
  const customAdapter = createSatsukiAiAdapter({ inference: mockInference });

  const orchestrator = createSatsuki({ ui: customUi, adapter: customAdapter });
  assert.equal(orchestrator.ui, customUi);
  assert.equal(orchestrator.adapter, customAdapter);

  await orchestrator.generate('Render greeting');
  assert.equal(target.querySelector('.satsuki-text').textContent, 'Orchestrated successfully');

  await orchestrator.destroy();
});
