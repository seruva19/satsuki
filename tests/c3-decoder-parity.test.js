import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDefaultCatalog } from '../packages/facade/library/index.js';
import { buildCapabilitySnapshot } from '../packages/facade/library/capabilities.js';
import { defaultPlanRecipes } from '../packages/components/ui/plan-recipes.js';
import { SatsukiCompiler } from '../packages/compiler/compiler/index.js';
import { validateSpec } from '../packages/ir/contracts/schema.js';
import { buildUIConstraints } from '../packages/inference/inference/ui-constraints.js';
import { createSatsukiPrefixChecker } from '../packages/inference/inference/satsuki-prefix.js';

const gaugeDescriptor = JSON.parse(await readFile(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8')).types.gauge;
const catalog = createDefaultCatalog();
catalog.register('gauge', { properties: ['label', 'value', 'max', 'bind'], descriptor: gaugeDescriptor, mount() {} });
const state = {};
const data = { metrics: { load: 42 } };
const actions = {};
const capabilities = buildCapabilitySnapshot({ catalog, state, data, actions });
const context = { catalog, capabilities, state, data, actions, recipes: defaultPlanRecipes };
const compiler = new SatsukiCompiler();
const plan = { op: 'create', layout: 'column', items: [{ type: 'gauge', label: 'Load', bind: 'metrics.load', max: 100 }] };
const constraints = buildUIConstraints({ capabilities, format: 'satsuki-ir/1', recipes: defaultPlanRecipes });
const checker = createSatsukiPrefixChecker(constraints);

function completed(text) { return checker(text).valid && checker(text).complete; }
function compilerAccepts(text) {
  try { return Boolean(compiler.compileTransaction(text, context)); } catch { return false; }
}
function validatorAccepts(text) {
  try {
    const tx = compiler.compileTransaction(text, context);
    return validateSpec(tx.spec, context).valid;
  } catch { return false; }
}

test('C3 custom catalog completed-output acceptance agrees across decoder, compiler and validator', () => {
  const fixtures = [
    ['valid custom enum/property/binding', JSON.stringify(plan), true],
    ['unknown type', JSON.stringify({ ...plan, items: [{ type: 'invented' }] }), false],
    ['unknown property', JSON.stringify({ ...plan, items: [{ ...plan.items[0], invented: true }] }), false],
    ['invalid enum', JSON.stringify({ ...plan, items: [{ ...plan.items[0], max: 'many' }] }), false],
    ['unknown binding', JSON.stringify({ ...plan, items: [{ ...plan.items[0], bind: 'metrics.missing' }] }), false],
    ['duplicate property key', '{"op":"create","op":"edit","actions":[]}', false],
  ];
  for (const [name, text, expected] of fixtures) {
    assert.equal(completed(text), expected, `${name}: decoder`);
    assert.equal(compilerAccepts(text), expected, `${name}: compiler`);
    assert.equal(validatorAccepts(text), expected, `${name}: validator`);
  }
});

test('C3 descriptor limits have the same canonical outcome', () => {
  for (const [name, value] of [['maxNodes', 1], ['maxDepth', 1], ['maxResponseBytes', 20]]) {
    const limited = structuredClone(capabilities);
    limited.limits[name] = value;
    const localContext = { ...context, capabilities: limited };
    const text = JSON.stringify(plan);
    const localChecker = createSatsukiPrefixChecker(buildUIConstraints({ capabilities: limited, format: 'satsuki-ir/1', recipes: defaultPlanRecipes }));
    assert.equal(localChecker(text).valid, false, `${name}: decoder`);
    assert.throws(() => compiler.compileTransaction(text, localContext), undefined, `${name}: compiler`);
  }

  const repeated = { op: 'create', layout: 'column', title: 'Repeated', items: [
    { type: 'button', label: 'Run', repeat: 3 },
  ] };
  const repeatLimited = structuredClone(capabilities);
  repeatLimited.limits.maxNodes = 4; // layout root + title + three expanded buttons = five
  const repeatText = JSON.stringify(repeated);
  const repeatChecker = createSatsukiPrefixChecker(buildUIConstraints({ capabilities: repeatLimited, format: 'satsuki-ir/1', recipes: defaultPlanRecipes }));
  assert.equal(repeatChecker(repeatText).valid, false, 'expanded repeats, generated root and title count toward maxNodes');
  assert.throws(() => compiler.compileTransaction(repeatText, { ...context, capabilities: repeatLimited }), { code: 'resource_limit' });
});

