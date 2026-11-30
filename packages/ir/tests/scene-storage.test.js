import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavedScene } from '../contracts/persistence.js';
import { createMemorySavedSceneAdapter, createSavedSceneStore, SAVED_SCENE_RECORD_VERSION } from '../contracts/scene-storage.js';

const catalog = { id: 'test-catalog', revision: 7 };
const textDescriptor = { version: 1, description: 'Text', generation: true, lowering: 'identity', properties: { text: { type: 'string', required: false } }, children: 'none', bindings: {}, events: {}, repeat: false };
const validationContext = { catalog: { limits: { maxDepth: 12, maxNodes: 150 }, has: type => type === 'text', getDescriptor: type => type === 'text' ? textDescriptor : null } };
const scene = () => createSavedScene({ catalog, spec: { version: '1', root: { id: 'root', type: 'text', text: 'hello' } } }, { validationContext });
const make = (extra = {}) => {
  const adapter = createMemorySavedSceneAdapter();
  return { adapter, store: createSavedSceneStore({ adapter, catalog, validationContext, ...extra }) };
};

test('save validates before storage and atomically stages then swaps revisions', async () => {
  const events = [];
  let live = null;
  const adapter = { async transaction(_key, _mode, callback) { return callback({
    read: () => live,
    stage(value) { events.push('stage'); this.pending = value; },
    swap() { events.push('swap'); live = this.pending; },
    delete() { live = null; }, quarantine() {},
  }); } };
  const store = createSavedSceneStore({ adapter, catalog, validationContext });
  assert.deepEqual(await store.save('main', scene()), { key: 'main', revision: 1 });
  assert.deepEqual(events, ['stage', 'swap']);
  assert.equal(JSON.parse(live).format, SAVED_SCENE_RECORD_VERSION);
  assert.deepEqual(await store.save('main', scene(), { expectedRevision: 1 }), { key: 'main', revision: 2 });
  await assert.rejects(store.save('main', scene(), { expectedRevision: 1 }), { code: 'conflict' });
  await assert.rejects(store.save('../bad', scene()), { code: 'invalid_key' });
  await assert.rejects(store.save('large', scene(), { expectedRevision: -1 }), { code: 'invalid_revision' });
});

test('scene resource limits are enforced before the adapter is opened', async () => {
  let opened = false;
  const adapter = { async transaction() { opened = true; throw new Error('must not open'); } };
  const store = createSavedSceneStore({ adapter, catalog, validationContext, limits: { maxBytes: 100 } });
  await assert.rejects(store.save('main', scene()), { code: 'resource_limit' });
  assert.equal(opened, false);
});

test('failed and aborted transactions never publish a staged value', async () => {
  const { adapter, store } = make();
  await store.save('main', scene());
  const before = adapter.inspect('main');
  const controller = new AbortController();
  const wrapping = {
    transaction(key, mode, callback, options) {
      return adapter.transaction(key, mode, async tx => {
        const wrapped = { ...tx, stage: async value => { await tx.stage(value); controller.abort('stop'); } };
        return callback(wrapped);
      }, options);
    },
  };
  const aborted = createSavedSceneStore({ adapter: wrapping, catalog, validationContext });
  await assert.rejects(aborted.save('main', scene(), { signal: controller.signal }), { code: 'aborted' });
  assert.equal(adapter.inspect('main'), before);
});

test('per-key transactions prevent lost updates and optimistic revisions detect conflicts', async () => {
  const { store } = make();
  await store.save('main', scene());
  const results = await Promise.allSettled([
    store.save('main', scene(), { expectedRevision: 1 }),
    store.save('main', scene(), { expectedRevision: 1 }),
  ]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.find(item => item.status === 'rejected').reason.code, 'conflict');
  assert.equal((await store.load('main')).revision, 2);
});

test('corrupt records are quarantined or evicted inside a write transaction', async () => {
  for (const policy of ['quarantine', 'evict']) {
    const adapter = createMemorySavedSceneAdapter();
    await adapter.transaction('bad', 'readwrite', async tx => { await tx.stage('{bad'); await tx.swap(); });
    const store = createSavedSceneStore({ adapter, catalog, validationContext, corruptPolicy: policy });
    await assert.rejects(store.load('bad'), error => error.code === 'corrupt_entry' && error.quarantined === (policy === 'quarantine'));
    assert.equal(adapter.inspect('bad'), null);
    assert.equal(adapter.inspectQuarantine('bad').length, policy === 'quarantine' ? 1 : 0);
  }
});

test('identity mismatches fail closed without silently rewriting the entry', async () => {
  const { adapter, store } = make();
  await store.save('main', scene());
  const raw = adapter.inspect('main');
  const other = createSavedSceneStore({ adapter, catalog: { ...catalog, revision: 8 }, validationContext });
  await assert.rejects(other.load('main'), { code: 'identity_or_scene_mismatch' });
  assert.equal(adapter.inspect('main'), raw);
});

test('invalid current scenes are corruption, while identity drift is not destructive', async () => {
  const { adapter, store } = make();
  const invalid = scene(); invalid.scene.spec.root.type = 'unknown';
  await adapter.transaction('invalid', 'readwrite', async tx => {
    await tx.stage(JSON.stringify({ format: SAVED_SCENE_RECORD_VERSION, revision: 1, scene: invalid })); await tx.swap();
  });
  await assert.rejects(store.load('invalid'), { code: 'corrupt_entry', quarantined: true });
  assert.equal(adapter.inspect('invalid'), null);
  assert.equal(adapter.inspectQuarantine('invalid').length, 1);
});

test('migrations are direct, registered, opt-in, validated, and persisted atomically', async () => {
  const adapter = createMemorySavedSceneAdapter();
  const old = scene(); old.version = 'satsuki-saved-scene/0';
  await adapter.transaction('old', 'readwrite', async tx => { await tx.stage(JSON.stringify({ format: SAVED_SCENE_RECORD_VERSION, revision: 4, scene: old })); await tx.swap(); });
  const store = createSavedSceneStore({ adapter, catalog, validationContext, migrations: [{
    from: 'satsuki-saved-scene/0', to: 'satsuki-saved-scene/1', migrate(value) { return { ...value, version: 'satsuki-saved-scene/1' }; },
  }] });
  await assert.rejects(store.load('old'), { code: 'migration_required' });
  const result = await store.load('old', { migrate: true });
  assert.equal(result.migrated, true); assert.equal(result.revision, 5);
  assert.equal((await store.load('old')).scene.version, 'satsuki-saved-scene/1');
  assert.throws(() => createSavedSceneStore({ adapter, catalog, validationContext, migrations: [{ from: 'x', to: 'x', migrate() {} }] }), TypeError);
  assert.throws(() => createSavedSceneStore({ adapter, catalog, validationContext, migrations: [{ from: 'satsuki-saved-scene/2', to: 'satsuki-saved-scene/1', migrate() {} }] }), /downgrade/);
});

test('a failing migration preserves the source record', async () => {
  const adapter = createMemorySavedSceneAdapter();
  const old = scene(); old.version = 'satsuki-saved-scene/0';
  const raw = JSON.stringify({ format: SAVED_SCENE_RECORD_VERSION, revision: 1, scene: old });
  await adapter.transaction('old', 'readwrite', async tx => { await tx.stage(raw); await tx.swap(); });
  const store = createSavedSceneStore({ adapter, catalog, validationContext, migrations: [{
    from: 'satsuki-saved-scene/0', to: 'satsuki-saved-scene/1', migrate(value) { return { ...value, scene: { spec: null, state: {} }, version: 'satsuki-saved-scene/1' }; },
  }] });
  await assert.rejects(store.load('old', { migrate: true }), { code: 'migration_failed' });
  assert.equal(adapter.inspect('old'), raw);
});

test('quota and availability errors have stable classifications', async () => {
  for (const [name, code] of [['QuotaExceededError', 'quota_exceeded'], ['InvalidStateError', 'unavailable'], ['MysteryError', 'storage_error']]) {
    const adapter = { async transaction() { const error = new Error(name); error.name = name; throw error; } };
    const store = createSavedSceneStore({ adapter, catalog, validationContext });
    await assert.rejects(store.save('main', scene()), { code });
  }
});
