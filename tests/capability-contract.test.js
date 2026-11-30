import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertJsonData, validateCapabilitySnapshot, validatePropertyValue, freezeCapabilitySnapshot } from '../src/contracts/capabilities.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));

test('shared capability fixture is serializable, valid, detached and deeply frozen', () => {
  assert.deepEqual(validateCapabilitySnapshot(fixture), { valid: true, errors: [] });
  const frozen = freezeCapabilitySnapshot(fixture);
  assert.notEqual(frozen, fixture);
  assert.ok(Object.isFrozen(frozen.types.gauge.properties));
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), fixture);
  assert.throws(() => { frozen.types.gauge.properties.max.maximum = 2; }, TypeError);
});

test('capability boundary rejects unknown fields, invalid defaults and incompatible binding permissions', () => {
  for (const mutate of [
    (snapshot) => { snapshot.magic = true; },
    (snapshot) => { snapshot.types.gauge.properties.max.default = -1; },
    (snapshot) => { snapshot.types.gauge.properties.max.required = true; },
    (snapshot) => { snapshot.bindings[0].writable = true; },
    (snapshot) => { snapshot.bindings.push({ ...snapshot.bindings[0] }); },
    (snapshot) => { snapshot.bindings[0].path = 'uiLocal.hostField'; },
    (snapshot) => { snapshot.types.gauge.properties.value = { type: 'object' }; },
    (snapshot) => { snapshot.limits.maxNodes = 1.5; },
  ]) {
    const candidate = structuredClone(fixture);
    mutate(candidate);
    assert.equal(validateCapabilitySnapshot(candidate).valid, false);
    assert.throws(() => freezeCapabilitySnapshot(candidate), /Invalid capability snapshot/);
  }
});

test('capabilities cannot carry callbacks, DOM-like class instances, cycles or prototype keys', () => {
  const callback = structuredClone(fixture);
  callback.actions.save = { event: 'click', payloadType: { type: 'string' }, callback() {} };
  assert.equal(validateCapabilitySnapshot(callback).valid, false);
  for (const value of [new Date(), new Set(), 1n, Infinity, Number.MAX_SAFE_INTEGER + 1,
    JSON.parse('{"__proto__":{}}'), { get value() { throw new Error('getter executed'); } }]) {
    assert.throws(() => assertJsonData(value), TypeError);
  }
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => assertJsonData(cyclic), /cyclic/);
  const sparse = Array(1);
  assert.throws(() => assertJsonData(sparse), /sparse/);
});

test('generic property checks enforce nested shape, finite values, token format and array items', () => {
  const schema = { type: 'object', properties: {
    label: { type: 'string', required: true, maxLength: 8 },
    values: { type: 'array', items: { type: 'number', minimum: 0 }, maxItems: 2 },
  } };
  assert.deepEqual(validatePropertyValue({ label: 'Load', values: [1, 2] }, schema), []);
  for (const value of [{ values: [] }, { label: 'too-long-label' }, { label: 'Load', values: [-1] },
    { label: 'Load', surprise: true }, { label: 'Load', values: [1, 2, 3] }]) {
    assert.ok(validatePropertyValue(value, schema).length > 0);
  }
  assert.ok(validatePropertyValue('red;display:none', { type: 'string', format: 'token' }).length > 0);
  assert.deepEqual(validatePropertyValue(false, { type: ['string', 'boolean'] }), []);
});
