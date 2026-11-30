import test from 'node:test';
import assert from 'node:assert/strict';
import { ComponentCatalog } from '../src/core/catalog.js';
import { sanitizeSpec, validateSpec } from '../src/core/schema.js';
import { defaultCatalog } from '../src/ui/catalog.js';
import { SATSUKI_EVENT_PAYLOAD_SCHEMA } from '@satsuki/ir/contracts/events.js';

test('default descriptors survive JSON and structured-clone snapshot transport', () => {
  const snapshot = defaultCatalog.snapshot();
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
  assert.deepEqual(structuredClone(snapshot), snapshot);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(snapshot.types.list.properties.itemTemplate.$ref, 'node');
  assert.equal(snapshot.types.list.bindings.bind.valueProperty, null);
  assert.equal(snapshot.types.button.events.action.event, 'activate');
  assert.equal(snapshot.types.button.repeat, true);
  assert.equal(snapshot.types.text.repeat, false);
});

test('one descriptor drives strict properties, bindings, events and recursive templates', () => {
  const capabilities = defaultCatalog.snapshot({
    bindings: [
      { path: 'records', namespace: 'data', type: 'array', writable: false },
      { path: 'selected', namespace: 'host', type: 'string', writable: true },
    ],
    actions: { choose: { event: 'activate', payloadType: structuredClone(SATSUKI_EVENT_PAYLOAD_SCHEMA) } },
  });
  const context = {
    capabilities,
    data: { records: [{ name: 'Alpha', score: 3 }] },
    state: { selected: 'Alpha' },
    actions: { choose() {} },
  };
  const scene = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'records', type: 'list', bind: 'records', itemTemplate: { id: 'name', type: 'text', bind: 'name' } },
    { id: 'choice', type: 'select', label: 'Choice', options: ['Alpha'], bind: 'selected', action: 'choose' },
  ] } };
  assert.deepEqual(validateSpec(scene, context), { valid: true, errors: [] });
  const invalid = structuredClone(scene);
  invalid.root.children[1].onclick = 'choose()';
  invalid.root.children[1].action = 'missing';
  const result = validateSpec(invalid, context);
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /onclick: unknown property/);
  assert.match(result.errors.join('\n'), /unknown action/);
});

test('catalog registration preserves executable validators and excludes metadata-free adapters from snapshots', () => {
  const catalog = defaultCatalog.clone();
  catalog.register('manual', {
    properties: ['value'],
    mount() {},
    validate(node) { return typeof node.value === 'string' ? [] : ['value must be a string']; },
  });
  assert.equal(catalog.snapshot().types.manual, undefined);
  const result = validateSpec({ version: '1', root: { id: 'm', type: 'manual', value: 2 } }, { catalog });
  assert.match(result.errors.join('\n'), /value must be a string/);
});

test('kit-owned sanitization retains numeric coercion, id repair and action filtering', () => {
  const scene = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'field', type: 'slider', min: '100', max: '0', step: '5', bind: 'missing', action: 'missing' },
    { id: 'field', type: 'text', label: 42 },
  ] } };
  sanitizeSpec(scene, { catalog: defaultCatalog, data: {}, state: {}, actions: {} });
  assert.deepEqual(scene.root.children.map((node) => node.id), ['field', 'field-2']);
  assert.deepEqual(scene.root.children[0], { id: 'field', type: 'slider', min: 0, max: 100, step: 5 });
  assert.equal(scene.root.children[1].text, '42');
});

test('catalog rejects adapter and descriptor property drift', () => {
  const catalog = new ComponentCatalog();
  assert.throws(() => catalog.register('gauge', { properties: ['value'], mount() {} }, {
    version: 1, description: 'Gauge', generation: true, lowering: 'identity', properties: {},
    children: 'none', bindings: {}, events: {}, repeat: false,
  }), /does not declare adapter property/);
});
