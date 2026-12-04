const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const root = path.join(__dirname, "..");
const jobsScript = fs.readFileSync(path.join(root, "ai-jobs.js"), "utf8");
const storageScript = fs.readFileSync(path.join(root, "collection-storage.js"), "utf8");
const keys = { jobs: "leafMoorAIJobs", batches: "leafMoorAIJobBatches", items: "leafMoorItems", projects: "leafMoorProjects" };
const clone = value => JSON.parse(JSON.stringify(value));
const answer = (choice = "work", alternatives = []) => ({ choice, alternatives, clear: true, reason: "short result" });
const project = (id = "work", name = "Work") => ({ id, name });
const item = (id, fields = {}) => ({
  id, title: "Work private topic", description: "Saved description", url: `https://example.com/${id}?secret=123`,
  projectId: null, savedAt: 321, ...fields
});

function defer() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function until(check, description) {
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 4));
  }
  assert.fail(description);
}

function makeWorker({ store = {}, sessionStore, enabled = true, autoApply = false, autoWrite = false,
  execute, extract, findOpen, forWriting, fillXPost, notify = true } = {}) {
  const config = {
    enabled, autoApply, autoWrite, activeId: "profile", revision: 1, excludedDomains: ["blocked.com"], bodyDomains: [],
    profiles: [{ id: "profile", tested: true }]
  };
  const calls = [];
  const extractions = [];
  const lookups = [];
  const writes = [];
  const reads = [];
  const hashes = [];
  const listeners = [];
  const alarms = new Map();
  let stopped = false;
  let afterWrite = null;
  const local = {
    async get(names) {
      if (stopped) throw new Error("Worker stopped");
      const requested = typeof names === "string" ? [names] : [...names];
      reads.push(requested);
      return clone(Object.fromEntries(requested.filter(name => Object.hasOwn(store, name)).map(name => [name, store[name]])));
    },
    async set(write) {
      if (stopped) throw new Error("Worker stopped");
      const result = clone(write);
      Object.assign(store, result);
      writes.push(result);
      afterWrite?.(result);
      if (!stopped && notify) {
        for (const listener of listeners) listener(result, "local");
      }
    }
  };
  const projectDefinition = value => value && !value.archived && value.aiEligible !== false
    ? { id: value.id, name: value.name, note: value.note || "", keywords: value.aiKeywords || [] } : null;
  const model = {
    async getConfig() { return clone(config); },
    blocked(value, prefs) { return prefs.excludedDomains.includes(new URL(value.url).hostname); },
    bodyAllowed(value, prefs) { return prefs.bodyDomains.includes(new URL(value.url).hostname); },
    projectDefinition,
    prepare(value, projects) {
      const candidates = projects.map(projectDefinition).filter(Boolean);
      const matches = candidates.flatMap(candidate => {
        const term = [candidate.name, ...candidate.keywords].find(word => value.title.toLowerCase().includes(word.toLowerCase()));
        return term ? [[candidate.id, term]] : [];
      });
      return { candidates, evidenceId: matches.length === 1 ? matches[0][0] : null, evidenceById: Object.fromEntries(matches) };
    },
    hasWritingEvidence(page, body, fields) {
      return Boolean((page.description ?? page.summary) || body || (fields?.includes("title") && page.title));
    },
    async classify(prefs, page, candidates, body, signal, options) {
      const state = store[keys.jobs]?.find(entry => entry.itemId === page.id && entry.status === "sent");
      assert.ok(state || options?.manual, "durable intent must precede automatic billable calls");
      const call = { page, prefs, candidates, body, signal, options, jobId: state?.id };
      calls.push(call);
      return execute ? execute(call) : answer();
    }
  };
  const chrome = {
    storage: {
      local,
      ...(sessionStore && { session: {
        async get(key) { return Object.hasOwn(sessionStore, key) ? { [key]: clone(sessionStore[key]) } : {}; },
        async set(write) { Object.assign(sessionStore, clone(write)); },
        async remove(key) { delete sessionStore[key]; }
      } }),
      onChanged: { addListener: listener => listeners.push(listener) }
    },
    alarms: {
      get: async id => alarms.get(id), create: async (id, options) => alarms.set(id, options),
      clear: async id => alarms.delete(id), onAlarm: { addListener() {} }
    }
  };
  const crypto = {
    randomUUID: () => webcrypto.randomUUID(),
    subtle: { digest: (algorithm, bytes) => {
      hashes.push(new TextDecoder().decode(bytes));
      return webcrypto.subtle.digest(algorithm, bytes);
    } }
  };
  const ctx = vm.createContext({
    chrome, crypto, TextEncoder, URL, AbortController, LeafMoorAIModel: model,
    STORAGE_KEY: keys.items, PROJECTS_KEY: keys.projects,
    LeafMoorAIBody: {
      fillXPost,
      async findOpen(...args) { lookups.push(args); return findOpen?.(...args) || null; },
      async extract(...args) { extractions.push(args); return extract ? extract(...args) : "Visible article text"; },
      async forWriting(...args) { return forWriting?.(...args) || { text: "", source: "metadata" }; }
    }
  });
  if (autoWrite || forWriting || fillXPost) {
    for (const file of ["ai-writing.js", "x-post.js", "x-post-save.js"]) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx);
    }
  }
  vm.runInContext(storageScript, ctx);
  vm.runInContext(jobsScript, ctx);
  const engine = ctx.LeafMoorAIJobs;
  const request = async (type, fields = {}) => clone(await engine.handle({ type, ...fields }));
  const write = updates => ctx.queueItemWrite(() => local.set(updates));
  const saveNew = (entries, tabs = {}, group, fallback = false, intents = {}) => ctx.queueItemWrite(async () => {
    const patch = { [keys.items]: [...(store[keys.items] || []), ...entries] };
    const selected = entries.map(entry => ({ item: entry, tab: tabs[entry.id], intent: intents[entry.id] }));
    await engine.stageNew(patch, selected, store.leafMoorCollectionGeneration ?? 0, group);
    await local.set(fallback ? { [keys.items]: patch[keys.items] } : patch);
  });
  return {
    request, write, saveNew, config, calls, extractions, lookups, writes, reads, hashes, store, engine,
    mutate: (id, patch) => ctx.mutateItems({ operation: "update", ids: [id], patch }),
    changeGroup: message => ctx.mutateProjectGroup(message),
    viewedItem(id) {
      const entry = store[keys.items].find(candidate => candidate.id === id);
      const writer = ctx.LeafMoorWriting;
      return {
        url: entry.url, source: entry.source, kind: entry.kind, savedAt: entry.savedAt,
        ...writer.snapshot(entry), generation: store.leafMoorCollectionGeneration ?? 0,
        original: { title: writer.original(entry, "title"), description: writer.original(entry, "description") }
      };
    },
    watchWrite: callback => { afterWrite = callback; },
    quickWriteId: id => ctx.LeafMoorWriting.quickWriteId(store[keys.items].find(entry => entry.id === id)),
    stop: () => { stopped = true; },
    purge: ids => ctx.queueItemWrite(async () => {
      const clear = ids === null;
      const patch = {
        [keys.items]: clear ? [] : store[keys.items].filter(entry => !ids.includes(entry.id)),
        ...(clear ? { leafMoorCollectionGeneration: webcrypto.randomUUID() } : {})
      };
      await engine.purgeItems(patch, ids);
      await local.set(patch);
    })
  };
}

const jobs = worker => worker.store[keys.jobs] || [];
const status = (worker, id) => jobs(worker).find(job => job.itemId === id)?.status;
const approvalFor = worker => worker.engine.approvalFor(worker.store.leafMoorCollectionGeneration ?? 0);

async function enqueue(worker, itemIds) {
  const preview = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds });
  return worker.request("AI_ENQUEUE_SELECTED", { itemIds, approval: preview.approval });
}

test("disabled, excluded, duplicate IDs and historical items create no automatic model work", async () => {
  const worker = makeWorker({ enabled: false, store: { [keys.projects]: [project()], [keys.items]: [item("historical")] } });
  await worker.saveNew([item("disabled")]);
  assert.deepEqual(jobs(worker), []);
  worker.config.enabled = true;
  await worker.engine.configChanged();
  assert.equal(worker.calls.length, 0);
  await worker.saveNew([
    item("blocked", { url: "https://blocked.com/hidden" }), item("private", { aiExcluded: true }),
    item("pack", { kind: "tabs" }), item("filed", { projectId: "work" }), item("historical"), item("fresh")
  ]);
  const combined = worker.writes.find(write => write[keys.items]?.some(entry => entry.id === "fresh"));
  assert.ok(combined[keys.jobs]?.some(job => job.itemId === "fresh"));
  await until(() => status(worker, "fresh") === "suggested", "fresh marker should lead to a suggestion");
  assert.deepEqual(worker.calls.map(call => call.page.id), ["fresh"]);
  assert.equal((await worker.request("AI_REVIEW_STATE", { itemId: "fresh" })).jobs[0].evidenceText, "Work");
});

test("a sent intent becomes interrupted after worker restart while unsent work resumes", async () => {
  const blocked = defer();
  const worker = makeWorker({ execute: () => blocked.promise, store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("first"), item("second"), item("third")]);
  await until(() => worker.calls.length === 2, "initial worker should reserve two requests");
  worker.stop();
  const restarted = makeWorker({ store: worker.store });
  await until(() => status(restarted, "third") === "suggested", "unsent job should resume");
  assert.deepEqual(restarted.calls.map(call => call.page.id), ["third"]);
  assert.equal(status(restarted, "first"), "interrupted");
  assert.equal(status(restarted, "second"), "interrupted");
  blocked.resolve(answer());
});

test("a persisted answer is resumed without a duplicate provider call", async () => {
  const store = { [keys.projects]: [project()] };
  const worker = makeWorker({ store, autoApply: true });
  worker.watchWrite(write => {
    if (write[keys.jobs]?.some(job => job.status === "answered")) worker.stop();
  });
  await worker.saveNew([item("answered")]);
  await until(() => status(worker, "answered") === "answered", "worker stops after persisting the answer");
  const restarted = makeWorker({ store, autoApply: true });
  await until(() => status(restarted, "answered") === "applied", "answer should be finalized after restart");
  assert.equal(restarted.calls.length, 0);
  assert.equal(store[keys.items][0].projectId, "work");
  const log = JSON.stringify(jobs(restarted));
  for (const text of ["private topic", "secret=123", "Saved description", "short result", "Visible article text"]) {
    assert.ok(!log.includes(text), `terminal log contains ${text}`);
  }
});

test("selected batches count independent results and cancel only unsent work", async () => {
  const gate = defer();
  const store = { [keys.projects]: [project()], [keys.items]: [item("one"), item("two"), item("three"), item("pack", { kind: "tabs" })] };
  const worker = makeWorker({ execute: () => gate.promise, store, autoApply: true });
  const itemIds = ["one", "two", "three", "pack", "missing", "one"];
  const { approval, ...preview } = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds });
  assert.deepEqual(preview, {
    success: true, eligibleIds: ["one", "two", "three"], eligible: 3, total: 5
  });
  assert.deepEqual({ revision: approval.revision, profileId: approval.profileId, generation: approval.generation }, {
    revision: 1, profileId: "profile", generation: 0
  });
  assert.equal(worker.calls.length, 0);
  const batch = await worker.request("AI_ENQUEUE_SELECTED", { itemIds, approval });
  assert.equal(batch.queued, 3);
  assert.equal(batch.skipped, 2);
  await until(() => worker.calls.length === 2, "selected starts exactly two concurrent calls");
  const duplicate = await enqueue(worker, ["one", "two"]);
  assert.deepEqual(duplicate, { success: true, total: 2, queued: 0, skipped: 2 });
  assert.deepEqual(await worker.request("AI_CANCEL", { batchId: batch.batchId }), { success: true, canceled: 1 });
  gate.resolve(answer());
  await until(() => status(worker, "one") === "suggested" && status(worker, "two") === "suggested", "active work remains reviewable");
  const state = await worker.request("AI_REVIEW_STATE");
  const { id, total, queued, running, suggested, skipped, canceled, done } = state.batches[0];
  assert.deepEqual({ id, total, queued, running, suggested, skipped, canceled, done }, {
    id: batch.batchId, total: 5, queued: 0, running: 0, suggested: 2, skipped: 2, canceled: 1, done: 5
  });
  assert.equal(state.associations.three.suppressed, true);
  assert.equal(worker.calls.length, 2);
  assert.ok(store[keys.items].every(entry => entry.projectId === null));
});

test("selected approval skips replacements, edits, placement ABA and newly eligible items", async () => {
  const entries = [item("untouched"), item("replaced"), item("edited"), item("moved"), item("filed", { projectId: "work" })];
  const itemIds = entries.map(entry => entry.id);
  const worker = makeWorker({ store: { [keys.projects]: [project()], [keys.items]: entries } });
  const preview = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds });
  assert.deepEqual(preview.eligibleIds, ["untouched", "replaced", "edited", "moved"]);
  assert.equal(worker.calls.length, 0);

  await worker.purge(["replaced"]);
  await worker.write({ [keys.items]: [entries[0], { ...entries[2], title: "Edited title", aiRevision: 1 },
    { ...entries[3], projectId: "work", aiRevision: 1 }, { ...entries[4], projectId: null },
    item("replaced", { url: "https://example.com/imported-page" })] });
  await worker.write({ [keys.items]: worker.store[keys.items].map(entry => entry.id === "moved"
    ? { ...entry, projectId: null, aiRevision: 2 } : entry) });
  const result = await worker.request("AI_ENQUEUE_SELECTED", { itemIds, approval: preview.approval });
  assert.equal(result.queued, 1);
  assert.equal(result.skipped, 4);
  assert.deepEqual(jobs(worker).map(job => job.itemId), ["untouched"]);
  await until(() => status(worker, "untouched") === "suggested", "unchanged item should run");
  assert.deepEqual(worker.calls.map(call => call.page.id), ["untouched"]);
});

test("auto applies only with unique current evidence and permits atomic review, dismiss, and undo", async () => {
  const gate = defer();
  const worker = makeWorker({
    autoApply: true, execute: call => call.page.id === "ambiguous" ? gate.promise : answer("work", ["other"]),
    store: { [keys.projects]: [project(), project("other", "Unrelated")] }
  });
  await worker.saveNew([item("applied"), item("ambiguous"), item("no-evidence", { title: "Anything else" })]);
  await until(() => status(worker, "applied") === "applied" && worker.calls.some(call => call.page.id === "ambiguous"), "auto evidence case");
  await worker.write({ [keys.projects]: [project(), { ...project("other", "Renamed"), aiKeywords: ["Work"] }] });
  gate.resolve(answer());
  await until(() => status(worker, "ambiguous") === "suggested" && status(worker, "no-evidence") === "suggested", "ambiguous result must remain pending");
  const state = await worker.request("AI_REVIEW_STATE");
  const lookup = id => state.jobs.find(job => job.itemId === id);
  const applied = lookup("applied");
  assert.equal(applied.appliedBy, "rule");
  assert.ok(applied.evidenceText);
  assert.equal(applied.canUndo, true);
  assert.equal((await worker.request("AI_UNDO", { jobId: applied.id })).success, true);
  assert.equal(status(worker, "applied"), "undone");
  assert.equal((await worker.request("AI_UNDO", { jobId: applied.id })).success, false);
  worker.writes.length = 0;
  const ambiguous = lookup("ambiguous");
  const bulk = await worker.request("AI_APPLY_BULK", {
    selections: [{ jobId: ambiguous.id }, { jobId: ambiguous.id }, { jobId: "gone" }]
  });
  assert.deepEqual(bulk, { success: true, applied: 1, skipped: 1, conflicts: 1 });
  const moves = worker.writes.filter(write => write[keys.items]);
  assert.equal(moves.length, 1);
  assert.equal(moves[0][keys.jobs].find(job => job.id === ambiguous.id).status, "applied");
  assert.equal(moves[0][keys.jobs].find(job => job.id === ambiguous.id).appliedBy, "user");
  assert.equal((await worker.request("AI_DISMISS", { jobId: lookup("no-evidence").id })).success, true);
  assert.equal((await worker.request("AI_REVIEW_STATE")).associations["no-evidence"].suppressed, true);
});

test("classification uses each candidate's group without invalidating the result on a group change", async () => {
  const gate = defer();
  const worker = makeWorker({ autoApply: true, execute: () => gate.promise,
    store: { [keys.projects]: [project(), project("other", "Other")] } });
  const { group: original } = await worker.changeGroup({ operation: "create", name: "Research", addIds: ["work"] });
  await worker.changeGroup({ operation: "create", name: "Empty group" });
  await worker.saveNew([item("grouped")]);
  await until(() => worker.calls.length === 1, "dispatch the grouped candidate");
  assert.deepEqual(clone(worker.calls[0].candidates.map(({ id, groupName }) => [id, groupName || ""])),
    [["work", "Research"], ["other", ""]]);
  await worker.changeGroup({ operation: "rename", id: original.id, name: "Renamed" });
  const { group } = await worker.changeGroup({ operation: "create", name: "New group", addIds: ["work"] });
  await worker.changeGroup({ operation: "collapse", id: group.id, collapsed: true });
  gate.resolve(answer());
  await until(() => status(worker, "grouped") === "applied", "grouping alone should not invalidate the project");
  assert.equal(worker.store[keys.items][0].projectId, "work");
  assert.equal(worker.store[keys.projects][0].groupId, group.id);
  assert.equal(worker.calls.length, 1);
  assert.equal(JSON.stringify(jobs(worker)).includes("Research"), false,
    "suggestions don't persist a snapshot of the group name");
});

test("manual move ABA, target changes, deletion, and clear reject old responses", async () => {
  const gate = defer();
  const worker = makeWorker({ autoApply: true, execute: () => gate.promise, store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("moved"), item("renamed"), item("deleted"), item("cleared")]);
  await until(() => worker.calls.length === 2, "two calls before manual changes");
  const change = projectId => (worker.store[keys.items].map(entry => entry.id === "moved"
    ? { ...entry, projectId, aiRevision: (entry.aiRevision || 0) + 1 } : entry));
  await worker.write({ [keys.items]: change("work") });
  await worker.write({ [keys.items]: change(null), [keys.projects]: [project("work", "New topic")] });
  await worker.purge(["deleted"]);
  gate.resolve(answer());
  await until(() => status(worker, "moved") === "stale" && status(worker, "renamed") === "stale", "ABA and target changes must defeat old responses");
  assert.equal(status(worker, "deleted"), undefined);
  await worker.purge(null);
  await worker.engine.wake();
  assert.deepEqual(worker.store[keys.items], []);
  assert.deepEqual(worker.store[keys.jobs], []);
  assert.deepEqual(worker.store[keys.batches], []);
});

test("purging aborts pending provider dispatch before storage change notifications", async () => {
  const gate = defer();
  const sends = [];
  const worker = makeWorker({
    notify: false,
    store: { [keys.projects]: [project()] },
    execute: async call => {
      await gate.promise;
      if (call.signal.aborted) throw new Error("ABORTED");
      sends.push(call.page.id);
      return answer();
    }
  });
  await worker.saveNew([item("deleted"), item("cleared")]);
  void worker.engine.wake();
  await until(() => worker.calls.length === 2, "both slots should reach provider preflight");
  await worker.purge(["deleted"]);
  const deleted = worker.calls.find(call => call.page.id === "deleted");
  const cleared = worker.calls.find(call => call.page.id === "cleared");
  assert.equal(deleted.signal.aborted, true);
  assert.equal(cleared.signal.aborted, false);
  await worker.purge(null);
  assert.equal(cleared.signal.aborted, true);
  gate.resolve();
  await worker.engine.wake();
  assert.deepEqual(sends, []);
  assert.deepEqual(jobs(worker), []);
});

test("body capture stays transient, explicit retry reuses a valid reference, and selected history uses metadata", async () => {
  let failures = 1;
  const worker = makeWorker({
    execute: () => { if (failures-- > 0) throw new Error("untrusted response with token"); return answer(); },
    store: { [keys.projects]: [project()], [keys.items]: [item("historical")] }
  });
  worker.config.bodyDomains.push("example.com");
  const tab = { tabId: 3, windowId: 4, documentId: "live-document", url: item("current").url };
  await worker.saveNew([item("current")], { current: tab });
  await until(() => status(worker, "current") === "failed", "quarantine failed request");
  assert.equal(worker.calls[0].body, "Visible article text");
  assert.equal(jobs(worker)[0].code, "NETWORK_ERROR");
  assert.ok(!JSON.stringify(jobs(worker)).includes("untrusted response"));
  assert.ok(!JSON.stringify(jobs(worker)).includes(tab.documentId));
  const retry = await worker.request("AI_RETRY", { jobId: jobs(worker)[0].id });
  assert.equal(retry.success, true);
  await enqueue(worker, ["historical"]);
  await until(() => worker.calls.length === 3, "body retry and metadata-only selection should run");
  assert.equal(worker.calls.find(call => call.page.id === "historical").body, "");
  assert.equal(worker.calls.find(call => call.jobId === retry.jobId).body, "Visible article text");
  assert.equal(worker.extractions.length, 2);
});

test("a failed job cannot be retried after a newer job is dismissed", async () => {
  let attempts = 0;
  const worker = makeWorker({
    execute: () => {
      if (attempts++ === 0) throw new Error("NETWORK_ERROR");
      return answer();
    },
    store: { [keys.projects]: [project()] }
  });
  await worker.saveNew([item("current")]);
  await until(() => status(worker, "current") === "failed", "first attempt should fail");
  const original = jobs(worker)[0].id;
  const retry = await worker.request("AI_RETRY", { jobId: original });
  assert.equal(retry.success, true);
  await until(() => jobs(worker).find(job => job.id === retry.jobId)?.status === "suggested", "new attempt should be reviewable");
  assert.equal((await worker.request("AI_DISMISS", { jobId: retry.jobId })).success, true);
  const review = await worker.request("AI_REVIEW_STATE");
  assert.equal(review.jobs.find(job => job.id === original).canRetry, false);
  assert.deepEqual(await worker.request("AI_RETRY", { jobId: original }), { success: false, code: "CONFLICT" });
  assert.equal(jobs(worker).length, 2);
  assert.equal(worker.calls.length, 2);
});

test("retention removes old and excess terminal jobs and preserves live suggestions", async () => {
  const worker = makeWorker({ store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("pending")]);
  await until(() => status(worker, "pending") === "suggested", "create one durable suggestion");
  const now = Date.now();
  const terminal = Array.from({ length: 105 }, (_, index) => ({
    id: `old-${index}`, itemId: "pending", status: "failed", createdAt: index, updatedAt: now - index
  }));
  terminal.push({ ...terminal[0], id: "expired", updatedAt: now - 31 * 86400000 });
  await worker.write({ [keys.jobs]: [...jobs(worker), ...terminal] });
  const state = await worker.request("AI_REVIEW_STATE");
  assert.equal(state.jobs.length, 101);
  assert.equal(state.jobs[0].status, "suggested");
  assert.ok(!state.jobs.some(job => job.id === "expired"));
});

test("empty summary and passive wakes avoid loading the entire collection", async () => {
  const worker = makeWorker({ enabled: false, store: { [keys.items]: [item("existing")], [keys.projects]: [project()] } });
  await worker.engine.wake();
  await worker.saveNew([item("saved-without-ai")]);
  const view = await worker.request("AI_REVIEW_STATE", { summaryOnly: true });
  assert.deepEqual(view.itemStates, []);
  assert.equal(view.ready, false);
  assert.equal(view.enabled, false);
  assert.ok(worker.reads.length > 0);
  assert.ok(worker.reads.every(request => !request.includes(keys.items) && !request.includes(keys.projects)));
});

test("review summary reports retained history without loading collection data or writing", async () => {
  const worker = makeWorker({ enabled: false, notify: false, store: {
    [keys.items]: [item("old")], [keys.projects]: [project()],
    [keys.jobs]: [{ id: "past", itemId: "old", status: "failed", createdAt: Date.now(), updatedAt: Date.now() }]
  } });
  await worker.engine.wake();
  worker.reads.length = 0;
  worker.writes.length = 0;
  worker.hashes.length = 0;
  const summary = await worker.request("AI_REVIEW_STATE", { summaryOnly: true });
  const { itemStates, ...flags } = summary;
  assert.deepEqual(flags, {
    success: true, enabled: false, ready: false, autoApply: false, hasHistory: true
  });
  assert.deepEqual(itemStates.map(({ itemId, classificationStatus, canRetry }) =>
    [itemId, classificationStatus, canRetry]), [["old", "failed", false]]);
  assert.deepEqual(worker.reads, [[keys.jobs, keys.batches]]);
  assert.deepEqual(worker.writes, []);
  assert.deepEqual(worker.hashes, []);
  assert.equal((await worker.request("AI_REVIEW_STATE")).hasHistory, true);
});

test("single-item review bypasses missing items and leaves unrelated jobs untouched", async () => {
  const worker = makeWorker({ notify: false, store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("current"), item("unrelated")]);
  void worker.engine.wake();
  await until(() => jobs(worker).length === 2 && jobs(worker).every(job => job.status === "suggested"), "both results should be reviewable");
  await worker.engine.wake();
  await worker.write({ [keys.items]: worker.store[keys.items].map(entry => entry.id === "unrelated"
    ? { ...entry, title: "Changed unrelated page", aiRevision: 1 } : entry) });
  worker.reads.length = 0;
  worker.writes.length = 0;
  worker.hashes.length = 0;
  const missing = await worker.request("AI_REVIEW_STATE", { itemId: "missing" });
  assert.deepEqual(missing.jobs, []);
  assert.deepEqual(worker.hashes, [], "a single-item lookup does not verify receipts belonging to other pages");
  const current = await worker.request("AI_REVIEW_STATE", { itemId: "current" });
  assert.deepEqual(current.jobs.map(job => job.itemId), ["current"]);
  assert.equal(current.jobs[0].canApply, true);
  assert.equal(status(worker, "unrelated"), "suggested");
  assert.deepEqual(worker.writes, []);
  assert.equal(worker.hashes.length, 2);
  assert.ok(worker.hashes.some(input => input.includes("https://example.com/current")));
});

test("explicit picker saves share durable progress and cancel across future committed chunks", async () => {
  const gate = defer();
  const worker = makeWorker({ execute: () => gate.promise, autoApply: true, store: { [keys.projects]: [project()] } });
  const group = { batchId: "picker-operation", total: 6, approval: await approvalFor(worker) };
  await worker.saveNew([item("a"), item("b"), item("c")], {}, group);
  await until(() => worker.calls.length === 2, "first picker chunk should send two requests");
  assert.deepEqual((await worker.request("AI_REVIEW_STATE", { summaryOnly: true })).activeBatchIds, [group.batchId]);
  assert.deepEqual(await worker.request("AI_CANCEL", { batchId: group.batchId }), {
    success: true, canceled: 1, futureCanceled: true
  });
  await worker.saveNew([item("fallback")], {}, group, true);
  await worker.saveNew([item("d"), item("e")], {}, group);
  await worker.engine.closeBatch(group.batchId, 0);
  gate.resolve(answer());
  await until(() => status(worker, "a") === "applied" && status(worker, "b") === "applied", "new picker saves honor auto apply");
  assert.equal(worker.calls.length, 2);
  assert.deepEqual((await worker.request("AI_REVIEW_STATE", { summaryOnly: true })).activeBatchIds ?? [], []);
  const { id, planned, total, canceled, applied, done, open, cancelRequested } = (await worker.request("AI_REVIEW_STATE")).batches[0];
  assert.deepEqual({ id, planned, total, canceled, applied, done, open, cancelRequested }, {
    id: group.batchId, planned: 6, total: 5, canceled: 3, applied: 2, done: 5, open: undefined, cancelRequested: true
  });
  assert.equal(worker.store[keys.items].length, 6);
});

test("manual selection can use an already-open matching page only with domain consent", async () => {
  const worker = makeWorker({
    store: { [keys.projects]: [project()], [keys.items]: [item("consented"), item("other", { url: "https://other.org/read" })] },
    findOpen: entry => ({ tabId: 1, windowId: 2, url: entry.url, documentId: "verified-open-document" })
  });
  worker.config.bodyDomains.push("example.com");
  await enqueue(worker, ["consented", "other"]);
  await until(() => worker.calls.length === 2, "expected metadata and consented body calls");
  assert.deepEqual(worker.lookups.map(([entry]) => entry.id), ["consented"]);
  assert.equal(worker.calls.find(call => call.page.id === "consented").body, "Visible article text");
  assert.equal(worker.calls.find(call => call.page.id === "other").body, "");
});

test("unavailable settings preserve queued tasks, revoked settings discard stale replies", async () => {
  const gate = defer();
  const worker = makeWorker({ execute: () => gate.promise, autoApply: true, store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("in-progress"), item("queued"), item("waiting")]);
  await until(() => worker.calls.length === 2, "two requests before config storage loss");
  worker.config.unavailable = true;
  await worker.engine.configChanged();
  assert.equal(status(worker, "waiting"), "queued");
  assert.equal(status(worker, "in-progress"), "sent");
  delete worker.config.unavailable;
  worker.config.enabled = false;
  worker.config.revision++;
  await worker.engine.configChanged();
  await until(() => status(worker, "in-progress") === "stale", "deactivated configuration should invalidate sent request");
  assert.equal(worker.calls[0].signal.aborted, true);
  gate.resolve(answer());
  await until(() => status(worker, "waiting") === "stale", "deactivated configuration should invalidate queued work without sending");
  assert.equal(worker.calls.length, 2);
  assert.ok(worker.store[keys.items].every(entry => entry.projectId === null));
});

test("settings-only changes preserve sent and queued jobs, suggestions, and previous approvals", async () => {
  const gate = defer();
  const worker = makeWorker({
    store: { [keys.projects]: [project()], [keys.items]: [item("selected"), item("revoked")] },
    execute: ({ page }) => page.id.startsWith("running") ? gate.promise : answer()
  });
  worker.config.executionRevision = 1;
  await worker.saveNew([item("existing-suggestion")]);
  await until(() => status(worker, "existing-suggestion") === "suggested", "initial suggestion");
  await worker.saveNew([item("running-1"), item("running-2"), item("waiting")]);
  await until(() => worker.calls.length === 3, "both delayed requests should start");
  const preview = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds: ["selected"] });
  assert.equal(status(worker, "waiting"), "queued");

  worker.config.revision += 2;
  worker.config.profiles[0].name = "Renamed";
  worker.config.profiles.push({ id: "inactive", tested: true });
  await worker.engine.configChanged();
  assert.equal(status(worker, "running-1"), "sent");
  assert.equal(status(worker, "waiting"), "queued");
  assert.equal(status(worker, "existing-suggestion"), "suggested");
  assert.equal(worker.calls[1].signal.aborted, false);
  assert.equal((await worker.request("AI_ENQUEUE_SELECTED", { itemIds: preview.eligibleIds, approval: preview.approval })).queued, 1);
  const existing = jobs(worker).find(job => job.itemId === "existing-suggestion");
  assert.equal((await worker.request("AI_APPLY", { jobId: existing.id })).success, true);
  gate.resolve(answer());
  await until(() => ["running-1", "running-2", "waiting", "selected"].every(id => status(worker, id) === "suggested"),
    "all four jobs should complete with the same execution revision");

  const { approval } = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds: ["revoked"] });
  worker.config.revision += 2;
  worker.config.executionRevision = worker.config.revision;
  await worker.engine.configChanged();
  assert.equal(status(worker, "waiting"), "stale");
  assert.deepEqual(await worker.request("AI_ENQUEUE_SELECTED", { itemIds: ["revoked"], approval }), {
    success: false, code: "CONFIG_CHANGED"
  });
});

test("approval cannot be reused after model or data changes, including later picker chunks", async () => {
  const store = { [keys.projects]: [project()], [keys.items]: [item("saved")] };
  const worker = makeWorker({ store });
  const preview = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds: ["saved"] });
  const group = { batchId: "picker-operation", total: 2, approval: preview.approval };
  await worker.saveNew([item("first-chunk")], {}, group);
  await until(() => status(worker, "first-chunk") === "suggested", "first picker chunk should use approved profile");
  worker.config.profiles.push({ id: "new-profile", tested: true });
  worker.config.activeId = "new-profile";
  worker.config.revision++;
  await worker.engine.configChanged();
  assert.deepEqual(await worker.request("AI_ENQUEUE_SELECTED", { itemIds: preview.eligibleIds, approval: preview.approval }), {
    success: false, code: "CONFIG_CHANGED"
  });
  await worker.saveNew([item("second-chunk")], {}, group);
  await worker.engine.closeBatch(group.batchId, 0);
  assert.equal(worker.calls.length, 1);
  assert.equal(status(worker, "second-chunk"), undefined);
  assert.ok(store[keys.items].some(entry => entry.id === "second-chunk"));
  assert.equal((await worker.request("AI_REVIEW_STATE")).batches[0].total, 1);
  const { approval } = await worker.request("AI_PREVIEW_ENQUEUE", { itemIds: ["saved"] });
  await worker.write({ leafMoorCollectionGeneration: "new-generation" });
  assert.deepEqual(await worker.request("AI_ENQUEUE_SELECTED", { itemIds: ["saved"], approval }), {
    success: false, code: "CONFIG_CHANGED"
  });
});

test("undo survives taxonomy and settings changes while respecting intervening placement decisions", async () => {
  const store = { [keys.projects]: [project()] };
  const worker = makeWorker({ store, autoApply: true, forWriting() {} });
  await worker.saveNew([item("still-assigned"), item("manually-moved")]);
  await until(() => jobs(worker).length === 2 && jobs(worker).every(job => job.status === "applied"), "two moves finish");
  worker.config.enabled = false;
  worker.config.revision++;
  const renamed = { ...project("work", "New label"), aiKeywords: ["Different word"] };
  await worker.write({ [keys.projects]: [renamed] });
  await worker.mutate("manually-moved", { projectId: null });
  await worker.mutate("manually-moved", { projectId: "work" });
  const state = await worker.request("AI_REVIEW_STATE");
  const unchanged = state.jobs.find(job => job.itemId === "still-assigned");
  const changed = state.jobs.find(job => job.itemId === "manually-moved");
  assert.equal(state.enabled, false);
  assert.equal(unchanged.canUndo, true);
  assert.equal(changed.canUndo, false);
  assert.equal((await worker.request("AI_UNDO", { jobId: unchanged.id })).success, true);
  assert.equal((await worker.request("AI_UNDO", { jobId: changed.id })).success, false);
  assert.equal(store[keys.items].find(entry => entry.id === "manually-moved").projectId, "work");
});

test("alternative-only suggestions require the user to name a project", async () => {
  const worker = makeWorker({ execute: () => answer(null, ["work"]), store: { [keys.projects]: [project()] }, autoApply: true });
  await worker.saveNew([item("alternatives")]);
  await until(() => status(worker, "alternatives") === "suggested", "unranked alternative should remain a suggestion");
  const jobId = jobs(worker)[0].id;
  assert.equal((await worker.request("AI_APPLY", { jobId })).success, false);
  assert.deepEqual(await worker.request("AI_APPLY_BULK", { selections: [{ jobId }] }), {
    success: true, applied: 0, skipped: 0, conflicts: 1
  });
  assert.equal((await worker.request("AI_APPLY", { jobId, projectId: "work" })).success, true);
});

const draft = {
  title: "A practical guide to growing rosemary",
  description: "Learn how to grow rosemary in a sunny garden with freely draining soil."
};
const writingAnswer = (choice = "work", fields = draft) => ({ ...answer(choice), writing: fields });
const saved = (worker, id) => worker.store[keys.items].find(entry => entry.id === id);
const requestPreview = (worker, itemId, expected = worker.viewedItem(itemId)) => worker.request("AI_WRITE_PREVIEW", { itemId, expected });
const quickWrite = (worker, itemId, expected = worker.viewedItem(itemId), overwriteHandwritten) => worker.request("AI_QUICK_WRITE", {
  itemId, expected, ...(overwriteHandwritten !== undefined && { overwriteHandwritten })
});
const previewQuickWrite = (worker, itemIds) => worker.request("AI_PREVIEW_QUICK_WRITE", { itemIds });
const enqueueQuickWrite = (worker, itemIds, approval, overwriteHandwritten) => worker.request("AI_ENQUEUE_QUICK_WRITE", {
  itemIds, approval, ...(overwriteHandwritten !== undefined && { overwriteHandwritten })
});

test("local X backfill works with AI off, merges intervening edits and never replaces an existing snapshot", async () => {
  const gate = defer();
  const post = { id: "321", text: "Main post text", author: "@alice", publishedAt: "", source: "local" };
  const page = item("old", { url: "https://x.com/alice/status/321" });
  let reads = 0;
  const worker = makeWorker({ enabled: false, store: { [keys.items]: [page] }, fillXPost: () => {
    reads++;
    return gate.promise;
  } });
  const fill = () => worker.request("AI_FILL_X_POST", { itemId: page.id, expected: worker.viewedItem(page.id) });
  const pending = fill();
  await until(() => reads === 1, "started capturing old post");
  assert.equal((await fill()).code, "BUSY");
  await worker.mutate(page.id, { title: "My later title", titleEdited: true });
  gate.resolve(post);
  assert.deepEqual(await pending, { success: true, xPost: post, added: true });
  assert.equal(saved(worker, page.id).title, "My later title");
  assert.deepEqual(saved(worker, page.id).xPost, post);
  assert.equal((await fill()).added, false);
  assert.equal(reads, 1);
  assert.equal(worker.calls.length, 0);
});

test("delayed X backfill rechecks the collection identity, site exclusions and returned post ID", async () => {
  for (const change of ["restore", "exclude", "wrongId"]) {
    const gate = defer();
    const page = item("old", { url: "https://x.com/alice/status/321" });
    let started = false;
    const worker = makeWorker({ store: { [keys.items]: [page] }, fillXPost: () => {
      started = true;
      return gate.promise;
    } });
    const pending = worker.request("AI_FILL_X_POST", { itemId: page.id, expected: worker.viewedItem(page.id) });
    await until(() => started, "capture started");
    if (change === "restore") await worker.write({ [keys.items]: [{ ...page, aiWriting: { identityRevision: "new" } }] });
    if (change === "exclude") worker.config.excludedDomains.push("x.com");
    gate.resolve({ id: change === "wrongId" ? "322" : "321", text: "Earlier page", source: "public" });
    assert.equal((await pending).code, { restore: "STALE", exclude: "AI_EXCLUDED", wrongId: "X_POST_UNAVAILABLE" }[change]);
    assert.equal(saved(worker, page.id).xPost, undefined);
    assert.equal(worker.calls.length, 0);
  }
});

test("classification reuses a closed X snapshot only with the site grant", async () => {
  for (const granted of [false, true]) {
    const xPost = { id: "321", text: "Short post saved for later", source: "local" };
    const page = item("old", { url: "https://x.com/alice/status/321", description: "", xPost });
    const worker = makeWorker({ store: { [keys.items]: [page], [keys.projects]: [project()] }, forWriting() {} });
    if (granted) worker.config.bodyDomains.push("x.com");
    await enqueue(worker, [page.id]);
    await until(() => worker.calls.length === 1, "classification dispatched");
    assert.equal(worker.calls[0].body.includes(xPost.text), granted);
    assert.equal(worker.lookups.length, 0);
  }
});

test("quick writing and editor previews retain newly retrieved X material independently of model success", async () => {
  const post = { id: "321", text: "Short post saved for later", author: "@alice", publishedAt: "", source: "public" };
  const page = item("old", { url: "https://x.com/alice/status/321" });
  for (const preview of [false, true]) {
    const worker = makeWorker({ store: { [keys.items]: [page] }, forWriting: () => ({
      text: post.text, source: "public", xPost: post
    }), execute: () => { throw new Error("NETWORK_ERROR"); } });
    if (preview) {
      const result = await worker.request("AI_WRITE_PREVIEW", {
        itemId: page.id, expected: worker.viewedItem(page.id), allowPublicFetch: true
      });
      assert.equal(result.code, "NETWORK_ERROR");
      assert.deepEqual(result.xPost, post);
    } else {
      await quickWrite(worker, page.id);
      await until(() => status(worker, page.id) === "failed", "model failure recorded");
    }
    assert.deepEqual(saved(worker, page.id).xPost, post);
    assert.equal(saved(worker, page.id).title, page.title);
    assert.equal(worker.calls.length, 1);
    assert.ok(!JSON.stringify(jobs(worker)).includes(post.text));
  }
});

test("deep steps and quick writing share two slots and a canceled waiter sends nothing", async () => {
  const worker = makeWorker({ store: { [keys.items]: [item("quick")] },
    forWriting: () => ({ text: "", source: "metadata" }), execute: () => writingAnswer() });
  const gate = defer();
  const hold = () => worker.engine.withModelSlot(undefined, () => gate.promise);
  const occupied = [hold(), hold()];
  const abort = new AbortController();
  let ran = false;
  const canceled = assert.rejects(worker.engine.withModelSlot(abort.signal, () => { ran = true; }), /ABORTED/);
  abort.abort();
  const result = await quickWrite(worker, "quick");
  assert.equal(result.queued, 1);
  await worker.engine.wake();
  assert.equal(worker.calls.length, 0);
  assert.equal(status(worker, "quick"), "queued");
  gate.resolve();
  await Promise.all([...occupied, canceled]);
  await until(() => status(worker, "quick") === "written", "waiting job completes after a slot is released");
  assert.equal(ran, false);
  assert.equal(worker.calls.length, 1);
});

test("refresh rewrite is idempotent and skips fields edited after the refresh snapshot", async () => {
  const worker = makeWorker({ store: { [keys.items]: [item("page")] },
    forWriting: () => ({ text: "", source: "metadata" }), execute: () => writingAnswer() });
  const expected = { ...worker.config, snapshots: { page: worker.viewedItem("page") } };
  await worker.mutate("page", { title: "New handwritten title", titleEdited: true });
  const run = () => worker.engine.enqueueRefreshed(["page"], true, 0, "refresh-batch", expected);
  assert.equal((await run()).queued, 1);
  await until(() => status(worker, "page") === "written", "refresh rewrite completes");
  assert.equal((await run()).queued, 1);
  assert.equal(worker.calls.length, 1);
  assert.deepEqual(clone(worker.calls[0].options.fields), ["description"]);
  assert.equal(saved(worker, "page").title, "New handwritten title");
  assert.equal(saved(worker, "page").description, draft.description);
  assert.equal((await worker.engine.enqueueRefreshed(["page"], true, "reset", "other", expected)).ok, false);
});

test("quick writing uses explicit public consent without changing status, project, or a routing suggestion", async () => {
  const captures = [];
  const worker = makeWorker({ store: { [keys.projects]: [project()] }, execute: () => writingAnswer(),
    forWriting: (...args) => {
      captures.push(args);
      return { text: "Public article", source: "public" };
    } });
  await worker.saveNew([item("quick", { status: "done", read: true })]);
  await until(() => status(worker, "quick") === "suggested", "routing suggestion should be ready");
  const suggestion = jobs(worker)[0].id;
  const result = await quickWrite(worker, "quick");
  assert.equal(result.queued, 1);
  await until(() => jobs(worker).some(job => job.batchId === result.batchId && job.status === "written"), "explicit writing completed");
  assert.equal(captures.length, 1);
  assert.equal(captures[0][1], undefined);
  assert.deepEqual(clone(captures[0][4]), { manual: true, allowPublicFetch: true, generation: 0, classificationOnly: false });
  assert.deepEqual(clone(worker.calls[1].options), {
    write: true, bodySource: "public", manual: true, allowPublicFetch: true, fields: ["title", "description"]
  });
  assert.equal(worker.calls[1].body, "Public article");
  assert.equal(worker.calls[1].candidates.length, 0);
  assert.equal(worker.calls[1].jobId, jobs(worker).find(job => job.batchId === result.batchId).id);
  assert.equal(saved(worker, "quick").projectId, null);
  assert.equal(saved(worker, "quick").status, "done");
  assert.equal(saved(worker, "quick").title, draft.title);
  assert.equal(worker.quickWriteId("quick"), result.batchId);
  const review = await worker.request("AI_REVIEW_STATE");
  assert.equal(review.associations.quick.jobId, suggestion);
  assert.equal(review.jobs.find(job => job.id === suggestion).canApply, true);
  assert.equal(review.jobs.find(job => job.intent === "quick-write").canUndoWriting, true);
  assert.equal(review.batches[0].kind, "writing");
  assert.equal(review.batches[0].canUndoWriting, true);
  const revised = await quickWrite(worker, "quick");
  assert.equal(revised.queued, 1);
  await until(() => jobs(worker).some(job => job.batchId === revised.batchId && job.code === "WRITING_UNCHANGED"),
    "the same answer leaves the earlier draft and undo receipt intact");
  assert.equal(worker.quickWriteId("quick"), result.batchId);
  assert.equal(worker.calls.length, 3);
});

test("quick writing previews current eligible IDs and uses one approval with bound configuration and field versions", async () => {
  let captures = 0;
  const worker = makeWorker({ store: { [keys.items]: [
    item("valid"), item("stale"), item("pack", { kind: "tabs" }), item("blocked", { url: "https://blocked.com" }),
    item("held", { titleEdited: true, descriptionEdited: true })
  ] }, execute: () => writingAnswer(), forWriting: () => { captures++; } });
  const ids = ["valid", "stale", "pack", "blocked", "held", "missing", "valid"];
  const preview = await previewQuickWrite(worker, ids);
  const { withHandwritten, ...defaults } = preview;
  assert.deepEqual({ ...defaults, approval: !!defaults.approval }, {
    success: true, total: 6, eligible: 2, eligibleIds: ["valid", "stale"], approval: true
  });
  assert.equal(withHandwritten?.eligible, 3);
  assert.ok(withHandwritten?.approval && withHandwritten.approval !== preview.approval);
  assert.equal(captures, 0);
  assert.equal(worker.calls.length, 0);
  await worker.mutate("stale", { description: "Edited after the preview" });
  const unchanged = await enqueueQuickWrite(worker, ids, preview.approval);
  assert.deepEqual(unchanged, { success: true, batchId: unchanged.batchId, total: 6, queued: 1, skipped: 5 });
  assert.equal((await enqueueQuickWrite(worker, ids, preview.approval)).code, "STALE");
  await until(() => status(worker, "valid") === "written", "approved page was written");
  assert.equal(worker.calls.length, 1);
  assert.equal(saved(worker, "stale").description, "Edited after the preview");

  const current = await previewQuickWrite(worker, ["stale"]);
  worker.config.revision++;
  assert.equal((await enqueueQuickWrite(worker, ["stale"], current.approval)).code, "CONFIG_CHANGED");
  assert.equal(worker.calls.length, 1);
});

test("quick writing pairs mode-bound approvals even when both modes count the same items", async () => {
  const store = { [keys.items]: [item("default", { titleEdited: true }), item("overwrite", { titleEdited: true }),
    item("held-only", { titleEdited: true, descriptionEdited: true }), item("page")] };
  let captures = 0;
  const options = { execute: () => writingAnswer(), forWriting() { captures++; } };
  const worker = makeWorker({ store, ...options });
  const defaults = await previewQuickWrite(worker, ["default"]);
  const overwrite = await previewQuickWrite(worker, ["overwrite"]);
  const heldOnly = await previewQuickWrite(worker, ["held-only"]);
  assert.equal(defaults.eligible, 1);
  assert.equal(defaults.withHandwritten?.eligible, 1);
  assert.ok(defaults.withHandwritten?.approval && defaults.withHandwritten.approval !== defaults.approval);
  assert.deepEqual({ eligible: heldOnly.eligible, eligibleIds: heldOnly.eligibleIds, approval: heldOnly.approval },
    { eligible: 0, eligibleIds: [], approval: null });
  assert.equal(heldOnly.withHandwritten?.eligible, 1);
  assert.equal((await previewQuickWrite(worker, ["page"])).withHandwritten, undefined);
  assert.equal(captures, 0);
  assert.equal(worker.calls.length, 0);

  worker.stop();
  const restarted = makeWorker({ store, ...options });
  assert.equal((await enqueueQuickWrite(restarted, ["default"], defaults.approval, true)).code, "STALE");
  assert.equal((await enqueueQuickWrite(restarted, ["default"], defaults.withHandwritten.approval)).code, "STALE");
  assert.equal((await enqueueQuickWrite(restarted, ["default"], defaults.approval, "false")).code, "INVALID_REQUEST");
  assert.equal(captures, 0);

  const [defaultCommit, siblingCommit] = await Promise.all([
    enqueueQuickWrite(restarted, ["default"], defaults.approval, false),
    enqueueQuickWrite(restarted, ["default"], defaults.withHandwritten.approval, true)
  ]);
  assert.equal(defaultCommit.queued, 1);
  assert.equal(siblingCommit.code, "STALE");
  assert.equal((await enqueueQuickWrite(restarted, ["default"], defaults.approval)).code, "STALE");
  assert.equal((await enqueueQuickWrite(restarted, ["overwrite"], overwrite.withHandwritten.approval, true)).queued, 1);
  assert.equal((await enqueueQuickWrite(restarted, ["overwrite"], overwrite.approval)).code, "STALE");
  assert.equal((await enqueueQuickWrite(restarted, ["overwrite"], overwrite.withHandwritten.approval, true)).code, "STALE");
  assert.equal((await enqueueQuickWrite(restarted, ["held-only"], heldOnly.withHandwritten.approval, true)).queued, 1);

  await until(() => ["default", "overwrite", "held-only"].every(id => status(restarted, id) === "written"),
    "only the confirmed mode for each item should run");
  assert.equal(saved(restarted, "default").title, "Work private topic");
  assert.equal(saved(restarted, "overwrite").title, draft.title);
  assert.equal(saved(restarted, "held-only").title, draft.title);
  assert.equal(captures, 3);
});

test("single overwrite restores the latest handwritten value and validates the prior value on undo", async () => {
  const worker = makeWorker({ store: { [keys.items]: [item("handwritten")] },
    execute: () => writingAnswer(null, { title: draft.title }), forWriting() {} });
  const id = "handwritten";
  const latest = "Updated handwritten title";
  await worker.mutate(id, { title: "First handwritten title", titleEdited: true });
  await worker.mutate(id, { title: latest, titleEdited: true });
  for (const invalid of ["false", null, 0]) {
    assert.equal((await quickWrite(worker, id, worker.viewedItem(id), invalid)).code, "INVALID_REQUEST");
  }
  assert.equal(worker.calls.length, 0);
  const { batchId } = await quickWrite(worker, id, worker.viewedItem(id), true);
  await until(() => status(worker, id) === "written", "the requested handwritten title was replaced");
  assert.equal(saved(worker, id).title, draft.title);
  const current = clone(worker.store[keys.items]);
  const title = current[0].aiWriting.title;
  assert.equal(title.original, "Work private topic");
  assert.equal(title.quickWrite.previous.value, latest);
  assert.ok(worker.writes.filter(write => write[keys.jobs] || write[keys.batches]).every(write =>
    !JSON.stringify([write[keys.jobs], write[keys.batches]]).includes(latest)));

  const changed = clone(current);
  changed[0].aiWriting.title.quickWrite.previous.value = "Changed previous value";
  await worker.write({ [keys.items]: changed });
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId: id, batchId })).undone, 0);
  assert.equal(saved(worker, id).title, draft.title, "an invalid title receipt must not restore substituted text");
  await worker.write({ [keys.items]: current });
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId: id, batchId })).undone, 1);
  assert.equal(saved(worker, id).title, latest);
  assert.equal(saved(worker, id).titleEdited, true);
  assert.equal(saved(worker, id).aiWriting.title.source, "manual");
  assert.equal(saved(worker, id).aiWriting.title.original, "Work private topic");
  assert.ok(worker.viewedItem(id).titleRevision > title.revision);
});

test("explicit overwrite keeps concurrent same-value and edit-away-and-back changes to the affected field", async () => {
  const ids = ["same-value", "edit-back"];
  const gate = defer();
  const worker = makeWorker({ store: { [keys.items]: ids.map(id => item(id, { title: "Current words", titleEdited: true })) },
    execute: () => gate.promise, forWriting() {} });
  const { withHandwritten } = await previewQuickWrite(worker, ids);
  assert.equal((await enqueueQuickWrite(worker, ids, withHandwritten.approval, true)).queued, 2);
  await until(() => worker.calls.length === 2, "both approved requests were sent");
  await worker.mutate("same-value", { title: "Current words", titleEdited: true });
  await worker.mutate("edit-back", { title: "Temporary words", titleEdited: true });
  await worker.mutate("edit-back", { title: "Current words", titleEdited: true });
  gate.resolve(writingAnswer());
  await until(() => ids.every(id => status(worker, id) === "written"), "the independent descriptions were applied");
  for (const id of ids) {
    assert.equal(saved(worker, id).title, "Current words");
    assert.equal(saved(worker, id).description, draft.description);
    assert.equal(saved(worker, id).aiWriting.title?.quickWrite, undefined);
    assert.deepEqual(saved(worker, id).aiWriting.description.quickWrite.previous, { value: "Saved description", source: "page", edited: false });
  }
  assert.equal(worker.calls.length, 2);
});

test("quick overwrite approvals and in-flight writes reject a changed identity even when it is restored", async () => {
  const [previewId, activeId] = ["preview-aba", "active-aba"];
  const gate = defer();
  const worker = makeWorker({ store: { [keys.items]: [item(previewId, { titleEdited: true }), item(activeId, { titleEdited: true })] },
    execute: () => gate.promise, forWriting() {} });
  const original = worker.viewedItem(previewId);
  const { withHandwritten } = await previewQuickWrite(worker, [previewId]);
  await worker.mutate(previewId, { url: "https://example.com/switched" });
  await worker.mutate(previewId, { url: original.url });
  assert.equal((await enqueueQuickWrite(worker, [previewId], withHandwritten.approval, true)).queued, 0);
  assert.equal((await quickWrite(worker, previewId, original, true)).code, "STALE");
  assert.equal(worker.calls.length, 0);

  const active = worker.viewedItem(activeId);
  assert.equal((await quickWrite(worker, activeId, active, true)).queued, 1);
  await until(() => worker.calls.length === 1, "the active overwrite started");
  await worker.mutate(activeId, { savedAt: 500 });
  await worker.mutate(activeId, { savedAt: active.savedAt });
  gate.resolve(writingAnswer());
  await until(() => status(worker, activeId) === "stale", "the old writing result was discarded");
  assert.equal(saved(worker, activeId).title, active.title);
  assert.equal(saved(worker, activeId).description, active.description);
  assert.equal(worker.calls.length, 1);
});

test("quick overwrite retains its approved scope after restart and retry uses the default scope", async () => {
  const ids = ["in-flight-retry", "in-flight-other", "will-resume", "will-cancel"];
  const gate = defer();
  const store = { [keys.items]: ids.map(id => item(id, { titleEdited: true })) };
  const worker = makeWorker({ store, execute: () => gate.promise, forWriting() {} });
  const { withHandwritten } = await previewQuickWrite(worker, ids);
  const { batchId } = await enqueueQuickWrite(worker, ids, withHandwritten.approval, true);
  await until(() => worker.calls.length === 2, "two requests are in flight");
  const canceled = jobs(worker).find(job => job.itemId === "will-cancel");
  assert.equal((await worker.request("AI_CANCEL", { jobId: canceled.id })).canceled, 1);
  worker.stop();
  const restarted = makeWorker({ store, autoWrite: true, execute: () => writingAnswer(), forWriting() {} });
  await until(() => status(restarted, "will-resume") === "written", "the confirmed queued item resumed");
  assert.equal(saved(restarted, "will-resume").title, draft.title);
  assert.equal(saved(restarted, "will-cancel").title, "Work private topic");
  assert.deepEqual(restarted.calls.map(call => [call.page.id, clone(call.options.fields)]),
    [["will-resume", ["title", "description"]]]);
  assert.equal(store[keys.batches].find(batch => batch.id === batchId).canceled, 1);

  const interrupted = jobs(restarted).find(job => job.itemId === "in-flight-retry");
  assert.equal(interrupted.status, "interrupted");
  const retried = await restarted.request("AI_RETRY", { jobId: interrupted.id, overwriteHandwritten: true });
  assert.equal(retried.success, true);
  await restarted.saveNew([item("automatic", { titleEdited: true })], {}, undefined, false, { automatic: "write-only" });
  await until(() => jobs(restarted).some(job => job.id === retried.jobId && job.status === "written") &&
    status(restarted, "automatic") === "written", "default retry and automatic writing finished");
  assert.deepEqual(clone(restarted.calls.find(call => call.page.id === "in-flight-retry").options.fields), ["description"]);
  for (const id of ["in-flight-retry", "automatic"]) {
    assert.equal(saved(restarted, id).title, "Work private topic");
    assert.equal(saved(restarted, id).description, draft.description);
  }
  assert.equal(restarted.calls.length, 3);
  gate.resolve(writingAnswer());
});

test("quick writing skips a selection changed only by edit flags and invalidates both approvals", async () => {
  let captures = 0;
  const id = "same-text";
  const ids = [id];
  const store = { [keys.items]: [item(id, { titleEdited: true })] };
  const worker = makeWorker({ store, execute: () => writingAnswer(), forWriting() { captures++; } });
  const preview = await previewQuickWrite(worker, ids);
  assert.ok(!JSON.stringify(store.leafMoorAIQuickWriteApprovals).includes("Work private topic"));
  await worker.mutate(id, { descriptionEdited: true });
  const response = await enqueueQuickWrite(worker, ids, preview.withHandwritten.approval, true);
  assert.deepEqual(response, { success: true, total: 1, queued: 0, skipped: 1 });
  assert.equal((await enqueueQuickWrite(worker, ids, preview.approval)).code, "STALE");
  await worker.engine.wake();
  assert.equal(captures, 0);
  assert.equal(worker.calls.length, 0);
});

test("a confirmed job never adds an originally protected field to the model request", async () => {
  const ids = ["occupy-first", "occupy-second", "scoped"];
  const gate = defer();
  const worker = makeWorker({ store: { [keys.items]: ids.map(id => item(id, { titleEdited: true })) },
    execute: ({ page }) => page.id === "scoped" ? writingAnswer() : gate.promise, forWriting() {} });
  const preview = await previewQuickWrite(worker, ids);
  assert.equal((await enqueueQuickWrite(worker, ids, preview.approval)).queued, 3);
  await until(() => worker.calls.length === 2, "the last item remains queued until a slot opens");
  // An older data writer could change an edit flag without advancing the field revision.
  await worker.write({ [keys.items]: worker.store[keys.items].map(entry =>
    entry.id === "scoped" ? { ...entry, titleEdited: false } : entry) });
  gate.resolve(writingAnswer());
  await until(() => status(worker, "scoped") === "written", "the originally approved description was written");
  assert.deepEqual(clone(worker.calls.find(call => call.page.id === "scoped").options.fields), ["description"]);
  assert.equal(saved(worker, "scoped").title, "Work private topic");
  assert.equal(saved(worker, "scoped").description, draft.description);
});

test("bulk quick writing can rewrite legacy AI fields and keeps restored page text", async () => {
  const id = "protected-provenance";
  const worker = makeWorker({ store: { [keys.items]: [item(id, { title: "Adopted title", aiWriting: {
    title: { source: "ai", origin: "page", original: "Page title" },
    description: { source: "restored", origin: "page", original: "Saved description", revision: 2 }
  } })] }, execute: () => writingAnswer(), forWriting() {} });
  const preview = await previewQuickWrite(worker, [id]);
  assert.equal(preview.eligible, 1);
  assert.equal(preview.withHandwritten, undefined);
  const { batchId, queued } = await enqueueQuickWrite(worker, [id], preview.approval);
  assert.equal(queued, 1);
  await until(() => status(worker, id) === "written", "legacy AI title was rewritten");
  assert.equal(worker.calls.length, 1);
  assert.equal(worker.calls[0].page.title, "Page title");
  assert.deepEqual(clone(worker.calls[0].options.fields), ["title"]);
  assert.equal(saved(worker, id).title, draft.title);
  assert.equal(saved(worker, id).description, "Saved description");
  const undone = await worker.request("AI_UNDO_QUICK_WRITE", { batchId, itemId: id, includeFields: true });
  assert.equal(undone.undone, 1);
  assert.deepEqual(undone.fields, ["title"]);
  assert.equal(undone.item.title, "Adopted title");
  assert.equal(undone.item.aiWriting.title.source, "ai");
  assert.equal(undone.item.aiWriting.title.original, "Page title");
  assert.equal(saved(worker, id).title, "Adopted title");
  assert.equal(worker.quickWriteId(id), undefined);
});

test("single quick rewrites carry original evidence and undo to the preceding draft", async () => {
  const id = "rewrite";
  const store = { [keys.items]: [item(id, { descriptionEdited: true })] };
  const title = "Latest handwritten title";
  const titles = ["First draft", "More concise draft", "Final draft"];
  let nextDraft = 0;
  const options = { store, forWriting() {}, execute: () => writingAnswer(null, { title: titles[nextDraft++] }) };
  const worker = makeWorker(options);
  await worker.mutate(id, { title: "First handwritten title", titleEdited: true });
  await worker.mutate(id, { title, titleEdited: true });
  let { batchId } = await quickWrite(worker, id, worker.viewedItem(id), true);
  await until(() => jobs(worker).some(job => job.batchId === batchId && job.status === "written"), "first draft is present");
  assert.equal(saved(worker, id).title, titles[0]);
  assert.equal(worker.calls[0].page.title, title);
  const oldBatch = batchId;
  ({ batchId } = await quickWrite(worker, id));
  await until(() => jobs(worker).some(job => job.batchId === batchId && job.status === "written"), "second draft is present");
  assert.equal(saved(worker, id).title, titles[1]);
  assert.equal(worker.calls[1].page.title, title);
  assert.equal(saved(worker, id).description, "Saved description");
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { batchId: oldBatch })).undone, 0);

  worker.stop();
  const restarted = makeWorker(options);
  assert.equal((await restarted.request("AI_UNDO_QUICK_WRITE", { batchId })).undone, 1);
  assert.equal(saved(restarted, id).title, titles[0]);
  assert.equal(saved(restarted, id).aiWriting.title.source, "ai");
  assert.equal(restarted.quickWriteId(id), undefined);
  assert.equal(saved(restarted, id).aiWriting.title.original, "Work private topic");

  ({ batchId } = await quickWrite(restarted, id));
  await until(() => jobs(restarted).some(job => job.batchId === batchId && job.status === "written"), "third draft is present");
  assert.equal(saved(restarted, id).title, titles[2]);
  assert.equal(restarted.calls[0].page.title, title);
});

test("single quick writing rejects a stale card whose handwritten protection changed without a text change", async () => {
  const id = "old-card";
  const worker = makeWorker({ store: { [keys.items]: [item(id, { titleEdited: true })] },
    execute: () => writingAnswer(), forWriting() {} });
  const expected = worker.viewedItem(id);
  await worker.mutate(id, { titleEdited: false });
  assert.equal((await quickWrite(worker, id, expected)).code, "STALE");
  assert.equal(worker.calls.length, 0);
});

test("an older quick preview must be refreshed and an older item receipt still undoes", async () => {
  const batchId = "old-batch";
  const id = "older-receipt";
  const bookmark = item(id, { title: draft.title, aiWriting: { title: {
    original: "Work private topic", revision: 1, source: "ai", origin: "page"
  } } });
  const encoded = new TextEncoder().encode(JSON.stringify([
    0, id, bookmark.url, bookmark.source, bookmark.kind, bookmark.savedAt, bookmark.title, 1, "Work private topic"
  ]));
  const fingerprint = Buffer.from(await webcrypto.subtle.digest("SHA-256", encoded)).toString("hex");
  bookmark.aiWriting.title.quickWrite = { batchId, appliedAt: 1, fingerprint };
  const store = { [keys.items]: [bookmark], leafMoorAIQuickWriteApprovals: [{
    token: "old-preview", revision: 1, profileId: "profile", generation: 0, expiresAt: Date.now() + 5000, ids: [id], stamps: []
  }] };
  const worker = makeWorker({ store, forWriting() {} });
  assert.equal((await enqueueQuickWrite(worker, [id], "old-preview", true)).code, "STALE");
  assert.equal((await enqueueQuickWrite(worker, [id], "old-preview")).code, "STALE");
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId: id, batchId })).undone, 1);
  assert.equal(saved(worker, id).title, "Work private topic");
  assert.equal(worker.calls.length, 0);
});

test("quick writing binds approvals and pending work across deletion, restored IDs and clear", async () => {
  const restored = item("restored");
  const gate = defer();
  const worker = makeWorker({ store: { [keys.items]: [restored, item("survivor"), item("pending")] }, forWriting() {} });
  const ids = ["restored", "survivor"];
  const { approval } = await previewQuickWrite(worker, ids);
  await worker.purge(["restored"]);
  await worker.saveNew([restored], {}, undefined, true);
  worker.stop();
  const restarted = makeWorker({ store: worker.store, execute: () => gate.promise, forWriting() {} });
  const selected = await enqueueQuickWrite(restarted, ids, approval);
  assert.equal(selected.queued, 1);
  assert.equal(selected.skipped, 1);
  const { batchId } = await quickWrite(restarted, "pending");
  await until(() => restarted.calls.length === 2, "both authorized pages started");
  assert.equal(restarted.calls.some(call => call.page.id === restored.id), false);
  assert.equal((await quickWrite(restarted, "pending")).code, "BUSY");
  await restarted.purge(["pending"]);
  await until(() => restarted.store[keys.batches].find(batch => batch.id === batchId).canceled === 1,
    "deleted work is counted without recreating the page");
  const pendingCall = restarted.calls.find(call => call.page.id === "pending");
  assert.ok(pendingCall.signal.aborted);
  const approvalBeforeClear = await previewQuickWrite(restarted, ["restored"]);
  await restarted.purge(null);
  await restarted.saveNew([restored], {}, undefined, true);
  gate.resolve(writingAnswer());
  assert.equal((await enqueueQuickWrite(restarted, ["restored"], approvalBeforeClear.approval)).code, "STALE");
  await restarted.engine.wake();
  assert.equal(saved(restarted, "restored").title, restored.title);
  assert.deepEqual(jobs(restarted), []);
});

test("quick writing uses only authorized live text and reports insufficient material before model dispatch", async () => {
  const worker = makeWorker({
    store: { [keys.items]: [
      item("empty", { description: "", titleEdited: true }),
      item("live", { description: "", titleEdited: true }),
      item("private", { incognito: true })
    ] },
    forWriting: () => ({ text: "Live article contents", source: "live" }), execute: () => writingAnswer()
  });
  const pending = await quickWrite(worker, "empty");
  await until(() => status(worker, "empty") === "writing_skipped", "missing evidence is a terminal skip");
  assert.equal(jobs(worker).find(job => job.batchId === pending.batchId).code, "NO_WRITING_EVIDENCE");
  assert.equal(worker.calls.length, 0);
  assert.equal((await quickWrite(worker, "private")).code, "AI_EXCLUDED");
  worker.config.bodyDomains.push("example.com");
  await quickWrite(worker, "live");
  await until(() => status(worker, "live") === "written", "domain permission allows the matching live source");
  assert.equal(worker.calls[0].options.bodySource, "live");
  assert.deepEqual(clone(worker.calls[0].options.fields), ["description"]);
  assert.equal(worker.calls[0].body, "Live article contents");
  assert.ok(!JSON.stringify(jobs(worker)).includes("Live article contents"));
});

test("quick writing reports missing summary evidence and unchanged answers separately", async () => {
  const worker = makeWorker({ store: { [keys.items]: [item("title-only", { description: "" }), item("same")] },
    forWriting() {}, execute: ({ page }) => page.id === "title-only"
      ? { ...writingAnswer(null, { title: draft.title }), needsSummaryEvidence: true }
      : writingAnswer(null, { title: page.title, description: page.description }) });
  const title = await quickWrite(worker, "title-only");
  const same = await quickWrite(worker, "same");
  await until(() => status(worker, "title-only") === "written" && status(worker, "same") === "writing_skipped", "both outcomes persisted");
  assert.equal(jobs(worker).find(job => job.batchId === title.batchId).code, "SUMMARY_NEEDS_TEXT");
  assert.equal(jobs(worker).find(job => job.batchId === same.batchId).code, "WRITING_UNCHANGED");
  assert.equal(saved(worker, "title-only").description, "");
});

test("quick writing skips protected and newer fields and undo preserves later manual and project changes with AI off", async () => {
  const gate = defer();
  const worker = makeWorker({ store: {
    [keys.items]: [item("protected", { titleEdited: true }), item("advanced"), item("one-field")],
    [keys.projects]: [project()]
  }, execute: () => gate.promise, forWriting() {} });
  const ids = ["protected", "advanced", "one-field"];
  const { approval } = await previewQuickWrite(worker, ids);
  const enqueue = await enqueueQuickWrite(worker, ids, approval);
  await until(() => worker.calls.length === 2, "only two jobs can be running");
  assert.equal((await quickWrite(worker, "advanced")).queued, 0);
  await worker.mutate("advanced", { title: "A newer title", projectId: "work" });
  gate.resolve(writingAnswer());
  await until(() => ids.every(id => status(worker, id) === "written"), "remaining safe fields were applied");
  assert.equal(saved(worker, "protected").title, "Work private topic");
  assert.equal(saved(worker, "advanced").title, "A newer title");
  assert.ok(ids.every(id => saved(worker, id).description === draft.description));

  await worker.mutate("one-field", { description: "Manually kept summary", status: "done" });
  worker.config.enabled = false;
  const single = await worker.request("AI_UNDO_QUICK_WRITE", { itemId: "one-field", batchId: enqueue.batchId });
  assert.deepEqual(single, { success: true, undone: 1, skipped: 0, skippedFields: 1 });
  assert.equal(saved(worker, "one-field").title, "Work private topic");
  assert.equal(saved(worker, "one-field").description, "Manually kept summary");
  assert.equal(saved(worker, "one-field").status, "done");
  assert.equal(worker.quickWriteId("one-field"), undefined);
  const bulk = await worker.request("AI_UNDO_QUICK_WRITE", { batchId: enqueue.batchId });
  assert.equal(bulk.undone, 2);
  assert.equal(saved(worker, "advanced").title, "A newer title");
  assert.equal(saved(worker, "advanced").description, "Saved description");
  assert.equal(saved(worker, "advanced").projectId, "work");
  assert.equal((await worker.request("AI_REVIEW_STATE")).latestWritingBatch.canUndoWriting, false);
});

test("quick writing recovers queued work and retains bulk undo beyond terminal job history", async () => {
  const ids = Array.from({ length: 103 }, (_, i) => `quick-${i}`);
  const gate = defer();
  const worker = makeWorker({ store: { [keys.items]: ids.map(id => item(id)) }, execute: () => gate.promise, forWriting() {} });
  const { approval } = await previewQuickWrite(worker, ids);
  const { batchId } = await enqueueQuickWrite(worker, ids, approval);
  await until(() => worker.calls.length === 2, "two paid calls started");
  assert.equal((await worker.request("AI_REVIEW_STATE", { summaryOnly: true })).latestWritingBatch.queued, 101);
  worker.stop();
  const restarted = makeWorker({ store: worker.store, execute: () => writingAnswer(), forWriting() {} });
  const deadline = Date.now() + 10000;
  while (restarted.store[keys.batches][0].applied !== 101 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(restarted.calls.length, 101);
  assert.equal(jobs(restarted).filter(job => job.status === "interrupted").length, 2);
  assert.equal(jobs(restarted).filter(job => job.status === "written").length, 100);
  assert.deepEqual((await restarted.request("AI_REVIEW_STATE", { summaryOnly: true })).latestWritingBatch, {
    id: batchId, kind: "writing", total: 103, applied: 101, failed: 2, skipped: 0,
    canceled: 0, queued: 0, running: 0, undone: 0, done: 103, needsText: 0,
    source: "selected", suggested: 0, canUndoOperation: true
  });
  assert.equal((await restarted.request("AI_REVIEW_STATE")).latestWritingBatch.canUndoWriting, true);
  assert.equal((await restarted.request("AI_UNDO_QUICK_WRITE", { batchId })).undone, 101);
  const undoneBatch = (await restarted.request("AI_REVIEW_STATE", { summaryOnly: true })).latestWritingBatch;
  assert.equal(undoneBatch.undone, 101);
  assert.equal(undoneBatch.skipped, 0);
  assert.equal(undoneBatch.applied, 0);
  assert.equal(undoneBatch.done, 103);
  assert.ok(restarted.store[keys.items].every(entry => entry.title === "Work private topic"));
  gate.resolve(writingAnswer());
});

test("quick writing keeps the earliest actionable items from a large batch after later successes and another single request", async () => {
  const successes = Array.from({ length: 101 }, (_, i) => item(`large-${i}`));
  const pages = [
    item("missing-text", { description: "", titleEdited: true }),
    item("partial-text", { description: "" }),
    item("model-failed"),
    ...successes
  ];
  const execute = ({ page }) => {
    if (page.id === "model-failed") throw new Error("TIMEOUT");
    if (page.id === "partial-text") return { ...writingAnswer(null, { title: draft.title }), needsSummaryEvidence: true };
    return writingAnswer();
  };
  const worker = makeWorker({ store: { [keys.items]: [...pages, item("later-single")] }, execute, forWriting() {} });
  const ids = pages.map(page => page.id);
  const { approval } = await previewQuickWrite(worker, ids);
  const { batchId } = await enqueueQuickWrite(worker, ids, approval);
  await until(() => worker.store[keys.batches].find(batch => batch.id === batchId)?.applied === 102, "the large batch finished");
  worker.stop();
  const reopened = makeWorker({ store: worker.store, execute, forWriting() {} });
  const summary = (await reopened.request("AI_REVIEW_STATE", { summaryOnly: true })).latestWritingBatch;
  assert.equal(summary.id, batchId);
  assert.equal(summary.done, 104);
  assert.equal(summary.applied, 102);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.needsText, 2);

  await quickWrite(reopened, "later-single");
  await until(() => status(reopened, "later-single") === "written", "the later single request finished");
  const review = await reopened.request("AI_REVIEW_STATE");
  const results = new Map(review.jobs.map(job => [job.itemId, job]));
  assert.equal(results.get("missing-text")?.code, "NO_WRITING_EVIDENCE");
  assert.equal(results.get("partial-text")?.code, "SUMMARY_NEEDS_TEXT");
  assert.equal(results.get("model-failed")?.canRetry, true);
  assert.equal(review.batches.find(batch => batch.id === batchId).needsText, 2);
  assert.equal(results.get("large-0").receiptOnly, true, "the expired success only exposes its current undo");
  assert.equal(results.get("large-0").canRetry, undefined);
  assert.equal(results.get("large-0").canUndoOperation, true);
  await reopened.purge(["missing-text"]);
  const afterDeletion = await reopened.request("AI_REVIEW_STATE");
  assert.equal(afterDeletion.batches.find(batch => batch.id === batchId).needsText, 1);
});

test("quick undo allows a new request while an older selection approval cannot replay an edit-and-undo", async () => {
  const worker = makeWorker({ store: { [keys.items]: [item("again")] }, execute: () => writingAnswer(), forWriting() {} });
  const ids = ["again"];
  const { approval } = await previewQuickWrite(worker, ids);
  const initial = worker.viewedItem("again");
  const { batchId } = await quickWrite(worker, "again");
  await until(() => status(worker, "again") === "written", "first quick write completed");
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId: "again", batchId })).undone, 1);
  assert.equal(saved(worker, "again").title, initial.title);
  assert.ok(worker.viewedItem("again").titleRevision > initial.titleRevision);
  assert.equal((await enqueueQuickWrite(worker, ids, approval)).queued, 0);
  assert.equal((await quickWrite(worker, "again", initial)).code, "STALE");
  const repeated = await quickWrite(worker, "again");
  assert.equal(repeated.queued, 1);
  await until(() => worker.quickWriteId("again") === repeated.batchId, "the current quick write can be undone separately");
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId: "again", batchId })).undone, 0);
  assert.equal(worker.calls.length, 2);
});

test("writing progress reads only job metadata and history checks undo on demand", async () => {
  const worker = makeWorker({ store: { [keys.items]: [item("recent")] }, execute: () => writingAnswer(), forWriting() {} });
  await quickWrite(worker, "recent");
  await until(() => status(worker, "recent") === "written", "quick write completed before checking history");
  await worker.engine.wake();

  async function progress() {
    worker.reads.length = 0;
    worker.hashes.length = 0;
    const result = await worker.request("AI_REVIEW_STATE", { summaryOnly: true });
    assert.deepEqual(worker.reads, [[keys.jobs, keys.batches]]);
    assert.deepEqual(worker.hashes, []);
    assert.equal(result.hasHistory, true);
    assert.equal(result.latestWritingBatch.applied, 1);
    assert.equal(Object.hasOwn(result.latestWritingBatch, "canUndoWriting"), false);
  }

  await progress();
  await worker.mutate("recent", { status: "done" });
  await worker.engine.wake();
  await progress();
  assert.equal((await worker.request("AI_REVIEW_STATE")).latestWritingBatch.canUndoWriting, true);
  await worker.mutate("recent", { title: "My title", description: "My summary" });
  await worker.engine.wake();
  await progress();
  assert.equal((await worker.request("AI_REVIEW_STATE")).latestWritingBatch.canUndoWriting, false);
});

test("explicit manual-only setup prevents on-save AI and leaves requested quick writing available", async () => {
  const worker = makeWorker({ autoWrite: true, store: { [keys.projects]: [project()] }, execute: () => writingAnswer() });
  worker.config.autoOnSave = false;
  await worker.saveNew([item("manual-only"), item("filed", { projectId: "work" })], {}, undefined, false, { filed: "write-only" });
  assert.deepEqual(jobs(worker), []);
  assert.equal(worker.calls.length, 0);
  assert.equal((await quickWrite(worker, "manual-only")).queued, 1);
  await until(() => status(worker, "manual-only") === "written", "explicit consent still queues writing");
});

test("auto writing is opt-in and writes to the explicit folder, Inbox, or a collection with no candidates", async () => {
  const worker = makeWorker({ forWriting: () => ({ text: "Public article details", source: "public" }), execute: () => writingAnswer() });
  await worker.saveNew([item("off", { projectId: "handpicked" })], {}, undefined, false, { off: "write-only" });
  assert.deepEqual(jobs(worker), []);

  worker.config.autoWrite = true;
  await worker.saveNew([item("folder", { projectId: "handpicked" }), item("inbox"), item("no-projects")], {}, undefined, false,
    { folder: "write-only", inbox: "write-only" });
  await until(() => jobs(worker).filter(job => job.status === "written").length === 3, "all three links are written");
  assert.deepEqual(worker.calls.map(call => [call.page.id, call.candidates.length, call.options.bodySource]), [
    ["folder", 0, "public"], ["inbox", 0, "public"], ["no-projects", 0, "public"]
  ]);
  assert.equal(saved(worker, "folder").projectId, "handpicked");
  assert.equal(saved(worker, "inbox").projectId, null);
  assert.equal(saved(worker, "no-projects").title, draft.title);
  assert.ok(!JSON.stringify(jobs(worker)).includes(draft.title));
});

test("writing and routing commit together using source evidence, and route undo preserves the writing", async () => {
  const worker = makeWorker({ autoWrite: true, autoApply: true, execute: () => writingAnswer(), store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("both")]);
  await until(() => status(worker, "both") === "applied", "writing and routing become visible together");
  assert.equal(worker.calls.length, 1);
  assert.equal(worker.calls[0].page.title, "Work private topic");
  assert.equal(worker.calls[0].options.write, true);
  const committed = worker.writes.filter(write => write[keys.items]?.some(entry => entry.id === "both" && entry.title === draft.title));
  assert.equal(committed.length, 1);
  assert.equal(committed[0][keys.items][0].projectId, "work");
  assert.equal(committed[0][keys.jobs][0].writingApplied, true);
  assert.equal((await worker.request("AI_UNDO", { jobId: jobs(worker)[0].id })).success, true);
  assert.equal(saved(worker, "both").projectId, null);
  assert.equal(saved(worker, "both").title, draft.title);
});

test("an accepted route suggestion remains usable after writing updates its item", async () => {
  const worker = makeWorker({ autoWrite: true, execute: () => writingAnswer(), store: { [keys.projects]: [project()] } });
  const legacy = item("suggestion", { summary: "Summary from a previous version", description: undefined });
  await worker.saveNew([legacy]);
  await until(() => status(worker, "suggestion") === "suggested", "the draft should keep the route suggestion valid");
  const review = await worker.request("AI_REVIEW_STATE", { itemId: "suggestion" });
  assert.equal(review.jobs[0].canApply, true);
  assert.equal((await worker.request("AI_APPLY", { jobId: review.jobs[0].id })).success, true);
  assert.equal(saved(worker, "suggestion").projectId, "work");
  assert.equal(saved(worker, "suggestion").description, draft.description);
});

test("a manual move or a manual text change only blocks the conflicting parts of a combined reply", async () => {
  const gate = defer();
  const worker = makeWorker({ autoWrite: true, autoApply: true, execute: () => gate.promise, store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("moved"), item("edited")]);
  await until(() => worker.calls.length === 2, "both requests were sent before the user's changes");
  await worker.mutate("moved", { projectId: "work" });
  await worker.mutate("moved", { projectId: null });
  await worker.mutate("edited", { title: "My manual title" });
  await worker.mutate("edited", { title: "Work private topic" });
  gate.resolve(writingAnswer());
  await until(() => ["moved", "edited"].every(id => status(worker, id) === "written"), "only safe text changes should complete");
  assert.equal(saved(worker, "moved").projectId, null);
  assert.equal(saved(worker, "moved").title, draft.title);
  assert.equal(saved(worker, "edited").projectId, null);
  assert.equal(saved(worker, "edited").title, "Work private topic");
  assert.equal(saved(worker, "edited").description, draft.description);
});

test("a named-project auto-write never moves the page and preserves a user move during the request", async () => {
  const gate = defer();
  const worker = makeWorker({ autoWrite: true, autoApply: true, execute: () => gate.promise,
    store: { [keys.projects]: [project(), project("handpicked"), project("second-choice")] } });
  await worker.changeGroup({ operation: "create", name: "Research", addIds: ["handpicked"] });
  worker.reads.length = 0;
  await worker.saveNew([item("filed", { projectId: "handpicked" })], {}, undefined, false, { filed: "write-only" });
  await until(() => worker.calls.length === 1, "writing-only request was sent");
  assert.equal(worker.calls[0].candidates.length, 0);
  assert.equal(worker.reads.some(keys => keys.includes("leafMoorProjectGroups")), false);
  await worker.mutate("filed", { projectId: "second-choice" });
  gate.resolve(writingAnswer());
  await until(() => status(worker, "filed") === "written", "the manual move doesn't discard valid writing");
  assert.equal(saved(worker, "filed").projectId, "second-choice");
  assert.equal(saved(worker, "filed").title, draft.title);
});

test("writing discards replies after URL changes or config revocation", async () => {
  const gate = defer();
  const worker = makeWorker({ autoWrite: true, execute: () => gate.promise });
  await worker.saveNew([item("replaced"), item("revoked")]);
  await until(() => worker.calls.length === 2, "both writes reached the provider");
  await worker.mutate("replaced", { url: "https://example.com/new-article" });
  await until(() => status(worker, "replaced") === "stale", "URL change invalidates writing");
  worker.config.autoWrite = false;
  worker.config.revision++;
  await worker.engine.configChanged();
  gate.resolve(writingAnswer());
  await until(() => status(worker, "revoked") === "stale", "revoked writing gets no update");
  assert.ok(worker.calls.every(call => call.signal.aborted));
  assert.ok(worker.store[keys.items].every(entry => entry.title === "Work private topic"));
});

test("restart resumes queued writing once and recovers previously sent work as interrupted", async () => {
  const gate = defer();
  const worker = makeWorker({ autoWrite: true, execute: () => gate.promise });
  await worker.saveNew([item("first"), item("second"), item("third")]);
  await until(() => worker.calls.length === 2, "the first two requests were sent");
  worker.stop();
  const restarted = makeWorker({ autoWrite: true, store: worker.store, execute: () => writingAnswer() });
  await until(() => status(restarted, "third") === "written", "only the unsent item should resume writing");
  assert.deepEqual(restarted.calls.map(call => call.page.id), ["third"]);
  assert.deepEqual(jobs(restarted).map(job => job.status), ["interrupted", "interrupted", "written"]);
  assert.ok(jobs(restarted).every(job => !job.writing));
  gate.resolve(writingAnswer());
});

test("restart recovers both committed replies without retransmission or separate text and route writes", async () => {
  const gate = defer();
  const worker = makeWorker({ autoWrite: true, autoApply: true, execute: () => gate.promise,
    store: { [keys.projects]: [project()] } });
  worker.watchWrite(write => {
    if (write[keys.jobs]?.length === 2 && write[keys.jobs].every(job => job.status === "applied")) worker.stop();
  });
  await worker.saveNew([item("one"), item("two")]);
  await until(() => worker.calls.length === 2, "both model replies can now complete");
  gate.resolve(writingAnswer());
  await until(() => jobs(worker).every(job => job.status === "applied"), "each response is durable with both effects applied");
  const restarted = makeWorker({ store: worker.store, autoWrite: true, autoApply: true });
  await restarted.engine.wake();
  assert.equal(restarted.calls.length, 0);
  assert.ok(restarted.store[keys.items].every(entry => entry.projectId === "work" && entry.title === draft.title));
  assert.ok(jobs(restarted).every(job => !job.writing && job.writingApplied));
});

test("manual preview shares request slots, gets no unconsented public body, and adopts and restores only unchanged fields", async () => {
  const gate = defer();
  const worker = makeWorker({ store: { [keys.projects]: [project()], [keys.items]: [item("manual", { projectId: "work" }), item("another")] },
    forWriting: () => ({ text: "Public page body the caller has not permitted", source: "public" }), execute: () => gate.promise });
  worker.config.writingLanguage = "en";
  const requesting = requestPreview(worker, "manual");
  await until(() => worker.calls.length === 1, "manual preview starts");
  await worker.saveNew([item("routing")]);
  await until(() => worker.calls.length === 2, "one slot remains available for normal organizing");
  assert.equal((await requestPreview(worker, "manual")).code, "BUSY");
  assert.equal((await requestPreview(worker, "another")).code, "BUSY");
  assert.equal(worker.calls[0].body, "");
  assert.equal(worker.calls[0].candidates.length, 0);
  assert.equal(worker.calls[0].options.manual, true);
  assert.equal(worker.calls[0].options.bodySource, "metadata");
  assert.equal(worker.calls[0].prefs.writingLanguage, "en");
  gate.resolve(writingAnswer());
  const preview = await requesting;
  assert.equal(preview.success, true);
  assert.deepEqual(preview.original, { title: "Work private topic", description: "Saved description" });
  assert.equal(saved(worker, "manual").title, "Work private topic");
  await worker.mutate("manual", { title: "Personal title" });
  const adopted = await worker.request("AI_WRITE_ADOPT", { itemId: "manual", token: preview.token, fields: ["title", "description"] });
  assert.equal(adopted.success, true);
  assert.deepEqual(adopted.fields, ["description"]);
  assert.deepEqual([adopted.item.title, adopted.item.description, adopted.item.projectId], ["Personal title", draft.description, "work"]);
  assert.equal((await worker.request("AI_WRITE_ADOPT", { itemId: "manual", token: preview.token, fields: ["description"] })).code, "STALE");
  worker.config.enabled = false;
  const restored = await worker.request("AI_WRITE_RESTORE", {
    itemId: "manual", fields: ["description"], expected: worker.viewedItem("manual")
  });
  assert.equal(restored.success, true);
  assert.deepEqual([restored.item.title, restored.item.description, restored.item.projectId], ["Personal title", "Saved description", "work"]);
  assert.equal(jobs(worker).some(job => job.itemId === "manual"), false);
});

test("a preview from a stale dialog cannot send new data to the provider", async () => {
  const captureStarted = defer();
  const capture = defer();
  const worker = makeWorker({ autoWrite: true, store: { [keys.items]: [item("stale")] }, forWriting: () => {
    captureStarted.resolve();
    return capture.promise;
  } });
  assert.equal((await worker.request("AI_WRITE_PREVIEW", { itemId: "stale" })).code, "STALE");
  const before = worker.viewedItem("stale");
  await worker.mutate("stale", { description: "New description from another view" });
  assert.equal((await requestPreview(worker, "stale", before)).code, "STALE");
  const preview = requestPreview(worker, "stale");
  await captureStarted.promise;
  await worker.mutate("stale", { title: "An edit during extraction" });
  capture.resolve({ text: "Public article details", source: "public" });
  assert.equal((await preview).code, "STALE");
  assert.equal(worker.calls.length, 0);
});

test("a preview only exposes fields unchanged while the model was generating it", async () => {
  const reply = defer();
  const worker = makeWorker({ autoWrite: true, store: { [keys.items]: [item("preview")] }, execute: () => reply.promise });
  const request = requestPreview(worker, "preview");
  await until(() => worker.calls.length === 1, "preview reached the model");
  await worker.mutate("preview", { title: "Newly saved title" });
  reply.resolve(writingAnswer());
  const preview = await request;
  assert.deepEqual(preview.draft, { title: null, description: draft.description });
  const adopted = await worker.request("AI_WRITE_ADOPT", { itemId: "preview", token: preview.token, fields: ["title", "description"] });
  assert.deepEqual(adopted.fields, ["description"]);
  assert.equal(adopted.item.title, "Newly saved title");
});

test("restoring from an old dialog cannot overwrite a saved edit, including same-value field ABA", async () => {
  const worker = makeWorker({ autoWrite: true, execute: () => writingAnswer() });
  await worker.saveNew([item("restore")], {}, undefined, false, { restore: "write-only" });
  await until(() => status(worker, "restore") === "written", "the page has both original fields to restore");
  const expected = worker.viewedItem("restore");
  const restore = fields => worker.request("AI_WRITE_RESTORE", { itemId: "restore", fields, expected });
  await worker.mutate("restore", { title: "A newer edit" });
  assert.equal((await restore(["title", "description"])).code, "STALE");
  assert.equal(saved(worker, "restore").title, "A newer edit");
  assert.equal(saved(worker, "restore").description, draft.description);
  await worker.mutate("restore", { title: draft.title });
  assert.equal((await restore(["title"])).code, "STALE");
  assert.equal(saved(worker, "restore").title, draft.title);
  worker.config.enabled = false;
  assert.equal((await restore(["description"])).success, true);
  assert.equal(saved(worker, "restore").description, "Saved description");
});

test("restoring from an old dialog rejects changed identity, collection generation and original text", async () => {
  const worker = makeWorker({ autoWrite: true, execute: () => writingAnswer() });
  await worker.saveNew([item("replace")], {}, undefined, false, { replace: "write-only" });
  await until(() => status(worker, "replace") === "written", "the page has a saved original");
  const expected = worker.viewedItem("replace");
  const prior = saved(worker, "replace");
  const request = { itemId: "replace", fields: ["title"], expected };
  assert.equal((await worker.request("AI_WRITE_RESTORE", { itemId: "replace", fields: ["title"] })).code, "STALE");
  await worker.write({ [keys.items]: [{ ...prior, url: "https://example.com/replacement" }] });
  assert.equal((await worker.request("AI_WRITE_RESTORE", request)).code, "STALE");
  await worker.write({ [keys.items]: [{ ...prior, savedAt: prior.savedAt + 1 }] });
  assert.equal((await worker.request("AI_WRITE_RESTORE", request)).code, "STALE");
  await worker.write({ [keys.items]: [{ ...prior, aiWriting: {
    ...prior.aiWriting, title: { ...prior.aiWriting.title, original: "A different original" }
  } }] });
  assert.equal((await worker.request("AI_WRITE_RESTORE", request)).code, "STALE");
  await worker.write({ [keys.items]: [prior], leafMoorCollectionGeneration: "new-generation" });
  assert.equal((await worker.request("AI_WRITE_RESTORE", request)).code, "STALE");
  assert.equal(saved(worker, "replace").title, draft.title);
});

test("each field can be adopted once from the same preview and providers are called only once", async () => {
  const worker = makeWorker({ autoWrite: true, store: { [keys.items]: [item("draft")] }, execute: () => writingAnswer() });
  const preview = await requestPreview(worker, "draft");
  for (const field of ["title", "description"]) {
    const result = await worker.request("AI_WRITE_ADOPT", { itemId: "draft", token: preview.token, fields: [field] });
    assert.deepEqual(result.fields, [field]);
    assert.equal(result.item[field], draft[field]);
  }
  assert.equal(worker.calls.length, 1);
  assert.equal((await worker.request("AI_WRITE_ADOPT", { itemId: "draft", token: preview.token, fields: ["title"] })).code, "STALE");
});

test("manual previews remain usable across worker restarts within the same browser session", async () => {
  const store = { [keys.items]: [item("preview")] };
  const sessionStore = {};
  const worker = makeWorker({ autoWrite: true, store, sessionStore, execute: () => writingAnswer() });
  const { token } = await requestPreview(worker, "preview");
  assert.equal(worker.calls.length, 1);
  worker.stop();
  const restarted = makeWorker({ autoWrite: true, store, sessionStore });
  const result = await restarted.request("AI_WRITE_ADOPT", { itemId: "preview", token, fields: ["title", "description"] });
  assert.equal(result.success, true);
  assert.equal(result.item.title, draft.title);
  assert.equal(restarted.calls.length, 0);
  assert.deepEqual(sessionStore, {});
  assert.deepEqual(Object.keys(store), [keys.items]);
});

test("an editor preview protects handwritten fields and keeps a usable draft through a failed regeneration", async () => {
  let attempts = 0;
  const worker = makeWorker({ autoWrite: true, store: { [keys.items]: [item("editor")] },
    execute: () => {
      if (++attempts === 2) throw new Error("RATE_LIMIT");
      return writingAnswer();
    }
  });
  await worker.mutate("editor", { title: "My own title", titleEdited: true });
  const expected = worker.viewedItem("editor");
  const preview = overwriteHandwritten => worker.request("AI_WRITE_PREVIEW", {
    itemId: "editor", expected, overwriteHandwritten, fields: ["title", "description"]
  });
  const first = await preview(false);
  assert.deepEqual(first.draft, { title: null, description: draft.description });
  assert.equal(saved(worker, "editor").title, "My own title");
  assert.equal((await preview(true)).code, "RATE_LIMIT");
  const result = await worker.request("AI_WRITE_ADOPT", {
    itemId: "editor", expected, fields: ["description"], edits: { tokens: { description: first.token } }
  });
  assert.equal(result.success, true);
  assert.equal(result.item.title, "My own title");
  assert.equal(result.item.description, draft.description);
  assert.equal(jobs(worker)[0].source, "editor");
  assert.equal(worker.calls.length, 2);
});

test("editor saves an AI field, manual field and cover together and undo recovers the replaced handwritten title", async () => {
  const oldCover = "data:image/png;base64,AA==";
  const newCover = "data:image/png;base64,AQ==";
  const worker = makeWorker({ autoWrite: true, store: {
    [keys.items]: [item("editor", { image: "local://editor" })], leafMoorCovers: { editor: oldCover }
  }, execute: () => writingAnswer() });
  await worker.mutate("editor", { title: "My own title", titleEdited: true });
  const expected = worker.viewedItem("editor");
  const { token } = await worker.request("AI_WRITE_PREVIEW", { itemId: "editor", expected, overwriteHandwritten: true });
  const result = await worker.request("AI_WRITE_ADOPT", {
    itemId: "editor", expected, fields: ["title"], edits: {
      tokens: { title: token }, patch: { description: "My final summary" }, cover: newCover, expectedImage: oldCover
    }
  });
  assert.equal(result.success, true);
  assert.equal(result.item.title, draft.title);
  assert.equal(result.item.description, "My final summary");
  assert.equal(result.item.descriptionEdited, true);
  assert.equal(worker.store.leafMoorCovers.editor, newCover);
  const writes = worker.writes.filter(write => write.leafMoorCovers?.editor === newCover);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][keys.items][0].title, draft.title);
  assert.equal(writes[0][keys.jobs][0].batchId, result.batchId);
  worker.config.enabled = false;
  const undone = await worker.request("AI_UNDO_QUICK_WRITE", { itemId: "editor", batchId: result.batchId, includeFields: true });
  assert.equal(undone.success, true);
  assert.equal(undone.item.title, "My own title");
  assert.equal(undone.item.titleEdited, true);
  assert.equal(undone.item.description, "My final summary");
  assert.equal(worker.store.leafMoorCovers.editor, newCover);
  assert.equal(worker.calls.length, 1);
});

test("editor saves no staged data if a newer replacement cover or field conflicts", async () => {
  const worker = makeWorker({ autoWrite: true, store: {
    [keys.items]: [item("editor", { image: "local://editor" })], leafMoorCovers: { editor: "data:image/png;base64,AA==" }
  }, execute: () => writingAnswer() });
  const expected = worker.viewedItem("editor");
  const { token } = await requestPreview(worker, "editor");
  const commit = {
    itemId: "editor", expected, fields: ["title"], edits: {
      tokens: { title: token }, patch: { description: "My final summary" }, cover: "", expectedImage: "data:image/png;base64,AA=="
    }
  };
  await worker.write({ leafMoorCovers: { editor: "data:image/png;base64,AQ==" } });
  assert.equal((await worker.request("AI_WRITE_ADOPT", commit)).code, "CONFLICT");
  assert.equal(saved(worker, "editor").title, expected.title);
  assert.equal(saved(worker, "editor").description, expected.description);
  assert.equal(worker.store.leafMoorCovers.editor, "data:image/png;base64,AQ==");
  await worker.mutate("editor", { description: "Saved elsewhere", descriptionEdited: true });
  assert.equal((await worker.request("AI_WRITE_ADOPT", commit)).code, "CONFLICT");
  assert.equal(saved(worker, "editor").title, expected.title);
  assert.equal(saved(worker, "editor").description, "Saved elsewhere");
  assert.equal(jobs(worker).length, 0);
});

test("explicit image drafting with no usable image returns before contacting the model", async () => {
  const worker = makeWorker({ autoWrite: true, store: { [keys.items]: [item("editor")] },
    forWriting: () => ({ text: "An article with text but no images", source: "live" })
  });
  const result = await worker.request("AI_WRITE_PREVIEW", {
    itemId: "editor", expected: worker.viewedItem("editor"), forceVision: true
  });
  assert.equal(result.code, "NO_VISION_MATERIAL");
  assert.equal(worker.calls.length, 0);
});


test("smart organization drafts and files an Inbox page in one request and undoes only valid fields", async () => {
  const firstTitle = "My work title";
  const worker = makeWorker({ autoApply: true, forWriting: () => ({ source: "live", text: "Visible article." }),
    execute: () => writingAnswer(), store: { [keys.projects]: [project()],
      [keys.items]: [item("smart", { title: firstTitle, titleEdited: true })] } });
  const result = await worker.request("AI_QUICK_WRITE", { itemId: "smart", mode: "smart", expected: worker.viewedItem("smart") });
  assert.ok(result.queued && result.jobId);
  await until(() => status(worker, "smart") === "applied", "combined work is filed");
  assert.equal(worker.calls.length, 1);
  assert.deepEqual(clone(worker.calls[0].options.fields), ["description"]);
  assert.equal(worker.calls[0].candidates.length, 1);
  assert.deepEqual([saved(worker, "smart").title, saved(worker, "smart").description, saved(worker, "smart").projectId],
    [firstTitle, draft.description, "work"]);
  assert.equal((await worker.request("AI_REVIEW_STATE", { summaryOnly: true })).latestWritingBatch.jobId, result.jobId);
  let job = (await worker.request("AI_REVIEW_STATE", { itemId: "smart" })).jobs[0];
  assert.deepEqual(job.undoFields, ["description", "projectId"]);
  assert.equal(job.classificationStatus, "applied");
  assert.equal(job.writingStatus, "written");
  await worker.mutate("smart", { description: "The latest manual summary", descriptionEdited: true });
  job = (await worker.request("AI_REVIEW_STATE", { itemId: "smart" })).jobs[0];
  assert.deepEqual(job.undoFields, ["projectId"]);
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { jobId: result.jobId, itemId: "smart" })).undone, 1);
  assert.equal(saved(worker, "smart").projectId, null);
  assert.equal(saved(worker, "smart").description, "The latest manual summary");
  assert.equal(worker.calls.length, 1);
});

test("editor undo removes the writing from a combined task and preserves its project move", async () => {
  const worker = makeWorker({ autoApply: true, forWriting() {}, execute: () => writingAnswer(),
    store: { [keys.projects]: [project()], [keys.items]: [item("combined-editor")] } });
  const itemId = "combined-editor";
  const { batchId, jobId } = await worker.request("AI_QUICK_WRITE", { itemId, mode: "smart", expected: worker.viewedItem(itemId) });
  await until(() => status(worker, itemId) === "applied", "combined job applied");
  const result = await worker.request("AI_UNDO_QUICK_WRITE", {
    itemId, batchId, fields: ["title", "description"], includeFields: true
  });
  assert.deepEqual(result.fields, ["title", "description"]);
  assert.equal(saved(worker, itemId).title, "Work private topic");
  assert.equal(saved(worker, itemId).description, "Saved description");
  assert.equal(saved(worker, itemId).projectId, "work");
  assert.deepEqual((await worker.request("AI_REVIEW_STATE", { itemId })).jobs[0].undoFields, ["projectId"]);
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId, jobId, fields: ["projectId"] })).undone, 1);
  assert.equal(saved(worker, itemId).projectId, null);
  assert.equal(worker.calls.length, 1);
});

test("explicit AI classification can suggest a new project and restore the previous assignment", async () => {
  const worker = makeWorker({ autoApply: true, forWriting() {}, execute: () => answer(),
    store: { [keys.projects]: [project(), project("other", "Other")],
      [keys.items]: [item("already-filed", { projectId: "other" })] } });
  const run = mode => worker.request("AI_QUICK_WRITE", {
    itemId: "already-filed", mode, expected: worker.viewedItem("already-filed")
  });
  const result = await run("classify");
  assert.ok(result.queued);
  await until(() => status(worker, "already-filed") === "suggested", "assigned page only gets a suggestion");
  assert.equal(worker.calls.length, 1);
  assert.equal(worker.calls[0].options.write, undefined);
  assert.equal(saved(worker, "already-filed").projectId, "other");
  assert.equal((await worker.request("AI_APPLY", { jobId: result.jobId, projectId: "work" })).success, true);
  assert.equal(saved(worker, "already-filed").projectId, "work");
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { jobId: result.jobId, itemId: "already-filed" })).undone, 1);
  assert.equal(saved(worker, "already-filed").projectId, "other");
});

test("unified batch approval binds the original selection, mode and writable field count", async () => {
  const worker = makeWorker({ forWriting() {}, execute: () => writingAnswer(),
    store: { [keys.projects]: [project()], [keys.items]: [
      item("selected", { titleEdited: true, descriptionEdited: true }),
      item("assigned", { projectId: "work", titleEdited: true }), item("spare")
    ] } });
  const itemIds = ["selected", "assigned"];
  const preview = await worker.request("AI_PREVIEW_QUICK_WRITE", { itemIds, mode: "smart" });
  assert.equal(preview.eligible, 2);
  assert.equal(preview.maxRequests, 2);
  assert.equal(preview.writeCount, 1);
  assert.equal(preview.classifyCount, 1);
  assert.equal(preview.protectedCount, 3);
  assert.equal(preview.withHandwritten.protectedCount, 0);
  const wrongMode = await worker.request("AI_ENQUEUE_QUICK_WRITE", { itemIds, mode: "both", approval: preview.approval });
  const wrongIds = await worker.request("AI_ENQUEUE_QUICK_WRITE", { itemIds: ["selected"], mode: "smart", approval: preview.approval });
  assert.equal(wrongMode.code, "STALE");
  assert.equal(wrongIds.code, "STALE");
  await worker.mutate("selected", { projectId: "work" });
  const accepted = await worker.request("AI_ENQUEUE_QUICK_WRITE", { itemIds, mode: "smart", approval: preview.approval });
  assert.equal(accepted.queued, 1);
  await until(() => status(worker, "assigned") === "written", "fresh approved item writes");
  assert.deepEqual(worker.calls.map(call => [call.page.id, call.candidates.length]), [["assigned", 0]]);
  assert.deepEqual(clone(worker.calls[0].options.fields), ["description"]);
});

test("unified writing keeps no-match and writing results independent and removes stale manual actions", async () => {
  const worker = makeWorker({ forWriting() {}, execute: () => ({ ...writingAnswer(), choice: null }),
    store: { [keys.projects]: [project()], [keys.items]: [item("unknown")] } });
  const result = await worker.request("AI_QUICK_WRITE", { itemId: "unknown", mode: "smart", expected: worker.viewedItem("unknown") });
  await until(() => status(worker, "unknown") === "written", "writing succeeds without a project match");
  let review = await worker.request("AI_REVIEW_STATE", { itemId: "unknown" });
  assert.equal(review.jobs[0].writingStatus, "written");
  assert.equal(review.jobs[0].classificationStatus, "no_match");
  assert.equal(review.jobs[0].needsAttention, true);
  const retry = await worker.request("AI_PREVIEW_QUICK_WRITE", { mode: "smart", retryBatchId: result.batchId });
  assert.equal(retry.maxRequests, 0);
  await worker.mutate("unknown", { projectId: "work" });
  const committed = worker.writes.find(write => write[keys.items]?.[0]?.projectId === "work");
  assert.equal(committed[keys.jobs][0].classificationStatus, "manual");
  review = await worker.request("AI_REVIEW_STATE", { itemId: "unknown" });
  assert.equal(review.jobs[0].classificationStatus, "manual");
  assert.equal(review.jobs[0].needsAttention, false);
  assert.equal(worker.calls.length, 1);
});

test("forcing unavailable images produces no paid request and automatic fallback is disclosed", async () => {
  const worker = makeWorker({ forWriting: () => ({ source: "metadata", text: "", imageFallback: true }),
    execute: () => writingAnswer(), store: { [keys.items]: [item("no-image"), item("text-fallback")] } });
  const run = (id, forceVision = false) => worker.request("AI_QUICK_WRITE", {
    itemId: id, mode: "write", expected: worker.viewedItem(id), forceVision
  });
  await run("no-image", true);
  await until(() => status(worker, "no-image") === "writing_skipped", "forced request needs an accessible image");
  const refused = (await worker.request("AI_REVIEW_STATE", { itemId: "no-image" })).jobs[0];
  assert.equal(refused.code, "NO_VISION_MATERIAL");
  assert.equal(worker.calls.length, 0);
  await run("text-fallback");
  await until(() => status(worker, "text-fallback") === "written", "the automatic mode can use text");
  const written = (await worker.request("AI_REVIEW_STATE", { itemId: "text-fallback" })).jobs[0];
  assert.deepEqual(written.materials, { source: "metadata", imageCount: 0, imageFallback: true });
  assert.equal(worker.calls.length, 1);
});

test("batch retry sends only the incomplete field and excludes completed pages and classification", async () => {
  let count = 0;
  const worker = makeWorker({ autoApply: true, forWriting() {}, execute: ({ page }) =>
    page.id === "partial" && count++ === 0 ? { ...answer(), writing: { title: draft.title } } : writingAnswer(),
    store: { [keys.projects]: [project()], [keys.items]: [item("partial"), item("complete")] } });
  const itemIds = ["partial", "complete"];
  const preview = await worker.request("AI_PREVIEW_QUICK_WRITE", { itemIds, mode: "smart" });
  const initial = await worker.request("AI_ENQUEUE_QUICK_WRITE", { itemIds, mode: "smart", approval: preview.approval });
  await until(() => itemIds.every(id => status(worker, id) === "applied"), "writes and filing complete");
  const retry = await worker.request("AI_PREVIEW_QUICK_WRITE", { mode: "smart", retryBatchId: initial.batchId });
  assert.equal(retry.maxRequests, 1);
  assert.deepEqual(retry.eligibleIds, ["partial"]);
  assert.equal(retry.classifyCount, 0);
  const next = await worker.request("AI_ENQUEUE_QUICK_WRITE", { mode: "smart", retryBatchId: initial.batchId, approval: retry.approval });
  assert.equal(next.queued, 1);
  await until(() => saved(worker, "partial").description === draft.description, "retry fills the missing summary");
  assert.equal(worker.calls.length, 3);
  assert.deepEqual(clone(worker.calls.at(-1).options.fields), ["description"]);
  assert.equal(worker.calls.at(-1).candidates.length, 0);
});


test("restored combined receipts expose writing and project undo together", async () => {
  const worker = makeWorker({ autoApply: true, forWriting() {}, execute: () => writingAnswer(),
    store: { [keys.projects]: [project()], [keys.items]: [item("restored")] } });
  const queued = await worker.request("AI_QUICK_WRITE", { itemId: "restored", mode: "smart", expected: worker.viewedItem("restored") });
  await until(() => status(worker, "restored") === "applied", "combined result has both receipts");
  const { writingApplied, ...compact } = jobs(worker)[0];
  assert.equal(writingApplied, true);
  await worker.write({ [keys.jobs]: [{ ...compact, source: "restore" }] });
  const review = await worker.request("AI_REVIEW_STATE", { itemId: "restored" });
  assert.deepEqual(review.jobs[0].undoFields, ["title", "description", "projectId"]);
  assert.equal(review.itemStates[0].canUndoOperation, true);
  assert.equal((await worker.request("AI_UNDO_QUICK_WRITE", { itemId: "restored", jobId: queued.jobId })).undone, 1);
  assert.deepEqual([saved(worker, "restored").title, saved(worker, "restored").description, saved(worker, "restored").projectId],
    ["Work private topic", "Saved description", null]);
});

test("dismissing an AI project suggestion keeps writing and retries only the incomplete summary", async () => {
  let first = true;
  const worker = makeWorker({ forWriting() {}, execute: () => {
    if (!first) return writingAnswer();
    first = false;
    return { ...answer(), writing: { title: draft.title }, needsSummaryEvidence: true };
  }, store: { [keys.projects]: [project()], [keys.items]: [item("dismiss")] } });
  const queued = await worker.request("AI_QUICK_WRITE", { itemId: "dismiss", mode: "smart", expected: worker.viewedItem("dismiss") });
  await until(() => status(worker, "dismiss") === "suggested", "combined result proposes a project");
  assert.equal((await worker.request("AI_DISMISS", { jobId: queued.jobId })).success, true);
  const summary = await worker.request("AI_REVIEW_STATE", { summaryOnly: true });
  assert.equal(summary.itemStates[0].classificationStatus, "dismissed");
  const { jobs: [job] } = await worker.request("AI_REVIEW_STATE", { itemId: "dismiss" });
  assert.equal(job.canApply, false);
  assert.equal(job.canDismiss, false);
  assert.equal(job.canRetry, true);
  assert.deepEqual(job.undoFields, ["title"]);
  assert.equal((await worker.request("AI_RETRY", { jobId: queued.jobId, itemId: "dismiss" })).success, true);
  await until(() => saved(worker, "dismiss").description === draft.description, "only writing is retried");
  assert.deepEqual(clone(worker.calls[1].options.fields), ["description"]);
  assert.equal(worker.calls[1].candidates.length, 0);
  assert.equal(saved(worker, "dismiss").projectId, null);
});


test("review recovers and undoes old automatic writes even after routine history has expired", async () => {
  const worker = makeWorker({ autoApply: true, autoWrite: true, execute: () => writingAnswer(),
    store: { [keys.projects]: [project()] } });
  await worker.saveNew([item("expired")]);
  await until(() => status(worker, "expired") === "applied", "automatic write and move should complete");
  const original = jobs(worker)[0];
  assert.equal(original.batchId, undefined);
  const old = Date.now() - 45 * 86400 * 1000;
  await worker.write({ [keys.jobs]: [{ ...original, createdAt: old, updatedAt: old }] });
  await worker.engine.wake();
  assert.equal(jobs(worker).length, 0);
  const full = await worker.request("AI_REVIEW_STATE");
  const recovered = full.jobs.find(job => job.receiptOnly);
  assert.ok(recovered && recovered.batchId === original.id);
  assert.deepEqual(recovered.undoFields, ["title", "description", "projectId"]);
  assert.equal(full.batches.find(batch => batch.id === original.id).receiptOnly, true);
  const single = await worker.request("AI_REVIEW_STATE", { itemId: "expired" });
  assert.equal(single.jobs[0].id, recovered.id);
  assert.deepEqual(single.jobs[0].undoFields, recovered.undoFields);
  const undo = await worker.request("AI_UNDO_QUICK_WRITE", {
    itemId: "expired", jobId: recovered.id, batchId: recovered.batchId
  });
  assert.equal(undo.undone, 1);
  assert.equal(saved(worker, "expired").projectId, null);
  assert.equal(saved(worker, "expired").title, "Work private topic");
  assert.equal((await worker.request("AI_REVIEW_STATE", { itemId: "expired" })).jobs.length, 0);
  assert.equal(worker.calls.length, 1);
});

test("retrying an incomplete summary leaves the earlier classification suggestion actionable", async () => {
  let first = true;
  const worker = makeWorker({ forWriting() {}, execute: () => {
    if (!first) return writingAnswer();
    first = false;
    return { ...answer(), writing: { title: draft.title }, needsSummaryEvidence: true };
  }, store: { [keys.projects]: [project()], [keys.items]: [item("still-suggested")] } });
  const initial = await worker.request("AI_QUICK_WRITE", {
    itemId: "still-suggested", mode: "smart", expected: worker.viewedItem("still-suggested")
  });
  await until(() => status(worker, "still-suggested") === "suggested", "a suggestion is ready");
  const retry = await worker.request("AI_RETRY", { jobId: initial.jobId, itemId: "still-suggested" });
  assert.equal(retry.success, true);
  await until(() => saved(worker, "still-suggested").description === draft.description, "summary retry completes");
  const summary = await worker.request("AI_REVIEW_STATE", { summaryOnly: true });
  assert.deepEqual([summary.itemStates[0].id, summary.itemStates[0].classificationJobId, summary.itemStates[0].classificationStatus],
    [retry.jobId, initial.jobId, "suggested"]);
  const review = await worker.request("AI_REVIEW_STATE", { itemId: "still-suggested" });
  const suggestion = review.jobs.find(job => job.id === initial.jobId);
  assert.equal(suggestion.needsAttention, true);
  assert.equal(suggestion.superseded, false);
  assert.equal(suggestion.canApply, true);
  assert.equal(suggestion.canRetry, false);
  assert.equal((await worker.request("AI_APPLY", { jobId: initial.jobId })).success, true);
  assert.equal(saved(worker, "still-suggested").projectId, "work");
  assert.equal(worker.calls.length, 2);
});


for (const entry of ["editor", "bookmark"]) {
  test(entry + " save resolves the missing-summary note in the same transaction", async () => {
    const worker = makeWorker({ forWriting() {}, execute: () => ({ writing: { title: draft.title }, needsSummaryEvidence: true }),
      store: { [keys.items]: [item("manual-summary")] } });
    await worker.request("AI_QUICK_WRITE", {
      itemId: "manual-summary", mode: "smart", expected: worker.viewedItem("manual-summary")
    });
    await until(() => status(worker, "manual-summary") === "written", "the title is drafted");
    assert.equal((await worker.request("AI_REVIEW_STATE", { summaryOnly: true })).itemStates[0].writingStatus, "partial");
    const patch = { description: "Manually authored summary" };
    if (entry === "editor") {
      const result = await worker.request("AI_WRITE_ADOPT", { itemId: "manual-summary",
        expected: worker.viewedItem("manual-summary"), fields: [], edits: { patch } });
      assert.equal(result.success, true);
    } else {
      await worker.mutate("manual-summary", { ...patch, descriptionEdited: true });
    }
    const summary = await worker.request("AI_REVIEW_STATE", { summaryOnly: true });
    assert.equal(summary.itemStates[0].writingStatus, "written");
    assert.equal(summary.itemStates[0].writingCode, undefined);
    assert.equal(summary.itemStates[0].canRetry, false);
    const { jobs: [job] } = await worker.request("AI_REVIEW_STATE", { itemId: "manual-summary" });
    assert.equal(job.needsAttention, false);
    assert.deepEqual(job.undoFields, ["title"]);
    assert.equal(worker.calls.length, 1);
  });
}

test("writing-only requests skip without a model call when no permitted source supplies usable evidence", async () => {
  const worker = makeWorker({ autoWrite: true, forWriting: () => ({ text: "", source: "metadata" }) });
  await worker.saveNew([item("thin", { description: "" })], {}, undefined, false, { thin: "write-only" });
  await until(() => status(worker, "thin") === "writing_skipped", "missing evidence is visible as a writing result");
  assert.equal((await requestPreview(worker, "thin")).code, "NO_WRITING_EVIDENCE");
  assert.equal(worker.calls.length, 0);
  assert.equal(saved(worker, "thin").description, "");
});

test("auto writing leaves handwritten and earlier AI text intact without requesting another draft", async () => {
  const captures = [];
  const worker = makeWorker({ autoWrite: true, forWriting: (...args) => { captures.push(args); } });
  const protectedPages = [
    item("locked", { titleEdited: true, descriptionEdited: true }),
    item("ai", {
      title: "Earlier generated title", description: "Earlier generated summary",
      aiWriting: {
        title: { source: "ai", original: "Web title", origin: "page", revision: 1 },
        description: { source: "ai", original: "Web summary", origin: "page", revision: 1 }
      }
    })
  ];
  await worker.saveNew(protectedPages, {}, undefined, false, { locked: "write-only", ai: "write-only" });
  await until(() => protectedPages.every(page => status(worker, page.id) === "writing_skipped"), "existing text stays intact");
  assert.equal(captures.length, 0);
  assert.equal(worker.calls.length, 0);
  assert.equal(saved(worker, "ai").title, "Earlier generated title");
  assert.equal(saved(worker, "ai").description, "Earlier generated summary");
});

test("one manual preview can use a public excerpt while automatic writing is off", async () => {
  const publicBody = "A public article about growing rosemary in containers.";
  const worker = makeWorker({ store: { [keys.items]: [item("article", { description: "" })] },
    forWriting: () => ({ text: publicBody, source: "public" }),
    execute: ({ options }) => ({ ...writingAnswer(), writingSource: options.bodySource }) });
  const preview = fields => worker.request("AI_WRITE_PREVIEW", {
    itemId: "article", expected: worker.viewedItem("article"), ...fields
  });

  assert.equal((await preview({})).code, "NO_WRITING_EVIDENCE");
  assert.equal(worker.calls.length, 0);

  const result = await preview({ allowPublicFetch: true });
  assert.equal(result.success, true);
  assert.equal(result.source, "public");
  assert.deepEqual(result.draft, draft);
  assert.equal(worker.calls.length, 1);
  assert.equal(worker.calls[0].body, publicBody);
  assert.equal(worker.config.autoWrite, false);
  assert.equal((await preview({})).code, "NO_WRITING_EVIDENCE");
  assert.equal(worker.calls.length, 1);
});

test("manual previews validate source options, prioritize pasted text and keep it transient", async () => {
  const excerpt = "Longer source excerpt for the current request. This text stays out of storage.";
  const captures = [];
  const sessionStore = {};
  const worker = makeWorker({ autoWrite: true, sessionStore, store: { [keys.items]: [
    item("article"), item("blocked", { url: "https://blocked.com/article" })
  ] }, forWriting: (...args) => {
    captures.push(args);
    return { text: "Public excerpt", source: "public" };
  }, execute: ({ options }) => ({ ...writingAnswer(), writingSource: options.bodySource }) });
  const preview = (fields, itemId = "article") =>
    worker.request("AI_WRITE_PREVIEW", { itemId, expected: worker.viewedItem(itemId), ...fields });

  for (const invalid of [{ allowPublicFetch: "true" }, { allowPublicFetch: 1 }, { allowPublicFetch: null },
    { excerpt: null }, { excerpt: {} }, { excerpt: "x".repeat(6001) }]) {
    assert.equal((await preview(invalid)).code, "INVALID_REQUEST");
  }
  assert.equal((await preview({ excerpt }, "blocked")).code, "AI_EXCLUDED");
  assert.equal(captures.length, 0);
  assert.equal(worker.calls.length, 0);

  const result = await preview({ allowPublicFetch: true, excerpt: `  ${excerpt}`.padEnd(6000, " ") });
  assert.equal(result.source, "provided");
  assert.equal(worker.calls[0].body, excerpt);
  assert.equal(worker.calls[0].options.bodySource, "provided");
  assert.equal(captures.length, 0);
  assert.equal(JSON.stringify({ result, sessionStore, store: worker.store, writes: worker.writes }).includes(excerpt), false);
  assert.equal(saved(worker, "article").title, "Work private topic");
  const adopted = await worker.request("AI_WRITE_ADOPT", { itemId: "article", token: result.token, fields: ["description"] });
  assert.equal(adopted.item.description, draft.description);
  assert.equal(worker.calls.length, 1);

  const denied = await preview({ allowPublicFetch: false, excerpt: "  " });
  assert.equal(denied.source, "metadata");
  assert.equal(worker.calls[1].body, "");
  assert.equal(captures.length, 1);
  assert.equal(captures[0][4].allowPublicFetch, false);
  assert.equal(worker.config.autoWrite, true);
});

test("manual previews distinguish unusable drafts and edits to every generated field", async () => {
  const reply = defer();
  const worker = makeWorker({ autoWrite: true, store: { [keys.items]: [item("article")] },
    execute: () => reply.promise });
  const request = requestPreview(worker, "article");
  await until(() => worker.calls.length === 1, "the title request reached the model");
  await worker.mutate("article", { title: "Title updated while the model was generating" });
  reply.resolve(writingAnswer(null, { title: draft.title, description: null }));
  assert.equal((await request).code, "CONFLICT");
  assert.equal(worker.calls.length, 1);

  const empty = makeWorker({ autoWrite: true, store: { [keys.items]: [item("article")] },
    execute: () => writingAnswer(null, { title: null, description: null }) });
  assert.equal((await requestPreview(empty, "article")).code, "NO_USABLE_DRAFT");
  assert.equal(empty.calls.length, 1);

  const same = makeWorker({ autoWrite: true, store: { [keys.items]: [item("article")] },
    execute: ({ page }) => writingAnswer(null, { title: page.title, description: page.description }) });
  assert.equal((await requestPreview(same, "article")).code, "WRITING_UNCHANGED");
  assert.equal(same.calls.length, 1);
});
