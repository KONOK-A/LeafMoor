// Derived material stays out of the collection list and the backup.
(() => {
  const DATABASE = "LeafMoorMaterials";
  const LIMIT = 200 * 1024 * 1024;
  const TTL = 30 * 86400 * 1000;
  const ENTRY_BYTES = 512;
  let opening;

  function result(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function open() {
    if (!opening) {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const entries = db.createObjectStore("entries");
        entries.createIndex("itemId", "itemId");
        entries.createIndex("usedAt", "usedAt");
        db.createObjectStore("contents");
        db.createObjectStore("meta");
      };
      opening = result(request).then(db => {
        db.onversionchange = () => { db.close(); opening = undefined; };
        return db;
      }).catch(error => {
        opening = undefined;
        throw error;
      });
    }
    return opening;
  }

  async function transact(action, fallback, mode = "readwrite") {
    if (typeof indexedDB === "undefined") return fallback;
    try {
      if (globalThis.LeafMoorStorage) await globalThis.LeafMoorStorage.ready();
      const db = await open();
      const tx = db.transaction(["entries", "contents", "meta"], mode);
      const settled = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || new Error("Cache transaction aborted"));
      });
      // An individual request can reject before we reach the end of the transaction.
      void settled.catch(() => {});
      try {
        const value = await action({
          entries: tx.objectStore("entries"), contents: tx.objectStore("contents"), meta: tx.objectStore("meta")
        });
        await settled;
        return value;
      } catch {
        try { tx.abort(); } catch {}
        await settled.catch(() => {});
      }
    } catch {}
    return fallback;
  }

  function key(item, generation) {
    return JSON.stringify([generation, item.id, item.url, item.savedAt, item.aiWriting?.identityRevision || 0]);
  }

  async function release(stores, fingerprint) {
    const content = await result(stores.contents.get(fingerprint));
    if (!content) return 0;
    if (content.refs > 1) {
      content.refs--;
      await result(stores.contents.put(content, fingerprint));
      return 0;
    }
    await result(stores.contents.delete(fingerprint));
    return content.bytes;
  }

  async function removeEntry(stores, entryKey) {
    const entry = await result(stores.entries.get(entryKey));
    if (!entry) return 0;
    await result(stores.entries.delete(entryKey));
    return ENTRY_BYTES + await release(stores, entry.fingerprint);
  }

  async function trim(stores, total) {
    const usedAt = stores.entries.index("usedAt");
    const expired = IDBKeyRange.upperBound(Date.now() - TTL);
    for (;;) {
      const keys = await result(usedAt.getAllKeys(total > LIMIT ? null : expired, 64));
      if (!keys.length) break;
      for (const entryKey of keys) {
        if (total <= LIMIT) {
          const entry = await result(stores.entries.get(entryKey));
          if (entry?.usedAt > Date.now() - TTL) break;
        }
        total -= await removeEntry(stores, entryKey);
      }
    }
    return Math.max(0, total);
  }

  // Keep separately acquired text, captions and images independent. A late response
  // must not replace a newer refresh or erase material collected by another task.
  const parts = ["text", "captions", "images"];

  function hasCaptions(item, generation) {
    if (!item?.id) return Promise.resolve(false);
    return transact(async stores => {
      const entry = await result(stores.entries.get(key(item, generation) + ":captions"));
      // Read cache metadata and the key only. Subtitle text and images can be large.
      return Boolean(entry?.usedAt > Date.now() - TTL &&
        await result(stores.contents.getKey(entry.fingerprint)) !== undefined);
    }, false, "readonly");
  }

  function get(item, generation) {
    if (!item?.id) return Promise.resolve(null);
    return transact(async stores => {
      const saved = {};
      for (const part of parts) {
        const entryKey = key(item, generation) + ":" + part;
        const entry = await result(stores.entries.get(entryKey));
        if (!entry || entry.usedAt <= Date.now() - TTL) continue;
        const content = await result(stores.contents.get(entry.fingerprint));
        if (!content) continue;
        Object.assign(saved, content.value);
        if (Date.now() - entry.usedAt > 60 * 1000) {
          entry.usedAt = Date.now();
          await result(stores.entries.put(entry, entryKey));
        }
      }
      return Object.keys(saved).length ? saved : null;
    }, null);
  }

  async function encode(part, value) {
    const encoded = new TextEncoder().encode(JSON.stringify(value));
    if (encoded.byteLength > 4 * 1024 * 1024) return null;
    const digest = await crypto.subtle.digest("SHA-256", encoded);
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return { part, value, fingerprint, bytes: encoded.byteLength };
  }

  async function put(item, generation, patch, signal, capturedAt = Date.now()) {
    if (!item?.id || signal?.aborted || typeof indexedDB === "undefined") return;
    const { captions, images, ...text } = patch;
    const changes = { text, captions: { captions }, images: { images } };
    const updates = await Promise.all(parts.filter(part => patch[part]).map(part => encode(part, changes[part])));
    return transact(async stores => {
      if (signal?.aborted) return;
      let total = (await result(stores.meta.get("bytes"))) || 0;
      for (const update of updates) {
        if (!update) continue;
        const { part, value, fingerprint, bytes } = update;
        const entryKey = key(item, generation) + ":" + part;
        const entry = await result(stores.entries.get(entryKey));
        if (entry?.capturedAt > capturedAt) continue;
        if (part === "captions" && entry?.full && value.captions.coverage !== "full" && entry.usedAt > Date.now() - TTL) continue;
        if (entry?.fingerprint !== fingerprint) {
          if (entry) total -= await release(stores, entry.fingerprint);
          else total += ENTRY_BYTES;
          const duplicate = await result(stores.contents.get(fingerprint));
          if (duplicate) {
            duplicate.refs++;
            await result(stores.contents.put(duplicate, fingerprint));
          } else {
            await result(stores.contents.add({ refs: 1, bytes, value }, fingerprint));
            total += bytes;
          }
        }
        await result(stores.entries.put({
          fingerprint, capturedAt, usedAt: Date.now(), itemId: item.id, full: value.captions?.coverage === "full"
        }, entryKey));
      }
      await result(stores.meta.put(await trim(stores, total), "bytes"));
    });
  }

  function invalidate(ids) {
    if (!ids.length) return Promise.resolve();
    return transact(async stores => {
      let total = (await result(stores.meta.get("bytes"))) || 0;
      for (const id of ids) {
        for (const entryKey of await result(stores.entries.index("itemId").getAllKeys(id))) {
          total -= await removeEntry(stores, entryKey);
        }
      }
      await result(stores.meta.put(Math.max(0, total), "bytes"));
    });
  }

  function clear() {
    return transact(async stores => {
      for (const store of Object.values(stores)) await result(store.clear());
    });
  }

  function prune() {
    return transact(async stores => {
      const total = (await result(stores.meta.get("bytes"))) || 0;
      await result(stores.meta.put(await trim(stores, total), "bytes"));
    });
  }

  globalThis.LeafMoorMaterialCache = { get, put, invalidate, clear, prune, hasCaptions };
})();
