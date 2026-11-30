import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';
import { createSatsukiPrefixChecker } from '../src/inference/satsuki-prefix.js';

const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));
const recipes = {
  version: 'satsuki-plan-recipes/1', defaultLayout: 'column',
  layouts: {
    column: { rootType: 'column' },
    dashboard: { rootType: 'column' },
    split: { rootType: 'column', arity: 2, ratioProperty: 'weight' },
  },
  types: { gauge: { astType: 'gauge', properties: ['label', 'value', 'max', 'bind'] } },
  legacyAdapter: { typeAliases: { gauges: 'gauge' }, fieldAliases: { children: 'items', count: 'repeat' } },
};
function checker(format, options = {}) {
  return createSatsukiPrefixChecker(buildUIConstraints({ capabilities, recipes, format, ...options }));
}

test('custom gauge has completed-schema parity across AST and Plan IR', () => {
  const ast = { version: '1', root: { id: 'load', type: 'gauge', value: 42, max: 100 } };
  const plan = { op: 'create', layout: 'column', items: [{ type: 'gauge', value: 42, max: 100 }] };
  assert.equal(checker('satsuki-ast/1')(JSON.stringify(ast)).complete, true);
  assert.equal(checker('satsuki-ir/1')(JSON.stringify(plan)).complete, true);
  plan.items[0].max = 0;
  assert.equal(checker('satsuki-ir/1')(JSON.stringify(plan)).valid, false);
});

test('Plan IR layouts come only from supplied recipes and enforce declared topology', () => {
  const check = checker('satsuki-ir/1');
  const gauge = { type: 'gauge', value: 1 };
  assert.equal(check(JSON.stringify({ op: 'create', layout: 'dashboard', items: [gauge] })).complete, true);
  assert.equal(check(JSON.stringify({ op: 'create', layout: 'missing', items: [gauge] })).valid, false);
  assert.equal(check(JSON.stringify({ op: 'create', layout: 'split', ratio: [1, 2], items: [gauge, gauge] })).complete, true);
  assert.equal(check(JSON.stringify({ op: 'create', layout: 'split', ratio: [1], items: [gauge] })).valid, false);
  assert.equal(check(JSON.stringify({ op: 'create', layout: 'column', columns: 2, items: [gauge] })).valid, false);
});

test('legacy type aliases require explicit compatibility mode', () => {
  const plan = JSON.stringify({ op: 'create', layout: 'column', items: [{ type: 'gauges', value: 1 }] });
  assert.equal(checker('satsuki-ir/1')(plan).valid, false);
  assert.equal(checker('satsuki-ir/1', { legacy: true })(plan).complete, true);
});

test('canonical response validates catalog identity, refusal fields and scene candidates', () => {
  const currentSpec = { version: '1', root: { id: 'root', type: 'column', children: [{ id: 'load', type: 'gauge', value: 42 }] } };
  const check = checker('satsuki-response/1', { currentSpec });
  const unsupported = { version: 'satsuki-response/1', kind: 'unsupported', catalog: { id: 'gauge-fixture', revision: 1 }, reason: 'Unavailable' };
  const ambiguous = { version: 'satsuki-response/1', kind: 'ambiguous', catalog: { id: 'gauge-fixture', revision: 1 }, question: 'Which item?', candidates: ['load'] };
  assert.equal(check(JSON.stringify(unsupported)).complete, true);
  assert.equal(check(JSON.stringify(ambiguous)).complete, true);
  ambiguous.candidates = ['removed'];
  assert.equal(check(JSON.stringify(ambiguous)).valid, false);
  unsupported.catalog.revision = 2;
  assert.equal(check(JSON.stringify(unsupported)).valid, false);
});

test('canonical typed edit derives set-property vocabulary from the target descriptor', () => {
  const currentSpec = { version: '1', root: { id: 'load', type: 'gauge', value: 42 } };
  const check = checker('satsuki-response/1', { currentSpec });
  const response = { version: 'satsuki-response/1', kind: 'edit', catalog: { id: 'gauge-fixture', revision: 1 },
    plan: { op: 'edit', actions: [{ action: 'set', target: { type: 'gauge', cardinality: 'one' }, props: { max: 75 } }] } };
  assert.equal(check(JSON.stringify(response)).complete, true);
  response.plan.actions[0].props = { text: 'invented' };
  assert.equal(check(JSON.stringify(response)).valid, false);
});

test('strict edit envelope validates node properties, containers, anchors and known IDs', () => {
  const currentSpec = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'load', type: 'gauge', value: 42 },
  ] } };
  const check = checker('satsuki-edit/1', { currentSpec });
  const envelope = { version: 'satsuki-edit/1', ops: [{ op: 'set', id: 'load', props: { max: 75 } }] };
  assert.equal(check(JSON.stringify(envelope)).complete, true);
  envelope.ops[0].props = { text: 'unknown' };
  assert.equal(check(JSON.stringify(envelope)).valid, false);
  envelope.ops = [{ op: 'move', id: 'load', parentId: 'root', beforeId: 'missing' }];
  assert.equal(check(JSON.stringify(envelope)).valid, false);
  envelope.ops = [{ op: 'insert', parentId: 'load', node: { id: 'next', type: 'gauge', value: 1 } }];
  assert.equal(check(JSON.stringify(envelope)).valid, false);
});
