import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildMessages } from '../compiler/prompt.js';

const fixtureUrl = new URL('./fixtures/capabilities-gauge.json', import.meta.url);

function contract(system) {
  const marker = 'Capabilities=';
  const start = system.indexOf(marker);
  assert.notEqual(start, -1);
  return JSON.parse(system.slice(start + marker.length, -1));
}

function gaugeRecipes() {
  return {
    version: 'satsuki-plan-recipes/1', defaultLayout: 'column',
    layouts: { column: { rootType: 'column' } },
    types: {
      column: { astType: 'column', properties: [], children: 'ordered' },
      gauge: { astType: 'gauge', properties: ['label', 'value', 'max', 'bind'], repeat: true },
    },
  };
}

test('the implicit default profile preserves historical prompt bytes', async () => {
  const capabilities = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  const options = {
    request: 'Create a load gauge', data: { metrics: { load: 42 } }, state: {},
    capabilities, recipes: gaugeRecipes(), format: 'satsuki-model/0',
  };
  const implicit = buildMessages(options);
  const explicit = buildMessages({ ...options, promptProfile: 'default' });
  assert.deepEqual(explicit, implicit);
  assert.equal(createHash('sha256').update(JSON.stringify(implicit)).digest('hex'),
    '94917c10b18623c82d085d9ccd07fc28ab5cf0d60cae16557d3a89a32d753159');
});

test('compact S0 is task-specific while retaining syntax, permissions, and safety limits', async () => {
  const capabilities = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  const payloadType = { type: 'null', required: false };
  capabilities.actions.refresh = { event: 'activate', payloadType };
  const recipes = gaugeRecipes();
  const create = buildMessages({ request: 'Create a load gauge', capabilities, recipes,
    format: 'satsuki-model/0', promptProfile: 'compact-en-v1', capabilityTypes: ['gauge'] });
  assert.match(create[0].content, /Satsuki compact-en\/1/);
  assert.match(create[0].content, /Task=create/);
  assert.match(create[0].content, /\["items"\]=\[\.\.\.\]/);
  assert.doesNotMatch(create[0].content, /set #id field=value/);
  const createContract = contract(create[0].content);
  assert.deepEqual(createContract.limits, capabilities.limits);
  assert.deepEqual(createContract.bindings, capabilities.bindings);
  assert.deepEqual(createContract.actions, [{ name: 'refresh', event: 'activate' }]);
  assert.deepEqual(Object.keys(createContract.types).sort(), ['column', 'gauge']);

  const currentSpec = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'load', type: 'gauge', label: 'Load', value: 4 },
  ] } };
  const editOptions = { request: 'Set the maximum', currentSpec, capabilities, recipes,
    format: 'satsuki-model/0' };
  const edit = buildMessages({ ...editOptions, promptProfile: 'compact-en-v1', capabilityTypes: [] });
  assert.match(edit[0].content, /Task=edit/);
  for (const syntax of ['set #id field=value', 'unset #id ["field"]', 'remove #id', 'move #id', 'add #parent', 'replace #id']) {
    assert.ok(edit[0].content.includes(syntax), syntax);
  }
  assert.deepEqual(Object.keys(contract(edit[0].content).types).sort(), ['column', 'gauge']);
  assert.deepEqual(edit.at(-1), buildMessages(editOptions).at(-1), 'profile changes must not alter user context');
});

test('compact profile rejects unsafe or unsupported selection contracts', async () => {
  const capabilities = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  const recipes = { version: 'satsuki-plan-recipes/1', defaultLayout: 'column',
    layouts: { column: { rootType: 'column' } }, types: {} };
  const base = { request: 'x', capabilities, recipes, format: 'satsuki-model/0' };
  assert.throws(() => buildMessages({ ...base, promptProfile: 'unknown' }), /Unsupported prompt profile/);
  assert.throws(() => buildMessages({ ...base, capabilityTypes: ['gauge'] }), /requires promptProfile/);
  assert.throws(() => buildMessages({ ...base, promptProfile: 'compact-en-v1', capabilityTypes: ['missing'] }), /Unknown compact prompt capability/);
  assert.throws(() => buildMessages({ ...base, promptProfile: 'compact-en-v1', capabilityTypes: ['gauge', 'gauge'] }), /unique non-empty/);
  assert.throws(() => buildMessages({ ...base, promptProfile: 'compact-en-v1', format: 'satsuki-ir/1' }), /does not support format/);
});
