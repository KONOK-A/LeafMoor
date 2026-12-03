const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { webcrypto } = require("node:crypto");
const vm = require("node:vm");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "refresh.js"), "utf8");
const KEY = "leafMoorRefreshBatch";
const ITEMS = "leafMoorItems";
const GENERATION = "leafMoorCollectionGeneration";
const model = {
  enabled: true, executionRevision: 10, activeId: "text", visionProfileId: "vision",
  profiles: [{ id: "text", tested: true }]
};

function page(id, patch = {}) {
  return { id: String(id), url: `https://example.com/${id}`, title: "Old title", description: "Old description",
    projectId: "reading", savedAt: Number(id) || 10, status: "reading", ...patch };
}

function storeOf(data) {
  return {
    data,
    async get(keys) {
      const result = Object.fromEntries([keys].flat().filter(key => key in data).map(key => [key, data[key]]));
      return structuredClone(result);
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(key) { delete data[key]; }
  };
}

function event() {
  const listeners = [];
  return { addListener(fn) { listeners.push(fn); }, trigger(...args) { listeners.forEach(listener => listener(...args)); } };
}

function harness({
  items = [page(1)], stored = { [ITEMS]: items }, config = model,
  readServer = async url => ({ title: "Updated title", image: url + ".jpg", description: "Updated description" }),
  readTab,
  navigate = value => value,
  collect = async () => null,
  enqueue = async ids => ({ ok: true, queued: ids.length })
} = {}) {
  const local = storeOf(stored);
  const session = storeOf({});
  const alarms = new Map();
  const reads = [];
  const materialReads = [];
  const enqueues = [];
  const opened = [];
  const closed = [];
  let id = 100;
  const byTabId = new Map();
  const tabs = {
    onActivated: event(), onUpdated: event(), onRemoved: event(),
    async query() { return Array.from(byTabId.values()); },
    async get(tabId) {
      const tab = byTabId.get(tabId);
      if (!tab) throw new Error("Closed");
      return { ...tab };
    },
    async create({ url, active, windowId }) {
      const tab = { id: id++, url, active, windowId, status: "complete" };
      byTabId.set(tab.id, tab);
      opened.push(tab.id);
      return { ...tab };
    },
    async update(tabId, patch) {
      const tab = byTabId.get(tabId);
      Object.assign(tab, patch);
      if (patch.muted !== undefined) tab.mutedInfo = { muted: patch.muted, extensionId: "test-extension" };
      if (patch.url) tab.url = navigate(patch.url);
      tabs.onUpdated.trigger(tabId, patch.url ? { ...patch, url: tab.url } : patch, { ...tab });
    },
    async remove(tabId) {
      closed.push(tabId);
      byTabId.delete(tabId);
      tabs.onRemoved.trigger(tabId);
    }
  };
  let tail = Promise.resolve();
  const context = vm.createContext({
    AbortController, URL, Date, TextEncoder, setTimeout, console, crypto: webcrypto,
    chrome: { runtime: { id: "test-extension" }, storage: { local, session }, tabs, alarms: {
      onAlarm: event(), get: key => alarms.get(key), create: (key, options) => alarms.set(key, options), clear: key => alarms.delete(key)
    },
      windows: { async getAll() { return [{ id: 1, focused: true, incognito: false }]; } } },
    queueItemWrite(fn) {
      const pending = tail.then(fn);
      tail = pending.catch(() => {});
      return pending;
    },
    isPlaceholderText: (title, site) => !title || title === site || title === "Loading",
    hasSummary: value => Boolean(value && value !== "暂无摘要"),
    isIconLikeImage: url => /^https?:.*(?:favicon|logo)/.test(url),
    safeHostname: value => new URL(value).hostname,
    normalizeUrl: value => value,
    extractTabMetadata: readTab || (async tab => ({
      title: "Open page title", description: "Open page description", documentId: "doc",
      url: tab.url
    })),
    async refetchMetaFromServer(url, options) {
      reads.push({ url, options });
      return readServer(url, options);
    },
    LeafMoorAIBody: { anonymousTarget: url => ({ url: new URL(url).href.split("#")[0] }) },
    LeafMoorAIModel: {
      async getConfig() { return config; },
      blocked: (item, config) => !config || config.excludedDomains?.includes(new URL(item.url).hostname),
      liveBodyAllowed: (item, config) => Boolean(config),
      visionReady: config => Boolean(config?.visionProfileId)
    },
    LeafMoorMaterials: {
      async collect(item, tab, config, signal, options) {
        materialReads.push({ item: item.id, tab, options });
        return collect(item, tab, config, signal, options);
      },
      async invalidate() {}
    },
    LeafMoorAIJobs: {
      async enqueueRefreshed(...args) {
        enqueues.push(args);
        return enqueue(...args);
      }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(root, "ai-writing.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "bilibili.js"), "utf8"), context);
  vm.runInContext(source, context);
  const worker = context.LeafMoorRefresh;
  return {
    worker, data: local.data, local, tabs, reads, materialReads, enqueues, opened, closed, byTabId, alarms,
    send: (type, fields) => worker.handle({ type, ...fields }),
    async start(ids, options) {
      return worker.handle({ type: "REFRESH_START", ids, generation: stored[GENERATION] ?? 0,
        revision: config?.executionRevision, ...options });
    },
    async status() { return (await worker.handle({ type: "REFRESH_STATUS" })).batch; }
  };
}

test("refreshes 100 pages without a model, protects edits and reports retryable failure", async () => {
  let unreachable = true;
  const pages = Array.from({ length: 100 }, (_, i) => page(i + 1));
  pages[0] = page(1, { title: "My title", titleEdited: true, image: "local://one", imageEdited: true,
    description: "Accepted AI description", aiWriting: { description: { source: "ai", origin: "page", original: "Old summary" } } });
  const h = harness({ items: [...pages, page("pack", { kind: "tabs" })], config: { enabled: false }, readServer: async url => {
    if (unreachable && url.endsWith("/100")) return null;
    return { title: "Fresh page title", description: "Fresh page description", image: url + ".jpg" };
  } });
  const ids = [...pages.map(item => item.id), "pack"];
  const draft = await h.send("REFRESH_PREVIEW", { ids, generation: 0 });
  assert.equal(draft.refreshable, 100);
  assert.equal(draft.writing, 0);
  const started = await h.start(ids);
  assert.equal(started.batch.queued, 100);
  await h.worker.wake();
  const finished = await h.status();
  assert.equal(finished.updated, 99);
  assert.equal(finished.failed, 1);
  assert.equal(finished.skipped, 1);
  assert.equal(finished.running, false);
  assert.equal(h.opened.length, 0);
  assert.equal(h.enqueues.length, 0);
  assert.equal(h.reads[0].options.publicOnly, true);
  const first = h.data[ITEMS][0];
  assert.equal(first.title, "My title");
  assert.equal(first.description, "Accepted AI description");
  assert.equal(first.image, "local://one");
  assert.equal(first.originalMetadata.title, "Fresh page title");
  assert.equal(first.originalMetadata.description, "Fresh page description");
  assert.equal(h.data[ITEMS][2].status, "reading");
  assert.equal(h.data[ITEMS][2].projectId, "reading");
  assert.equal(h.data[ITEMS][2].savedAt, 3);
  unreachable = false;
  assert.ok((await h.send("REFRESH_RETRY", { batchId: finished.id })).ok);
  await h.worker.wake();
  assert.equal((await h.status()).updated, 100);
  assert.equal(h.reads.length, 101);
  assert.equal(h.data[ITEMS][99].title, "Fresh page title");
});

test("undo restores refreshed fields while preserving later edits and an adopted AI field", async () => {
  const h = harness();
  const { batch } = await h.start(["1"]);
  await h.worker.wake();
  const item = h.data[ITEMS][0];
  item.aiWriting = { title: { source: "manual", revision: 1 } };
  item.titleEdited = true;
  item.title = "My later edit";
  item.aiWriting.description = { source: "ai", revision: 1 };
  item.description = "AI draft";
  const undo = await h.send("REFRESH_UNDO", { batchId: batch.id });
  assert.equal(undo.undone, 1);
  assert.equal(h.data[ITEMS][0].title, "My later edit");
  assert.equal(h.data[ITEMS][0].description, "AI draft");
  assert.equal(h.data[ITEMS][0].image, undefined);
  // Undo of the later AI rewrite restores the source value and advances its revision.
  h.data[ITEMS][0].description = "Updated description";
  h.data[ITEMS][0].aiWriting.description = { source: "page", revision: 2 };
  assert.equal((await h.send("REFRESH_UNDO", { batchId: batch.id })).undone, 1);
  assert.equal(h.data[ITEMS][0].description, "Old description");
  assert.equal(h.data[ITEMS][0].title, "My later edit");
});

test("only-missing preserves legacy summaries and original page material, and layered undo restores a visible original", async () => {
  const pages = [
    page(1, { description: "", summary: "Legacy summary" }),
    page(2, { title: "AI draft", aiWriting: {
      title: { original: "Pre-refresh original", origin: "page", source: "ai", revision: 1 }
    } })
  ];
  const h = harness({ items: pages });
  await h.start(["1", "2"], { onlyMissing: true });
  await h.worker.wake();
  assert.equal(h.data[ITEMS][0].description, "");
  assert.equal(h.data[ITEMS][0].summary, "Legacy summary");
  assert.equal(h.data[ITEMS][1].originalMetadata, undefined);
  const { batch } = await h.start(["2"]);
  await h.worker.wake();
  const item = h.data[ITEMS][1];
  assert.equal(item.title, "AI draft");
  assert.equal(item.originalMetadata.title, "Updated title");
  item.title = "Updated title"; // Undoing the earlier AI write reveals the refreshed original.
  item.aiWriting.title = { source: "page", revision: 2 };
  await h.send("REFRESH_UNDO", { batchId: batch.id });
  assert.equal(h.data[ITEMS][1].title, "Pre-refresh original");
  assert.equal(h.data[ITEMS][1].originalMetadata, undefined);
});

test("restarts a saved queue and reuses the request identity without approving intervening edits", async () => {
  const stored = { [ITEMS]: [page(1), page(2), page(3)], [GENERATION]: "generation-id" };
  const release = [];
  const manifest = new Map();
  const enqueue = async (ids, overwrite, generation, id, expected) => {
    assert.equal(generation, "generation-id");
    assert.equal(overwrite, true);
    assert.equal(expected.snapshots["3"].descriptionRevision, -1);
    const result = { ok: true, queued: ids.length };
    manifest.set(id, manifest.get(id) || result);
    return manifest.get(id);
  };
  const first = harness({ stored, enqueue, readServer: async url => {
    await new Promise(resolve => release.push(resolve));
    return { title: url };
  } });
  const { batch } = await first.start(["1", "2", "3"], { rewrite: true, overwriteHandwritten: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(release.length, 2);
  stored[ITEMS][2].description = "Handwritten during refresh";
  stored[ITEMS][2].descriptionEdited = true;
  stored[ITEMS][2].aiWriting = { description: { source: "manual", revision: 2 } };

  const restarted = harness({ stored, enqueue });
  const write = restarted.local.set;
  restarted.local.set = async values => {
    if (manifest.size && values[KEY]?.rewritePending === false) throw new Error("Outage after AI enqueue");
    return write(values);
  };
  await restarted.worker.wake();
  assert.equal(manifest.size, 1);
  assert.equal((await restarted.status()).rewritePending, true);
  assert.equal(restarted.alarms.get("leafMoorRefreshRecovery")?.periodInMinutes, 0.5);
  const again = harness({ stored, enqueue });
  await again.worker.wake();
  assert.equal((await again.status()).writing, 3);
  assert.equal(again.enqueues[0][3], batch.id);
  assert.equal(manifest.size, 1);
  assert.equal(stored[ITEMS][2].description, "Handwritten during refresh");
  release.forEach(resolve => resolve());
  await first.worker.wake();
});

test("records AI enqueue with the same storage write and refuses a canceled handoff", async () => {
  let h;
  let written;
  h = harness({ enqueue: async (ids, _overwrite, generation, id) => {
    written = {};
    const result = { ok: true, queued: ids.length };
    assert.equal(await h.worker.recordEnqueue(written, id, generation, result), true);
    assert.equal(written[KEY].running, undefined);
    assert.equal(written[KEY].rewritePending, false);
    await h.local.set(written);
    return result;
  } });
  const started = await h.start(["1"], { rewrite: true });
  await h.worker.wake();
  assert.equal((await h.status()).writing, 1);
  assert.equal(await h.worker.recordEnqueue({}, started.batch.id, 0, { queued: 1 }), false);

  let cancel;
  let pending;
  const second = harness({ enqueue: async (ids, _overwrite, generation, id) => {
    pending = { id, generation };
    await new Promise(resolve => { cancel = resolve; });
    return await second.worker.recordEnqueue({}, id, generation, { ok: true, queued: ids.length })
      ? { ok: true, queued: ids.length } : { ok: false, error: "STALE" };
  } });
  await second.start(["1"], { rewrite: true });
  while (!pending) await new Promise(resolve => setImmediate(resolve));
  assert.equal(await second.worker.canEnqueue(pending.id, pending.generation), true);
  await second.send("REFRESH_CANCEL", { batchId: pending.id });
  assert.equal(await second.worker.canEnqueue(pending.id, pending.generation), false);
  cancel();
  await second.worker.wake();
  assert.equal((await second.status()).writing, 0);
});

test("closed pages fall through to materials and background tabs require opt-in and drop user-owned tabs", async () => {
  const h = harness({ readServer: async () => null, collect: async (_item, tab) => tab ? null : {
    text: "Useful anonymous article material", source: "public"
  } });
  await h.start(["1"]);
  await h.worker.wake();
  assert.equal(h.data[ITEMS][0].description, "Useful anonymous article material");
  assert.equal(h.opened.length, 0);

  const takeover = new Set();
  let opted;
  opted = harness({ items: [page(1), page(2)], readServer: async () => null,
    readTab: async tab => {
      if (tab.url.endsWith("/2")) {
        takeover.add(tab.id);
        opted.tabs.onActivated.trigger({ tabId: tab.id });
      }
      return { title: "From tab", description: "Tab content", documentId: "doc", url: tab.url };
    } });
  await opted.start(["1", "2"], { allowBackgroundTabs: true });
  await opted.worker.wake();
  assert.equal(opted.opened.length, 2);
  assert.equal(opted.closed.length, 1);
  assert.equal(takeover.has(opted.closed[0]), false);
  assert.equal(opted.data[ITEMS][0].title, "From tab");
});

test("a same-page HTTPS upgrade stays owned and a different page only fails its own bookmark", async () => {
  const h = harness({ items: [page(1, { url: "http://example.com/1" }), page(2), page(3)],
    readServer: async () => null, navigate: url => url.endsWith("/1")
      ? url.replace("http:", "https:") : url.endsWith("/2") ? "https://example.com/login" : url
  });
  await h.start(["1", "2", "3"], { allowBackgroundTabs: true });
  await h.worker.wake();
  assert.equal(h.data[ITEMS][0].title, "Open page title");
  assert.equal(h.data[ITEMS][1].title, "Old title");
  assert.equal(h.data[ITEMS][2].title, "Open page title");
  assert.equal(h.opened.length, 3);
  assert.deepEqual(h.closed, [h.opened[0], h.opened[2]]);
  assert.equal(h.byTabId.get(h.opened[1]).mutedInfo.muted, false);
  const status = await h.status();
  assert.deepEqual({ ...status.reasons }, { TAB_REDIRECTED: 1 });
  h.byTabId.set(20, { id: 20, windowId: 1, url: page(2).url, status: "complete" });
  await h.send("REFRESH_RETRY", { batchId: status.id });
  await h.worker.wake();
  assert.equal(h.data[ITEMS][1].title, "Open page title");
  assert.equal(h.opened.length, 3);
});

test("eleven Bilibili bookmarks survive canonical redirects and an old paused batch can retry", async () => {
  const base = "https://www.bilibili.com/video/";
  const items = Array.from({ length: 11 }, (_, i) => page(i + 1, {
    url: base + "BV1Gf4y1y7wc?p=" + (i + 1) + "&spm_id_from=feed"
  }));
  const h = harness({ items, readServer: async () => null, navigate: value => {
    const part = new URL(value).searchParams.get("p") || "1";
    return base.replace("/video/", "/zh-Hans/video/") + "BV1Gf4y1y7wc/" + (part === "1" ? "" : "?p=" + part);
  } });
  const { batch } = await h.start(items.map(item => item.id), { allowBackgroundTabs: true });
  await h.worker.wake();
  assert.equal((await h.status()).updated, 11);
  assert.equal(h.closed.length, 11);
  assert.deepEqual(h.data[ITEMS].map(item => item.url), items.map(item => item.url));
  h.data[KEY].backgroundPaused = true;
  for (const entry of h.data[KEY].entries) {
    entry.status = "failed";
    entry.reason = "BACKGROUND_PAUSED";
  }
  await h.send("REFRESH_RETRY", { batchId: batch.id });
  await h.worker.wake();
  assert.equal(h.opened.length, 22);
  assert.equal((await h.status()).failed, 0);
});

test("a different Bilibili part cannot supply metadata, but a verified public result still survives", async () => {
  const url = "https://www.bilibili.com/video/BV1Gf4y1y7wc/?p=2";
  const h = harness({ items: [page(1, { url })], readServer: async () => ({ title: "Verified public title" }),
    navigate: value => value.replace("p=2", "p=3") });
  await h.start(["1"], { allowBackgroundTabs: true });
  await h.worker.wake();
  assert.equal((await h.status()).updated, 1);
  assert.equal(h.data[ITEMS][0].title, "Verified public title");
  assert.equal(h.data[ITEMS][0].description, "Old description");
  assert.equal(h.closed.length, 0);
});

test("Bilibili desktop refresh keeps the part title when the player shows the collection title", async () => {
  const url = "https://m.bilibili.com/video/BV1Gf4y1y7wc?spm_id_from=feed&p=2";
  const watch = "https://www.bilibili.com/video/BV1Gf4y1y7wc/?p=2";
  const h = harness({ items: [page(1, { url })], readServer: async () => ({
    title: "第 2 讲：UE5_哔哩哔哩_bilibili", description: "第二讲资料"
  }) });
  await h.start(["1"], { allowBackgroundTabs: true });
  await h.worker.wake();
  assert.equal(h.reads[0].url, watch);
  assert.equal(h.data[ITEMS][0].url, url);
  assert.equal(h.data[ITEMS][0].title, "第 2 讲：UE5");
  assert.equal(h.opened.length, 1);
  assert.equal(h.closed.length, 1);
});

test("a stale cache cannot replace existing metadata or count as a refresh", async () => {
  const h = harness({ readServer: async () => null, collect: async () => ({
    text: "An earlier cached excerpt", images: ["cached image"], fresh: { text: false, images: false, captions: false }
  }) });
  await h.start(["1"]);
  await h.worker.wake();
  const finished = await h.status();
  assert.equal(finished.updated, 0);
  assert.equal(finished.failed, 1);
  assert.equal(h.data[ITEMS][0].description, "Old description");
  assert.equal(h.data[ITEMS][0].originalMetadataRevision, undefined);
});

test("site exclusions block anonymous refresh and temporary browsing even without an active model profile", async () => {
  const h = harness({ config: { enabled: false, excludedDomains: ["example.com"] } });
  const preview = await h.send("REFRESH_PREVIEW", { ids: ["1"], generation: 0 });
  assert.equal(preview.writing, 0);
  await h.start(["1"], { allowBackgroundTabs: true });
  await h.worker.wake();
  assert.equal((await h.status()).failed, 1);
  assert.equal(h.reads.length, 0);
  assert.equal(h.opened.length, 0);
  assert.equal(h.enqueues.length, 0);
});
