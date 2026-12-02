const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const root = path.join(__dirname, "..");
const jobsScript = fs.readFileSync(path.join(root, "ai-jobs.js"), "utf8");
const storageScript = fs.readFileSync(path.join(root, "collection-storage.js"), "utf8");
const keys = { jobs: "laterOnAIJobs", batches: "laterOnAIJobBatches", items: "laterOnItems", projects: "laterOnProjects" };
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

function makeWorker({ store = {}, enabled = true, autoApply = false, execute, extract, findOpen, notify = true } = {}) {
  const config = {
    enabled, autoApply, activeId: "profile", revision: 1, excludedDomains: ["blocked.com"], bodyDomains: [],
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
    async classify(prefs, page, candidates, body, signal) {
      const state = store[keys.jobs].find(entry => entry.itemId === page.id && entry.status === "sent");
      assert.ok(state, "durable intent must precede a billable call");
      const call = { page, prefs, candidates, body, signal, jobId: state.id };
      calls.push(call);
      return execute ? execute(call) : answer();
    }
  };
  const chrome = {
    storage: { local, onChanged: { addListener: listener => listeners.push(listener) } },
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
    chrome, crypto, TextEncoder, URL, AbortController, LaterOnAIModel: model,
    LaterOnAIBody: {
      async findOpen(...args) { lookups.push(args); return findOpen?.(...args) || null; },
      async extract(...args) { extractions.push(args); return extract ? extract(...args) : "Visible article text"; }
    }
  });
  vm.runInContext(storageScript, ctx);
  vm.runInContext(jobsScript, ctx);
  const engine = ctx.LaterOnAIJobs;
  const request = async (type, fields = {}) => clone(await engine.handle({ type, ...fields }));
  const write = updates => ctx.queueItemWrite(() => local.set(updates));
  const saveNew = (entries, tabs = {}, group, fallback = false) => ctx.queueItemWrite(async () => {
    const patch = { [keys.items]: [...(store[keys.items] || []), ...entries] };
    await engine.stageNew(patch, entries.map(entry => ({ item: entry, tab: tabs[entry.id] })), store.laterOnCollectionGeneration ?? 0, group);
    await local.set(fallback ? { [keys.items]: patch[keys.items] } : patch);
  });
  return {
    request, write, saveNew, config, calls, extractions, lookups, writes, reads, hashes, store, engine,
    watchWrite: callback => { afterWrite = callback; },
    stop: () => { stopped = true; },
    purge: ids => ctx.queueItemWrite(async () => {
      const clear = ids === null;
      const patch = {
        [keys.items]: clear ? [] : store[keys.items].filter(entry => !ids.includes(entry.id)),
        ...(clear ? { laterOnCollectionGeneration: webcrypto.randomUUID() } : {})
      };
      await engine.purgeItems(patch, ids);
      await local.set(patch);
    })
  };
}

const jobs = worker => worker.store[keys.jobs] || [];
const status = (worker, id) => jobs(worker).find(job => job.itemId === id)?.status;
const approvalFor = worker => worker.engine.approvalFor(worker.store.laterOnCollectionGeneration ?? 0);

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

test("empty review and passive wakes avoid loading the entire collection", async () => {
  const worker = makeWorker({ enabled: false, store: { [keys.items]: [item("existing")], [keys.projects]: [project()] } });
  await worker.engine.wake();
  await worker.saveNew([item("saved-without-ai")]);
  const view = await worker.request("AI_REVIEW_STATE");
  assert.deepEqual(view.jobs, []);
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
  assert.deepEqual(await worker.request("AI_REVIEW_STATE", { summaryOnly: true }), {
    success: true, enabled: false, ready: false, hasHistory: true
  });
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
  assert.ok(worker.reads.every(request => !request.includes(keys.items) && !request.includes(keys.projects)));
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
  assert.deepEqual(await worker.request("AI_CANCEL", { batchId: group.batchId }), {
    success: true, canceled: 1, futureCanceled: true
  });
  await worker.saveNew([item("fallback")], {}, group, true);
  await worker.saveNew([item("d"), item("e")], {}, group);
  await worker.engine.closeBatch(group.batchId, 0);
  gate.resolve(answer());
  await until(() => status(worker, "a") === "applied" && status(worker, "b") === "applied", "new picker saves honor auto apply");
  assert.equal(worker.calls.length, 2);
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
  await worker.write({ laterOnCollectionGeneration: "new-generation" });
  assert.deepEqual(await worker.request("AI_ENQUEUE_SELECTED", { itemIds: ["saved"], approval }), {
    success: false, code: "CONFIG_CHANGED"
  });
});

test("undo survives taxonomy and settings changes while respecting intervening placement decisions", async () => {
  const store = { [keys.projects]: [project()] };
  const worker = makeWorker({ store, autoApply: true });
  await worker.saveNew([item("still-assigned"), item("manually-moved")]);
  await until(() => jobs(worker).length === 2 && jobs(worker).every(job => job.status === "applied"), "two moves finish");
  worker.config.enabled = false;
  worker.config.revision++;
  const renamed = { ...project("work", "New label"), aiKeywords: ["Different word"] };
  await worker.write({
    [keys.projects]: [renamed],
    [keys.items]: store[keys.items].map(entry => entry.id === "manually-moved" ? { ...entry, aiRevision: entry.aiRevision + 2 } : entry)
  });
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
