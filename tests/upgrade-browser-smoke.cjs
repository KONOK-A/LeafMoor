// node tests/upgrade-browser-smoke.cjs <older extension ZIP> <current ZIP> [chrome|msedge]
// Reuse one isolated profile and unpacked extension path so Chrome preserves its identity.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, send } = require("./ai-browser-smoke.cjs");

function readBaseline(extension) {
  const read = file => fs.readFileSync(path.join(extension, file), "utf8");
  // Read keys and exports from the actual package so display-only renames are covered too.
  const prefix = /^const STORAGE_KEY = "([^"]+)Items";/m.exec(read("background.js"))?.[1];
  const backup = /^\s*type: "([^"]+-backup)",\s*version: (?:[^\n]* : )?(\d+),/m.exec(read("settings.js"));
  assert.ok(prefix && backup, "baseline exposes recognizable collection and backup schemas");

  function apiFor(file, method) {
    if (!fs.existsSync(path.join(extension, file))) return null;
    for (const [, name, members] of read(file).matchAll(/globalThis\.(\w+)\s*=\s*\{([^{}]+)\}/g)) {
      if (members.split(",").map(value => value.trim()).includes(method)) return name;
    }
    throw Error("Could not locate the baseline export in " + file);
  }

  return {
    prefix, backup: { type: backup[1], version: Number(backup[2]) },
    deep: apiFor("deep-summary.js", "importRecord"),
    cache: apiFor("material-cache.js", "put")
  };
}

async function seedBaseline(worker, baseline, saved) {
  return worker.evaluate(async ({ baseline, saved }) => {
    const [item] = saved.leafMoorItems;
    if (baseline.deep) {
      const identity = "youtube:aircAruvnKk";
      const highlights = [{ start: 14, sourceRef: 1, text: "Check the first milestone" }];
      item.videoSummaryId = await globalThis[baseline.deep].importRecord({
        identity, coverage: "full", highlights, createdAt: 1740000000000
      }, item);
    }
    if (baseline.cache) {
      await globalThis[baseline.cache].put(item, 0, { text: "Verified cached material", source: "live" });
    }
    const original = Object.fromEntries(Object.entries(saved).map(([key, value]) =>
      [baseline.prefix + key.slice("leafMoor".length), value]));
    await chrome.storage.local.set(original);
    // A database unrelated to the extension's stored schemas must survive migration.
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("PreviewScratch", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    return { saved, keys: Object.keys(original), names: (await indexedDB.databases()).map(row => row.name) };
  }, { baseline, saved });
}

async function verifyImportedBackup(settings, format) {
  const backupItem = { id: "imported", title: "Imported bookmark", url: "https://example.org/imported", savedAt: 1740000000001 };
  const response = await settings.evaluate(async ({ format, item }) => {
    const file = URL.createObjectURL(new Blob([JSON.stringify({ ...format, items: [item] })], {
      type: "application/json"
    }));
    try {
      const preview = await chrome.runtime.sendMessage({ type: "IMPORT_COLLECTION_BACKUP", file });
      const before = await chrome.storage.local.get("leafMoorItems");
      const commit = preview?.ok && await chrome.runtime.sendMessage({ type: "IMPORT_COLLECTION_BACKUP", file, commit: true });
      const after = await chrome.storage.local.get("leafMoorItems");
      return { preview, commit, presentBefore: before.leafMoorItems.some(value => value.url === item.url),
        presentAfter: after.leafMoorItems.some(value => value.url === item.url) };
    } finally {
      URL.revokeObjectURL(file);
    }
  }, { format, item: backupItem });
  assert.equal(response.preview.ok, true, "the old backup can be previewed");
  assert.equal(response.preview.summary.added, 1);
  assert.equal(response.presentBefore, false);
  assert.equal(response.commit.ok, true);
  assert.equal(response.presentAfter, true);
}

async function exerciseCache(worker) {
  const result = await worker.evaluate(async () => {
    const cache = globalThis.LeafMoorMaterialCache;
    const page = { id: "cache", url: "https://example.org/notes", savedAt: 41 };
    const track = { coverage: "full", cues: [{ start: 12, text: "Verified caption" }] };
    await Promise.all([
      cache.put(page, 0, { text: "Latest", source: "live", images: [{ data: "test" }] }, undefined, 3),
      cache.put(page, 0, { captions: track }, undefined, 2)
    ]);
    await cache.put(page, 0, { text: "Stale", source: "live" }, undefined, 1);
    await cache.put(page, 0, { captions: { coverage: "partial", cues: [] } }, undefined, 4);
    const merged = await cache.get(page, 0);
    const different = await cache.get(page, "other-generation");
    const restored = await cache.get({ ...page, aiWriting: { identityRevision: "restored" } }, 0);
    const cancellation = new AbortController();
    const late = cache.put(page, 0, { text: "Canceled" }, cancellation.signal);
    cancellation.abort();
    await cache.invalidate([page.id]);
    await late;
    return { merged, different, restored, deleted: await cache.get(page, 0) };
  });
  assert.equal(result.merged.text, "Latest");
  assert.equal(result.merged.images.length, 1);
  assert.equal(result.merged.captions.cues[0].start, 12);
  assert.equal(result.different, null);
  assert.equal(result.restored, null);
  assert.equal(result.deleted, null);
}

async function exerciseEviction(worker) {
  const result = await worker.evaluate(async () => {
    const cache = globalThis.LeafMoorMaterialCache;
    const page = id => ({ id, url: "https://example.org/" + id, savedAt: 42 });
    // Advance only the isolated worker's clock, restoring it even on a failed write.
    const now = Date.now;
    let clock = now();
    Date.now = () => clock;
    const day = 86400000;
    try {
      await cache.put(page("old"), 0, { text: "shared" });
      await cache.put(page("recent"), 0, { text: "shared" });
      clock += 20 * day;
      await cache.get(page("recent"), 0);
      clock += 11 * day;
      await cache.prune();
      const old = await cache.get(page("old"), 0);
      const recent = await cache.get(page("recent"), 0);
      // Write just over the production 200 MiB limit. Unique prefixes prevent deduplication.
      const payload = "a".repeat(3 * 1024 * 1024);
      for (let i = 0; i < 67; i++) {
        clock += 1000;
        await cache.put(page(String(i)), 0, { text: i + payload });
        if (i === 65) await cache.get(page("0"), 0);
      }
      const present = async id => Boolean((await cache.get(page(id), 0))?.text);
      return { old, recent, touched: await present("0"), evicted: !await present("1"), newest: await present("66") };
    } finally {
      Date.now = now;
      await cache.clear();
    }
  });
  assert.deepEqual(result, { old: null, recent: { text: "shared" }, touched: true, evicted: true, newest: true });
}

async function run() {
  const [, , baseline, release, browser = "msedge"] = process.argv;
  if (!baseline || !release) throw Error("Provide a baseline and a release ZIP");
  const parent = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(parent, "leafmoor-upgrade-"));
  const extension = path.join(temp, "extension");
  const profile = path.join(temp, "profile");
  const unpack = file => execFileSync(process.env.PYTHON || "python",
    ["-m", "zipfile", "-e", path.resolve(file), extension]);
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") return res.writeHead(404).end();
    calls++;
    const answer = { choice: "p1", alternatives: [], clear: true, reason: "Recipes" };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  });
  const saved = {
    leafMoorItems: [{ id: "legacy", title: "Manual title", titleEdited: true, description: "Saved summary",
      url: "https://www.youtube.com/watch?v=aircAruvnKk", projectId: "work", status: "reading", savedAt: 1740000000000 }],
    leafMoorProjects: [{ id: "work", name: "Work" }],
    leafMoorReadingPositions: { legacy: 387 }, leafMoorOrder: { work: ["legacy"] },
    leafMoorSettings: { theme: "dark", language: "en", autoCleanEnabled: false }
  };
  let session;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    unpack(baseline);
    const original = readBaseline(extension);
    assert.notEqual(original.prefix, "leafMoor", "choose a baseline with the older storage namespace");
    session = await launchBrowser(extension, profile, browser);
    const id = session.id;
    const settingsUrl = "chrome-extension://" + id + "/ai-settings.html";
    const before = await session.context.newPage();
    await before.goto(settingsUrl);
    const current = await send(before, "AI_CONFIG_GET");
    const connected = await send(before, "AI_PROFILE_CONNECT", {
      expectedRevision: current.config.revision, autoOnSave: false,
      profile: { name: "Existing text model", endpoint: "http://127.0.0.1:" + server.address().port + "/v1", model: "test" }
    });
    assert.equal(connected.ok, true);
    const expected = await seedBaseline(session.worker, original, saved);
    if (original.deep) assert.ok(expected.saved.leafMoorItems[0].videoSummaryId, "the baseline stored a video summary");
    unpack(release);
    // Reload the unpacked extension after replacing files, just as a local upgrade does.
    // Chrome's CDP-loaded extension may stay unloaded until the next launch.
    // Wait for the old instance to close and verify the replacement after restart.
    const closed = once(session.worker, "close", { signal: AbortSignal.timeout(15000) });
    await session.worker.evaluate(() => chrome.runtime.reload()).catch(error => {
      if (!/closed|destroyed/i.test(error.message)) throw error;
    });
    await closed;
    if (browser === "chrome") {
      // Register the replacement in the same isolated session before restarting Chrome.
      const client = await session.context.browser().newBrowserCDPSession();
      try {
        assert.equal((await client.send("Extensions.loadUnpacked", { path: extension })).id, id);
      } finally { await client.detach(); }
    }
    await session.close();
    session = null;
    session = await launchBrowser(extension, profile, browser);
    assert.equal(session.id, id);
    assert.equal(await session.worker.evaluate(() => chrome.runtime.getManifest().name), "LeafMoor");
    assert.equal(await session.worker.evaluate(() => chrome.runtime.getManifest().version), "2.0.0");
    assert.equal(await session.worker.evaluate(() => Boolean(globalThis.LeafMoorMaterials)), true);
    await session.worker.evaluate(() => globalThis.LeafMoorStorage.ready());
    const after = await session.context.newPage();
    await after.goto(settingsUrl);
    assert.match(await after.title(), /^LeafMoor/);
    assert.equal(await after.locator(".brand-name").textContent(), "LeafMoor");
    const config = (await send(after, "AI_CONFIG_GET")).config;
    assert.equal(config.activeId, connected.config.activeId);
    assert.equal(config.enabled, true);
    assert.equal(config.autoOnSave, false);
    assert.equal(config.visionProfileId, null);
    assert.equal(config.profiles[0].visionTested, false);
    assert.deepEqual(await session.worker.evaluate(keys => chrome.storage.local.get(keys), Object.keys(saved)), expected.saved);
    assert.deepEqual(await session.worker.evaluate(keys => chrome.storage.local.get(keys), expected.keys), {});
    const names = await session.worker.evaluate(async () => (await indexedDB.databases()).map(row => row.name));
    assert.ok(names.includes("LeafMoorAI"));
    assert.ok(names.includes("PreviewScratch"));
    for (const oldName of expected.names.filter(name => name !== "PreviewScratch")) {
      assert.ok(!names.includes(oldName), "the migrated source databases were removed");
    }

    const settings = await session.context.newPage();
    await settings.goto("chrome-extension://" + id + "/settings.html");
    const [item] = expected.saved.leafMoorItems;
    if (original.deep) {
      const { ok, records } = await send(settings, "AI_DEEP_EXPORT", { items: [item] });
      assert.equal(ok, true);
      assert.deepEqual(records[item.videoSummaryId].highlights, [{ start: 14, sourceRef: 1, text: "Check the first milestone" }]);
    }
    if (original.cache) {
      const cached = await session.worker.evaluate(item => globalThis.LeafMoorMaterialCache.get(item, 0), item);
      assert.equal(cached?.text, "Verified cached material");
    }
    await verifyImportedBackup(settings, original.backup);
    await exerciseCache(session.worker);
    await exerciseEviction(session.worker);
    assert.equal((await send(settings, "CLEAR_COLLECTION")).ok, true);
    await session.close();
    session = null;
    session = await launchBrowser(extension, profile, browser);
    assert.equal(session.id, id);
    const restarted = await session.context.newPage();
    await restarted.goto(settingsUrl);
    assert.equal((await send(restarted, "AI_CONFIG_GET")).config.activeId, connected.config.activeId);
    assert.deepEqual(await session.worker.evaluate(async () => (await chrome.storage.local.get("leafMoorItems")).leafMoorItems), []);
    assert.equal(calls, 1, "upgrading and restarting did not call the model");
    console.log("PASS", browser, "in-place storage and database upgrade, historic backup, cleanup after restart, and cache eviction");
  } finally {
    try { await session?.close(); } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      const resolved = fs.realpathSync(temp);
      if (path.dirname(resolved) === parent && path.basename(resolved).startsWith("leafmoor-upgrade-")) {
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
