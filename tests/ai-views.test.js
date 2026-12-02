const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM, VirtualConsole } = require("jsdom");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(check) {
  const deadline = Date.now() + 2500;
  while (true) {
    try { check(); return; }
    catch (error) {
      if (Date.now() > deadline) throw error;
      await tick(15);
    }
  }
}

function boot(t, view, { enabled = true, language = "en", jobs = [], batches = [], onMessage } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error.message));
  const { window } = new JSDOM(read(`${view}.html`), {
    url: `https://lateron.test/${view}.html`, pretendToBeVisual: true, runScripts: "outside-only", virtualConsole
  });
  t.after(() => { window.close(); assert.deepEqual(errors, []); });
  const $ = (selector) => window.document.querySelector(selector);
  const scroll = [];
  window.scrollTo = (options) => { scroll.push(options); };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const now = Date.now();
  const page = (id, attrs) => ({ id, title: `Page ${id}`, url: `https://example.test/${id}`, source: "example.test", savedAt: now, status: "unread", projectId: null, ...attrs });
  const store = {
    laterOnItems: [page("a"), page("b"), page("pack", { kind: "tabs", url: "", tabs: [] })],
    laterOnProjects: [{ id: "docs", name: "Docs" }, { id: "design", name: "Design" }, { id: "other", name: "Other" }],
    laterOnActiveProject: "unfiled", laterOnFilter: "all", laterOnFilterChosen: true, laterOnSettings: { language }
  };
  if (enabled) store.laterOnAIRevision = "initial";
  if (jobs.length) store.laterOnAIJobs = jobs;
  if (batches.length) store.laterOnAIJobBatches = batches;
  const messages = [];
  const activated = [];
  const changed = [];
  const tab = { id: 1, windowId: 7, url: store.laterOnItems[0].url, active: true, status: "complete" };
  const set = async (patch) => {
    const changes = {};
    for (const [key, newValue] of Object.entries(patch)) {
      changes[key] = { oldValue: store[key], newValue };
      store[key] = newValue;
    }
    changed.forEach((listener) => listener(changes, "local"));
  };
  const review = (itemId, summaryOnly = false) => {
    const rows = jobs.filter((job) => !itemId || job.itemId === itemId);
    const batchRows = itemId ? [] : batches;
    const hasHistory = rows.some((job) => !["queued", "running", "suggested"].includes(job.status)) ||
      batchRows.some((batch) => !batch.open && !batch.queued && !batch.running);
    const summary = { success: true, enabled, ready: enabled, hasHistory };
    return summaryOnly ? summary : { ...summary, jobs: rows, batches: batchRows, associations: {} };
  };
  window.chrome = {
    storage: {
      local: { get: async (keys) => Object.fromEntries([keys].flat().filter((key) => key in store).map((key) => [key, store[key]])), set },
      onChanged: { addListener: (listener) => changed.push(listener) }
    },
    windows: { getCurrent: async () => ({ id: tab.windowId }) },
    tabs: {
      query: async () => [{ ...tab }],
      onActivated: { addListener: (listener) => activated.push(listener) },
      onUpdated: { addListener() {} }
    },
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        messages.push(JSON.parse(JSON.stringify(message)));
        const result = onMessage?.(message, { set, store, review });
        if (result !== undefined) return result;
        if (message.type === "AI_REVIEW_STATE") return review(message.itemId, message.summaryOnly);
        return { ok: false };
      }
    }
  };
  for (const file of ["i18n.js", "url-utils.js", "tab-navigation.js", "tab-pack-preview.js", "dialog.js", "ai-review-ui.js", `${view}.js`]) {
    window.eval(read(file));
  }
  return {
    $, window, store, messages, set, scroll,
    click: (selector) => $(selector).click(),
    async enable() { enabled = true; await set({ laterOnAIRevision: "enabled" }); },
    async disable() { enabled = false; await set({ laterOnAIRevision: "disabled" }); },
    async activate(url) { tab.id++; tab.url = url; await Promise.all(activated.map((listener) => listener({ tabId: tab.id, windowId: tab.windowId }))); }
  };
}

const suggestion = (id, itemId, attrs = {}) => ({
  id, itemId, status: "suggested", source: "selected", targetId: "docs", evidence: "metadata", evidenceText: "Writing",
  reason: "Related to writing.", canApply: true, canDismiss: true, updatedAt: Date.now(), ...attrs
});

test("Inbox keeps AI controls hidden until enabled and confirms eligible historical bookmarks", async (t) => {
  const approval = { revision: "config", profileId: "profile", generation: "collection" };
  const ui = boot(t, "library", {
    enabled: false,
    language: "zh-CN",
    onMessage({ type }) {
      if (type === "AI_PREVIEW_ENQUEUE") return { success: true, eligible: 1, eligibleIds: ["a"], total: 3, approval };
      if (type === "AI_ENQUEUE_SELECTED") return { success: true, queued: 1, skipped: 0, batchId: "batch" };
    }
  });
  await eventually(() => assert.ok(ui.$(".board-card[data-project='docs']")));
  ui.click(".project-nav[data-project='unfiled']");
  assert.equal(ui.$("#openAIReview").hidden, true);
  assert.equal(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE"), false);
  await ui.enable();
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, false));
  ui.click("#openAIReview");
  ui.click("#aiSelectPages");
  ui.click("#bulkSelectAll");
  assert.equal(ui.$("#bulkAIReview").hidden, false);
  ui.click("#bulkAIReview");
  await eventually(() => assert.match(ui.$(".lod-message")?.textContent || "", /已选 3 条，其中 1 篇符合条件/));
  assert.match(ui.$(".lod-message").textContent, /最多向当前模型发送 1 次请求，服务商可能计费/);
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_SELECTED"), false);
  ui.click(".lod-cancel");
  await eventually(() => assert.equal(ui.$("#bulkAIReview").disabled, false));
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_SELECTED"), false);
  ui.click("#bulkAIReview");
  await eventually(() => assert.equal(ui.$(".lod-root").hidden, false));
  ui.click(".lod-ok");
  await eventually(() => assert.match(ui.$("#aiReviewStatus").textContent, /已排队 1 篇，跳过 2 条/));
  assert.deepEqual(ui.messages.find(({ type }) => type === "AI_ENQUEUE_SELECTED"), { type: "AI_ENQUEUE_SELECTED", itemIds: ["a"], approval });
  await ui.disable();
  await eventually(() => assert.equal(ui.$("#aiReviewDialog").open, false));
  assert.equal(ui.$("#openAIReview").hidden, true);
});

test("review preserves alternative targets, previews groups, and reports bulk and undo conflicts", async (t) => {
  const jobs = [
    suggestion("j1", "a", { alternativeIds: ["design"], reason: "<img src=x onerror=alert(1)>", evidence: "body" }),
    suggestion("j2", "b", { targetId: undefined, alternativeIds: ["docs"] }),
    suggestion("moved", "b", { status: "applied", source: "automatic", canApply: false, canDismiss: false, canUndo: true })
  ];
  const ui = boot(t, "library", {
    jobs,
    onMessage({ type }) {
      if (type === "AI_APPLY_BULK") return { success: true, applied: 1, skipped: 0, conflicts: 1 };
      if (type === "AI_UNDO") return { success: false, code: "CONFLICT" };
    }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, false));
  ui.click("#openAIReview");
  await eventually(() => assert.equal(ui.$("[data-ai-job='j1'] .ai-reason")?.textContent, jobs[0].reason));
  assert.equal(ui.$("[data-ai-job='j1'] img"), null);
  assert.match(ui.$("[data-ai-job='j1']").textContent, /Based on page text/);
  const select = ui.$("[data-ai-job='j1'] select");
  select.value = "design";
  select.dispatchEvent(new ui.window.Event("change"));
  select.focus();
  await ui.set({ laterOnAIJobs: jobs });
  await tick();
  assert.equal(ui.$("[data-ai-job='j1'] select").value, "design");
  assert.equal(ui.window.document.activeElement, ui.$("[data-ai-job='j1'] select"));
  const secondChoice = ui.$("[data-ai-job='j2'] select");
  assert.equal(secondChoice.value, "");
  assert.equal(ui.$("[data-ai-focus='j2-aiApply']").disabled, true);
  ui.click("#aiPreviewMoves");
  assert.deepEqual([...ui.window.document.querySelectorAll(".ai-move-preview li")].map((li) => li.textContent), ["Design (1)"]);
  ui.click("[data-ai-focus='cancel']");
  const explicitChoice = ui.$("[data-ai-job='j2'] select");
  explicitChoice.value = "docs";
  explicitChoice.dispatchEvent(new ui.window.Event("change"));
  assert.equal(ui.$("[data-ai-focus='j2-aiApply']").disabled, false);
  ui.click("#aiPreviewMoves");
  assert.deepEqual([...ui.window.document.querySelectorAll(".ai-move-preview li")].map((li) => li.textContent), ["Design (1)", "Docs (1)"]);
  assert.equal(ui.messages.some(({ type }) => type === "AI_APPLY_BULK"), false);
  ui.click("[data-ai-focus='cancel']");
  assert.equal(ui.$("[data-ai-job='j1'] select").value, "design");
  ui.click("#aiPreviewMoves");
  ui.click("[data-ai-focus='aiConfirmMoves']");
  await eventually(() => assert.match(ui.$("#aiReviewStatus").textContent, /Moved 1, skipped 0, conflicts 1/));
  assert.deepEqual(ui.messages.find(({ type }) => type === "AI_APPLY_BULK").selections, [
    { jobId: "j1", projectId: "design" }, { jobId: "j2", projectId: "docs" }
  ]);
  ui.click("#aiReviewHistory");
  assert.match(ui.$("#aiReviewContent").textContent, /100 sorting records.*30 days/);
  assert.match(ui.$("[data-ai-job='moved']").textContent, /Automatic sorting/);
  ui.click("[data-ai-focus='moved-aiUndo']");
  await eventually(() => assert.match(ui.$("#aiReviewStatus").textContent, /changed\. No move was made/));
});

test("retained history and guarded undo stay accessible when sorting is disabled", async (t) => {
  const jobs = [
    suggestion("done", "a", { status: "applied", source: "automatic", canApply: false, canDismiss: false, canUndo: true }),
    suggestion("no-projects", "b", { status: "no_match", reason: "", code: "NO_CANDIDATES", targetId: undefined, canApply: false, canDismiss: false, canRetry: true })
  ];
  const ui = boot(t, "library", {
    enabled: false, jobs,
    onMessage({ type }) { if (type === "AI_UNDO") return { success: true }; }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  await eventually(() => assert.equal(ui.$("#openAIReview").textContent, "AI sorting history"));
  ui.click("#openAIReview");
  await eventually(() => assert.ok(ui.$("[data-ai-job='no-projects']")));
  assert.equal(ui.$("#aiReviewPending").hidden, true);
  assert.equal(ui.$("#aiSelectPages").hidden, true);
  assert.equal(ui.$("[data-ai-focus='no-projects-aiRetry']"), null);
  assert.match(ui.$("[data-ai-job='no-projects']").textContent, /No projects participate/);
  ui.click("[data-ai-focus='done-aiUndo']");
  await eventually(() => assert.match(ui.$("#aiReviewStatus").textContent, /Move undone/));
});

test("a closed Inbox review skips enabled job progress and refreshes disabled history", async (t) => {
  const jobs = [suggestion("job", "a", { status: "queued", canApply: false })];
  const ui = boot(t, "library", { jobs });
  const requests = () => ui.messages.filter(({ type }) => type === "AI_REVIEW_STATE");
  await eventually(() => assert.ok(requests().length));
  ui.click(".project-nav[data-project='unfiled']");
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, false));
  for (let i = 0; i < 15; i++) {
    jobs[0] = { ...jobs[0], status: i === 14 ? "applied" : "running", updatedAt: Date.now() };
    await ui.set({ laterOnAIJobs: [...jobs], laterOnAIJobBatches: [{ id: "batch", open: true, planned: 15, total: i }] });
  }
  assert.deepEqual(requests(), [{ type: "AI_REVIEW_STATE", summaryOnly: true }]);

  await ui.disable();
  await eventually(() => assert.equal(ui.$("#openAIReview").textContent, "AI sorting history"));
  assert.equal(ui.$("#openAIReview").hidden, false);
  jobs.length = 0;
  await ui.set({ laterOnAIJobs: [] });
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, true));
  assert.equal(requests().every(({ summaryOnly }) => summaryOnly === true), true);
});

test("reopening a review waits for fresh rows and renders progress during overlapping updates", async (t) => {
  const jobs = [suggestion("job", "a", { reason: "Cached row" })];
  let holdSummary = false;
  let holdDetails = false;
  let releaseSummary;
  const pendingDetails = [];
  const ui = boot(t, "library", {
    jobs,
    onMessage(message, { review }) {
      if (message.type !== "AI_REVIEW_STATE") return;
      if (message.summaryOnly && holdSummary) {
        holdSummary = false;
        return new Promise((resolve) => { releaseSummary = () => resolve({ ...review(undefined, true), ready: false }); });
      }
      if (!message.summaryOnly && holdDetails) {
        const snapshot = review();
        return new Promise((resolve) => pendingDetails.push(() => resolve(snapshot)));
      }
    }
  });
  const detailRequests = () => ui.messages.filter(({ type, summaryOnly }) => type === "AI_REVIEW_STATE" && !summaryOnly).length;
  const reason = () => ui.$("[data-ai-job='job'] .ai-reason")?.textContent;
  await eventually(() => assert.ok(ui.$(".board-card[data-project='docs']")));
  ui.click(".project-nav[data-project='unfiled']");
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, false));
  ui.click("#openAIReview");
  await eventually(() => assert.equal(reason(), "Cached row"));
  ui.click("#closeAIReview");
  assert.equal(detailRequests(), 1);

  holdSummary = true;
  await ui.set({ laterOnAIRevision: "config-changed" });
  await eventually(() => assert.equal(typeof releaseSummary, "function"));
  jobs[0] = { ...jobs[0], reason: "Refreshed row" };
  holdDetails = true;
  ui.click("#openAIReview");
  assert.equal(ui.$("#aiReviewContent").getAttribute("aria-busy"), "true");
  assert.equal(ui.$("[data-ai-focus='job-aiApply']"), null);
  releaseSummary();
  await eventually(() => assert.equal(pendingDetails.length, 1));
  assert.match(ui.$("#aiReviewContent").textContent, /Loading/);
  for (let i = 0; i < 15; i++) {
    jobs[0] = { ...jobs[0], reason: `Progress ${i}` };
    await ui.set({ laterOnAIJobs: [...jobs] });
  }
  assert.equal(detailRequests(), 2);
  pendingDetails.shift()();
  await eventually(() => assert.equal(reason(), "Refreshed row"));
  assert.equal(pendingDetails.length, 1);
  pendingDetails.shift()();
  await eventually(() => assert.equal(reason(), "Progress 14"));
  assert.equal(detailRequests(), 3);
  assert.equal(ui.$("#aiReviewContent").getAttribute("aria-busy"), "false");
});

test("review can stop an open batch before it schedules its next chunk", async (t) => {
  const batch = { id: "batch", total: 0, open: true, planned: 6, queued: 0, running: 0, suggested: 0, applied: 0, failed: 0, skipped: 0, canceled: 0, done: 0 };
  const ui = boot(t, "library", {
    batches: [batch],
    onMessage({ type, batchId }) {
      if (type !== "AI_CANCEL") return;
      assert.equal(batchId, batch.id);
      batch.cancelRequested = true;
      return { success: true, canceled: 0, futureCanceled: true };
    }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, false));
  ui.click("#openAIReview");
  await eventually(() => assert.match(ui.$(".ai-batch")?.textContent || "", /Processed 0 of about 6/));
  ui.click("[data-ai-focus='batch-cancel']");
  await eventually(() => assert.equal(ui.$("[data-ai-focus='batch-cancel']"), null));
  assert.match(ui.$("#aiReviewStatus").textContent, /stopped scheduling the rest of this batch/);
});

test("project edit validates optional keywords and saves the opt-out without a note", async (t) => {
  const ui = boot(t, "library", {
    onMessage({ type }) {
      if (type === "UPDATE_PROJECT") return { ok: true };
    }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".board-card[data-project='docs'] .board-edit");
  await eventually(() => assert.equal(ui.$("[data-field='aiEligible']")?.checked, true));
  const keywords = ui.$("[data-field='aiKeywords']");
  keywords.value = "A".repeat(65);
  ui.click(".lod-ok");
  assert.equal(keywords.validity.customError, true);
  assert.equal(ui.messages.some(({ type }) => type === "UPDATE_PROJECT"), false);
  ui.$("[data-field='aiEligible']").checked = false;
  keywords.value = " ＡＩ，ai、docs\nTech   news ";
  ui.click(".lod-ok");
  await eventually(() => assert.deepEqual(ui.messages.find(({ type }) => type === "UPDATE_PROJECT")?.patch, {
    aiEligible: false, aiKeywords: ["AI", "docs", "Tech news"]
  }));
});

test("side panel only reviews the current save and preserves project filters and scroll", async (t) => {
  const jobs = [suggestion("current", "a"), suggestion("second", "b", { targetId: "design" })];
  let hold;
  let staleRequested = false;
  let holdNext = false;
  const ui = boot(t, "sidepanel", {
    jobs,
    onMessage(message, { set, store, review }) {
      if (message.type === "AI_REVIEW_STATE" && holdNext && message.itemId === "a") {
        staleRequested = true;
        holdNext = false;
        return new Promise((resolve) => { hold = () => resolve(review("a")); });
      }
      if (message.type !== "AI_APPLY") return;
      jobs[0] = { ...jobs[0], status: "applied", canApply: false, canDismiss: false, canUndo: true };
      return set({ laterOnItems: store.laterOnItems.map((item) => item.id === "a" ? { ...item, projectId: "docs" } : item) })
        .then(() => ({ success: true, projectId: "docs" }));
    }
  });
  await eventually(() => assert.ok(ui.$("[data-ai-job='current']")));
  assert.equal(ui.$("[data-ai-job='second']"), null);
  const projectFilters = ui.$("#projectFilters");
  [...projectFilters.querySelectorAll("button")].find((button) => button.textContent.startsWith("Other")).click();
  await eventually(() => assert.equal(ui.store.laterOnActiveProject, "other"));
  const scrollCalls = ui.scroll.length;
  projectFilters.scrollLeft = 58;
  ui.click("[data-ai-focus='current-aiApply']");
  await eventually(() => assert.ok(ui.$("[data-ai-focus='current-aiUndo']")));
  assert.equal(ui.store.laterOnActiveProject, "other");
  assert.equal(projectFilters.scrollLeft, 58);
  assert.equal(ui.scroll.length, scrollCalls);
  holdNext = true;
  await ui.set({ laterOnAIJobs: jobs });
  await eventually(() => assert.equal(staleRequested, true));
  const currentRequests = ui.messages.filter(({ type, itemId }) => type === "AI_REVIEW_STATE" && itemId === "a").length;
  for (let i = 0; i < 15; i++) await ui.set({ laterOnAIJobs: jobs });
  assert.equal(ui.messages.filter(({ type, itemId }) => type === "AI_REVIEW_STATE" && itemId === "a").length, currentRequests);
  await ui.activate(ui.store.laterOnItems[1].url);
  await eventually(() => assert.ok(ui.$("[data-ai-job='second']")));
  hold();
  await tick();
  assert.equal(ui.$("[data-ai-job='current']"), null);
  assert.ok(ui.$("[data-ai-job='second']"));
  assert.equal(ui.messages.filter(({ type, itemId }) => type === "AI_REVIEW_STATE" && itemId === "a").length, currentRequests);
  await ui.activate("https://example.test/unsaved");
  await eventually(() => assert.equal(ui.$("#aiCurrentReview").hidden, true));
});
