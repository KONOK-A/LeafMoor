const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

function mount(t) {
  const { window } = new JSDOM(`<!doctype html><article class="card"><button class="ai-quick-write">AI</button></article>
    <section id="activity" hidden><div><p id="progress" role="status"></p><p id="message" role="status"></p></div></section>
    <button id="history">AI records</button>`,
  { url: "https://leafmoor.test/library.html", runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => window.close());
  const sent = [];
  window.chrome = { runtime: { sendMessage: async (message) => {
    sent.push(message);
    return { success: true, queued: 1, batchId: "batch", jobId: "job" };
  } } };
  for (const file of ["i18n.js", "ai-review-ui.js", "ai-writing.js", "ai-writing-ui.js"]) {
    window.eval(fs.readFileSync(path.join(__dirname, "..", file), "utf8"));
  }
  const { dictionaries } = window.LeafMoorI18n;
  window.LeafMoorI18n.t = (key, vars) => (dictionaries.en[key] || key).replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
  const $ = selector => window.document.querySelector(selector);
  const page = { id: "page", savedAt: 1, url: "https://example.test", title: "Saved title", description: "Saved summary" };
  return { window, $, page, sent, writing: window.LeafMoorWritingUI, review: window.LeafMoorAIReview };
}

test("the star follows actual task status while preserving the clicked control", async (t) => {
  const { $, page, writing, sent } = mount(t);
  page.titleEdited = true;
  const card = $(".card");
  const star = $(".ai-quick-write");
  const retried = [];
  const callbacks = { canClassify: true, retry: (id, item) => retried.push([id, item]) };
  const report = async () => {};
  const run = () => writing.runQuickAction({
    target: star, detail: 0, preventDefault() {}, stopPropagation() {}
  }, page, 3, report);
  writing.updateQuickActions(card, page, true, null, callbacks);
  assert.equal(star.title, "Draft a summary and sort");
  star.focus();
  const sending = run();
  assert.equal(star.dataset.aiPhase, "queued");
  assert.equal(star.getAttribute("aria-busy"), "true");
  assert.equal(star.ownerDocument.activeElement, star);
  await run();
  await sending;
  assert.deepEqual(sent.map(({ type, mode }) => ({ type, mode })), [{ type: "AI_QUICK_WRITE", mode: "smart" }]);
  writing.updateQuickActions(card, page, true, { id: "job", status: "running" }, callbacks);
  assert.equal($(".ai-card-feedback").textContent, "Processing");
  await run();
  assert.equal(sent.length, 1);
  writing.updateQuickActions(card, page, true, {
    id: "job", status: "failed", code: "NETWORK_ERROR", canRetry: true
  }, callbacks);
  assert.match(star.title, /^Retry/);
  const retry = $(".ai-card-feedback");
  assert.equal(retry.closest("button"), star, "the retry label belongs to the same hit target");
  assert.equal(retry.textContent, "Retry");
  assert.ok(star.querySelector(".ai-status-icon path"));
  assert.equal(star.querySelectorAll(".ai-card-feedback").length, 1);
  await run();
  assert.deepEqual(retried, [["job", "page"]]);
  const opened = [];
  writing.updateQuickActions(card, page, true, {
    id: "job", status: "no_match", writingStatus: "partial", classificationStatus: "no_match",
    canRetry: true, writingCode: "SUMMARY_NEEDS_TEXT", changedFields: ["title"]
  }, { ...callbacks, openRecord: id => opened.push(id) });
  assert.equal(star.dataset.aiPhase, "review");
  assert.equal(star.querySelector(".ai-card-feedback"), retry, "state changes reuse the button contents");
  assert.equal(retry.textContent, "Review");
  assert.match(star.title, /Updated/);
  assert.equal(star.title.match(/No matching project/g)?.length, 1);
  await run();
  assert.deepEqual(opened, ["page"]);
  assert.equal(retried.length, 1);
  writing.updateQuickActions(card, page, true, {
    id: "job", status: "written", updatedAt: Date.now() - 3500, changedFields: ["description"]
  }, callbacks);
  assert.ok($(".ai-card-feedback").hidden);
  assert.equal(star.title, "Draft a summary and sort");
});

test("the AI menu offers explicit per-operation overwrite and keeps its setting local", async (t) => {
  const { window, $, page, writing, sent } = mount(t);
  page.titleEdited = true;
  page.descriptionEdited = true;
  const star = $(".ai-quick-write");
  writing.updateQuickActions($(".card"), page, true, null, { canClassify: true });
  assert.equal(star.title, "Suggest a project");
  const actions = () => writing.openActions(page, star, 3, () => {}, { canClassify: true }, true);
  actions();
  const choice = $(".ai-quick-menu-button");
  const consent = $(".ai-quick-menu-option input");
  assert.equal(consent.checked, false);
  assert.ok(choice.disabled);
  consent.click();
  assert.equal(choice.disabled, false);
  choice.click();
  await Promise.resolve();
  assert.deepEqual(sent.map(({ type, mode, overwriteHandwritten }) => ({ type, mode, overwriteHandwritten })), [
    { type: "AI_QUICK_WRITE", mode: "write", overwriteHandwritten: true }
  ]);
  assert.equal($(".ai-quick-menu"), null);
  await new Promise(resolve => window.setTimeout(resolve, 0));
  actions();
  assert.equal($(".ai-quick-menu-option input").checked, false);
  $(".ai-quick-menu-button:not(:disabled)").dispatchEvent(new window.KeyboardEvent("keydown", {
    key: "Escape", bubbles: true, cancelable: true
  }));
  assert.equal($(".ai-quick-menu"), null);
  assert.equal(window.document.activeElement, star);
});

test("notices offer an undo for completed automatic work and preserve the record button", async (t) => {
  const { $, window, review } = mount(t);
  const undoCalls = [];
  const notices = review.writingNotice($("#activity"), $("#progress"), $("#message"), $("#history"), {
    undo: (...args) => {
      undoCalls.push(args);
      return { success: true, undone: 1, skipped: 0 };
    }
  });
  notices.updateItems([{ itemId: "page", id: "job", status: "running" }]);
  notices.updateItems([{ itemId: "page", id: "job", status: "written", changedFields: ["title"], canUndoOperation: true }]);
  assert.equal($(".ai-writing-action").textContent, "Undo");
  assert.equal($("#history").hidden, false);
  $(".ai-writing-action").click();
  await new Promise(resolve => window.setTimeout(resolve, 0));
  assert.deepEqual(undoCalls, [[undefined, "page", "job"]]);
  assert.match($("#message").textContent, /Undid 1/);
});

test("a side panel notice links to the full record for a multi-page batch", async (t) => {
  const { $, review } = mount(t);
  const calls = [];
  const notices = review.writingNotice($("#activity"), $("#progress"), $("#message"), $("#history"), {
    singleOnly: true, undo: () => calls.push("undo"), openRecord: (itemId) => calls.push(itemId)
  });
  notices.update({ id: "batch", total: 3, done: 1 });
  notices.update({ id: "batch", total: 3, done: 3, applied: 3, canUndoOperation: true });
  assert.equal($(".ai-writing-action").textContent, "View result");
  $(".ai-writing-action").click();
  assert.deepEqual(calls, [undefined]);
});

test("one notice counts active work in another batch and keeps both outcomes for partial success", (t) => {
  const { $, review } = mount(t);
  const notices = review.writingNotice($("#activity"), $("#progress"), $("#message"), $("#history"), {
    openRecord: () => {}
  });
  const other = { itemId: "other", id: "other-job", batchId: "earlier", status: "running" };
  notices.update({ id: "batch", total: 1, done: 0, itemId: "page" });
  notices.updateItems([{ itemId: "page", id: "job", batchId: "batch", status: "running" }, other]);
  assert.match($("#progress").textContent, /Writing page… · Processing one page/);
  notices.update({ id: "batch", total: 1, done: 1, applied: 1, itemId: "page" });
  notices.updateItems([{
    itemId: "page", id: "job", batchId: "batch", status: "written", writingStatus: "written",
    classificationStatus: "no_match"
  }, other]);
  assert.match($("#message").textContent, /Updated · No matching project/);
  assert.equal($("#progress").textContent, "Processing one page");
  assert.equal($(".ai-writing-action").textContent, "View result");
});

test("whole-window work reports once when collection and AI both finish, without replay on reopen", (t) => {
  const { $, review } = mount(t);
  const calls = [];
  const notices = review.writingNotice($("#activity"), $("#progress"), $("#message"), $("#history"), {
    openRecord: itemId => calls.push(itemId)
  });
  const rows = ["a", "b"].map(itemId => ({ itemId, id: itemId, batchId: "window", status: "applied" }));
  notices.updateItems(rows, []);
  assert.equal($(".ai-writing-action"), null);
  notices.updateItems(rows, ["window"]);
  notices.updateItems(rows, ["window"]);
  assert.equal($(".ai-writing-action"), null);
  notices.updateItems(rows, []);
  const action = $(".ai-writing-action");
  assert.equal(action?.textContent, "View result");
  notices.updateItems(rows, []);
  assert.equal($(".ai-writing-action"), action);
  action.click();
  assert.deepEqual(calls, [undefined]);
});

test("live combined progress replaces the enqueue acknowledgement in either event order", (t) => {
  const { $, review } = mount(t);
  const notices = review.writingNotice($("#activity"), $("#progress"), $("#message"), $("#history"));
  const report = () => notices.report("AI_QUICK_WRITE", { success: true, batchId: "b", queued: 1 }, { classify: true });
  report();
  notices.update({ id: "b", done: 0, total: 1, writeCount: 1, classifyCount: 1 });
  assert.equal($("#progress").textContent, "Processing");
  assert.equal($("#message").textContent, "");
  report();
  assert.equal($("#message").textContent, "");
});
