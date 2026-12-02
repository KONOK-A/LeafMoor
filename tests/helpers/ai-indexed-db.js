const assert = require("node:assert/strict");

function fakeIndexedDB() {
  const records = new Map();
  const names = new Set();
  let tail = Promise.resolve();
  return {
    records,
    names,
    open(name) {
      names.add(name);
      const request = {
        result: {
          createObjectStore() {},
          transaction(storeName, mode) {
            assert.equal(storeName, "configuration");
            let read, key, write, didAbort = false;
            const transaction = {
              abort() { didAbort = true; },
              objectStore() {
                return {
                  get(record) { key = record; read = {}; return read; },
                  put(value, record) {
                    assert.equal(mode, "readwrite");
                    assert.equal(record, key);
                    write = structuredClone(value);
                  }
                };
              }
            };
            tail = tail.then(() => {
              read.result = structuredClone(records.get(key));
              read.onsuccess();
              if (didAbort) transaction.onabort();
              else {
                if (write) records.set(key, write);
                transaction.oncomplete();
              }
            });
            return transaction;
          }
        }
      };
      queueMicrotask(() => {
        request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    }
  };
}

module.exports = fakeIndexedDB;
