import { SavedSceneStorageError } from '@satsuki/ir/contracts/scene-storage.js';

const DATABASE_VERSION = 1;
const DEFAULT_DATABASE_NAME = 'satsuki-saved-scenes';
const DEFAULT_MAX_QUARANTINE_ENTRIES = 5;
const DEFAULT_MAX_QUARANTINE_RAW_BYTES = 1_052_672;
const MAX_REASON_LENGTH = 128;
const MAX_TIMESTAMP_LENGTH = 64;
const STORES = Object.freeze({ live: 'live', staging: 'staging', quarantine: 'quarantine' });

function storageError(code, message, key = null, cause) {
  return new SavedSceneStorageError(code, message, { key, cause });
}

function classify(error, key) {
  if (error instanceof SavedSceneStorageError) return error;
  if (error?.name === 'AbortError') return storageError('aborted', 'Saved-scene storage operation was aborted', key, error);
  if (error?.name === 'QuotaExceededError') return storageError('quota_exceeded', 'Saved-scene storage quota exceeded', key, error);
  if (error?.name === 'InvalidStateError' || error?.name === 'NotFoundError' || error?.name === 'VersionError' || error?.name === 'BlockedError') {
    return storageError('unavailable', 'Saved-scene storage is unavailable', key, error);
  }
  return storageError('storage_error', 'Saved-scene storage operation failed', key, error);
}

function abortCause(signal) {
  const error = new Error('Saved-scene storage operation was aborted', { cause: signal?.reason });
  error.name = 'AbortError';
  return error;
}

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer`);
  return value;
}

function boundedString(value, limit, fallback) {
  const string = typeof value === 'string' ? value : fallback;
  return string.length <= limit ? string : string.slice(0, limit);
}

function truncateUtf8(value, maxBytes) {
  const string = typeof value === 'string' ? value : String(value);
  const coerced = typeof value !== 'string';
  const encoder = new TextEncoder();
  if (encoder.encode(string).byteLength <= maxBytes) return { value: string, truncated: coerced };
  let low = 0;
  let high = string.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encoder.encode(string.slice(0, middle)).byteLength <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return { value: string.slice(0, low), truncated: true };
}

function ensureSchema(database, transaction) {
  let quarantine;
  if (!database.objectStoreNames.contains(STORES.live)) database.createObjectStore(STORES.live);
  if (!database.objectStoreNames.contains(STORES.staging)) database.createObjectStore(STORES.staging);
  if (!database.objectStoreNames.contains(STORES.quarantine)) {
    quarantine = database.createObjectStore(STORES.quarantine, { keyPath: 'id', autoIncrement: true });
  } else {
    quarantine = transaction.objectStore(STORES.quarantine);
  }
  if (!quarantine.indexNames.contains('sceneKey')) quarantine.createIndex('sceneKey', 'sceneKey', { unique: false });
}

/**
 * Browser IndexedDB adapter for createSavedSceneStore(). It owns no DOM or
 * component state. Every repository callback runs inside one IndexedDB
 * transaction spanning the live, staging, and quarantine stores.
 */
export function createIndexedDbSavedSceneAdapter({
  indexedDB = globalThis.indexedDB,
  IDBKeyRange = globalThis.IDBKeyRange,
  databaseName = DEFAULT_DATABASE_NAME,
  maxQuarantineEntries = DEFAULT_MAX_QUARANTINE_ENTRIES,
  maxQuarantineRawBytes = DEFAULT_MAX_QUARANTINE_RAW_BYTES,
} = {}) {
  if (typeof databaseName !== 'string' || databaseName.length < 1 || databaseName.length > 256) throw new TypeError('databaseName must be a 1-256 character string');
  positiveInteger(maxQuarantineEntries, 'maxQuarantineEntries');
  positiveInteger(maxQuarantineRawBytes, 'maxQuarantineRawBytes');

  let database = null;
  let opening = null;
  let closed = false;

  function openDatabase() {
    if (!indexedDB || typeof indexedDB.open !== 'function') return Promise.reject(storageError('unavailable', 'IndexedDB is unavailable'));
    return new Promise((resolve, reject) => {
      let settled = false;
      let request;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        callback(value);
      };
      try { request = indexedDB.open(databaseName, DATABASE_VERSION); }
      catch (error) { reject(classify(error, null)); return; }
      request.onupgradeneeded = () => {
        try { ensureSchema(request.result, request.transaction); }
        catch (error) {
          try { request.transaction.abort(); } catch {}
          finish(reject, classify(error, null));
        }
      };
      request.onblocked = () => {
        const error = new Error('IndexedDB schema upgrade was blocked by another connection');
        error.name = 'BlockedError';
        finish(reject, classify(error, null));
      };
      request.onerror = () => finish(reject, classify(request.error ?? new Error('IndexedDB open failed'), null));
      request.onsuccess = () => {
        const opened = request.result;
        if (settled || closed) {
          opened.close();
          if (!settled) finish(reject, storageError('unavailable', 'IndexedDB adapter is closed'));
          return;
        }
        database = opened;
        opened.onversionchange = () => {
          if (database === opened) database = null;
          opened.close();
        };
        finish(resolve, opened);
      };
    });
  }

  function connect() {
    if (closed) return Promise.reject(storageError('unavailable', 'IndexedDB adapter is closed'));
    if (database) return Promise.resolve(database);
    if (!opening) {
      opening = openDatabase().then(
        value => { opening = null; return value; },
        error => { opening = null; throw error; },
      );
    }
    return opening;
  }

  function connectWithSignal(signal, key) {
    if (!signal) return connect();
    if (signal.aborted) return Promise.reject(classify(abortCause(signal), key));
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        callback(value);
      };
      const onAbort = () => finish(reject, classify(abortCause(signal), key));
      signal.addEventListener('abort', onAbort, { once: true });
      connect().then(value => finish(resolve, value), error => finish(reject, error));
    });
  }

  async function runTransaction(key, mode, callback, signal) {
    if (signal?.aborted) throw classify(abortCause(signal), key);
    const connection = await connectWithSignal(signal, key);
    if (signal?.aborted) throw classify(abortCause(signal), key);

    return new Promise((resolve, reject) => {
      let transaction;
      try {
        transaction = connection.transaction(
          mode === 'readwrite' ? [STORES.live, STORES.staging, STORES.quarantine] : [STORES.live],
          mode,
        );
      } catch (error) {
        reject(classify(error, key));
        return;
      }

      const live = transaction.objectStore(STORES.live);
      const staging = mode === 'readwrite' ? transaction.objectStore(STORES.staging) : null;
      const quarantine = mode === 'readwrite' ? transaction.objectStore(STORES.quarantine) : null;
      let callbackResult;
      let callbackError = null;
      let requestFailure = null;
      let keepAlive = true;
      let settled = false;
      let signalAborted = false;
      let staged = false;
      let stagePending = false;
      let stagedValue;
      const commands = [];

      const finish = (callbackFn, value) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        callbackFn(value);
      };
      const fail = error => finish(reject, classify(error, key));
      const eventError = (event, request, fallback) => event?.target?.error ?? request?.error ?? fallback;
      const onAbort = () => {
        signalAborted = true;
        keepAlive = false;
        try { transaction.abort(); } catch { fail(abortCause(signal)); }
      };

      transaction.oncomplete = () => {
        if (callbackError) fail(callbackError);
        else if (signalAborted) fail(abortCause(signal));
        else if (requestFailure) fail(requestFailure);
        else finish(resolve, callbackResult);
      };
      transaction.onerror = event => {
        requestFailure ??= eventError(event, transaction, new Error('IndexedDB transaction failed'));
      };
      transaction.onabort = event => {
        const error = callbackError && callbackError.name !== 'AbortError'
          ? callbackError
          : signalAborted
            ? abortCause(signal)
            : callbackError ?? requestFailure ?? eventError(event, transaction, abortCause());
        while (commands.length) commands.shift().reject(error);
        fail(error);
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const rejectCommand = (command, error) => {
        const firstFailure = requestFailure === null;
        requestFailure ??= error;
        command.reject(error);
        if (firstFailure) {
          keepAlive = false;
          try { transaction.abort(); } catch { fail(requestFailure); }
        }
      };
      const bindRequest = (request, command, onSuccess) => {
        request.onsuccess = event => {
          try { onSuccess(event?.target?.result ?? request.result); }
          catch (error) { rejectCommand(command, error); }
        };
        request.onerror = event => rejectCommand(command, eventError(event, request, new Error('IndexedDB request failed')));
      };
      const enqueue = execute => {
        if (settled) return Promise.reject(callbackError ?? requestFailure ?? abortCause(signal));
        return new Promise((resolveCommand, rejectCommandPromise) => {
          commands.push({ execute, resolve: resolveCommand, reject: rejectCommandPromise });
        });
      };
      const drainCommands = () => {
        while (commands.length) {
          const command = commands.shift();
          try { command.execute(command); }
          catch (error) { rejectCommand(command, error); }
        }
      };
      const pulse = () => {
        if (!keepAlive) return;
        let request;
        try { request = live.get(key); } catch (error) {
          requestFailure ??= error;
          keepAlive = false;
          try { transaction.abort(); } catch { fail(error); }
          return;
        }
        request.onsuccess = () => {
          drainCommands();
          if (keepAlive) pulse();
        };
        request.onerror = event => {
          requestFailure ??= eventError(event, request, new Error('IndexedDB keepalive failed'));
        };
      };
      pulse();

      const writable = () => {
        if (mode !== 'readwrite') throw new Error('readonly transaction');
      };
      const api = {
        read() {
          return enqueue(command => {
            const request = live.get(key);
            bindRequest(request, command, value => command.resolve(value ?? null));
          });
        },
        stage(value) {
          writable();
          stagePending = true;
          return enqueue(command => {
            const request = staging.put(value, key);
            bindRequest(request, command, () => {
              staged = true;
              stagePending = false;
              stagedValue = value;
              command.resolve();
            });
          });
        },
        swap() {
          writable();
          return enqueue(command => {
            if (!staged) throw new Error('Nothing staged');
            const putRequest = live.put(stagedValue, key);
            bindRequest(putRequest, command, () => {
              const deleteRequest = staging.delete(key);
              bindRequest(deleteRequest, command, () => {
                staged = false;
                stagedValue = undefined;
                command.resolve();
              });
            });
          });
        },
        delete() {
          writable();
          return enqueue(command => {
            const liveRequest = live.delete(key);
            bindRequest(liveRequest, command, () => {
              const stagingRequest = staging.delete(key);
              bindRequest(stagingRequest, command, () => {
                staged = false;
                stagePending = false;
                stagedValue = undefined;
                command.resolve();
              });
            });
          });
        },
        quarantine(raw, metadata) {
          writable();
          const boundedRaw = truncateUtf8(raw, maxQuarantineRawBytes);
          return enqueue(command => {
            const addRequest = quarantine.add({
              sceneKey: key,
              raw: boundedRaw.value,
              rawTruncated: boundedRaw.truncated,
              metadata: Object.freeze({
                reason: boundedString(metadata?.reason, MAX_REASON_LENGTH, 'invalid_scene'),
                timestamp: boundedString(metadata?.timestamp, MAX_TIMESTAMP_LENGTH, new Date().toISOString()),
              }),
            });
            bindRequest(addRequest, command, () => {
              const query = IDBKeyRange && typeof IDBKeyRange.only === 'function' ? IDBKeyRange.only(key) : key;
              const keysRequest = quarantine.index('sceneKey').getAllKeys(query);
              bindRequest(keysRequest, command, keys => {
                const excess = keys.length - maxQuarantineEntries;
                let index = 0;
                const deleteNext = () => {
                  if (index >= excess) { command.resolve(); return; }
                  const deleteRequest = quarantine.delete(keys[index]);
                  index += 1;
                  bindRequest(deleteRequest, command, deleteNext);
                };
                deleteNext();
              });
            });
          });
        },
      };

      Promise.resolve().then(() => callback(api)).then(
        result => {
          if (staged || stagePending) {
            callbackError = new Error('Staged saved-scene value was not swapped');
            keepAlive = false;
            try { transaction.abort(); } catch (error) { fail(callbackError ?? error); }
            return;
          }
          callbackResult = result;
          keepAlive = false;
        },
        error => {
          callbackError = error;
          keepAlive = false;
          try { transaction.abort(); } catch (abortFailure) { fail(error ?? abortFailure); }
        },
      );
    });
  }

  return Object.freeze({
    async transaction(key, mode, callback, { signal } = {}) {
      if (mode !== 'readonly' && mode !== 'readwrite') throw new TypeError("mode must be 'readonly' or 'readwrite'");
      if (typeof callback !== 'function') throw new TypeError('callback must be a function');
      try { return await runTransaction(key, mode, callback, signal); }
      catch (error) { throw classify(error, key); }
    },
    close() {
      closed = true;
      if (database) database.close();
      database = null;
    },
  });
}

export { DATABASE_VERSION as INDEXEDDB_SCENE_STORAGE_VERSION, STORES as INDEXEDDB_SCENE_STORES };
