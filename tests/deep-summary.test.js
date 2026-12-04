const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, webcrypto } = require("node:crypto");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const dataKey = "leafMoorDeepVideoJob";
const jobsKey = "leafMoorDeepVideoJobs";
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
  let configReads = 0;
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
    chrome, indexedDB: database(db), AbortController, TextEncoder, crypto: { randomUUID, subtle: webcrypto.subtle },
    queueItemWrite(task) {
      const next = tail.then(task);
      tail = next.catch(() => {});
      return next;
    },
    LeafMoorAIModel: {
      getConfig: async () => { configReads++; return config; },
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
      async collect(item) {
        materials.push("collect");
        return { captions: typeof subtitles === "function" ? subtitles(item) : subtitles };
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
  return {
    api, handle, config, store, requests, seeks, reads, alarms, materials, records: db,
    get configReads() { return configReads; },
    writing: sandbox.LeafMoorWriting, write: chrome.storage.local.set,
    async start(payload = {}) {
      const prepared = await handle("PREPARE", payload);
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
  assert.deepEqual(Array.from(h.reads[0]), [dataKey, jobsKey, "leafMoorDeepNeedsPrune"]);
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

function longTrack(item = video) {
  return { ...track, identity: "youtube:" + item.url.split("=")[1], cues: Array.from({ length: 15 }, (_, index) => ({
    start: index * 15,
    text: "A transcript segment contains information about the development process. ".repeat(9) + index
  })) };
}

test("empty completed segments show why there is no useful summary and never offer a retry", async () => {
  const h = fixture({ subtitles: longTrack(), complete: () => ({ notes: [] }) });
  assert.equal((await h.start()).requests, 3);
  await h.settled();
  assert.equal(h.requests.length, 2);
  const { job } = await h.handle("GET");
  assert.equal(job.status, "failed");
  assert.equal(job.code, "NO_CAPTION_NOTES");
  assert.equal(job.canRetry, false);
  assert.equal((await h.handle("RETRY", { jobId: job.id })).success, false);
  assert.equal(h.requests.length, 2);
});

test("another video leaves the failed summary checkpoint available for retry after restart", async () => {
  const other = { ...video, id: "second", title: "Second video", url: video.url.replace("one", "two") };
  const state = { [itemKey]: [structuredClone(video), other], [generationKey]: generation };
  const h = fixture({ state, subtitles: longTrack, complete({ input }) {
    if (input.segment === 2) throw new Error("RATE_LIMIT");
    return { notes: [{ cueId: input.cues[0].id, text: "First video notes" }] };
  } });
  await h.start();
  await h.settled();
  const first = (await h.handle("GET")).job;
  assert.equal(first.completed, 1);
  assert.equal(first.canRetry, true);
  await h.start({ itemId: other.id });
  await h.settled();
  assert.notEqual(h.store[dataKey].id, first.id);
  assert.equal((await h.handle("STATUS")).job.id, first.id);
  assert.ok(h.records.has(first.id + "-captions"));
  assert.equal((await h.api.reviewJobs()).length, 2);
  assert.equal((await h.api.reviewJobs(other.id))[0].itemId, other.id);
  assert.equal(await h.api.hasHistory(), true);

  const restarted = fixture({ state: h.store, records: h.records, complete({ input }) {
    return input.segment ? { notes: [{ cueId: input.cues[0].id, text: "Second segment" }] }
      : { title: "Reviewed video", highlights: input.notes };
  } });
  await restarted.api.wake();
  assert.equal(restarted.requests.length, 0);
  assert.equal((await restarted.handle("RETRY", { jobId: first.id })).success, true);
  await restarted.settled();
  assert.equal(restarted.requests.length, 2);
  assert.equal(restarted.requests[0].input.segment, 2);
  assert.equal((await restarted.handle("STATUS")).job.attempted, 4);
  assert.equal((await restarted.handle("STATUS", { itemId: other.id })).job.canRetry, true);
  assert.equal((await restarted.handle("UNDO")).success, true);
  assert.equal((await restarted.handle("STATUS")).job.status, "undone");
  assert.equal((await restarted.handle("STATUS", { itemId: other.id })).job.status, "failed");
});

test("retry needs the current configuration and cannot start alongside an active video", async () => {
  const other = { ...video, id: "second", title: "Second video", url: video.url.replace("one", "two") };
  const state = { [itemKey]: [structuredClone(video), other], [generationKey]: generation };
  let release;
  const h = fixture({ state, subtitles: item => item.id === video.id ? track : { ...track, identity: "youtube:two" },
    complete({ input }) {
      if (input.title === video.title) throw new Error("RATE_LIMIT");
      return new Promise(resolve => { release = resolve; });
    } });
  await h.start();
  await h.settled();
  const first = (await h.handle("GET")).job;
  await h.start({ itemId: other.id });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.handle("RETRY", { jobId: first.id })).code, "BUSY");
  h.config.revision++;
  release({ highlights: [{ cueId: 1, text: "Setup." }] });
  await h.settled();
  assert.equal((await h.handle("GET")).job.canRetry, false);
  assert.equal((await h.handle("RETRY", { jobId: first.id })).code, "CONFIG_CHANGED");
  assert.equal(h.requests.length, 2);
});

test("replacing video materials prevents retrying an old checkpoint", async () => {
  const h = fixture({ complete: () => { throw new Error("RATE_LIMIT"); } });
  await h.start();
  await h.settled();
  const failed = (await h.handle("GET")).job;
  assert.equal(failed.canRetry, true);
  h.store[itemKey][0].originalMetadataRevision = 1;
  assert.equal((await h.handle("GET")).job.canRetry, false);
  assert.equal((await h.handle("RETRY", { jobId: failed.id })).code, "STALE");
  assert.equal(h.requests.length, 1);
});

test("request limit includes failed requests and retries preserve handwritten fields", async () => {
  const h = fixture({ initial: { ...video, title: "My title", titleEdited: true }, subtitles: longTrack(),
    complete({ input }, attempt) {
      if (attempt < 5) throw new Error("NETWORK_ERROR");
      return input.segment ? { notes: [{ cueId: input.cues[0].id, text: "Useful caption text" }] }
        : { title: "Generated title", highlights: input.notes };
    } });
  await h.start({ overwriteHandwritten: true });
  await h.settled();
  const jobId = h.store[dataKey].id;
  for (let attempt = 1; attempt <= 4; attempt++) {
    assert.equal((await h.handle("RETRY", { jobId })).success, true);
    await h.settled();
  }
  assert.equal(h.requests.length, 7);
  assert.equal(h.store[itemKey][0].title, "My title");
  assert.equal(h.store[dataKey].status, "written");
  assert.equal((await h.handle("RETRY", { jobId })).success, false);
  assert.equal(h.requests.length, 7);
});

test("pruning removes expired jobs and deleted videos, retaining independent retry data", async () => {
  const other = { ...video, id: "second", url: video.url.replace("one", "two") };
  const expired = { id: "expired", itemId: video.id, generation, updatedAt: Date.now() - 31 * 86400e3, status: "failed", canRetry: true };
  const recent = { ...expired, id: "recent", itemId: other.id, updatedAt: Date.now() };
  const h = fixture({
    state: { [itemKey]: [video, other], [generationKey]: generation,
      [dataKey]: recent, [jobsKey]: { [video.id]: expired, [other.id]: recent } },
    records: new Map(["expired", "recent"].flatMap(id => [[id, { id }], [id + "-captions", {}]]))
  });
  await h.api.prune({ expire: true });
  assert.equal(h.store[jobsKey][video.id], undefined);
  assert.ok(h.records.has("recent-captions"));
  assert.ok(!h.records.has("expired-captions"));
  assert.ok(h.alarms.has("leafMoorDeepVideoPrune"));
  const write = { [itemKey]: [video] };
  await h.api.purgeStatus(write, new Set([other.id]));
  assert.equal(write[dataKey], null);
  await h.write(write);
  await h.api.prune();
  assert.equal(h.records.size, 0);
  assert.equal(await h.api.hasHistory(), false);
});

test("cold restart restores the expiry alarm without opening captions or reading the collection", async () => {
  const updatedAt = Date.now();
  const h = fixture({ state: { [generationKey]: generation, [jobsKey]: {
    [video.id]: { id: "paused", itemId: video.id, generation, status: "failed", updatedAt, canRetry: true }
  } } });
  await h.api.wake();
  assert.equal(h.alarms.get("leafMoorDeepVideoPrune").when, updatedAt + 30 * 86400e3);
  assert.equal(h.reads.length, 1);
  assert.equal(h.requests.length, 0);
});

test("video backup preserves one previous summary and reuses the imported field operation", async () => {
  const firstText = "Saved first note";
  const h = fixture({ complete: (_, attempt) => ({
    title: attempt === 1 ? "First title" : "Second title",
    highlights: [{ cueId: 1, text: attempt === 1 ? firstText : "Saved second note" }]
  }) });
  await h.start();
  await h.settled();
  const earlier = (await h.api.reviewJobs(video.id))[0];
  await h.start();
  await h.settled();
  const [item] = h.store[itemKey];
  assert.equal((await h.handle("UNDO", { summaryId: earlier.summaryId })).code, "STALE");
  assert.equal((await h.handle("SEEK", { summaryId: earlier.summaryId, sourceRef: 1 })).code, "STALE");
  assert.equal(h.store[itemKey][0].videoSummaryId, item.videoSummaryId);
  const [exported] = Object.values(await h.api.exportRecords(h.store[itemKey]));
  assert.equal(exported.previous.highlights[0].text, firstText);
  assert.equal(exported.operationId, h.store[dataKey].id);
  assert.equal(Object.hasOwn(exported.previous, "previous"), false);
  const handoff = await h.writing.portableUndo(item, generation);
  const imported = { ...item, id: "imported", aiWriting: h.writing.portable(item) };
  const operation = randomUUID();
  assert.equal(await h.writing.restorePortableReceipt(imported, generation, "title", handoff.title, operation), true);
  imported.videoSummaryId = await h.api.importRecord(exported, imported, generation, operation);
  const write = { [itemKey]: [...h.store[itemKey], imported] };
  await h.api.stageImportedJobs(write, [imported], generation);
  await h.write(write);
  assert.equal((await h.api.reviewJobs(imported.id))[0].canUndo, true);
  assert.equal((await h.handle("UNDO", { itemId: imported.id })).restored, 1);
  assert.equal(h.store[itemKey][1].title, "First title");
  const restored = await h.handle("GET", { itemId: imported.id });
  assert.equal(restored.record.highlights[0].text, firstText);
  assert.equal(restored.job.status, "undone");
  assert.equal(restored.canUndo, false);
});

test("video undo can restore the title, highlights, and summary independently after cleanup", async () => {
  const h = fixture({ initial: { ...video, description: "Unsent personal notes", descriptionEdited: true } });
  await h.start({ overwriteHandwritten: true });
  await h.settled();
  const [original] = await h.api.reviewJobs(video.id);
  assert.deepEqual(Array.from(original.undoFields), ["title", "description", "videoSummaryId"]);
  const summaryId = original.summaryId;
  const undo = fields => h.handle("UNDO", { summaryId, fields });
  assert.deepEqual(Array.from((await undo(["title"])).fields), ["title"]);
  assert.equal(h.store[itemKey][0].title, video.title);
  assert.equal(h.store[itemKey][0].videoSummaryId, summaryId);
  assert.deepEqual(Array.from((await undo(["videoSummaryId"])).fields), ["videoSummaryId"]);
  assert.equal(h.store[itemKey][0].videoSummaryId, undefined);
  assert.equal(h.store[itemKey][0].description, "Create a project in Godot 4.");
  await h.api.prune({ expire: true });
  assert.ok(h.records.has(summaryId), "undoable text still references its original summary");
  const [pending] = await h.api.reviewJobs(video.id);
  assert.deepEqual(Array.from(pending.undoFields), ["description"]);
  const backup = await h.writing.portableUndo(h.store[itemKey][0], generation);
  assert.equal(backup.description.previous.value, "Unsent personal notes");
  assert.deepEqual(Array.from((await undo(["description"])).fields), ["description"]);
  assert.equal(h.store[itemKey][0].description, "Unsent personal notes");
  assert.equal(h.store[itemKey][0].descriptionEdited, true);
  assert.equal((await h.api.reviewJobs(video.id))[0].status, "undone");
  assert.equal(h.requests.length, 1);
});

test("a failed run retains a separate successful row and cannot undo that row by mistake", async () => {
  const h = fixture({ complete: (_, attempt) => {
    if (attempt > 1) throw new Error("RATE_LIMIT");
    return { title: "Generated title", highlights: [{ cueId: 1, text: "Scene setup" }] };
  } });
  await h.start();
  await h.settled();
  const [first] = await h.api.reviewJobs(video.id);
  await h.start();
  await h.settled();
  const history = await h.api.reviewJobs(video.id);
  assert.equal(history.length, 2);
  const failed = history.find(job => job.status === "failed");
  const written = history.find(job => job.status === "written");
  assert.equal(failed.canRetry, true);
  assert.equal(failed.canUndo, false);
  assert.deepEqual(Array.from(failed.undoFields), []);
  assert.equal(written.id, first.id);
  assert.equal(written.summaryId, first.summaryId);
  assert.deepEqual(Array.from(written.undoFields), ["title", "videoSummaryId"]);
  assert.equal((await h.handle("UNDO", { summaryId: failed.id + "-result" })).code, "STALE");
  assert.equal((await h.handle("UNDO", { summaryId: written.summaryId })).success, true);
  assert.equal(h.store[itemKey][0].title, video.title);
  assert.equal(h.store[itemKey][0].videoSummaryId, undefined);
  const after = await h.api.reviewJobs(video.id);
  assert.equal(after.find(job => job.id === written.id).status, "undone");
  assert.equal(after.find(job => job.id === failed.id).status, "failed");
});

test("a worker restart preserves both the interrupted run and its predecessor", async () => {
  let finish;
  const before = fixture({ complete: (_, attempt) => attempt === 1
    ? { title: "Generated title", highlights: [{ cueId: 1, text: "Scene setup" }] }
    : new Promise(resolve => { finish = resolve; }) });
  await before.start();
  await before.settled();
  const [written] = await before.api.reviewJobs(video.id);
  await before.start();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  const after = fixture({ state: before.store, records: before.records });
  await after.api.wake();
  finish({ title: "Late model response", highlights: [{ cueId: 1, text: "Scene setup" }] });
  await before.settled();
  const history = await after.api.reviewJobs(video.id);
  assert.equal(history.find(job => job.status === "interrupted").canUndo, false);
  assert.equal(history.find(job => job.id === written.id).summaryId, written.summaryId);
  assert.equal((await after.handle("UNDO", { summaryId: written.summaryId })).success, true);
  assert.equal(after.requests.length, 0);
});

test("a new summary that leaves the title intact keeps its preceding AI title undoable", async () => {
  const h = fixture({ complete: (_, attempt) => ({
    title: "Generated title", description: attempt === 1 ? "First description" : "Second description",
    highlights: [{ cueId: 1, text: "Highlight " + (attempt === 1 ? "one" : "two") }]
  }) });
  await h.start();
  await h.settled();
  const [first] = await h.api.reviewJobs(video.id);
  await h.start();
  await h.settled();
  const records = await h.api.reviewJobs(video.id);
  const older = records.find(job => job.id === first.id);
  const newer = records.find(job => job.id !== first.id);
  assert.deepEqual(Array.from(older.undoFields), ["title"]);
  assert.deepEqual(Array.from(newer.undoFields), ["description", "videoSummaryId"]);
  const undone = await h.handle("UNDO", { summaryId: older.summaryId });
  assert.deepEqual(Array.from(undone.fields), ["title"]);
  assert.equal(h.store[itemKey][0].videoSummaryId, newer.summaryId);
  assert.equal(h.store[itemKey][0].description, "Second description");
});

test("single-item history without a deep job skips collection and config reads", async () => {
  const h = fixture();
  assert.equal((await h.api.reviewJobs(video.id)).length, 0);
  assert.equal(h.configReads, 0);
  assert.deepEqual(h.reads.map(keys => Array.from(keys)), [[dataKey, jobsKey, generationKey]]);
  await h.start();
  await h.settled();
  const before = h.configReads;
  assert.equal((await h.api.reviewJobs(video.id)).length, 1);
  assert.equal(h.configReads, before, "validating a completed result uses its receipts and current collection");
});
