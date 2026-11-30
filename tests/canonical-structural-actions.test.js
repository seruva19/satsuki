import test from 'node:test';
import assert from 'node:assert/strict';
import { SatsukiCompiler } from '../packages/compiler/compiler/index.js';
import { createDefaultCatalog } from '../packages/components/ui/catalog.js';
import { defaultPlanRecipes } from '../packages/components/ui/plan-recipes.js';
import { buildCapabilitySnapshot } from '../packages/facade/library/capabilities.js';
import { buildUIConstraints } from '../packages/inference/inference/ui-constraints.js';
import { createSatsukiPrefixChecker } from '../packages/inference/inference/satsuki-prefix.js';
import { applyEditOperations } from '../packages/compiler/experimental/edit-operations.js';

const catalog = createDefaultCatalog();
const capabilities = buildCapabilitySnapshot({ catalog, state: {}, data: {}, actions: {} });
const context = { catalog, capabilities, state: {}, data: {}, actions: {}, recipes: defaultPlanRecipes };
const compiler = new SatsukiCompiler();
const scene = { version: '1', root: { id: 'root', type: 'column', children: [
  { id: 'first', type: 'card', interactive: true, children: [{ id: 'copy', type: 'text', text: 'Keep' }] },
  { id: 'second', type: 'card', children: [] },
] } };

const check = (plan) => createSatsukiPrefixChecker(buildUIConstraints({
  capabilities, format: 'satsuki-ir/1', currentSpec: scene, recipes: defaultPlanRecipes,
}))(JSON.stringify(plan));

test('canonical move preserves the node and unset removes an optional property explicitly', () => {
  const plan = { op: 'edit', actions: [
    { action: 'move', target: { id: 'copy' }, parent: { id: 'second' } },
    { action: 'unset', target: { id: 'first' }, properties: ['interactive'] },
  ] };
  assert.deepEqual(check(plan), { valid: true, complete: true });
  const tx = compiler.compileTransaction(plan, { ...context, currentSpec: scene });
  assert.deepEqual(tx.operations, [
    { op: 'move', id: 'copy', parentId: 'second' },
    { op: 'unset', id: 'first', properties: ['interactive'] },
  ]);
  assert.equal(tx.spec.root.children[0].interactive, undefined);
  assert.deepEqual(tx.spec.root.children[1].children[0], { id: 'copy', type: 'text', text: 'Keep' });
  assert.deepEqual(applyEditOperations(scene, { version: 'satsuki-edit/1', ops: tx.operations }, context), tx.spec);
});

test('move and unset fail closed for selectors, anchors, cycles, roots, required and absent fields', () => {
  const invalid = [
    { action: 'move', target: { type: 'text', cardinality: 'one' }, parent: { id: 'second' } },
    { action: 'move', target: { id: 'copy' }, parent: { type: 'card', cardinality: 'one' } },
    { action: 'move', target: { id: 'first' }, parent: { id: 'copy' } },
    { action: 'move', target: { id: 'root' }, parent: { id: 'second' } },
    { action: 'move', target: { id: 'copy' }, parent: { id: 'second' }, beforeId: 'missing' },
    { action: 'unset', target: { id: 'first' }, properties: ['missing'] },
    { action: 'unset', target: { id: 'first' }, properties: ['interactive', 'interactive'] },
    { action: 'unset', target: { id: 'first' }, properties: ['children'] },
  ];
  for (const action of invalid) {
    const plan = { op: 'edit', actions: [action] };
    assert.equal(check(plan).valid, false, JSON.stringify(action));
    assert.throws(() => compiler.compileTransaction(plan, { ...context, currentSpec: scene }), undefined, JSON.stringify(action));
  }
  const requiredScene = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'records', type: 'table', bind: 'records', columns: ['name'] },
  ] } };
  const requiredCapabilities = buildCapabilitySnapshot({ catalog, state: {}, data: { records: [] }, actions: {} });
  assert.throws(() => compiler.compileTransaction({ op: 'edit', actions: [
    { action: 'unset', target: { id: 'records' }, properties: ['bind'] },
  ] }, { ...context, capabilities: requiredCapabilities, data: { records: [] }, currentSpec: requiredScene }), { code: 'required_property' });
});

test('low-level unset is atomic and rejects delete sentinels and invalid resulting specs', () => {
  const before = structuredClone(scene);
  assert.throws(() => applyEditOperations(scene, { version: 'satsuki-edit/1', ops: [
    { op: 'unset', id: 'first', properties: ['interactive'] },
    { op: 'unset', id: 'first', properties: ['missing'] },
  ] }, context));
  assert.deepEqual(scene, before);
  assert.throws(() => applyEditOperations(scene, { version: 'satsuki-edit/1', ops: [
    { op: 'set', id: 'first', props: { interactive: { $delete: true } } },
  ] }, context));
});
