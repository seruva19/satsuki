import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';

const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));

test('worker constraints are detached plain JSON from a supplied capability snapshot', () => {
  const constraints = buildUIConstraints({ capabilities, format: 'satsuki-ast/1', currentSpec: {
    version: '1', root: { id: 'root', type: 'column', children: [{ id: 'load', type: 'gauge', value: 42 }] },
  } });
  assert.equal(constraints.version, 'satsuki-decoding-constraints/1');
  assert.equal(constraints.format, 'satsuki-ast/1');
  assert.deepEqual(constraints.sceneIds, ['root', 'load']);
  assert.deepEqual(constraints.sceneIndex, [
    { id: 'root', type: 'column', parentId: null, childIds: ['load'], propertyKeys: [] },
    { id: 'load', type: 'gauge', parentId: 'root', childIds: [], propertyKeys: ['value'] },
  ]);
  assert.notEqual(constraints.capabilities, capabilities);
  assert.doesNotThrow(() => structuredClone(constraints));
  assert.deepEqual(JSON.parse(JSON.stringify(constraints)), constraints);
});

test('constraints require explicit valid metadata and never inspect a runtime catalog', () => {
  assert.throws(() => buildUIConstraints(), /Valid capabilities are required/);
  assert.throws(() => buildUIConstraints({ capabilities: { ...capabilities, types: new Set() } }), /Valid capabilities/);
  assert.throws(() => buildUIConstraints({ capabilities, format: 'unknown/1' }), /Unsupported inference format/);
  assert.throws(() => buildUIConstraints({ capabilities, format: 'satsuki-ir/1' }), /Plan recipes are required/);
});
