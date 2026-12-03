const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const dataKey = "leafMoorDeepVideoJob";
const itemKey = "leafMoorItems";
const generationKey = "leafMoorCollectionGeneration";
const generation = "restored-collection";
const video = { id: "video", title: "Original video", description: "Original description", url: "https://www.youtube.com/watch?v=one", savedAt: 100 };
const track = { identity: "youtube:one", coverage: "full", cues: [
  { start: 14, text: "Start a project in Godot 4." },
  { start: 40, text: "Set up a camera." }
] };

function database(records) {
  return {
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = {
          createObjectStore() {},
          transaction() {
            const tx = {
              abort() { queueMicrotask(() => tx.onabort()); },
              objectStore() {
                return {
                  get(id) { return { result: structuredClone(records.get(id)) }; },
                  getAllKeys() { return { result: [...records.keys()] }; },
                  put(record) { records.set(record.id, structuredClone(record)); return {}; },
                  delete(id) { records.delete(id); return {}; }
                };
              }
            };
            queueMicrotask(() => tx.oncomplete());
            return tx;
          }
        };
        request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    }
  };
}

function fixture({ initial = video, subtitles = track, complete, state, records, revision = 3, cachedCaptions = false } = {}) {
  const store = state || { [itemKey]: [structuredClone(initial)], [generationKey]: generation };
  const db = records || new Map();
  const requests = [];
  const seeks = [];
  const reads = [];
  const materials = [];
  const listeners = [[], []];
  const alarms = new Map();
  let tail = Promise.resolve();
  const clone = value => structuredClone(value);
  const chrome = {
    storage: {
      onChanged: { addListener: fn => listeners[0].push(fn) },
      local: {
        async get(keys) {
          reads.push(keys);
          return Object.fromEntries([keys].flat().filter(key => key in store).map(key => [key, clone(store[key])]));
        },
        async set(write) {
          const changes = Object.fromEntries(Object.entries(write).map(([key, value]) => [key, { oldValue: store[key], newValue: value }]));
          Object.assign(store, clone(write));
          listeners[0].forEach(fn => fn(changes, "local"));
        },
        async remove(key) { delete store[key]; }
      }
    },
    alarms: {
      get: async key => alarms.get(key),
      create: async (key, settings) => { alarms.set(key, settings); },
      clear: async key => { alarms.delete(key); },
      onAlarm: { addListener: fn => listeners[1].push(fn) }
    }
  };
  const config = { enabled: true, revision, activeId: "text", profiles: [{ id: "text", tested: true }] };
  const sandbox = vm.createContext({
    chrome, indexedDB: database(db), AbortController, crypto: { randomUUID },
    queueItemWrite(task) {
      const next = tail.then(task);
      tail = next.catch(() => {});
      return next;
    },
    LeafMoorAIModel: {
      getConfig: async () => config,
      blocked: item => Boolean(item.aiExcluded),
      liveBodyAllowed: (item, settings) => settings.bodyMode !== "listed" || settings.bodyDomains.includes(new URL(item.url).hostname),
      sanitizeText: (value, limit) => value.trim().slice(0, limit),
      async deepCompletion(_, payload) {
        requests.push(payload);
        if (complete) return complete(payload, requests.length);
        return { title: "Godot project setup", description: "Create a project in Godot 4.",
          highlights: [{ cueId: 1, text: "Start a new Godot project." }] };
      }
    },
    LeafMoorAIJobs: { withModelSlot: (_, task) => task() },
    LeafMoorCaptions: {
      identity(url) { return url?.startsWith("https://www.youtube.com/watch?v=") ? "youtube:" + url.split("=")[1] : ""; },
      async seek(item, seconds) { seeks.push({ itemId: item.id, seconds }); return { ok: true }; }
    },
    LeafMoorMaterials: {
      async collect() {
        materials.push("collect");
        return { captions: subtitles };
      }
    },
    LeafMoorMaterialCache: {
      async hasCaptions(item, currentGeneration) {
        materials.push([item.id, currentGeneration]);
        return cachedCaptions;
      }
    }
  });
  for (const script of ["ai-writing.js", "deep-summary.js"]) vm.runInContext(read(script), sandbox, { filename: script });
  const api = sandbox.LeafMoorDeep;
  const handle = (action, payload) => api.handle({ type: "AI_DEEP_" + action, itemId: initial.id, generation, ...payload });
  return { api, handle, config, store, requests, seeks, reads, alarms, materials, records: db, write: chrome.storage.local.set,
    async start(payload) {
      const prepared = await handle("PREPARE");
      assert.equal(prepared.success, true);
      const started = await handle("START", { approval: prepared.approval, ...payload });
      assert.equal(started.success, true);
      return prepared;
    },
    async settled() {
      for (let i = 0; i < 30; i++) {
        await api.wake();
        if (!["queued", "sent", "applying"].includes(store[dataKey]?.status)) return;
      }
      assert.fail("The job should settle");
    }
  };
}

test("checking for known subtitles only inspects cache availability when requested", async () => {
  const h = fixture({ cachedCaptions: true });
  assert.equal((await h.handle("GET")).captionsAvailable, undefined);
  assert.equal(h.materials.length, 0);
  const result = await h.handle("GET", { includeCaptionAvailability: true });
  assert.equal(result.captionsAvailable, true);
  assert.deepEqual(h.materials, [[video.id, generation]]);
  assert.equal(h.requests.length, 0);
  h.config.bodyMode = "listed";
  h.config.bodyDomains = [];
  assert.equal((await h.handle("GET", { includeCaptionAvailability: true })).captionsAvailable, false);
  assert.equal(h.materials.length, 1, "excluded local material must not trigger a cache lookup");
  h.config.bodyMode = "all";
  h.config.enabled = false;
  assert.equal((await h.handle("GET", { includeCaptionAvailability: true })).captionsAvailable, false);
  assert.equal(h.materials.length, 1);
});

test("the cold worker checks only the current job and rejects empty captions without a provider call", async () => {
  const h = fixture({ subtitles: null });
  await h.api.wake();
  assert.deepEqual(Array.from(h.reads[0]), [dataKey, "leafMoorDeepNeedsPrune"]);
  assert.equal(h.reads.length, 1);
  assert.equal((await h.handle("PREPARE")).code, "NO_CAPTIONS");
  assert.equal(h.requests.length, 0);
  assert.equal(h.records.size, 0);
});

test("short videos make one request and validate links against caption evidence", async () => {
  const h = fixture({ complete: () => ({
    title: "Godot 4 project setup", description: "Open Godot 400.", highlights: [
      { cueId: 1, start: 9000, text: "Start a new project." },
      { cueId: 1000, text: "Made up." },
      { cueId: 2, text: "Add 12 cameras." }
    ]
  }) });
  assert.equal((await h.start()).requests, 1);
  await h.settled();
  assert.equal(h.requests.length, 1);
  assert.equal(h.store[itemKey][0].title, "Godot 4 project setup");
  assert.equal(h.store[itemKey][0].description, video.description);
  const details = await h.handle("GET");
  assert.equal(details.job.status, "written");
  assert.equal(details.record.highlights.length, 1);
  assert.equal(details.record.highlights[0].start, 14);
  assert.equal((await h.handle("SEEK", { sourceRef: 1000 })).success, false);
  assert.equal((await h.handle("SEEK", { sourceRef: 1 })).success, true);
  assert.deepEqual(h.seeks, [{ itemId: "video", seconds: 14 }]);
});

test("long videos sample the whole timeline in at most six segment requests and one summary", async () => {
  const subtitles = { ...track, cues: Array.from({ length: 120 }, (_, index) => ({
    start: index * 100,
    text: "Useful information from the video. ".repeat(19) + index
  })) };
  const h = fixture({ subtitles, complete: ({ input }) => input.segment
    ? { notes: [{ cueId: input.cues[0].id, text: "A relevant video topic." }] }
    : { title: "Video topics", description: "Summary of the video.", highlights: input.notes }
  });
  const prepared = await h.start();
  assert.equal(prepared.requests, 7);
  assert.equal(prepared.coverage, "sampled");
  await h.settled();
  assert.equal(h.requests.length, 7);
  assert.equal(h.requests[0].input.cues[0].start, 0);
  assert.ok(h.requests[5].input.cues[0].start > 10000);
  assert.equal(h.requests[6].input.notes.length, 6);
  assert.equal(h.store[dataKey].status, "written");
});

test("a restored queued summary schedules recovery before dispatching its next step", async () => {
  const first = fixture();
  let queued;
  const original = first.records.set.bind(first.records);
  first.records.set = (key, record) => {
    const result = original(key, record);
    if (record.type === "job" && record.status === "queued") queued = structuredClone(first.records);
    return result;
  };
  await first.start();
  await first.settled();
  const job = [...queued.values()].find(record => record.type === "job");
  const state = { [itemKey]: [structuredClone(video)], [generationKey]: generation, [dataKey]: job };
  let scheduled;
  const restored = fixture({ state, records: queued, complete: async () => {
    scheduled = restored.alarms.get("leafMoorDeepVideoRecovery");
    return { highlights: [{ cueId: 1, text: "Setup" }] };
  } });
  await restored.api.wake();
  assert.equal(scheduled?.periodInMinutes, 1);
});

test("a work interruption never resends an uncertain call automatically", async () => {
  let unblock;
  const h = fixture({ complete: () => new Promise(resolve => { unblock = resolve; }) });
  await h.start();
  while (!unblock) await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.store[dataKey].status, "sent");
  const restarted = fixture({ state: h.store, records: h.records });
  await restarted.api.wake();
  assert.equal(h.store[dataKey].status, "interrupted");
  assert.equal(restarted.requests.length, 0);
  unblock({ highlights: [{ cueId: 1, text: "Late response" }] });
  await h.settled();
  assert.equal(h.store[dataKey].status, "interrupted");
  const jobId = h.store[dataKey].id;
  assert.equal((await restarted.handle("RETRY", { jobId })).success, true);
  await restarted.settled();
  assert.equal(restarted.requests.length, 1);
  assert.equal(h.store[dataKey].attempted, 2);
  assert.equal(h.store[dataKey].status, "written");
});

test("protected text stays and an undo skips edits made after a summary is applied", async () => {
  const h = fixture({ initial: { ...video, title: "Handwritten", titleEdited: true } });
  await h.start();
  await h.settled();
  assert.equal(h.store[itemKey][0].title, "Handwritten");
  assert.equal(h.store[itemKey][0].description, "Create a project in Godot 4.");
  const before = await h.api.exportRecords(h.store[itemKey]);
  const [record] = Object.values(before);
  assert.equal(Object.hasOwn(record, "undo"), false);
  const imported = await h.api.importRecord(record, video);
  assert.equal(typeof imported, "string");
  assert.equal(await h.api.importRecord({ ...record, identity: "youtube:other" }, video), null);
  h.store[itemKey][0].description = "Manual change after the summary";
  const undone = await h.handle("UNDO");
  assert.equal(undone.success, true);
  assert.equal(undone.restored, 0);
  assert.equal(h.store[itemKey][0].description, "Manual change after the summary");
  assert.equal(h.store[itemKey][0].videoSummaryId, undefined);
});

test("an explicit overwrite can be undone to restore the exact handwritten field", async () => {
  const h = fixture({ initial: { ...video, title: "Handwritten", titleEdited: true } });
  assert.equal((await h.start({ overwriteHandwritten: true })).hasHandwritten, true);
  await h.settled();
  assert.equal(h.store[itemKey][0].title, "Godot project setup");
  assert.equal((await h.handle("UNDO")).restored, 2);
  assert.equal(h.store[itemKey][0].title, "Handwritten");
  assert.equal(h.store[itemKey][0].titleEdited, true);
});

test("original metadata refresh invalidates an outstanding deep result", async () => {
  let reply;
  const h = fixture({ complete: () => new Promise(resolve => { reply = resolve; }) });
  await h.start();
  while (!reply) await new Promise(resolve => setImmediate(resolve));
  h.store[itemKey][0].originalMetadataRevision = 1;
  reply({ title: "Older draft", highlights: [{ cueId: 1, text: "An older subtitle takeaway." }] });
  await h.settled();
  assert.equal(h.requests.length, 1);
  assert.equal(h.store[dataKey].status, "failed");
  assert.equal(h.store[dataKey].code, "STALE");
  assert.equal(h.store[itemKey][0].videoSummaryId, undefined);
  assert.equal(h.store[itemKey][0].title, video.title);
});

test("the cleanup marker clears orphaned records, and delete stages job removal atomically", async () => {
  const records = new Map([["orphan", { id: "orphan", type: "summary" }]]);
  const h = fixture({ records, state: { [generationKey]: generation, [itemKey]: [video], leafMoorDeepNeedsPrune: true } });
  await h.api.wake();
  await h.api.prune();
  assert.equal(records.size, 0);
  assert.equal(h.store.leafMoorDeepNeedsPrune, undefined);
  h.store[dataKey] = { id: "old", itemId: video.id, generation, status: "sent" };
  const write = {};
  await h.api.purgeStatus(write, new Set([video.id]));
  assert.equal(write[dataKey], null);
  assert.equal(write.leafMoorDeepNeedsPrune, true);
  assert.equal(h.store[dataKey].status, "sent");
});

test("canceling a sent call prevents its late response from writing highlights", async () => {
  let reply;
  const h = fixture({ complete: () => new Promise(resolve => { reply = resolve; }) });
  await h.start();
  while (!reply) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.handle("CANCEL", { jobId: h.store[dataKey].id })).success, true);
  reply({ title: "Canceled draft", highlights: [{ cueId: 1, text: "Late response." }] });
  await h.settled();
  assert.equal(h.store[dataKey].status, "canceled");
  assert.equal(h.store[itemKey][0].videoSummaryId, undefined);
});

test("model rename notifications leave a charged step running when execution settings are unchanged", async () => {
  let reply;
  const h = fixture({ complete: () => new Promise(resolve => { reply = resolve; }) });
  h.config.executionRevision = h.config.revision;
  await h.start();
  while (!reply) await new Promise(resolve => setImmediate(resolve));
  h.config.revision++;
  await h.write({ leafMoorAIRevision: "inactive-profile-renamed" });
  assert.equal(h.requests[0].signal.aborted, false);
  reply({ title: "Saved video notes", highlights: [{ cueId: 1, text: "Useful technique." }] });
  await h.settled();
  assert.equal(h.store[dataKey].status, "written");
});
