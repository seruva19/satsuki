import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCreateRecipeCall, validateCreateRecipeRegistry } from '@satsuki/ir/contracts/create-recipes.js';
import { expandCreateRecipeCall, parseCreateRecipeCall, parseS0CreateRecipeCall, serializeCreateRecipeCall, serializeS0CreateRecipeCall } from '@satsuki/compiler/compiler/create-recipes.js';
import { SatsukiCompiler } from '@satsuki/compiler';
import { createDefaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import { defaultCreateRecipes } from '@satsuki/components/ui/create-recipes.js';

const call = { version: 'satsuki-create-recipe/1', recipe: 'search-results', params: {
  title: 'Customers', query: 'query', results: 'customers', action: 'search',
} };

test('default create recipes are valid and compact calls round-trip canonically', () => {
  assert.equal(validateCreateRecipeRegistry(defaultCreateRecipes).valid, true);
  assert.deepEqual(parseCreateRecipeCall(serializeCreateRecipeCall(call)), call);
  assert.equal(validateCreateRecipeCall(call, defaultCreateRecipes).valid, true);
});

test('recipe expansion is deterministic, mutation-free and compiles through the existing compiler', () => {
  const before = structuredClone(call);
  const first = expandCreateRecipeCall(call, defaultCreateRecipes);
  assert.deepEqual(first, expandCreateRecipeCall(call, defaultCreateRecipes));
  assert.deepEqual(call, before);
  const catalog = createDefaultCatalog();
  const result = new SatsukiCompiler({ recipes: defaultPlanRecipes }).compileTransaction(first, {
    catalog, recipes: defaultPlanRecipes, format: 'legacy',
    data: { customers: [] }, state: { query: '' }, actions: { search() {} },
  });
  assert.equal(result.spec.root.children[0].text, 'Customers');
  assert.equal(result.spec.root.children[3].bind, 'customers');
});

test('recipe calls reject unknown recipes, parameters, missing values and malformed text', () => {
  for (const candidate of [
    { ...call, recipe: 'unknown' },
    { ...call, params: { ...call.params, extra: true } },
    { ...call, params: { query: 'query', results: 'customers', action: 'search' } },
  ]) assert.equal(validateCreateRecipeCall(candidate, defaultCreateRecipes).valid, false);
  assert.throws(() => parseCreateRecipeCall('R1 search-results []'), /Malformed/);
  assert.throws(() => parseCreateRecipeCall('R1 search-results {"title":"a","title":"b"}'), /Duplicate/);
});

test('focus-preserve S0 recipe owns wrappers and preservation structure', () => {
  const source = 'S0 create recipe="focus-preserve/1" path=["card","accordion"] label="Details" literal="Keep this"\n+ text #focus text="Ready"';
  const parsed = parseS0CreateRecipeCall(source);
  assert.equal(serializeS0CreateRecipeCall(parsed), source);
  const plan = expandCreateRecipeCall(parsed, defaultCreateRecipes);
  assert.equal(plan.layout, 'column');
  assert.equal(plan.items[0].items[0].type, 'accordion');
  assert.equal(plan.items[0].items[0].title, 'Details');
  assert.equal(plan.items[0].items[0].open, true);
  assert.equal(plan.items[0].items[0].items[0].id, 'focus');
  assert.deepEqual(plan.items[1].items.map(node => node.id), ['literal-control', 'preserve-input', 'preserve-action']);
  assert.throws(() => expandCreateRecipeCall('S0 create recipe="focus-preserve/1" path=["accordion"]\n+ text #focus text="Ready"', defaultCreateRecipes), /requires label/);
  assert.throws(() => expandCreateRecipeCall('S0 create recipe="focus-preserve/1" path=["card"] label="Unused"\n+ text #focus text="Ready"', defaultCreateRecipes), /requires path type accordion/);
  assert.throws(() => parseS0CreateRecipeCall('S0 create recipe="focus-preserve/1" path=["card"]\n+ text #a text="A"\n+ text #b text="B"'), /exactly one/);
  assert.throws(() => parseS0CreateRecipeCall('S0 create recipe="focus-preserve/1" path=["card"]\n+ text #other text="A"'), /#focus/);
});
