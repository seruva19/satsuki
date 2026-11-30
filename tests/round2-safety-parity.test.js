import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createSatsuki, createDefaultCatalog } from '../src/index.js';
import { generateValidated } from '../src/adapter/generation.js';
import { buildCapabilitySnapshot } from '../src/library/capabilities.js';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';
import { createSatsukiPrefixChecker } from '../src/inference/satsuki-prefix.js';
import { SatsukiCompiler } from '../src/compiler/index.js';
import { createRenderer, ComponentCatalog } from '../src/core/index.js';

const initial = { version: '1', root: { id: 'root', type: 'column', children: [
  { id: 'manual', type: 'badge', text: 'Manual' },
  { id: 'editable', type: 'text', text: 'Original' },
] } };
const edit = (ops) => ({ version: 'satsuki-edit/1', ops });

test('generation rejects manual AST components and touched manual edit nodes, preserving unrelated manual UI', async () => {
  const catalog = createDefaultCatalog();
  const capabilities = buildCapabilitySnapshot({ catalog });
  const run = (value, currentSpec = null) => generateValidated({ async generate() { return { text: JSON.stringify(value) }; } },
    [{ role: 'user', content: 'Build an interface' }], { maxRetries: 0, context: { catalog, capabilities, currentSpec, format: 'satsuki-ast/1' } });
  await assert.rejects(run(initial), /Generated output failed validation/);
  await assert.rejects(run(edit([{ op: 'set', id: 'manual', props: { text: 'Changed' } }]), initial), /Generated output failed validation/);
  const allowed = await run(edit([{ op: 'set', id: 'editable', props: { text: 'Changed' } }]), initial);
  assert.deepEqual(allowed.spec.root.children[0], initial.root.children[0]);
  assert.equal(allowed.spec.root.children[1].text, 'Changed');
});

test('legacy decoder replays intermediate insert/remove/move topology and generation permissions', () => {
  const capabilities = buildCapabilitySnapshot({ catalog: createDefaultCatalog() });
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, format: 'satsuki-edit/1', currentSpec: initial }));
  const accepted = edit([
    { op: 'insert', parentId: 'root', afterId: 'editable', node: { id: 'new', type: 'text', text: 'New' } },
    { op: 'set', id: 'new', props: { text: 'Changed' } },
    { op: 'move', id: 'new', parentId: 'root', beforeId: 'editable' },
  ]);
  assert.equal(check(JSON.stringify(accepted)).complete, true);
  assert.equal(check(JSON.stringify(edit([{ op: 'remove', id: 'editable' }, { op: 'set', id: 'editable', props: { text: 'Missing' } }]))).valid, false);
  assert.equal(check(JSON.stringify(edit([{ op: 'set', id: 'manual', props: { text: 'Changed' } }]))).valid, false);
  assert.equal(check(JSON.stringify(edit([{ op: 'remove', id: 'manual' }]))).valid, false);
});

test('custom column bounds match compiler and decoder without a built-in maximum', () => {
  const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url)));
  capabilities.types.wide = { ...structuredClone(capabilities.types.column), properties: { columns: { type: 'integer', minimum: 1, maximum: 12, required: false } } };
  const recipes = { version: 'satsuki-plan-recipes/1', defaultLayout: 'wide', layouts: { wide: { rootType: 'wide', columnsProperty: 'columns', defaultColumns: 8 } }, types: {} };
  const plan = { op: 'create', layout: 'wide', columns: 8, items: [{ type: 'gauge', value: 42 }] };
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, recipes, format: 'satsuki-ir/1' }));
  assert.equal(check(JSON.stringify(plan)).complete, true);
  assert.equal(new SatsukiCompiler().compileTransaction(plan, { capabilities, recipes }).spec.root.columns, 8);
  assert.equal(check(JSON.stringify({ ...plan, columns: 13 })).valid, false);
});

test('legacy layout aliases come from host recipes without a named layout switch', () => {
  const catalog = createDefaultCatalog();
  const capabilities = buildCapabilitySnapshot({ catalog });
  const recipes = { version: 'satsuki-plan-recipes/1', defaultLayout: 'pair', layouts: {
    pair: { rootType: 'row', arity: 2, ratioProperty: 'flex', legacyItemFields: ['primary', 'secondary'] },
  }, types: { row: { astType: 'row', properties: ['variant'], children: 'ordered' }, text: { astType: 'text', properties: ['text'] } } };
  const plan = { op: 'create', layout: 'pair', ratio: [1, 2], primary: { type: 'text', text: 'A' }, secondary: { type: 'text', text: 'B' } };
  const result = new SatsukiCompiler().compileTransaction(plan, { capabilities, catalog, recipes, format: 'legacy' });
  assert.deepEqual(result.spec.root.children.map((node) => node.text), ['A', 'B']);
  assert.deepEqual(result.spec.root.children.map((node) => node.flex), [1, 2]);
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, recipes, format: 'satsuki-ir/1', legacy: true }));
  assert.equal(check(JSON.stringify(plan)).complete, true);
});

test('public state reads and subscriber payloads are snapshots, and external mutation makes generation stale', async () => {
  const dom = new JSDOM('<main></main>');
  const state = { flag: false };
  let resolve;
  const inference = { generate() { return new Promise((done) => { resolve = done; }); }, cancel() {}, async dispose() {} };
  const app = createSatsuki({ target: dom.window.document.querySelector('main'), state, inference });
  app.render({ version: '1', root: { id: 'root', type: 'text', text: 'Original' } });
  app.getState().flag = true;
  assert.equal(app.getState().flag, false);
  app.subscribe((payload) => { payload.state.flag = true; });
  app.setState({ flag: false });
  assert.equal(app.getState().flag, false);
  const pending = app.update('Rename text', { maxRetries: 0 });
  state.flag = true;
  resolve({ text: JSON.stringify(edit([{ op: 'set', id: 'root', props: { text: 'Changed' } }])) });
  await assert.rejects(pending, { name: 'StaleGenerationError' });
  assert.equal(dom.window.document.querySelector('main').textContent, 'Original');
  await app.destroy(); dom.window.close();
});

test('mount-only adapters refresh root content and focus restoration treats IDs as opaque', () => {
  const dom = new JSDOM('<main></main><aside></aside>');
  const catalog = new ComponentCatalog();
  catalog.register('editor', {
    properties: ['value'], mount(node, context) {
      const element = context.document.createElement('input'); element.dataset.satsukiId = node.id; element.value = node.value; return element;
    },
  });
  const renderer = createRenderer(dom.window.document.querySelector('main'), { catalog });
  const id = 'field"[\\]🙂';
  renderer.render({ version: '1', root: { id, type: 'editor', value: 'Original' } });
  const input = dom.window.document.querySelector('input'); input.focus(); input.setSelectionRange(1, 3);
  renderer.update({ version: '1', root: { id, type: 'editor', value: 'Changed' } });
  const updated = dom.window.document.querySelector('input');
  assert.notEqual(updated, input); assert.equal(updated.value, 'Changed');
  assert.equal(dom.window.document.activeElement, updated); assert.equal(updated.selectionStart, 1);
  renderer.destroy(); dom.window.close();
});
