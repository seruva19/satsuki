function asyncCall(callback, delay = 0) { setTimeout(callback, delay); }

function namedError(name, message = name) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function cloneStore(store) {
  return {
    keyPath: store.keyPath,
    autoIncrement: store.autoIncrement,
    nextKey: store.nextKey,
    data: new Map([...store.data].map(([key, value]) => [key, structuredClone(value)])),
    indexes: new Map(store.indexes),
  };
}

class NameList {
  constructor(values) { this.values = values; }
  contains(value) { return this.values().includes(value); }
  get length() { return this.values().length; }
  item(index) { return this.values()[index] ?? null; }
  [Symbol.iterator]() { return this.values()[Symbol.iterator](); }
}

class FakeRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
  }
}

class FakeObjectStore {
  constructor(transaction, name) {
    this.transaction = transaction;
    this.name = name;
  }
  get indexNames() { return new NameList(() => [...this.transaction.store(this.name).indexes.keys()]); }
  createIndex(name, keyPath) {
    const store = this.transaction.store(this.name);
    store.indexes.set(name, keyPath);
    return this.index(name);
  }
  index(name) {
    const keyPath = this.transaction.store(this.name).indexes.get(name);
    if (!keyPath) throw namedError('NotFoundError');
    return {
      getAllKeys: query => this.transaction.request(() => {
        const expected = query?.__only ?? query;
        return [...this.transaction.store(this.name).data]
          .filter(([, value]) => value?.[keyPath] === expected)
          .sort(([left], [right]) => left - right)
          .map(([key]) => key);
      }),
    };
  }
  get(key) { return this.transaction.request(() => structuredClone(this.transaction.store(this.name).data.get(key))); }
  put(value, suppliedKey) {
    return this.transaction.request(() => {
      this.transaction.factory.maybeFailWrite();
      const store = this.transaction.store(this.name);
      const copy = structuredClone(value);
      const key = suppliedKey ?? (store.keyPath ? copy[store.keyPath] : undefined);
      if (key === undefined) throw namedError('DataError');
      store.data.set(key, copy);
      return key;
    });
  }
  add(value, suppliedKey) {
    return this.transaction.request(() => {
      this.transaction.factory.maybeFailWrite();
      const store = this.transaction.store(this.name);
      const copy = structuredClone(value);
      let key = suppliedKey ?? (store.keyPath ? copy[store.keyPath] : undefined);
      if (key === undefined && store.autoIncrement) key = store.nextKey++;
      if (key === undefined) throw namedError('DataError');
      if (store.data.has(key)) throw namedError('ConstraintError');
      if (store.keyPath) copy[store.keyPath] = key;
      store.data.set(key, copy);
      return key;
    });
  }
  delete(key) {
    return this.transaction.request(() => {
      this.transaction.factory.maybeFailWrite();
      this.transaction.store(this.name).data.delete(key);
      return undefined;
    });
  }
}

class FakeTransaction {
  constructor(database, names, mode, previous, release) {
    this.database = database;
    this.factory = database.factory;
    this.names = names;
    this.mode = mode;
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this.pending = 0;
    this.finished = false;
    this.active = false;
    this.activeEvent = false;
    this.initialTask = true;
    this.release = release;
    this.commitToken = 0;
    asyncCall(() => { this.initialTask = false; });
    this.ready = previous.then(() => {
      if (this.finished) return;
      this.working = new Map([...database.state.stores].map(([name, store]) => [name, cloneStore(store)]));
      this.active = true;
      this.scheduleCommit();
    });
  }
  store(name) {
    const store = this.working?.get(name);
    if (!store) throw namedError('NotFoundError');
    return store;
  }
  objectStore(name) {
    if (!this.names.includes(name)) throw namedError('NotFoundError');
    return new FakeObjectStore(this, name);
  }
  dispatch(callback) {
    this.activeEvent = true;
    try { callback(); } finally { this.activeEvent = false; }
  }
  request(operation) {
    if (this.finished) throw namedError('TransactionInactiveError');
    if (this.active && !this.initialTask && !this.activeEvent) throw namedError('TransactionInactiveError');
    const request = new FakeRequest();
    this.pending += 1;
    const completeRequest = () => {
      this.pending -= 1;
      this.scheduleCommit();
    };
    const run = () => {
      if (this.finished) {
        request.error = namedError('AbortError');
        this.dispatch(() => request.onerror?.({ target: request }));
        completeRequest();
        return;
      }
      if (!this.active) { this.ready.then(() => asyncCall(run)); return; }
      try {
        request.result = operation();
        asyncCall(() => {
          if (this.finished) {
            request.error = namedError('AbortError');
            this.dispatch(() => request.onerror?.({ target: request }));
          } else {
            this.dispatch(() => request.onsuccess?.({ target: request }));
          }
          completeRequest();
        });
      } catch (error) {
        request.error = this.factory.eventErrorsOnly ? null : error;
        asyncCall(() => {
          this.error = error;
          const target = this.factory.eventErrorsOnly ? { error } : request;
          this.dispatch(() => request.onerror?.({ target }));
          this.dispatch(() => this.onerror?.({ target: this }));
          completeRequest();
          asyncCall(() => { if (!this.finished) this.abortWith(error); });
        });
      }
    };
    asyncCall(run);
    return request;
  }
  scheduleCommit() {
    if (!this.active || this.finished || this.pending !== 0) return;
    const token = ++this.commitToken;
    setTimeout(() => {
      if (this.finished || this.pending !== 0 || token !== this.commitToken) return;
      if (this.mode === 'readwrite') this.database.state.stores = this.working;
      this.finished = true;
      this.release();
      this.oncomplete?.();
    }, 0);
  }
  abortWith(error) {
    if (this.finished) throw namedError('InvalidStateError');
    this.error = error;
    this.finished = true;
    this.release();
    asyncCall(() => this.dispatch(() => this.onabort?.({ target: this })));
  }
  abort() { this.abortWith(namedError('AbortError')); }
}

class UpgradeTransaction {
  constructor(database) { this.database = database; }
  objectStore(name) {
    if (!this.database.state.stores.has(name)) throw namedError('NotFoundError');
    return new FakeObjectStore({
      store: target => this.database.state.stores.get(target),
      request: operation => {
        const request = new FakeRequest();
        try { request.result = operation(); } catch (error) { request.error = error; }
        return request;
      },
    }, name);
  }
  abort() { this.aborted = true; }
}

class FakeDatabase {
  constructor(factory, name, state) {
    this.factory = factory;
    this.name = name;
    this.state = state;
    this.closed = false;
    this.onversionchange = null;
    this.objectStoreNames = new NameList(() => [...state.stores.keys()]);
    state.connections.add(this);
  }
  createObjectStore(name, options = {}) {
    if (this.state.stores.has(name)) throw namedError('ConstraintError');
    this.state.stores.set(name, { keyPath: options.keyPath ?? null, autoIncrement: options.autoIncrement === true, nextKey: 1, data: new Map(), indexes: new Map() });
    return new FakeObjectStore({
      store: target => this.state.stores.get(target),
      request: operation => {
        const request = new FakeRequest();
        request.result = operation();
        return request;
      },
    }, name);
  }
  transaction(names, mode) {
    if (this.closed) throw namedError('InvalidStateError');
    const list = typeof names === 'string' ? [names] : [...names];
    for (const name of list) if (!this.state.stores.has(name)) throw namedError('NotFoundError');
    this.state.transactionCount += 1;
    let release;
    const completion = new Promise(resolve => { release = resolve; });
    const previous = this.state.tail;
    this.state.tail = previous.then(() => completion);
    return new FakeTransaction(this, list, mode, previous, release);
  }
  close() {
    this.closed = true;
    this.state.connections.delete(this);
  }
}

export function createFakeIndexedDB({ blocked = false, openDelay = 0, eventErrorsOnly = false } = {}) {
  const databases = new Map();
  const factory = {
    eventErrorsOnly,
    open(name, version) {
      const request = new FakeRequest();
      request.transaction = null;
      asyncCall(() => {
        if (blocked) { request.onblocked?.(); return; }
        let state = databases.get(name);
        if (!state) {
          state = { version: 0, stores: new Map(), connections: new Set(), tail: Promise.resolve(), transactionCount: 0 };
          databases.set(name, state);
        }
        if (version < state.version) {
          request.error = namedError('VersionError');
          request.onerror?.({ target: request });
          return;
        }
        const database = new FakeDatabase(factory, name, state);
        request.result = database;
        if (version > state.version) {
          for (const connection of [...state.connections]) {
            if (connection !== database) connection.onversionchange?.({ oldVersion: state.version, newVersion: version });
          }
          if ([...state.connections].some(connection => connection !== database && !connection.closed)) {
            database.close();
          request.onblocked?.({ target: request });
            return;
          }
          request.transaction = new UpgradeTransaction(database);
          request.onupgradeneeded?.({ oldVersion: state.version, newVersion: version });
          if (request.transaction.aborted) {
            database.close();
            request.error = namedError('AbortError');
            request.onerror?.({ target: request });
            return;
          }
          state.version = version;
        }
        request.onsuccess?.({ target: request });
      }, openDelay);
      return request;
    },
    failNextWrite(error = namedError('QuotaExceededError')) { factory.nextWriteError = error; },
    maybeFailWrite() {
      if (!factory.nextWriteError) return;
      const error = factory.nextWriteError;
      factory.nextWriteError = null;
      throw error;
    },
    inspect(name, storeName) {
      const store = databases.get(name)?.stores.get(storeName);
      return store ? [...store.data.values()].map(value => structuredClone(value)) : null;
    },
    storeNames(name) { return [...(databases.get(name)?.stores.keys() ?? [])]; },
    transactionCount(name) { return databases.get(name)?.transactionCount ?? 0; },
    seedVersion(name, version) {
      databases.set(name, { version, stores: new Map(), connections: new Set(), tail: Promise.resolve(), transactionCount: 0 });
    },
    triggerVersionChange(name, newVersion = 2) {
      const state = databases.get(name);
      for (const connection of [...(state?.connections ?? [])]) connection.onversionchange?.({ oldVersion: state.version, newVersion });
    },
    connectionCount(name) { return databases.get(name)?.connections.size ?? 0; },
  };
  const keyRange = { only(value) { return { __only: value }; } };
  return { indexedDB: factory, IDBKeyRange: keyRange, factory };
}
