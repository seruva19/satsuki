import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freezeCapabilitySnapshot, validateCapabilitySnapshot, resolveCapabilityBinding } from '../src/contracts/capabilities.js';
import { validateSpec } from '../src/contracts/schema.js';
import { SatsukiCompiler } from '../src/compiler/index.js';
import { createSatsukiPrefixChecker } from '../src/inference/satsuki-prefix.js';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';
import { buildMessages } from '../src/compiler/prompt.js';
import { buildCapabilitySnapshot } from '../src/library/capabilities.js';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url)));
function setup(dataType = 'number', hostType = 'string') {
  const caps = structuredClone(fixture);
  caps.types['d.root'] = caps.types.column; delete caps.types.column;
  for (const [name, direction, type] of [['display','read','number'], ['editor','readWrite','string']]) {
    caps.types[name] = { ...structuredClone(caps.types.gauge), properties: { value: { type, required: false } }, bindings: { bind: { valueProperty: 'value', type, direction } } };
  }
  delete caps.types.gauge;
  caps.bindings = [{ path: 'status', namespace: 'host', type: hostType, writable: true }, { path: 'status', namespace: 'data', type: dataType, writable: false }];
  return caps;
}
const spec = (type, path = 'status') => ({ version: '1', root: { id: 'root', type: 'd.root', children: [{ id: 'value', type, bind: path }] } });
const plan = (type, path = 'status') => ({ op: 'create', layout: 'd.root', items: [{ type, bind: path }] });
const check = (caps) => createSatsukiPrefixChecker(buildUIConstraints({ capabilities: caps, format: 'satsuki-ast/1' }));
test('same path across scopes stays immutable and read/write resolution follows V1 direction', () => {
  const original = setup(); const caps = freezeCapabilitySnapshot(original);
  assert.equal(caps.bindings.length, 2); assert.ok(Object.isFrozen(caps.bindings[0]));
  assert.equal(resolveCapabilityBinding(caps, 'status', 'read').namespace, 'data');
  assert.equal(resolveCapabilityBinding(caps, 'status', 'readWrite').namespace, 'host');
  const messages = buildMessages({ request: 'Show status', capabilities: caps, format: 'satsuki-ast/1' });
  assert.ok(messages[0].content.includes(JSON.stringify(caps.bindings)));
  const context = { capabilities: caps, data: { status: 3 }, state: { status: 'ready' } };
  for (const type of ['display','editor']) {
    assert.equal(validateSpec(spec(type), context).valid, true);
    const text = JSON.stringify(spec(type));
    for (let n = 0; n <= text.length; n++) assert.equal(check(caps)(text.slice(0,n)).valid, true, text.slice(0,n));
    assert.equal(new SatsukiCompiler({ recipes: { version: 'satsuki-plan-recipes/1', defaultLayout: 'd.root', layouts: { 'd.root': { rootType: 'd.root' } }, types: {} } }).compileTransaction(plan(type), context).spec.root.children[0].bind, 'status');
  }
  const built = buildCapabilitySnapshot({ catalog: { snapshot: (options) => freezeCapabilitySnapshot({ ...original, ...options }) }, data: context.data, state: context.state });
  assert.equal(built.bindings.filter((b) => b.path === 'status').length, 2);
});
test('same namespace duplicates and reserved local aliases reject', () => {
  for (const change of [c => c.bindings.push({...c.bindings[0]}), c => c.bindings[0].path = 'uiLocal.value']) {
    const c = setup(); change(c); assert.equal(validateCapabilitySnapshot(c).valid, false);
  }
});
test('scope selection cannot bypass shadowing, readonly permissions or unknown declarations', () => {
  for (const [caps, type, path] of [[setup('string','number'),'display','status'], [setup(),'editor','missing'], [setup(),'editor','status']]) {
    if (type === 'editor' && path === 'status') caps.bindings[0].writable = false;
    const context = { capabilities: caps, data: { status: 'data', missing: 'runtime only' }, state: { status: 3, missing: 'runtime only' } };
    assert.equal(validateSpec(spec(type,path), context).valid, false);
    assert.equal(check(caps)(JSON.stringify(spec(type,path))).valid, false);
    assert.throws(() => new SatsukiCompiler({ recipes: { version: 'satsuki-plan-recipes/1', defaultLayout: 'd.root', layouts: { 'd.root': { rootType: 'd.root' } }, types: {} } }).compileTransaction(plan(type,path), context));
  }
  const dataOnly = setup(); dataOnly.bindings = dataOnly.bindings.filter(b => b.namespace === 'data');
  assert.equal(validateSpec(spec('editor'), { capabilities: dataOnly }).valid, false);
  assert.throws(() => new SatsukiCompiler({ recipes: { version: 'satsuki-plan-recipes/1', defaultLayout: 'd.root', layouts: { 'd.root': { rootType: 'd.root' } }, types: {} } }).compileTransaction(plan('editor'), { capabilities: dataOnly }));
});


