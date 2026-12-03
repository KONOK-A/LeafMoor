// The caller serializes this upgrade with collection startup and owns source cleanup.
(() => {
  const databases = [
    { suffix: "AI", stores: [{ name: "configuration" }] },
    { suffix: "VideoSummaries", stores: [{ name: "records", keyPath: "id" }] },
    { suffix: "Materials", stores: [{ name: "meta" }, { name: "contents" },
      { name: "entries", indexes: ["itemId", "usedAt"] }] }
  ];
  const markerKey = "\u0000leafmoor-database-upgrade";
  // Material records can contain images or captions. Limit memory to a few records per copy.
  const batchSize = 4;
  const destination = ({ suffix }) => "LeafMoor" + suffix;
  const incomplete = () => new Error("Database upgrade could not complete safely");

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function open(name, createStores) {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      if (!createStores) {
        request.transaction.abort();
        return;
      }
      for (const { name: storeName, keyPath, indexes = [] } of createStores) {
        const store = request.result.createObjectStore(storeName, keyPath ? { keyPath } : undefined);
        for (const key of indexes) store.createIndex(key, key);
      }
    };
    return requestResult(request);
  }

  async function transact(db, names, mode, action) {
    const tx = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || incomplete());
    });
    // A request can reject before the transaction's abort event arrives.
    void done.catch(() => {});
    try {
      const result = await action(tx);
      await done;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* The transaction may already have ended. */ }
      await done.catch(() => {});
      throw error;
    }
  }

  async function matches(db, stores) {
    const names = stores.map(store => store.name);
    if (db.objectStoreNames.length !== names.length || names.some(name => !db.objectStoreNames.contains(name))) {
      return false;
    }
    return transact(db, names, "readonly", tx => stores.every(({ name, keyPath = null, indexes = [] }) => {
      const store = tx.objectStore(name);
      if (store.keyPath !== keyPath || store.autoIncrement || store.indexNames.length !== indexes.length) return false;
      return indexes.every(key => {
        if (!store.indexNames.contains(key)) return false;
        const index = store.index(key);
        return index.keyPath === key && !index.unique && !index.multiEntry;
      });
    }));
  }

  function putMarker(store, marker) {
    if (store.keyPath === null) store.put(marker, markerKey);
    else store.put({ ...marker, id: markerKey });
  }

  async function copy(source, target, stores) {
    const names = stores.map(store => store.name);
    const [markerStore] = names;
    let progress = await transact(target, names, "readwrite", async tx => {
      const store = tx.objectStore(markerStore);
      const existing = await requestResult(store.get(markerKey));
      if (existing) {
        if (existing.source !== source.name || !Number.isInteger(existing.next) ||
            existing.next < 0 || existing.next > names.length) throw incomplete();
        return existing;
      }
      const counts = await Promise.all(names.map(name => requestResult(tx.objectStore(name).count())));
      if (counts.some(count => count > 0)) throw incomplete();
      const first = { source: source.name, next: 0 };
      putMarker(store, first);
      return first;
    });

    while (progress.next < names.length) {
      const name = names[progress.next];
      const range = progress.after === undefined ? null : IDBKeyRange.lowerBound(progress.after, true);
      const [keys, values] = await transact(source, name, "readonly", tx => {
        const store = tx.objectStore(name);
        return Promise.all([requestResult(store.getAllKeys(range, batchSize)), requestResult(store.getAll(range, batchSize))]);
      });
      const next = keys.length < batchSize ? { source: source.name, next: progress.next + 1 }
        : { ...progress, after: keys.at(-1) };
      await transact(target, [...new Set([name, markerStore])], "readwrite", tx => {
        const store = tx.objectStore(name);
        for (const [i, value] of values.entries()) {
          if (name === markerStore && keys[i] === markerKey) throw incomplete();
          if (store.keyPath === null) store.add(value, keys[i]);
          else store.add(value);
        }
        putMarker(tx.objectStore(markerStore), next);
      });
      progress = next;
    }
  }

  async function run(acceptNamespace) {
    const listing = await indexedDB.databases();
    const migrated = [];
    for (const database of databases) {
      const { suffix, stores } = database;
      const name = destination(database);
      let source;
      let target;
      try {
        for (const entry of listing) {
          if (!entry.name?.endsWith(suffix) || entry.name === name ||
              !await acceptNamespace(entry.name.slice(0, -suffix.length))) continue;
          if (entry.version !== 1) throw incomplete();
          const candidate = await open(entry.name);
          try {
            if (!await matches(candidate, stores) || source) throw incomplete();
            source = candidate;
          } finally {
            if (source !== candidate) candidate.close();
          }
        }
        if (!source) continue;
        target = await open(name, stores);
        if (!await matches(target, stores)) throw incomplete();
        await copy(source, target, stores);
        migrated.push(source.name);
      } finally {
        source?.close();
        target?.close();
      }
    }
    return migrated;
  }

  async function finalize(names) {
    for (const database of databases) {
      const { suffix, stores } = database;
      const sourceName = names.find(name => name.endsWith(suffix));
      if (!sourceName) continue;
      const target = await open(destination(database));
      try {
        await transact(target, stores[0].name, "readwrite", async tx => {
          const store = tx.objectStore(stores[0].name);
          const marker = await requestResult(store.get(markerKey));
          if (!marker) return;
          if (marker.source !== sourceName || marker.next !== stores.length) throw incomplete();
          store.delete(markerKey);
        });
      } finally {
        target.close();
      }
    }
  }

  globalThis.LeafMoorDatabaseUpgrade = { run, finalize };
})();
