import { parseSavedScene, SAVED_SCENE_VERSION, SavedSceneError } from './persistence.js';

const RECORD_VERSION = 'satsuki-scene-record/1';
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const CORRUPT_RESULT = Symbol('corrupt-result');

export class SavedSceneStorageError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SavedSceneStorageError';
    this.code = code;
    this.key = options.key ?? null;
    this.quarantined = options.quarantined === true;
  }
}

function abortError(key, cause) {
  return new SavedSceneStorageError('aborted', 'Saved-scene storage operation was aborted', { key, cause });
}

function throwIfAborted(signal, key) {
  if (signal?.aborted) throw abortError(key, signal.reason);
}

function classify(error, key) {
  if (error instanceof SavedSceneStorageError) return error;
  if (error?.name === 'AbortError') return abortError(key, error);
  if (error?.name === 'QuotaExceededError') return new SavedSceneStorageError('quota_exceeded', 'Saved-scene storage quota exceeded', { key, cause: error });
  if (error?.name === 'InvalidStateError' || error?.name === 'NotFoundError') return new SavedSceneStorageError('unavailable', 'Saved-scene storage is unavailable', { key, cause: error });
  return new SavedSceneStorageError('storage_error', 'Saved-scene storage operation failed', { key, cause: error });
}

function validateKey(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key)) throw new SavedSceneStorageError('invalid_key', 'Saved-scene key must be 1-256 portable characters', { key: null });
}

function exactRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SavedSceneError('corrupt_record', 'Stored record must be an object');
  const keys = Object.keys(raw);
  if (keys.length !== 3 || !keys.includes('format') || !keys.includes('revision') || !keys.includes('scene')) throw new SavedSceneError('corrupt_record', 'Stored record has unexpected fields');
  if (raw.format !== RECORD_VERSION || !Number.isSafeInteger(raw.revision) || raw.revision < 1) throw new SavedSceneError('corrupt_record', 'Stored record metadata is invalid');
  return raw;
}

function parseRaw(raw, maxBytes) {
  if (typeof raw !== 'string') throw new SavedSceneError('corrupt_record', 'Stored record must be serialized JSON');
  if (new TextEncoder().encode(raw).byteLength > maxBytes) throw new SavedSceneError('resource_limit', 'Stored record exceeds its byte limit');
  try { return exactRecord(JSON.parse(raw)); } catch (error) {
    if (error instanceof SavedSceneError) throw error;
    throw new SavedSceneError('corrupt_record', `Stored record is invalid JSON: ${error.message}`);
  }
}

function validateAdapter(adapter) {
  if (!adapter || typeof adapter.transaction !== 'function') throw new TypeError('Saved-scene adapter must provide transaction(key, mode, callback, options)');
}

function validateTx(tx, write) {
  if (!tx || typeof tx.read !== 'function') throw new TypeError('Saved-scene transaction must provide read()');
  if (write && (typeof tx.stage !== 'function' || typeof tx.swap !== 'function' || typeof tx.delete !== 'function' || typeof tx.quarantine !== 'function')) {
    throw new TypeError('Writable saved-scene transaction must provide stage(), swap(), delete(), and quarantine()');
  }
}

/**
 * A storage-independent, fail-closed saved-scene repository. Adapters own the
 * physical transaction and must make its commit atomic. A save is always
 * stage-then-swap; the repository never writes the live value directly.
 */
export function createSavedSceneStore({
  adapter,
  catalog,
  model = null,
  validationContext = {},
  limits = {},
  migrations = [],
  corruptPolicy = 'quarantine',
} = {}) {
  validateAdapter(adapter);
  if (!catalog) throw new TypeError('catalog identity is required');
  if (!['quarantine', 'evict'].includes(corruptPolicy)) throw new TypeError("corruptPolicy must be 'quarantine' or 'evict'");
  const migrationMap = new Map();
  const targetRevision = Number(SAVED_SCENE_VERSION.match(/\/(\d+)$/)?.[1]);
  for (const item of migrations) {
    const sourceRevision = typeof item?.from === 'string' ? Number(item.from.match(/^satsuki-saved-scene\/(\d+)$/)?.[1]) : NaN;
    if (!item || typeof item.from !== 'string' || item.to !== SAVED_SCENE_VERSION || typeof item.migrate !== 'function' || item.from === item.to || migrationMap.has(item.from)) {
      throw new TypeError('Each migration must be a unique direct { from, to: SAVED_SCENE_VERSION, migrate } entry');
    }
    if (!Number.isSafeInteger(sourceRevision) || sourceRevision >= targetRevision) throw new TypeError('Migration sources must be older saved-scene versions; downgrade and future-version migrations are forbidden');
    migrationMap.set(item.from, item.migrate);
  }
  const parseOptions = { ...limits, catalog, model, validationContext };
  const recordMaxBytes = (limits.maxBytes ?? 1_048_576) + 4096;

  async function transaction(key, mode, callback, signal) {
    validateKey(key); throwIfAborted(signal, key);
    try {
      return await adapter.transaction(key, mode, async tx => {
        validateTx(tx, mode === 'readwrite');
        throwIfAborted(signal, key);
        const result = await callback(tx);
        throwIfAborted(signal, key);
        return result;
      }, { signal });
    } catch (error) { throw classify(error, key); }
  }

  async function quarantine(tx, key, raw, reason) {
    if (corruptPolicy === 'quarantine') await tx.quarantine(raw, { reason, timestamp: new Date().toISOString() });
    await tx.delete();
    return { [CORRUPT_RESULT]: true, key };
  }

  function finish(result, key) {
    if (result?.[CORRUPT_RESULT]) throw new SavedSceneStorageError('corrupt_entry', 'Stored scene failed validation and was removed', { key, quarantined: corruptPolicy === 'quarantine' });
    return result;
  }

  return Object.freeze({
    async save(key, scene, { signal, expectedRevision } = {}) {
      const checked = parseSavedScene(scene, parseOptions);
      if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) throw new SavedSceneStorageError('invalid_revision', 'expectedRevision must be a non-negative safe integer', { key });
      return finish(await transaction(key, 'readwrite', async tx => {
        const raw = await tx.read();
        let currentRevision = 0;
        if (raw !== null && raw !== undefined) {
          try { currentRevision = parseRaw(raw, recordMaxBytes).revision; } catch (error) { return quarantine(tx, key, raw, error.code ?? 'corrupt_record'); }
        }
        if (expectedRevision !== undefined && expectedRevision !== currentRevision) throw new SavedSceneStorageError('conflict', 'Saved scene revision changed', { key });
        const revision = currentRevision + 1;
        const serialized = JSON.stringify({ format: RECORD_VERSION, revision, scene: checked });
        await tx.stage(serialized);
        throwIfAborted(signal, key);
        await tx.swap();
        return Object.freeze({ key, revision });
      }, signal), key);
    },

    async load(key, { signal, migrate = false } = {}) {
      // Loads use a writable transaction so malformed physical records can be
      // quarantined and removed atomically. A valid record is never rewritten
      // unless migration was explicitly requested.
      return finish(await transaction(key, 'readwrite', async tx => {
        const raw = await tx.read();
        if (raw === null || raw === undefined) return null;
        let record;
        try { record = parseRaw(raw, recordMaxBytes); } catch (error) {
          return quarantine(tx, key, raw, error.code ?? 'corrupt_record');
        }
        let value = record.scene;
        let wasMigrated = false;
        if (value?.version !== SAVED_SCENE_VERSION) {
          if (!migrate) throw new SavedSceneStorageError('migration_required', 'Stored scene requires an explicit migration', { key });
          const migrateFn = migrationMap.get(value?.version);
          if (!migrateFn) throw new SavedSceneStorageError('unsupported_version', 'No direct migration is registered for the stored scene version', { key });
          try { value = await migrateFn(structuredClone(value), Object.freeze({ from: value.version, to: SAVED_SCENE_VERSION, key })); }
          catch (error) { throw new SavedSceneStorageError('migration_failed', 'Saved-scene migration failed', { key, cause: error }); }
          wasMigrated = true;
        }
        let scene;
        try { scene = parseSavedScene(value, parseOptions); } catch (error) {
          if (wasMigrated) throw new SavedSceneStorageError('migration_failed', 'Migrated scene failed current validation', { key, cause: error });
          if (error.code === 'catalog_mismatch' || error.code === 'model_mismatch') throw new SavedSceneStorageError('identity_or_scene_mismatch', 'Stored scene does not match the active catalog or model identity', { key, cause: error });
          return quarantine(tx, key, raw, error.code ?? 'invalid_scene');
        }
        if (wasMigrated) {
          const revision = record.revision + 1;
          await tx.stage(JSON.stringify({ format: RECORD_VERSION, revision, scene }));
          throwIfAborted(signal, key);
          await tx.swap();
          return Object.freeze({ scene, revision, migrated: true });
        }
        return Object.freeze({ scene, revision: record.revision, migrated: false });
      }, signal), key);
    },

    async delete(key, { signal, expectedRevision } = {}) {
      if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) throw new SavedSceneStorageError('invalid_revision', 'expectedRevision must be a non-negative safe integer', { key });
      return finish(await transaction(key, 'readwrite', async tx => {
        const raw = await tx.read();
        if (raw === null || raw === undefined) return false;
        let revision;
        try { revision = parseRaw(raw, recordMaxBytes).revision; } catch (error) { return quarantine(tx, key, raw, error.code ?? 'corrupt_record'); }
        if (expectedRevision !== undefined && expectedRevision !== revision) throw new SavedSceneStorageError('conflict', 'Saved scene revision changed', { key });
        await tx.delete();
        return true;
      }, signal), key);
    },
  });
}

/** CPU reference adapter. Transactions serialize per key and commit a cloned
 * working set only after the callback succeeds. */
export function createMemorySavedSceneAdapter() {
  const live = new Map();
  const quarantine = new Map();
  const tails = new Map();
  async function enqueue(key, operation) {
    const previous = tails.get(key) ?? Promise.resolve();
    let release;
    const next = new Promise(resolve => { release = resolve; });
    const tail = previous.then(() => next);
    tails.set(key, tail);
    await previous;
    try { return await operation(); } finally { release(); if (tails.get(key) === tail) tails.delete(key); }
  }
  return Object.freeze({
    async transaction(key, mode, callback, { signal } = {}) {
      return enqueue(key, async () => {
        throwIfAborted(signal, key);
        let working = live.get(key) ?? null;
        let staged;
        let changed = false;
        const quarantined = [];
        const tx = {
          async read() { return working; },
          async stage(value) { if (mode !== 'readwrite') throw new Error('readonly transaction'); staged = value; },
          async swap() { if (mode !== 'readwrite' || staged === undefined) throw new Error('Nothing staged'); working = staged; staged = undefined; changed = true; },
          async delete() { if (mode !== 'readwrite') throw new Error('readonly transaction'); working = null; changed = true; },
          async quarantine(raw, metadata) { if (mode !== 'readwrite') throw new Error('readonly transaction'); quarantined.push({ raw, metadata: structuredClone(metadata) }); },
        };
        const result = await callback(tx);
        throwIfAborted(signal, key);
        if (mode === 'readwrite') {
          if (changed) working === null ? live.delete(key) : live.set(key, working);
          if (quarantined.length) quarantine.set(key, [...(quarantine.get(key) ?? []), ...quarantined]);
        }
        return result;
      });
    },
    inspect(key) { return live.get(key) ?? null; },
    inspectQuarantine(key) { return structuredClone(quarantine.get(key) ?? []); },
  });
}

export { RECORD_VERSION as SAVED_SCENE_RECORD_VERSION };
