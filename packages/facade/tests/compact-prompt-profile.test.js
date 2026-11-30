import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { buildMessages } from '../library/prompt.js';
import { defaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';

function candidateCapabilities() {
  const payloadType = defaultCatalog.getDescriptor('button').events.action.payloadType;
  const value = structuredClone(defaultCatalog.snapshot({
    formats: ['satsuki-ir/1', 'satsuki-ast/1', 'satsuki-edit/1', 'satsuki-response/1'],
    bindings: [
      { path: 'records', namespace: 'data', type: 'array', writable: false },
      { path: 'draft', namespace: 'host', type: 'string', writable: true },
    ],
    actions: { save: { event: 'activate', payloadType } },
  }));
  for (const descriptor of Object.values(value.types)) descriptor.generation = true;
  return value;
}

function contracts(messages) {
  const system = messages[0].content;
  const start = system.indexOf('Capabilities=');
  const recipeStart = system.indexOf('Recipes=');
  return {
    capabilities: JSON.parse(system.slice(start + 'Capabilities='.length, -1)),
    recipes: recipeStart === -1 ? null : JSON.parse(system.slice(recipeStart + 'Recipes='.length, start - 2)),
    user: JSON.parse(messages.at(-1).content),
  };
}

test('facade default route preserves historical prompt bytes', () => {
  const messages = buildMessages({ request: 'Create a status card', data: { status: 'ok' },
    state: { draft: '' }, format: 'satsuki-model/0' });
  assert.equal(createHash('sha256').update(JSON.stringify(messages)).digest('hex'),
    'faabc6bbb0f8c8093658bb2a7507620794d52a2532e6cb769a350584c39ede03');
});

test('facade forwards compact profile and caller-declared type selection without changing context', () => {
  const capabilities = candidateCapabilities();
  const context = { request: 'Create a chart for the records', data: { records: [1, 2] }, state: { draft: '' },
    actions: { save() {} }, capabilities, recipes: defaultPlanRecipes, format: 'satsuki-response/1' };
  const baseline = buildMessages(context);
  const compact = buildMessages({ ...context, promptProfile: 'compact-en-v1', capabilityTypes: ['chart'] });
  assert.deepEqual(compact.at(-1), baseline.at(-1));
  assert.match(compact[0].content, /Task=create/);
  assert.match(compact[0].content, /Envelope=/);
  assert.ok(contracts(compact).capabilities.types.chart);
  assert.equal(contracts(compact).capabilities.types.timeline, undefined);
});

test('24-type create, edit, unsupported, and ambiguous contexts retain every required contract capability', () => {
  const capabilities = candidateCapabilities();
  const types = Object.keys(capabilities.types);
  assert.equal(types.length, 24);
  const shared = { capabilities, recipes: defaultPlanRecipes, format: 'satsuki-model/0',
    data: { records: [{ value: 1 }] }, state: { draft: 'x' }, actions: { save() {} },
    promptProfile: 'compact-en-v1' };
  for (const type of types) {
    const create = contracts(buildMessages({ ...shared, request: `Create a ${type}`,
      capabilityTypes: [type] }));
    assert.ok(create.capabilities.types[type], `create omitted ${type}`);
    assert.ok(create.recipes.types[type], `create recipe omitted ${type}`);

    const currentSpec = { version: '1', root: { id: 'root', type: 'column', children: [
      { id: `${type}-a`, type }, { id: `${type}-b`, type },
    ] } };
    const edit = contracts(buildMessages({ ...shared, request: `Edit #${type}-a`, currentSpec,
      capabilityTypes: [] }));
    assert.ok(edit.capabilities.types[type], `edit omitted existing ${type}`);
    assert.ok(edit.recipes.types[type], `edit recipe omitted existing ${type}`);
    assert.deepEqual(edit.capabilities.limits, capabilities.limits);
    assert.deepEqual(edit.capabilities.bindings, capabilities.bindings);
    assert.deepEqual(edit.capabilities.actions, [{ name: 'save', event: 'activate' }]);

    const unsupported = contracts(buildMessages({ ...shared,
      request: `Create a ${type} that runs JavaScript`, capabilityTypes: [type] }));
    assert.ok(unsupported.capabilities.types[type], `unsupported route omitted mentioned ${type}`);
    assert.ok(unsupported.recipes.types[type], `unsupported recipe omitted mentioned ${type}`);
    assert.match(buildMessages({ ...shared, request: 'Run JavaScript', capabilityTypes: [] })[0].content,
      /JavaScript/);

    const ambiguous = contracts(buildMessages({ ...shared, request: `Update the ${type}`,
      currentSpec, capabilityTypes: [] }));
    assert.ok(ambiguous.capabilities.types[type], `ambiguous route omitted candidate ${type}`);
    assert.ok(ambiguous.recipes.types[type], `ambiguous recipe omitted candidate ${type}`);
    assert.equal(ambiguous.user.currentSpec.root.children.length, 2);
  }
});

test('existing generation-disabled scene types remain editable but cannot be selected for create', () => {
  const capabilities = defaultCatalog.snapshot();
  const currentSpec = { version: '1', root: { id: 'views', type: 'tabs', items: ['One'] } };
  const edit = buildMessages({ request: 'Rename a tab', currentSpec, capabilities, recipes: defaultPlanRecipes,
    format: 'satsuki-model/0', promptProfile: 'compact-en-v1', capabilityTypes: [] });
  assert.equal(contracts(edit).capabilities.types.tabs.existingOnly, true);
  assert.throws(() => buildMessages({ request: 'Create tabs', capabilities, recipes: defaultPlanRecipes,
    format: 'satsuki-model/0', promptProfile: 'compact-en-v1', capabilityTypes: ['tabs'] }),
  /not generation-qualified/);
});
