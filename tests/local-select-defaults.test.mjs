import test from 'node:test';
import assert from 'node:assert/strict';
import { SatsukiCompiler } from '../artifacts/native-line-sdk-draft-v1/packages/compiler/compiler/index.js';
import { defaultCatalog } from '../artifacts/native-line-sdk-draft-v1/packages/components/ui/catalog.js';
import { defaultPlanRecipes } from '../artifacts/native-line-sdk-draft-v1/packages/components/ui/plan-recipes.js';
import { buildCapabilitySnapshot } from '../artifacts/native-line-sdk-draft-v1/packages/facade/library/capabilities.js';

function compile(item, state = {}) {
  return new SatsukiCompiler().compileTransaction({ op: 'create', layout: 'column', items: [item] }, {
    state, actions: {}, format: 'satsuki-response/1', recipes: defaultPlanRecipes,
    capabilities: buildCapabilitySnapshot({ catalog: defaultCatalog, state }),
  });
}

test('select inherits component options and initializes its matching local value', () => {
  const result = compile({ type: 'select', label: 'Delivery' });
  const node = result.spec.root.children[0];
  assert.deepEqual(node.options, ['Option 1', 'Option 2']);
  assert.equal(result.localDefaults[node.bind], 'Option 1');
});

test('custom scalar and object options determine initial values without a fixed option label', () => {
  for (const [options, expected] of [
    [['Postal', 'Courier'], 'Postal'],
    [[{ label: 'Priority', value: 'rush' }, { label: 'Standard', value: 'normal' }], 'rush'],
    [[{ label: 'Fallback label' }], 'Fallback label'],
    [[{ label: 'Zero', value: 0 }], 0],
    [[{ label: 'Disabled', value: false }], false],
  ]) {
    const result = compile({ type: 'select', label: 'Choice', options });
    const node = result.spec.root.children[0];
    assert.deepEqual(node.options, options);
    assert.equal(result.localDefaults[node.bind], expected);
  }
});

test('explicit values and supplied host bindings retain ownership', () => {
  const explicit = compile({ type: 'select', label: 'Choice', options: ['First', 'Second'], value: 'Second' });
  assert.equal(explicit.localDefaults[explicit.spec.root.children[0].bind], 'Second');
  const state = { shipping: 'Courier' };
  const bound = compile({ type: 'select', options: ['Postal', 'Courier'], bind: 'shipping' }, state);
  assert.deepEqual(bound.localDefaults, {});
  assert.equal(bound.spec.root.children[0].bind, 'shipping');
  assert.deepEqual(state, { shipping: 'Courier' });
});

test('initial-value derivation follows injected component recipes for a different type', () => {
  const capabilities = structuredClone(buildCapabilitySnapshot({ catalog: defaultCatalog }));
  capabilities.types.picker = structuredClone(capabilities.types.select);
  const recipes = structuredClone(defaultPlanRecipes);
  recipes.types.picker = { ...recipes.types.select, astType: 'picker' };
  const result = new SatsukiCompiler().compileTransaction({ op: 'create', layout: 'column', items: [
    { type: 'picker', label: 'Priority', options: [{ label: 'First', value: 'custom-first' }] },
  ] }, { capabilities, recipes, state: {}, actions: {}, format: 'satsuki-response/1' });
  const node = result.spec.root.children[0];
  assert.equal(node.type, 'picker');
  assert.equal(result.localDefaults[node.bind], 'custom-first');
});
