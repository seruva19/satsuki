import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavedScene } from '@satsuki/ir/contracts/persistence.js';
import { createSavedSceneStore, SAVED_SCENE_RECORD_VERSION, SavedSceneStorageError } from '@satsuki/ir/contracts/scene-storage.js';
import {
  createIndexedDbSavedSceneAdapter,
  INDEXEDDB_SCENE_STORAGE_VERSION,
  INDEXEDDB_SCENE_STORES,
} from '../platform/indexeddb-scene-storage.js';
import { createFakeIndexedDB } from './fake-indexeddb.js';

const catalog = { id: 'test-catalog', revision: 7 };
const textDescriptor = { version: 1, description: 'Text', generation: true, lowering: 'identity', properties: { text: { type: 'string', required: false } }, children: 'none', bindings: {}, events: {}, repeat: false };
const validationContext = { catalog: { limits: { maxDepth: 12, maxNodes: 150 }, has: type => type === 'text', getDescriptor: type => type === 'text' ? textDescriptor : null } };
const scene = text => createSavedScene({ catalog, spec: { version: '1', root: { id: 'root', type: 'text', text } } }, { validationContext });

function setup(name = 'scenes', options = {}) {
  const fake = createFakeIndexedDB();
  const adapter = createIndexedDbSavedSceneAdapter({ ...fake, databaseName: name, ...options });
  const store = createSavedSceneStore({ adapter, catalog, validationContext });
  return { ...fake, adapter, store, name };
}

test('schema upgrade creates isolated live, staging, and quarantine stores', async () => {
  const { adapter, factory, name } = setup();
  await adapter.transaction('main', 'readonly', tx => tx.read());
  assert.equal(INDEXEDDB_SCENE_STORAGE_VERSION, 1);
  assert.deepEqual(factory.storeNames(name).sort(), Object.values(INDEXEDDB_SCENE_STORES).sort());
});

test('save, load, delete, and callback rollback are atomic', async () => {
  const { adapter, store, factory, name } = setup();
  const beforeSaveTransactions = factory.transactionCount(name);
  assert.deepEqual(await store.save('main', scene('one')), { key: 'main', revision: 1 });
  assert.equal(factory.transactionCount(name) - beforeSaveTransactions, 1);
  assert.equal((await store.load('main')).scene.scene.spec.root.text, 'one');
  assert.equal(factory.inspect(name, 'staging').length, 0);

  const before = factory.inspect(name, 'live')[0];
  await assert.rejects(adapter.transaction('main', 'readwrite', async tx => {
    await tx.stage('replacement');
    await tx.swap();
    throw new Error('rollback');
  }), error => error.code === 'storage_error' && error.cause?.message === 'rollback');
  assert.equal(factory.inspect(name, 'live')[0], before);
  assert.equal(factory.inspect(name, 'staging').length, 0);
  assert.equal(await store.delete('main', { expectedRevision: 1 }), true);
  assert.equal(await store.load('main'), null);
});

test('AbortSignal aborts the physical transaction and settles once without publishing', async () => {
  const { adapter, store } = setup();
  await store.save('main', scene('before'));
  const controller = new AbortController();
  let settlements = 0;
  const operation = adapter.transaction('main', 'readwrite', async tx => {
    await tx.stage('after');
    await tx.swap();
    controller.abort('stop');
    await new Promise(resolve => setTimeout(resolve, 5));
  }, { signal: controller.signal }).then(
    () => { settlements += 1; },
    error => { settlements += 1; throw error; },
  );
  await assert.rejects(operation, { code: 'aborted' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(settlements, 1);
  assert.equal((await store.load('main')).scene.scene.spec.root.text, 'before');
});

test('callback errors remain primary when abort also fails keepalive requests', async () => {
  const { adapter } = setup('primary-errors');
  const conflict = new SavedSceneStorageError('conflict', 'expected conflict', { key: 'main' });
  await assert.rejects(adapter.transaction('main', 'readwrite', async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    throw conflict;
  }), error => error === conflict);
  await assert.rejects(adapter.transaction('main', 'readwrite', async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    throw new Error('generic callback failure');
  }), error => error.code === 'storage_error' && error.cause?.message === 'generic callback failure');
});

test('commands issued after external task boundaries run in an active IndexedDB request task', async () => {
  const { adapter, factory, name } = setup('timer-commands');
  await adapter.transaction('main', 'readwrite', async tx => {
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(await tx.read(), null);
    await tx.stage('timer-value');
    await new Promise(resolve => setTimeout(resolve, 5));
    await tx.swap();
  });
  assert.deepEqual(factory.inspect(name, 'live'), ['timer-value']);
  assert.deepEqual(factory.inspect(name, 'staging'), []);
});

test('an unswapped stage aborts and cannot leak into a later swap', async () => {
  const { adapter, factory, name } = setup('stage-leak');
  await assert.rejects(adapter.transaction('main', 'readwrite', async tx => {
    await tx.stage('must-rollback');
  }), error => error.code === 'storage_error' && error.cause?.message === 'Staged saved-scene value was not swapped');
  assert.deepEqual(factory.inspect(name, 'live'), []);
  assert.deepEqual(factory.inspect(name, 'staging'), []);
  await assert.rejects(adapter.transaction('main', 'readwrite', tx => tx.swap()), error => error.code === 'storage_error' && error.cause?.message === 'Nothing staged');
  assert.deepEqual(factory.inspect(name, 'live'), []);
});

test('a caught command failure aborts earlier writes in the same transaction', async () => {
  const { adapter, factory, name } = setup('caught-command');
  await adapter.transaction('main', 'readwrite', async tx => {
    await tx.stage('before');
    await tx.swap();
  });
  await assert.rejects(adapter.transaction('main', 'readwrite', async tx => {
    await tx.stage('after');
    await tx.swap();
    try { await tx.swap(); } catch (error) { assert.equal(error.message, 'Nothing staged'); }
  }), error => error.code === 'storage_error' && error.cause?.message === 'Nothing staged');
  assert.deepEqual(factory.inspect(name, 'live'), ['before']);
  assert.deepEqual(factory.inspect(name, 'staging'), []);
  adapter.close();
});

test('quota, unavailable, blocked, and closed adapters use stable classifications', async () => {
  const { factory, store, adapter } = setup();
  factory.failNextWrite();
  await assert.rejects(store.save('main', scene('quota')), { code: 'quota_exceeded' });
  assert.equal(await store.load('main'), null);

  const unavailable = createSavedSceneStore({ adapter: createIndexedDbSavedSceneAdapter({ indexedDB: null }), catalog, validationContext });
  await assert.rejects(unavailable.load('main'), { code: 'unavailable' });

  const blockedFake = createFakeIndexedDB({ blocked: true });
  const blocked = createSavedSceneStore({ adapter: createIndexedDbSavedSceneAdapter({ ...blockedFake, databaseName: 'blocked' }), catalog, validationContext });
  await assert.rejects(blocked.load('main'), { code: 'unavailable' });

  const newerFake = createFakeIndexedDB();
  newerFake.factory.seedVersion('newer', 2);
  const newer = createSavedSceneStore({ adapter: createIndexedDbSavedSceneAdapter({ ...newerFake, databaseName: 'newer' }), catalog, validationContext });
  await assert.rejects(newer.load('main'), { code: 'unavailable' });

  adapter.close();
  await assert.rejects(store.load('main'), { code: 'unavailable' });
});

test('request event target errors retain quota classification', async () => {
  const fake = createFakeIndexedDB({ eventErrorsOnly: true });
  const adapter = createIndexedDbSavedSceneAdapter({ ...fake, databaseName: 'event-error' });
  const store = createSavedSceneStore({ adapter, catalog, validationContext });
  fake.factory.failNextWrite();
  await assert.rejects(store.save('main', scene('quota')), { code: 'quota_exceeded' });
  assert.deepEqual(fake.factory.inspect('event-error', 'live'), []);
  adapter.close();
});

test('abort settles promptly while database open is delayed', async () => {
  const fake = createFakeIndexedDB({ openDelay: 40 });
  const adapter = createIndexedDbSavedSceneAdapter({ ...fake, databaseName: 'slow-open' });
  const controller = new AbortController();
  const operation = adapter.transaction('main', 'readonly', tx => tx.read(), { signal: controller.signal });
  setTimeout(() => controller.abort('stop opening'), 5);
  await assert.rejects(Promise.race([
    operation,
    new Promise((_, reject) => setTimeout(() => reject(new Error('open abort did not settle')), 25)),
  ]), { code: 'aborted' });
  await new Promise(resolve => setTimeout(resolve, 30));
  adapter.close();
});

test('corrupt entries are quarantined atomically with bounded records and metadata', async () => {
  const { adapter, store, factory, name } = setup('quarantine', { maxQuarantineEntries: 2, maxQuarantineRawBytes: 16 });
  for (let index = 0; index < 3; index += 1) {
    const key = 'bad';
    await adapter.transaction(key, 'readwrite', async tx => {
      await tx.stage(`{bad-${index}-${'x'.repeat(40)}`);
      await tx.swap();
    });
    await assert.rejects(store.load(key), { code: 'corrupt_entry', quarantined: true });
  }
  assert.equal(factory.inspect(name, 'live').length, 0);
  const quarantined = factory.inspect(name, 'quarantine');
  assert.equal(quarantined.length, 2);
  assert.ok(quarantined.every(entry => new TextEncoder().encode(entry.raw).byteLength <= 16));
  assert.ok(quarantined.every(entry => entry.rawTruncated === true));
  assert.ok(quarantined.every(entry => entry.metadata.reason.length <= 128 && entry.metadata.timestamp.length <= 64));
});

test('two adapter instances serialize writes and preserve optimistic conflicts', async () => {
  const fake = createFakeIndexedDB();
  const firstAdapter = createIndexedDbSavedSceneAdapter({ ...fake, databaseName: 'shared' });
  const secondAdapter = createIndexedDbSavedSceneAdapter({ ...fake, databaseName: 'shared' });
  const first = createSavedSceneStore({ adapter: firstAdapter, catalog, validationContext });
  const second = createSavedSceneStore({ adapter: secondAdapter, catalog, validationContext });
  await first.save('main', scene('initial'));
  const results = await Promise.allSettled([
    first.save('main', scene('first'), { expectedRevision: 1 }),
    second.save('main', scene('second'), { expectedRevision: 1 }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'conflict');
  assert.equal((await first.load('main')).revision, 2);
  firstAdapter.close();
  secondAdapter.close();
  assert.equal(fake.factory.connectionCount('shared'), 0);
});

test('versionchange closes the connection and a later operation reconnects', async () => {
  const { factory, adapter, store, name } = setup('versionchange');
  await store.save('main', scene('before'));
  assert.equal(factory.connectionCount(name), 1);
  factory.triggerVersionChange(name);
  assert.equal(factory.connectionCount(name), 0);
  assert.equal((await store.load('main')).revision, 1);
  assert.equal(factory.connectionCount(name), 1);
  adapter.close();
});

test('raw record format remains owned by the repository contract', async () => {
  const { store, factory, name } = setup('format');
  await store.save('main', scene('format'));
  assert.equal(JSON.parse(factory.inspect(name, 'live')[0]).format, SAVED_SCENE_RECORD_VERSION);
});
