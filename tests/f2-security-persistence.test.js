import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavedScene, parseSavedScene, SAVED_SCENE_VERSION } from '@satsuki/ir/contracts/persistence.js';
import { validateSpec } from '../src/library/index.js';
import { defaultCatalog } from '../src/ui/catalog.js';
import { JSDOM } from 'jsdom';
import { createRenderer } from '../src/library/index.js';

const catalogIdentity = { id: defaultCatalog.catalogId, revision: defaultCatalog.revision };
const spec = { version: '1', root: { id: 'root', type: 'text', text: 'safe' } };

test('resource properties reject active schemes and obey an explicit host origin policy', () => {
  for (const src of ['javascript:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>', 'file:///secret', '//evil.test/a.png']) {
    const checked = validateSpec({ version: '1', root: { id: 'a', type: 'avatar', name: 'A', src } });
    assert.equal(checked.valid, false, src);
    assert.match(checked.errors.join('\n'), /unsafe resource URL|resource policy/);
  }
  const accepted = validateSpec({ version: '1', root: { id: 'a', type: 'avatar', src: '/a.png' } }, {
    resourcePolicy: { baseUrl: 'https://app.test/', allowedOrigins: ['https://app.test'] },
  });
  assert.equal(accepted.valid, true, accepted.errors.join('\n'));
  const external = validateSpec({ version: '1', root: { id: 'a', type: 'avatar', src: 'https://cdn.test/a.png' } }, {
    resourcePolicy: { baseUrl: 'https://app.test/', allowedOrigins: ['https://app.test'] },
  });
  assert.equal(external.valid, false);
  assert.match(external.errors.join('\n'), /resource policy/);
  const credentialed = validateSpec({ version: '1', root: { id: 'a', type: 'avatar', src: 'https://user:pass@app.test/a.png' } }, {
    resourcePolicy: { baseUrl: 'https://app.test/', allowedOrigins: ['https://app.test'] },
  });
  assert.equal(credentialed.valid, false);
  const malformedAllowlist = validateSpec({ version: '1', root: { id: 'a', type: 'avatar', src: '/a.png' } }, {
    resourcePolicy: { baseUrl: 'https://app.test/', allowedOrigins: ['https://app.test/path'] },
  });
  assert.equal(malformedAllowlist.valid, false);

  const dom = new JSDOM('<main id="app"></main>', { url: 'https://app.test/' });
  const renderer = createRenderer(dom.window.document.querySelector('#app'), {
    resourcePolicy: { baseUrl: 'https://app.test/', allowedOrigins: ['https://app.test'] },
  });
  assert.throws(() => renderer.render({ version: '1', root: { id: 'a', type: 'avatar', src: 'https://evil.test/a.png' } }), /resource policy/);
  assert.equal(dom.window.document.querySelector('img'), null);
});

test('portable AST limits reject huge strings, collections and nested property values before rendering', () => {
  let checked = validateSpec({ version: '1', root: { id: 'root', type: 'text', text: 'x'.repeat(4097) } });
  assert.equal(checked.valid, false);
  assert.match(checked.errors.join('\n'), /maximum string length/);
  checked = validateSpec({ version: '1', root: { id: 'chart', type: 'chart', data: Array(151).fill(1) } });
  assert.equal(checked.valid, false);
  assert.match(checked.errors.join('\n'), /maximum collection size/);
});

test('saved scenes are versioned, bounded and fail closed on catalog/model drift', () => {
  const model = { key: 'local', revision: 'r1', manifestSha256: 'a'.repeat(64) };
  const saved = createSavedScene({ spec, state: { filter: 'all' }, catalog: catalogIdentity, model }, {
    validationContext: { catalog: defaultCatalog },
  });
  assert.equal(saved.version, SAVED_SCENE_VERSION);
  saved.scene.state.filter = 'mutated-copy';
  const serialized = JSON.stringify(createSavedScene({ spec, state: { filter: 'all' }, catalog: catalogIdentity, model }, {
    validationContext: { catalog: defaultCatalog },
  }));
  assert.equal(parseSavedScene(serialized, { catalog: catalogIdentity, model, validationContext: { catalog: defaultCatalog } }).scene.state.filter, 'all');
  assert.throws(() => parseSavedScene(serialized, { catalog: { ...catalogIdentity, revision: catalogIdentity.revision + 1 }, model, validationContext: { catalog: defaultCatalog } }), { code: 'catalog_mismatch' });
  assert.throws(() => parseSavedScene(serialized, { catalog: catalogIdentity, model: { ...model, revision: 'r2' }, validationContext: { catalog: defaultCatalog } }), { code: 'model_mismatch' });
  const future = JSON.parse(serialized); future.version = 'satsuki-saved-scene/2';
  assert.throws(() => parseSavedScene(future, { catalog: catalogIdentity, model, validationContext: { catalog: defaultCatalog } }), { code: 'unsupported_version' });
  assert.throws(() => parseSavedScene(serialized, { catalog: catalogIdentity, model, validationContext: { catalog: defaultCatalog }, maxBytes: 16 }), { code: 'resource_limit' });
  const objectPayload = JSON.parse(serialized);
  assert.throws(() => parseSavedScene(objectPayload, { catalog: catalogIdentity, model, validationContext: { catalog: defaultCatalog }, maxBytes: 16 }), { code: 'resource_limit' });
  objectPayload.scene.state = { ['x'.repeat(20)]: true };
  assert.throws(() => parseSavedScene(objectPayload, { catalog: catalogIdentity, model, validationContext: { catalog: defaultCatalog }, maxStringLength: 10 }), { code: 'resource_limit' });
  const invalidIdentity = JSON.parse(serialized);
  invalidIdentity.model.manifestSha256 = 'not-a-hash';
  assert.throws(() => parseSavedScene(invalidIdentity, { catalog: catalogIdentity, model: invalidIdentity.model, validationContext: { catalog: defaultCatalog } }), { code: 'invalid_model' });
});

test('saved action references require an explicitly supplied live callback', () => {
  const actionSpec = { version: '1', root: { id: 'b', type: 'button', label: 'Run', action: 'run' } };
  const payload = { version: SAVED_SCENE_VERSION, catalog: catalogIdentity, model: null, scene: { spec: actionSpec, state: {} } };
  const actionDescriptor = defaultCatalog.getDescriptor('button').events.action;
  const capabilities = defaultCatalog.snapshot({ actions: { run: actionDescriptor } });
  assert.throws(() => parseSavedScene(payload, {
    catalog: catalogIdentity,
    validationContext: { catalog: defaultCatalog, capabilities },
  }), { code: 'invalid_scene' });
  assert.equal(parseSavedScene(payload, {
    catalog: catalogIdentity,
    validationContext: { catalog: defaultCatalog, capabilities, actions: { run() {} } },
  }).scene.spec.root.action, 'run');
});

test('saved scenes cannot acquire undeclared actions from persisted names', () => {
  const actionSpec = { version: '1', root: { id: 'b', type: 'button', label: 'Delete', action: 'deleteEverything' } };
  const payload = { version: SAVED_SCENE_VERSION, catalog: catalogIdentity, model: null, scene: { spec: actionSpec, state: {} } };
  assert.throws(() => parseSavedScene(payload, {
    catalog: catalogIdentity,
    validationContext: { catalog: defaultCatalog, actions: {}, actionDescriptors: {} },
  }), { code: 'invalid_scene' });
  assert.equal(Object.prototype.deleteEverything, undefined);
});
