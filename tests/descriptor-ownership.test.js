import test from 'node:test';
import assert from 'node:assert/strict';
import { SatsukiCompiler } from '../packages/compiler/compiler/index.js';
import { validateCapabilitySnapshot } from '../packages/ir/contracts/capabilities.js';
import { sanitizeSpec, validateSpec } from '../packages/ir/contracts/schema.js';
import { buildUIConstraints } from '../packages/inference/inference/ui-constraints.js';
import { createSatsukiPrefixChecker } from '../packages/inference/inference/satsuki-prefix.js';

const property = (type, extra = {}) => ({ type, required: false, ...extra });
const descriptor = ({ properties = {}, children = 'none', bindings = {}, collection }) => ({
  version: 1,
  description: 'Adversarial custom component',
  generation: true,
  lowering: 'identity',
  properties,
  children,
  bindings,
  events: {},
  repeat: false,
  ...(collection ? { collection } : {}),
});

function snapshot(types, bindings = []) {
  return {
    version: 'satsuki-capabilities/1',
    catalogId: 'ownership-kit',
    revision: 1,
    formats: ['satsuki-ast/1', 'satsuki-ir/1'],
    limits: { maxDepth: 12, maxNodes: 100, maxOperations: 10, maxRepeat: 4, maxStringLength: 256, maxResponseBytes: 8192 },
    types,
    bindings,
    actions: {},
  };
}

test('recipe v2 custom caption property is shared by decoder and compiler', () => {
  const capabilities = snapshot({
    stack: descriptor({ children: 'ordered' }),
    caption: descriptor({ properties: { message: property('string') } }),
  });
  const recipes = {
    version: 'satsuki-plan-recipes/2',
    defaultLayout: 'stacked',
    layouts: { stacked: { rootType: 'stack', titleChild: { type: 'caption', property: 'message' } } },
    types: {},
  };
  const plan = { op: 'create', layout: 'stacked', title: 'Custom caption', items: [] };
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, recipes, format: 'satsuki-ir/1' }));
  assert.deepEqual(check(JSON.stringify(plan)), { valid: true, complete: true });

  const transaction = new SatsukiCompiler({ recipes }).compileTransaction(plan, { capabilities, recipes, data: {}, state: {} });
  assert.deepEqual(transaction.spec.root.children.map(({ type, message }) => ({ type, message })), [
    { type: 'caption', message: 'Custom caption' },
  ]);

  const emptyTitle = { ...plan, title: '' };
  assert.equal(check(JSON.stringify(emptyTitle)).complete, true);
  const emptyTransaction = new SatsukiCompiler({ recipes }).compileTransaction(emptyTitle, { capabilities, recipes, data: {}, state: {} });
  assert.equal(emptyTransaction.spec.root.children[0].message, '');
  const nullTitle = { ...plan, title: null };
  assert.equal(check(JSON.stringify(nullTitle)).valid, false);
  assert.throws(
    () => new SatsukiCompiler({ recipes }).compileTransaction(nullTitle, { capabilities, recipes, data: {}, state: {} }),
    (error) => error.code === 'invalid_property' && error.path === 'title',
  );

  const constrainedCapabilities = structuredClone(capabilities);
  constrainedCapabilities.types.caption.properties.message.maxLength = 3;
  const constrainedCheck = createSatsukiPrefixChecker(buildUIConstraints({
    capabilities: constrainedCapabilities, recipes, format: 'satsuki-ir/1',
  }));
  assert.deepEqual(constrainedCheck(JSON.stringify(plan)), { valid: false, complete: false });
  assert.deepEqual(constrainedCheck(JSON.stringify({ ...plan, title: 'Fit' })), { valid: true, complete: true });

  const invalid = structuredClone(recipes);
  invalid.layouts.stacked.titleChild.property = 'text';
  assert.throws(() => buildUIConstraints({ capabilities, recipes: invalid, format: 'satsuki-ir/1' }), /titleChild\.property/);
  assert.throws(
    () => new SatsukiCompiler({ recipes: invalid }).compileTransaction(plan, { capabilities, recipes: invalid, data: {}, state: {} }),
    (error) => error.code === 'unknown_property' && error.path === 'root.items[0].text',
  );
});

test('recipe v1 titleType remains compatible with its historical text property', () => {
  const capabilities = snapshot({
    stack: descriptor({ children: 'ordered' }),
    heading: descriptor({ properties: { text: property('string') } }),
  });
  const recipes = {
    version: 'satsuki-plan-recipes/1',
    defaultLayout: 'stacked',
    layouts: { stacked: { rootType: 'stack', titleType: 'heading' } },
    types: {},
  };
  const plan = { op: 'create', title: 'Legacy caption', items: [] };
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, recipes, format: 'satsuki-ir/1' }));
  assert.equal(check(JSON.stringify(plan)).complete, true);
  const { spec } = new SatsukiCompiler({ recipes }).compileTransaction(plan, { capabilities, recipes, data: {}, state: {} });
  assert.equal(spec.root.children[0].text, 'Legacy caption');
});

test('custom collection metadata owns source, template and whole-item aliases', () => {
  const types = {
    stack: descriptor({ children: 'ordered' }),
    repeater: descriptor({
      properties: { rows: property('string', { format: 'path', required: true }), render: { $ref: 'node', required: true } },
      bindings: { rows: { valueProperty: null, type: 'array', direction: 'read' } },
      collection: { source: 'rows', template: 'render', itemAliases: ['record', 'entry'] },
    }),
    copy: descriptor({
      properties: { content: property('string'), from: property('string', { format: 'path' }) },
      bindings: { from: { valueProperty: 'content', type: 'scalar', direction: 'read' } },
    }),
  };
  const capabilities = snapshot(types, [{ path: 'records', namespace: 'data', type: 'array', writable: false }]);
  assert.deepEqual(validateCapabilitySnapshot(capabilities), { valid: true, errors: [] });
  for (const collection of [
    { source: 'missing', template: 'render', itemAliases: ['record'] },
    { source: 'rows', template: 'missing', itemAliases: ['record'] },
    { source: 'rows', template: 'render', itemAliases: ['record', 'record'] },
    { source: 'rows', template: 'render', itemAliases: null },
  ]) {
    const invalid = structuredClone(capabilities);
    invalid.types.repeater.collection = collection;
    assert.equal(validateCapabilitySnapshot(invalid).valid, false);
  }

  const scene = { version: '1', root: { id: 'root', type: 'stack', children: [
    { id: 'repeat', type: 'repeater', rows: 'records', render: { id: 'copy', type: 'copy', from: 'record' } },
  ] } };
  assert.deepEqual(validateSpec(scene, { capabilities, data: { records: ['alpha'] }, state: {} }), { valid: true, errors: [] });
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, format: 'satsuki-ast/1' }));
  assert.deepEqual(check(JSON.stringify(scene)), { valid: true, complete: true });

  const calls = [];
  const catalog = {
    getDescriptor(type) { return types[type]; },
    get(type) {
      return { descriptor: types[type], sanitize(node, context, helpers, inTemplate) { calls.push([node.type, inTemplate]); } };
    },
  };
  sanitizeSpec(structuredClone(scene), { catalog });
  assert.deepEqual(calls, [['stack', false], ['repeater', false], ['copy', true]]);

  const wrongAlias = structuredClone(scene);
  wrongAlias.root.children[0].render.from = 'item';
  const rejected = validateSpec(wrongAlias, { capabilities, data: { records: ['alpha'] }, state: {} });
  assert.equal(rejected.valid, false);
  assert.match(rejected.errors.join('; '), /unknown binding "item"/);

  const writableCapabilities = structuredClone(capabilities);
  writableCapabilities.types.repeater.bindings.rows.direction = 'readWrite';
  writableCapabilities.bindings = [{ path: 'records', namespace: 'host', type: 'array', writable: true }];
  assert.deepEqual(validateCapabilitySnapshot(writableCapabilities), { valid: true, errors: [] });
  assert.deepEqual(validateSpec(scene, { capabilities: writableCapabilities, data: {}, state: { records: ['alpha'] } }), { valid: true, errors: [] });
  const writableCheck = createSatsukiPrefixChecker(buildUIConstraints({ capabilities: writableCapabilities, format: 'satsuki-ast/1' }));
  assert.deepEqual(writableCheck(JSON.stringify(scene)), { valid: true, complete: true });
});

test('node references without collection metadata do not create item scope', () => {
  const types = {
    portal: descriptor({ properties: { content: { $ref: 'node', required: true } } }),
    copy: descriptor({
      properties: { text: property('string'), source: property('string', { format: 'path' }) },
      bindings: { source: { valueProperty: 'text', type: 'scalar', direction: 'read' } },
    }),
  };
  const capabilities = snapshot(types);
  const scene = { version: '1', root: { id: 'portal', type: 'portal', content: { id: 'copy', type: 'copy', source: 'record' } } };
  assert.equal(validateSpec(scene, { capabilities, data: {}, state: {} }).valid, false);
  const check = createSatsukiPrefixChecker(buildUIConstraints({ capabilities, format: 'satsuki-ast/1' }));
  assert.equal(check(JSON.stringify(scene)).valid, false);

  const globallyBound = snapshot(types, [{ path: 'record', namespace: 'data', type: 'string', writable: false }]);
  const boundScene = structuredClone(scene);
  const boundCheck = createSatsukiPrefixChecker(buildUIConstraints({ capabilities: globallyBound, format: 'satsuki-ast/1' }));
  assert.deepEqual(boundCheck(JSON.stringify(boundScene)), { valid: true, complete: true });
  assert.deepEqual(boundCheck(JSON.stringify(boundScene).slice(0, -1)), { valid: true, complete: false });
});

test('custom property named showIf remains an ordinary descriptor-owned string', () => {
  const capabilities = snapshot({
    custom: descriptor({ properties: { showIf: property('string') } }),
  });
  const scene = { version: '1', root: { id: 'custom', type: 'custom', showIf: 'hello world..' } };
  assert.deepEqual(validateSpec(scene, { capabilities, data: {}, state: {} }), { valid: true, errors: [] });

  const defaultLikeCapabilities = snapshot({
    conditional: descriptor({ properties: { showIf: property('string', { format: 'condition-path' }) } }),
  });
  const conditionalScene = structuredClone(scene);
  conditionalScene.root.type = 'conditional';
  assert.equal(validateSpec(conditionalScene, { capabilities: defaultLikeCapabilities, data: {}, state: {} }).valid, false);
});
