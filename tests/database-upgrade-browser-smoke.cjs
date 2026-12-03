// node tests/database-upgrade-browser-smoke.cjs [chrome|msedge]
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require(process.env.LEAFMOOR_PLAYWRIGHT || "playwright");

async function verify(page) {
  await page.addScriptTag({ path: path.resolve(__dirname, "..", "database-upgrade.js") });
  return page.evaluate(async () => {
    const requestResult = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const done = tx => new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    async function create(name, stores, seed = () => {}, version = 1) {
      const request = indexedDB.open(name, version);
      request.onupgradeneeded = () => stores(request.result);
      const db = await requestResult(request);
      try {
        const tx = db.transaction([...db.objectStoreNames], "readwrite");
        const complete = done(tx);
        seed(tx);
        await complete;
      } finally { db.close(); }
    }
    async function read(name, store, query) {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.transaction.abort();
      const db = await requestResult(request);
      try { return await query(db.transaction(store).objectStore(store)); }
      finally { db.close(); }
    }
    async function rejects(fn, message) {
      try { await fn(); } catch (error) { return error.message === message; }
      return false;
    }

    const configStore = db => db.createObjectStore("configuration");
    const storedConfig = { revision: 8, profiles: [{ id: "fixture-config", name: "Offline fixture" }] };
    await create("PreviousAI", configStore, tx => tx.objectStore("configuration").put(storedConfig, "current"));
    await create("LeafMoorAI", configStore);
    await create("OtherAI", configStore, tx => tx.objectStore("configuration").put({ revision: 100 }, "current"));
    await create("PreviousVideoSummaries", db => db.createObjectStore("records", { keyPath: "id" }), tx => {
      for (let i = 0; i < 9; i++) tx.objectStore("records").add({ id: "video-" + i, title: "Summary " + i });
    });
    await create("PreviousMaterials", db => {
      db.createObjectStore("meta");
      db.createObjectStore("contents");
      const entries = db.createObjectStore("entries");
      entries.createIndex("itemId", "itemId");
      entries.createIndex("usedAt", "usedAt");
    }, tx => {
      tx.objectStore("meta").put(32, "bytes");
      tx.objectStore("contents").put({ refs: 1, value: { text: "Cached note" } }, "content");
      tx.objectStore("entries").put({ itemId: "bookmark", usedAt: 42, fingerprint: "content" }, "first-entry");
    });
    await create("WrongMaterials", db => db.createObjectStore("configuration"));
    await create("FutureAI", configStore, undefined, 2);

    const { run, finalize } = globalThis.LeafMoorDatabaseUpgrade;
    const accept = async namespace => namespace === "Previous";
    const names = ["PreviousAI", "PreviousVideoSummaries", "PreviousMaterials"];
    const expectedRejection = "Database upgrade could not complete safely";
    const foundAmbiguity = await rejects(() => run(async namespace => ["Previous", "Other"].includes(namespace)), expectedRejection);
    const foundWrongSchema = await rejects(() => run(async namespace => namespace === "Wrong"), expectedRejection);
    const foundWrongVersion = await rejects(() => run(async namespace => namespace === "Future"), expectedRejection);
    const untouched = await read("LeafMoorAI", "configuration", store => requestResult(store.count()));
    const originalAdd = IDBObjectStore.prototype.add;
    let interrupted;
    try {
      IDBObjectStore.prototype.add = function (value, ...keys) {
        if (this.transaction.db.name === "LeafMoorVideoSummaries" && value.id === "video-5") {
          throw new Error("Synthetic interruption");
        }
        return originalAdd.call(this, value, ...keys);
      };
      interrupted = await rejects(() => run(accept), "Synthetic interruption");
    } finally { IDBObjectStore.prototype.add = originalAdd; }
    const partial = await read("LeafMoorVideoSummaries", "records", store =>
      requestResult(store.getAll()).then(values => values.filter(value => value.title).map(value => value.id)));
    const earlyFinalize = await rejects(() => finalize([names[1]]), expectedRejection);
    const migrated = await run(accept);
    const restarted = await run(accept);
    await finalize(names);
    await finalize(names);

    // A fresh upgrade call after cleanup cannot overwrite a newer configuration.
    await create("LeafMoorAI", configStore, tx => tx.objectStore("configuration").put({ revision: 9 }, "current"));
    const protectedConfig = await rejects(() => run(accept), expectedRejection);
    const [savedConfig, savedSummaries, savedBytes, savedContent, savedEntries, originalConfig] = await Promise.all([
      read("LeafMoorAI", "configuration", store => requestResult(store.getAll())),
      read("LeafMoorVideoSummaries", "records", store => requestResult(store.getAll())),
      read("LeafMoorMaterials", "meta", store => requestResult(store.getAll())),
      read("LeafMoorMaterials", "contents", store => requestResult(store.get("content"))),
      read("LeafMoorMaterials", "entries", store => requestResult(store.index("itemId").getAll("bookmark"))),
      read("PreviousAI", "configuration", store => requestResult(store.get("current")))
    ]);
    return { foundAmbiguity, foundWrongSchema, foundWrongVersion, untouched, interrupted, partial, earlyFinalize,
      migrated, restarted, protectedConfig,
      savedConfig, savedSummaries, savedBytes, savedContent, savedEntries, originalConfig };
  });
}

async function main() {
  const channel = process.argv[2] || "msedge";
  const server = http.createServer((_, res) => res.end("<!doctype html><meta charset=utf-8>"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel, headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const result = await verify(page);
    const names = ["PreviousAI", "PreviousVideoSummaries", "PreviousMaterials"];
    assert.deepEqual(result, {
      foundAmbiguity: true, foundWrongSchema: true, foundWrongVersion: true, untouched: 0, interrupted: true,
      partial: ["video-0", "video-1", "video-2", "video-3"],
      earlyFinalize: true, migrated: names, restarted: names, protectedConfig: true,
      savedConfig: [{ revision: 9 }],
      savedSummaries: Array.from({ length: 9 }, (_, i) => ({ id: "video-" + i, title: "Summary " + i })),
      savedBytes: [32], savedContent: { refs: 1, value: { text: "Cached note" } },
      savedEntries: [{ itemId: "bookmark", usedAt: 42, fingerprint: "content" }],
      originalConfig: { revision: 8, profiles: [{ id: "fixture-config", name: "Offline fixture" }] }
    });
    console.log("PASS", channel, "native database upgrade, interrupted batch recovery, cleanup and existing data protection");
  } finally {
    try { await browser?.close(); }
    finally { await new Promise(resolve => server.close(resolve)); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
