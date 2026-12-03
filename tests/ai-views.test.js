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

function boot(t, view, { enabled = true, configured = true, language = "en", jobs = [], batches = [], itemAttributes = {}, generation = 0, query = "", onMessage } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error.message));
  const { window } = new JSDOM(read(`${view}.html`), {
    url: `https://leafmoor.test/${view}.html${query}`, pretendToBeVisual: true, runScripts: "outside-only", virtualConsole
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
    leafMoorItems: [page("a", itemAttributes), page("b"), page("pack", { kind: "tabs", url: "", tabs: [] })],
    leafMoorProjects: [{ id: "docs", name: "Docs" }, { id: "design", name: "Design" }, { id: "other", name: "Other" }],
    leafMoorActiveProject: "unfiled", leafMoorFilter: "all", leafMoorFilterChosen: true, leafMoorSettings: { language },
    leafMoorCollectionGeneration: generation
  };
  if (enabled) store.leafMoorAIRevision = "initial";
  if (jobs.length) store.leafMoorAIJobs = jobs;
  if (batches.length) store.leafMoorAIJobBatches = batches;
  const messages = [];
  const activated = [];
  const changed = [];
  const tab = { id: 1, windowId: 7, url: store.leafMoorItems[0].url, active: true, status: "complete" };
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
    const latestWritingBatch = batches.find((batch) => batch.kind === "writing");
    const summary = { success: true, enabled, ready: enabled && configured, hasHistory, latestWritingBatch };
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
        const result = await onMessage?.(message, { set, store, review });
        if (result !== undefined) return result;
        if (message.type === "AI_REVIEW_STATE") return review(message.itemId, message.summaryOnly);
        return { ok: false };
      }
    }
  };
  for (const file of ["i18n.js", "url-utils.js", "tab-navigation.js", "tab-pack-preview.js", "dialog.js", "ai-review-ui.js", "ai-writing.js", "x-post.js", "ai-writing-ui.js", `${view}.js`]) {
    window.eval(read(file));
  }
  return {
    $, window, store, messages, set, scroll,
    click: (selector) => $(selector).click(),
    async enable() { enabled = true; await set({ leafMoorAIRevision: "enabled" }); },
    async disable() { enabled = false; await set({ leafMoorAIRevision: "disabled" }); },
    async activate(url) { tab.id++; tab.url = url; await Promise.all(activated.map((listener) => listener({ tabId: tab.id, windowId: tab.windowId }))); }
  };
}

const suggestion = (id, itemId, attrs = {}) => ({
  id, itemId, status: "suggested", source: "selected", targetId: "docs", evidence: "metadata", evidenceText: "Writing",
  reason: "Related to writing.", canApply: true, canDismiss: true, updatedAt: Date.now(), ...attrs
});

const writingAction = (action, field) =>
  `.lod-writing [data-writing-action="${action}"]${field ? `[data-writing-field="${field}"]` : ""}`;
const writingMessage = (message) => message.type.startsWith("AI_WRITE_");

test("pages explicitly excluded from AI do not offer a quick-write button", async (t) => {
  for (const flag of ["aiExcluded", "incognito"]) {
    const ui = boot(t, "library", { itemAttributes: { [flag]: true } });
    changeInput(ui, "#searchInput", "example.test");
    await eventually(() => assert.equal(ui.$('[data-id="b"] .ai-quick-write')?.hidden, false));
    assert.equal(ui.$('[data-id="a"] .ai-quick-write').hidden, true);
  }
});

const writingBatch = (attrs = {}) => ({
  id: "write-batch", kind: "writing", total: 1, applied: 0, failed: 0, skipped: 0, canceled: 0,
  queued: 1, running: 0, done: 0, needsText: 0, undone: 0, canUndoWriting: false, ...attrs
});

const quickWritingReceipt = (original) => ({
  source: "ai", origin: "page", original, revision: 1,
  quickWrite: { batchId: "write-batch", appliedAt: Date.now(), fingerprint: "fixture" }
});

function changeInput(ui, selector, value) {
  ui.$(selector).value = value;
  ui.$(selector).dispatchEvent(new ui.window.Event("input", { bubbles: true }));
}

function expectedEditorItem(item, generation) {
  return { url: item.url, savedAt: item.savedAt, source: item.source, generation,
    title: item.title, description: item.description, projectId: item.projectId,
    titleRevision: 0, descriptionRevision: 0 };
}

const xPost = (id, attrs = {}) => ({
  id, author: "@demo", text: "Practical notes about rain gardens. <img src=x onerror=alert(1)>",
  publishedAt: "2025-04-05T10:12:00.000Z", source: "local",
  quote: { author: "@friend", text: "The planter uses reclaimed timber." },
  ...attrs
});

for (const view of ["library", "sidepanel"]) {
  test(`${view} shows and searches saved X text without filling the saved summary`, async (t) => {
    const snapshot = xPost("100");
    const ui = boot(t, view, {
      enabled: false,
      itemAttributes: { url: "https://x.com/demo/status/100", description: "", xPost: snapshot }
    });
    const card = '[data-id="a"]';
    changeInput(ui, "#searchInput", "rain gardens");
    await eventually(() => assert.equal(ui.$(`${card} .description`)?.textContent, snapshot.text));
    assert.equal(ui.$(`${card} .description img`), null);
    await ui.set({
      leafMoorItems: ui.store.leafMoorItems.map((item) => item.id === "a" ? { ...item, descriptionEdited: true } : item)
    });
    assert.notEqual(ui.$(`${card} .description`).textContent, snapshot.text);
    ui.click(`${card} .edit`);
    await eventually(() => assert.ok(ui.$(".lod-x-post details")));
    assert.equal(ui.$('[data-field="description"]').value, "");
    assert.equal(ui.$(".lod-x-post details").open, false);
    const collapse = ui.$(".lod-x-post summary");
    const preview = ui.$(writingAction("preview"));
    preview.focus();
    preview.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(ui.window.document.activeElement, collapse);
    collapse.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    assert.equal(ui.window.document.activeElement, preview);
    collapse.focus();
    const event = new ui.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    collapse.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(ui.$(".lod-root").hidden, false);
    ui.click(".lod-x-post summary");
    assert.equal(ui.$(".lod-x-post details").open, true);
    assert.equal(ui.$(".lod-x-post-content > .lod-x-post-body").textContent, snapshot.text);
    assert.equal(ui.$(".lod-x-post-content time").dateTime, snapshot.publishedAt);
    assert.match(ui.$(".lod-x-post-content").textContent, /@demo/);
    assert.match(ui.$(".lod-x-post-quote").textContent, /@friend.*reclaimed timber/);
    assert.equal(ui.$(".lod-x-post-content img"), null);
    assert.equal(ui.$(writingAction("fill-x-post")).hidden, true);
    assert.equal(ui.messages.some((message) => message.type === "AI_FILL_X_POST" || writingMessage(message)), false);
  });

  test(`${view} fills X post text locally and sends it only after explicit use and confirmation`, async (t) => {
    const snapshot = xPost("101");
    const ui = boot(t, view, {
      generation: "x-collection", itemAttributes: { url: "https://twitter.com/demo/status/101", description: "" },
      onMessage(message) {
        if (message.type === "AI_FILL_X_POST") return { success: true, added: true, xPost: snapshot };
        if (message.type === "AI_WRITE_PREVIEW") {
          return { success: true, token: "x-draft", draft: { title: "Rain gardens" }, source: "provided" };
        }
      }
    });
    changeInput(ui, "#searchInput", "twitter.com");
    await eventually(() => assert.ok(ui.$('[data-id="a"] .edit')));
    ui.click('[data-id="a"] .edit');
    await eventually(() => assert.equal(ui.$(writingAction("fill-x-post"))?.hidden, false));
    ui.click(".lod-writing-consent > summary");
    const excerpt = ".lod-writing-excerpt textarea";
    changeInput(ui, excerpt, "A different excerpt.");
    ui.click(writingAction("fill-x-post"));
    await eventually(() => assert.equal(ui.$(".lod-x-post details").open, true));
    assert.equal(ui.$(excerpt).value, "A different excerpt.");
    assert.equal(ui.$(writingAction("use-x-post")).disabled, true);
    assert.deepEqual(ui.messages.filter(({ type }) => type === "AI_FILL_X_POST"), [{
      type: "AI_FILL_X_POST", itemId: "a", expected: expectedEditorItem(ui.store.leafMoorItems[0], "x-collection")
    }]);
    assert.deepEqual(ui.messages.filter(writingMessage), []);

    changeInput(ui, excerpt, "");
    ui.click(writingAction("use-x-post"));
    assert.match(ui.$(excerpt).value, /rain gardens/);
    assert.equal(ui.$('[data-field="description"]').value, "");
    assert.deepEqual(ui.messages.filter(writingMessage), []);
    ui.click(writingAction("preview"));
    await eventually(() => assert.ok(ui.$(writingAction("adopt", "title"))));
    assert.equal(ui.messages.filter(writingMessage)[0].allowPublicFetch, false);
    assert.equal(ui.messages.filter(writingMessage)[0].excerpt, ui.$(excerpt).value);
  });
}

test("bulk X fill runs at most two original selections concurrently and reports skipped items", async (t) => {
  const pending = new Map();
  const ui = boot(t, "library", {
    enabled: false, generation: "x-batch",
    onMessage(message, { set, store }) {
      if (message.type !== "AI_FILL_X_POST") return;
      return new Promise((resolve) => {
        pending.set(message.itemId, async (found) => {
          pending.delete(message.itemId);
          const snapshot = xPost(message.expected.url.split("/").at(-1), { source: "public" });
          if (found) await set({
            leafMoorItems: store.leafMoorItems.map((item) => item.id === message.itemId ? { ...item, xPost: snapshot } : item)
          });
          resolve(found ? { success: true, added: true, xPost: snapshot } : { success: false, code: "X_POST_UNAVAILABLE" });
        });
      });
    }
  });
  const base = ui.store.leafMoorItems[0];
  const selected = ["a", "b", "c", "d", "already", "excluded"].map((id, index) => ({
    ...base, id, url: `https://x.com/demo/status/${index + 200}`, description: "",
    ...(id === "already" && { xPost: xPost("204") }),
    ...(id === "excluded" && { aiExcluded: true })
  }));
  await ui.set({ leafMoorItems: [...selected, ui.store.leafMoorItems[2]] });
  changeInput(ui, "#searchInput", "Page");
  await eventually(() => assert.ok(ui.$('[data-id="d"] .select-check')));
  ui.click("#selectMode");
  ui.click("#bulkSelectAll");
  ui.click('[data-id="d"] .select-check');
  const bulk = "#bulkFillXPost";
  assert.equal(ui.$(bulk).hidden, false);
  assert.equal(ui.$("#bulkAIWrite").hidden, true);
  ui.click(bulk);
  assert.equal(ui.$(bulk).disabled, true);
  assert.equal(pending.size, 2);
  const calls = () => ui.messages.filter(({ type }) => type === "AI_FILL_X_POST");
  assert.equal(calls().length, 2);
  ui.click(bulk);
  ui.click('[data-id="d"] .select-check');
  assert.equal(calls().length, 2);
  await pending.get("a")(true);
  await eventually(() => assert.equal(calls().length, 3));
  assert.equal(pending.size, 2);
  await pending.get("b")(false);
  await pending.get("c")(true);
  await eventually(() => assert.match(ui.$("#toast").textContent, /Saved text for 2 X posts, skipped 1/));
  assert.deepEqual(calls().map(({ itemId }) => itemId), ["a", "b", "c"]);
  assert.deepEqual(calls().map(({ expected }) => expected), selected.slice(0, 3).map((item) => expectedEditorItem(item, "x-batch")));
  assert.equal(ui.$('[data-id="d"] .select-check').checked, true);
  assert.equal(ui.$(bulk).disabled, false);
  assert.equal(ui.messages.some(writingMessage), false);
});

test("the editor shows an X snapshot fetched during drafting without asking to fetch it again", async (t) => {
  const snapshot = xPost("103", { source: "public" });
  const ui = boot(t, "library", {
    itemAttributes: { url: "https://x.com/demo/status/103" },
    onMessage({ type }) {
      if (type === "AI_WRITE_PREVIEW") return {
        success: true, token: "public-draft", draft: { description: "A garden guide" }, source: "publicSnapshot", xPost: snapshot
      };
    }
  });
  changeInput(ui, "#searchInput", "x.com");
  await eventually(() => assert.ok(ui.$('[data-id="a"] .edit')));
  ui.click('[data-id="a"] .edit');
  await eventually(() => assert.ok(ui.$(writingAction("preview"))));
  assert.equal(ui.$(writingAction("fill-x-post")).hidden, false);
  assert.equal(ui.$(".lod-writing-consent").open, false);
  ui.click(writingAction("preview"));
  await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, /Draft ready/));
  assert.equal(ui.$(writingAction("fill-x-post")).hidden, true);
  assert.equal(ui.$(".lod-x-post details").hidden, false);
  assert.equal(ui.$(".lod-x-post details").open, false);
});

for (const view of ["library", "sidepanel"]) {
  test(`${view} offers one-click rewriting and puts undo in the editor`, async (t) => {
    const batches = [];
    const ui = boot(t, view, {
      batches, generation: 5, itemAttributes: { titleEdited: true, description: "Saved summary" },
      async onMessage({ type }, { store, set }) {
        if (type === "AI_QUICK_WRITE") {
          batches[0] = writingBatch();
          await set({ leafMoorAIJobBatches: [...batches] });
          return { success: true, batchId: "write-batch", total: 1, queued: 1, skipped: 0 };
        }
        if (type === "AI_UNDO_QUICK_WRITE") {
          const [item, ...rest] = store.leafMoorItems;
          const restored = { ...item, description: "Saved summary", aiWriting: undefined };
          await set({ leafMoorItems: [restored, ...rest] });
          return { success: true, undone: 1, skipped: 0, item: restored, fields: ["description"] };
        }
      }
    });
    if (view === "library") {
      await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
      ui.click(".project-nav[data-project='unfiled']");
    }
    const card = '[data-id="a"]';
    const quick = `${card} .ai-quick-write`;
    await eventually(() => assert.equal(ui.$(quick)?.hidden, false));
    assert.equal(ui.$('[data-id="pack"] .ai-quick-write').hidden, true);
    const [first, second, ...rest] = ui.store.leafMoorItems;
    await ui.set({ leafMoorItems: [first, { ...second, url: "file:///saved.html" }, ...rest] });
    assert.equal(ui.$('[data-id="b"] .ai-quick-write').hidden, true);
    assert.equal(ui.$(quick).getAttribute("aria-label"), "Draft with AI");
    assert.equal(ui.$(`${card} .ai-card-actions`), null);
    assert.equal(ui.$(`${card} .ai-undo-write`), null);
    assert.equal(ui.$(`${card} .ai-writing-badge`), null);
    ui.$(quick).focus();
    ui.click(quick);
    assert.equal(ui.$(quick).getAttribute("aria-busy"), "true");
    assert.equal(ui.$(".lod-root")?.hidden ?? true, true);
    await eventually(() => assert.equal(ui.$("#aiWritingProgress").textContent, "Writing page…"));
    assert.deepEqual(ui.messages.find(({ type }) => type === "AI_QUICK_WRITE"), {
      type: "AI_QUICK_WRITE", itemId: "a", expected: expectedEditorItem(first, 5)
    });

    batches[0] = writingBatch({ queued: 0, applied: 1, done: 1, canUndoWriting: true });
    await ui.set({ leafMoorItems: [{ ...first, description: "New AI summary", aiWriting: { description: quickWritingReceipt("Saved summary") } }, ...ui.store.leafMoorItems.slice(1)], leafMoorAIJobBatches: [...batches] });
    await eventually(() => assert.equal(ui.$("#aiWritingMessage").textContent, "Updated the title or summary"));
    assert.equal(ui.$("#aiWritingProgress").textContent, "");
    assert.equal(ui.$(quick).hidden, false);
    assert.equal(ui.$(quick).getAttribute("aria-label"), "Rewrite with AI");
    ui.click(quick);
    await eventually(() => assert.equal(ui.messages.filter(({ type }) => type === "AI_QUICK_WRITE").length, 2));
    assert.equal(ui.$(".lod-root")?.hidden ?? true, true);
    await ui.disable();
    ui.click(`${card} .edit`);
    await eventually(() => assert.ok(ui.$(writingAction("compare"))));
    ui.click(writingAction("compare"));
    const undo = writingAction("undo");
    assert.equal(ui.$(undo).hidden, false);
    changeInput(ui, '[data-field="title"]', "Unsaved title");
    ui.click(undo);
    await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, /Undid 1 pages, skipped 0/));
    assert.deepEqual(ui.messages.find(({ type }) => type === "AI_UNDO_QUICK_WRITE"), {
      type: "AI_UNDO_QUICK_WRITE", itemId: "a", batchId: "write-batch", includeFields: true
    });
    assert.equal(ui.$('[data-field="title"]').value, "Unsaved title");
    assert.equal(ui.$('[data-field="description"]').value, "Saved summary");
    assert.equal(ui.$(`${card} .description`).textContent, "Saved summary");
    assert.equal(ui.$(undo), null);
    if (view === "sidepanel") {
      assert.equal(ui.$("#openAIWriting").getAttribute("href"), "library.html?aiWriting=1");
      assert.ok(ui.messages.filter(({ type }) => type === "AI_REVIEW_STATE").every(({ itemId, summaryOnly }) => itemId === "a" || summaryOnly === true));
    }
  });

  test(`${view} offers one unchecked override per single-page draft with only handwritten fields`, async (t) => {
    const ui = boot(t, view, {
      itemAttributes: {
        titleEdited: true, description: "Handwritten summary",
        aiWriting: { description: { source: "manual", origin: "page", original: "Original", revision: 1 } }
      },
      onMessage({ type }) {
        if (type === "AI_QUICK_WRITE") return { success: true, queued: 0, total: 1, skipped: 1, code: "BUSY" };
      }
    });
    if (view === "library") {
      await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
      ui.click(".project-nav[data-project='unfiled']");
    }
    const first = '[data-id="a"]';
    const option = '.lod-root:not([hidden]) .ai-overwrite-handwritten';
    const quick = `${first} .ai-quick-write`;
    const requests = () => ui.messages.filter(({ type }) => type === "AI_QUICK_WRITE");
    await eventually(() => assert.equal(ui.$(quick)?.hidden, false));
    assert.equal(ui.$(`${first} .ai-overwrite-handwritten`), null);
    ui.click(quick);
    await eventually(() => assert.equal(ui.$(option)?.checked, false));
    assert.equal(ui.$(".lod-ok").disabled, true);
    ui.click(option);
    assert.equal(ui.$(".lod-ok").disabled, false);
    ui.click(".lod-cancel");
    await eventually(() => assert.equal(ui.$(quick).hasAttribute("aria-busy"), false));
    assert.equal(requests().length, 0);

    const [a, ...rest] = ui.store.leafMoorItems;
    await ui.set({ leafMoorItems: [{ ...a, title: "Page a edited" }, ...rest] });
    ui.click(quick);
    await eventually(() => assert.equal(ui.$(option)?.checked, false));
    assert.equal(ui.$(".lod-ok").disabled, true);
    ui.click(option);
    ui.click(".lod-ok");
    await eventually(() => assert.match(ui.$("#aiWritingMessage").textContent, /already processing this page/));
    assert.equal(requests().length, 1);
    assert.equal(requests()[0].itemId, "a");
    assert.equal(requests()[0].expected.title, "Page a edited");
    assert.equal(requests()[0].overwriteHandwritten, true);
  });
}

test("editor applies an explicit handwritten override and preserves unsaved covers", async (t) => {
  const ui = boot(t, "library", {
    itemAttributes: { titleEdited: true, image: "https://example.test/cover.jpg" },
    onMessage({ type }) {
      if (type === "AI_QUICK_WRITE") return { success: true, queued: 1, skipped: 0, batchId: "write-batch" };
    }
  });
  changeInput(ui, "#searchInput", "example.test");
  const edit = '[data-id="a"] .edit';
  await eventually(() => assert.ok(ui.$(edit)));
  const chooseOverride = async () => {
    ui.click(edit);
    await eventually(() => assert.equal(ui.$(".lod-root").hidden, false));
    const option = ".lod-writing-consent .ai-overwrite-handwritten";
    ui.click(".lod-writing-consent > summary");
    assert.equal(ui.$(option).checked, false);
    ui.click(option);
    assert.equal(ui.$(writingAction("overwrite")).disabled, false);
  };

  await chooseOverride();
  ui.click(".lod-cover .lod-cover-actions .is-plain");
  ui.click(writingAction("overwrite"));
  assert.match(ui.$(".lod-writing-status").textContent, /Save your edits first/);
  assert.equal(ui.messages.some(({ type }) => type === "AI_QUICK_WRITE"), false);
  ui.click(".lod-cancel");
  await eventually(() => assert.equal(ui.$(".lod-root").hidden, true));

  await chooseOverride();
  ui.click(writingAction("overwrite"));
  await eventually(() => assert.equal(ui.$(".lod-root").hidden, true));
  assert.equal(ui.messages.find(({ type }) => type === "AI_QUICK_WRITE")?.overwriteHandwritten, true);
});

test("bulk writing previews the original search selection, cancels without enqueueing, and opens only nonmodal progress on approval", async (t) => {
  const batches = [];
  const approval = { revision: "profile", generation: 2 };
  const ui = boot(t, "library", {
    batches, generation: 2, itemAttributes: { projectId: "docs" },
    async onMessage(message, { set }) {
      if (message.type === "AI_PREVIEW_QUICK_WRITE") return { success: true, eligible: 2, eligibleIds: ["a", "b"], total: 3, approval };
      if (message.type === "AI_ENQUEUE_QUICK_WRITE") {
        batches[0] = writingBatch({ queued: 1, skipped: 2, done: 2, total: 3 });
        await set({ leafMoorAIJobBatches: [...batches] });
        return { success: true, queued: 1, skipped: 2, total: 3, batchId: "write-batch" };
      }
    }
  });
  await eventually(() => assert.equal(ui.$(".board-card[data-project='docs']")?.hidden, false));
  ui.click(".project-nav[data-project='docs']");
  ui.click("#selectMode");
  await eventually(() => assert.ok(ui.$('[data-id="a"] .select-check')));
  ui.click('[data-id="a"] .select-check');
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  ui.click("#bulkDone");
  changeInput(ui, "#searchInput", "Page");
  await eventually(() => assert.ok(ui.$('[data-id="b"]')));
  ui.click("#selectMode");
  ui.click("#bulkSelectAll");
  assert.equal(ui.$("#bulkAIWrite").textContent, ui.$('[data-id="a"] .ai-quick-write').getAttribute("aria-label"));
  ui.click("#bulkAIWrite");
  await eventually(() => assert.match(ui.$(".lod-message")?.textContent || "", /Draft for 2 selected pages, up to 2 requests/));
  ui.click(".lod-cancel");
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE" || type === "AI_QUICK_WRITE"), false);

  ui.click("#bulkAIWrite");
  await eventually(() => assert.equal(ui.$(".lod-root").hidden, false));
  await ui.set({ leafMoorItems: ui.store.leafMoorItems.filter((item) => item.id !== "b") });
  assert.equal(ui.$('[data-id="b"]'), null);
  ui.click(".lod-ok");
  await eventually(() => assert.match(ui.$("#aiWritingMessage").textContent, /Skipped 2 before writing/));
  await eventually(() => assert.equal(ui.$("#aiWritingProgress").textContent, "Writing 2/3 pages…"));
  assert.equal(ui.$("#aiReviewDialog").open, false);
  const preview = ui.messages.filter(({ type }) => type === "AI_PREVIEW_QUICK_WRITE").at(-1);
  assert.deepEqual(new Set(preview.itemIds), new Set(["a", "b", "pack"]));
  assert.deepEqual(ui.messages.filter(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), [
    { type: "AI_ENQUEUE_QUICK_WRITE", itemIds: preview.itemIds, approval }
  ]);
  assert.equal(ui.$("#openAIReview").hidden, true);
  assert.equal(ui.$("#openAIWriting").hidden, false);

  batches[0] = writingBatch({ queued: 0, applied: 1, skipped: 2, done: 3, total: 3, needsText: 1 });
  await ui.set({ leafMoorAIJobBatches: [...batches] });
  await eventually(() => assert.equal(ui.$("#aiWritingMessage").textContent, "Updated 1 page · Skipped 2 · 1 of these can use more page text"));
  assert.equal(ui.$("#aiWritingProgress").textContent, "");
});

test("bulk confirmation offers one unchecked permission when only handwritten pages are eligible", async (t) => {
  const ui = boot(t, "library", {
    itemAttributes: { titleEdited: true, descriptionEdited: true, description: "Handwritten summary" },
    onMessage({ type }) {
      if (type === "AI_PREVIEW_QUICK_WRITE") return {
        success: true, total: 1, eligible: 0, withHandwritten: { eligible: 1, approval: "with-edits" }
      };
      if (type === "AI_ENQUEUE_QUICK_WRITE") return { success: true, queued: 0, skipped: 1, total: 1 };
    }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  ui.click("#bulkAIWrite");
  const option = '.lod-root:not([hidden]) input[data-field="overwriteHandwritten"]';
  await eventually(() => assert.equal(ui.$(option)?.checked, false));
  assert.equal(ui.window.document.activeElement, ui.$(option));
  assert.equal(ui.$(".lod-title").textContent, "Draft with AI");
  assert.match(ui.$(".lod-message").textContent, /Draft for 0 selected pages, up to 0 requests/);
  assert.equal(ui.$(".lod-ok").disabled, true);
  ui.click(".lod-ok");
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), false);

  const dialog = ui.$(".lod-root");
  ui.click(option);
  assert.equal(ui.$(".lod-root"), dialog);
  assert.equal(ui.$(".lod-ok").disabled, false);
  assert.match(ui.$(".lod-message").textContent, /Draft for 1 selected pages, up to 1 requests/);
  ui.click(option);
  assert.equal(ui.$(".lod-ok").disabled, true);
  ui.click(option);
  ui.click(".lod-cancel");
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  assert.deepEqual(ui.messages.filter(({ type }) => /QUICK_WRITE/.test(type)), [
    { type: "AI_PREVIEW_QUICK_WRITE", itemIds: ["a"] }
  ]);

  ui.click("#bulkAIWrite");
  await eventually(() => assert.equal(ui.$(option)?.checked, false));
  assert.equal(ui.$(".lod-ok").disabled, true);
  ui.click(option);
  ui.click(".lod-ok");
  await eventually(() => assert.deepEqual(ui.messages.filter(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), [
    { type: "AI_ENQUEUE_QUICK_WRITE", itemIds: ["a"], approval: "with-edits", overwriteHandwritten: true }
  ]));
  assert.equal(ui.messages.filter(({ type }) => type === "AI_PREVIEW_QUICK_WRITE").length, 2);
});

test("equal bulk eligibility counts still use the approval for the final checkbox state", async (t) => {
  const ui = boot(t, "library", {
    itemAttributes: { titleEdited: true },
    onMessage({ type }) {
      if (type === "AI_PREVIEW_QUICK_WRITE") return {
        success: true, total: 1, eligible: 1, eligibleIds: ["a"], approval: "preserve-edits",
        withHandwritten: { eligible: 1, approval: "with-edits" }
      };
      if (type === "AI_ENQUEUE_QUICK_WRITE") return { success: true, queued: 0, skipped: 1, total: 1 };
    }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  const option = '.lod-root:not([hidden]) input[data-field="overwriteHandwritten"]';
  for (const checked of [false, true]) {
    ui.click("#bulkAIWrite");
    await eventually(() => assert.equal(ui.$(option)?.checked, false));
    ui.click(option);
    assert.equal(ui.$(".lod-ok").disabled, false);
    if (!checked) ui.click(option);
    ui.click(".lod-ok");
    await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  }
  assert.deepEqual(ui.messages.filter(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), [
    { type: "AI_ENQUEUE_QUICK_WRITE", itemIds: ["a"], approval: "preserve-edits" },
    { type: "AI_ENQUEUE_QUICK_WRITE", itemIds: ["a"], approval: "with-edits", overwriteHandwritten: true }
  ]);
});

test("side panel reports a rejected quick write without increasing the card height", async (t) => {
  const ui = boot(t, "sidepanel", {
    onMessage({ type }) {
      if (type === "AI_QUICK_WRITE") return { success: true, queued: 0, total: 1, skipped: 1, code: "BUSY" };
    }
  });
  const card = '[data-id="a"]';
  await eventually(() => assert.equal(ui.$(`${card} .ai-quick-write`)?.hidden, false));
  ui.click(`${card} .ai-quick-write`);
  await eventually(() => assert.match(ui.$("#aiWritingMessage").textContent, /already processing this page/));
  assert.equal(ui.$("#aiWritingMessage").getAttribute("role"), "status");
  assert.equal(ui.$(`${card} .ai-card-feedback`), null);
  assert.equal(ui.$(".lod-root")?.hidden ?? true, true);
});

test("a delayed writing preview cannot reopen after switching projects and returning to the original selection", async (t) => {
  let release;
  const ui = boot(t, "library", {
    itemAttributes: { projectId: "docs" },
    onMessage({ type }) {
      if (type === "AI_PREVIEW_QUICK_WRITE") {
        return new Promise((resolve) => {
          release = () => resolve({ success: true, total: 1, eligible: 1, eligibleIds: ["a"], approval: "old" });
        });
      }
    }
  });
  await eventually(() => assert.equal(ui.$(".board-card[data-project='docs']")?.hidden, false));
  ui.click(".project-nav[data-project='docs']");
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  ui.click("#bulkAIWrite");
  await eventually(() => assert.equal(typeof release, "function"));

  ui.click(".project-nav[data-project='design']");
  ui.click(".project-nav[data-project='docs']");
  ui.click('[data-id="a"] .select-check');
  assert.equal(ui.$('[data-id="a"] .select-check').checked, true);
  release();
  await eventually(() => assert.match(ui.$("#toast").textContent, /selection changed.*canceled/i));
  assert.equal(ui.$(".lod-root")?.hidden ?? true, true);
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), false);
  assert.equal(ui.$("#bulkAIWrite").disabled, false);
});

test("replacing a checked page with another of the same count closes an open writing confirmation", async (t) => {
  const ui = boot(t, "library", {
    onMessage({ type }) {
      if (type === "AI_PREVIEW_QUICK_WRITE") return { success: true, total: 1, eligible: 1, eligibleIds: ["a"], approval: "old" };
    }
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  ui.click("#bulkAIWrite");
  await eventually(() => assert.equal(ui.$(".lod-root")?.hidden, false));

  ui.click('[data-id="a"] .select-check');
  ui.click('[data-id="b"] .select-check');
  assert.equal(ui.$("#bulkCount").textContent, "1 selected");
  assert.equal(ui.$(".lod-ok").disabled, true);
  ui.click(".lod-ok");
  await eventually(() => assert.match(ui.$("#toast").textContent, /selection changed.*canceled/i));
  assert.equal(ui.$(".lod-root").hidden, true);
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), false);
  assert.equal(ui.$('[data-id="b"] .select-check').checked, true);
});

test("moving a checked page out of the visible project cancels its pending writing confirmation", async (t) => {
  const ui = boot(t, "library", {
    itemAttributes: { projectId: "docs" },
    onMessage({ type }) {
      if (type === "AI_PREVIEW_QUICK_WRITE") return { success: true, total: 1, eligible: 1, eligibleIds: ["a"], approval: "old" };
    }
  });
  await eventually(() => assert.ok(ui.$(".board-card[data-project='docs']")));
  ui.click(".project-nav[data-project='docs']");
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").disabled, false));
  ui.click("#bulkAIWrite");
  await eventually(() => assert.equal(ui.$(".lod-root")?.hidden, false));

  await ui.set({ leafMoorItems: ui.store.leafMoorItems.map((item) => item.id === "a" ? { ...item, projectId: "design" } : item) });
  assert.equal(ui.$('[data-id="a"]'), null);
  assert.equal(ui.$(".lod-ok").disabled, true);
  ui.click(".lod-ok");
  await eventually(() => assert.match(ui.$("#toast").textContent, /selection changed.*canceled/i));
  assert.equal(ui.$(".lod-root").hidden, true);
  assert.equal(ui.messages.some(({ type }) => type === "AI_ENQUEUE_QUICK_WRITE"), false);
});

test("refining a bulk search keeps checked pages that still match and prunes the rest", async (t) => {
  const ui = boot(t, "library");
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  changeInput(ui, "#searchInput", "Page");
  await eventually(() => assert.ok(ui.$('[data-id="a"] .select-check')));
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  ui.click('[data-id="b"] .select-check');
  changeInput(ui, "#searchInput", "Page a");
  await eventually(() => assert.equal(ui.$('[data-id="b"]'), null));
  assert.equal(ui.$('[data-id="a"] .select-check').checked, true);
  assert.equal(ui.$("#bulkCount").textContent, "1 selected");
  assert.equal(ui.$("#bulkAIWrite").disabled, false);
});

test("archived project cards can be selected for writing, while an unconfigured model stays hidden", async (t) => {
  const ui = boot(t, "library", { itemAttributes: { projectId: "docs" } });
  await eventually(() => assert.equal(ui.$(".board-card[data-project='docs']")?.hidden, false));
  await ui.set({ leafMoorProjects: ui.store.leafMoorProjects.map((project) => project.id === "docs" ? { ...project, archived: true } : project) });
  ui.click("#openArchive");
  ui.click(".board-card[data-project='docs'] .board-open");
  await eventually(() => assert.equal(ui.$('[data-id="a"] .ai-quick-write')?.hidden, false));
  ui.click("#selectMode");
  ui.click('[data-id="a"] .select-check');
  assert.equal(ui.$("#bulkAIWrite").disabled, false);
  await ui.disable();
  await eventually(() => assert.equal(ui.$("#bulkAIWrite").hidden, true));
  assert.equal(ui.$('[data-id="a"] .ai-quick-write').hidden, true);
  assert.equal(ui.messages.some(({ type }) => /QUICK_WRITE/.test(type)), false);

  const side = boot(t, "sidepanel", { configured: false });
  await eventually(() => assert.ok(side.messages.some(({ summaryOnly }) => summaryOnly === true)));
  await eventually(() => assert.equal(side.$('[data-id="a"] .ai-quick-write')?.hidden, true));
  assert.equal(side.messages.some(({ type }) => /QUICK_WRITE/.test(type)), false);
});

test("reopened writing history exposes original pages and whole-batch undo with AI disabled", async (t) => {
  const batches = [writingBatch({ queued: 0, total: 2, done: 2, applied: 1, skipped: 1, canUndoWriting: true })];
  const jobs = [
    { id: "updated", itemId: "a", batchId: "write-batch", intent: "quick-write", status: "written", code: "SUMMARY_NEEDS_TEXT", canUndoWriting: true },
    { id: "needs-text", itemId: "b", batchId: "write-batch", intent: "quick-write", status: "writing_skipped", code: "NO_WRITING_EVIDENCE" },
    suggestion("routing", "a")
  ];
  const ui = boot(t, "library", {
    enabled: false, batches, jobs, query: "?aiWriting=1", itemAttributes: { projectId: "docs", title: "AI title", aiWriting: { title: quickWritingReceipt("Page a") } },
    async onMessage({ type }, { set }) {
      if (type !== "AI_UNDO_QUICK_WRITE") return;
      batches[0] = { ...batches[0], applied: 0, undone: 1, canUndoWriting: false };
      jobs[0] = { ...jobs[0], status: "undone", code: undefined, writingApplied: true, canUndoWriting: false };
      await set({ leafMoorAIJobBatches: [...batches], leafMoorAIJobs: [...jobs] });
      return { success: true, undone: 1, skipped: 1 };
    }
  });
  await eventually(() => assert.match(ui.$("#aiReviewTitle").textContent, /AI writing history/));
  await eventually(() => assert.match(ui.$('[data-ai-job="needs-text"]')?.textContent || "", /Page b.*Text unchanged.*isn’t enough page content/));
  assert.match(ui.$('[data-ai-job="updated"]').textContent, /The title was updated. Add page text to generate a summary./);
  assert.equal(ui.$('[data-ai-job="routing"]'), null);
  assert.equal(ui.$("#aiWritingActivity").hidden, true);
  assert.equal(ui.$('[data-ai-focus="write-batch-undo-writing"]').disabled, false);
  ui.click('[data-ai-focus="write-batch-undo-writing"]');
  await eventually(() => assert.match(ui.$("#aiReviewStatus").textContent, /Undid 1 pages, skipped 1/));
  assert.deepEqual(ui.messages.find(({ type }) => type === "AI_UNDO_QUICK_WRITE"), { type: "AI_UNDO_QUICK_WRITE", batchId: "write-batch" });
  await eventually(() => assert.equal(ui.$('[data-ai-focus="write-batch-undo-writing"]'), null));
  assert.equal(ui.$("#aiWritingActivity").hidden, true);
  assert.match(ui.$('[data-ai-job="updated"]').textContent, /Writing undone/);
  assert.doesNotMatch(ui.$('[data-ai-job="updated"]').textContent, /Updated the title or summary/);

  await ui.enable();
  await eventually(() => assert.equal(ui.$('[data-ai-focus="needs-text-edit"]').textContent, "Add page text in editor"));
  ui.click('[data-ai-focus="needs-text-edit"]');
  await eventually(() => assert.equal(ui.$(".lod-writing-consent")?.open, true));
  assert.ok(ui.$(".lod-writing-excerpt textarea"));
  assert.equal(ui.$('[data-field="title"]').value, "Page b");
});

test("writing history retries an interrupted page only on explicit click", async (t) => {
  const ui = boot(t, "library", { jobs: [
    { id: "attempt", itemId: "a", batchId: "write-batch", intent: "quick-write", status: "interrupted", canRetry: true }
  ], batches: [writingBatch({ queued: 0, running: 0, done: 1, failed: 1 })],
    onMessage({ type }) { if (type === "AI_RETRY") return { success: true, batchId: "retry-batch" }; }
  });
  await eventually(() => assert.equal(ui.$("#openAIWriting")?.hidden, false));
  ui.click("#openAIWriting");
  const retry = '[data-ai-focus="attempt-aiRetry"]';
  await eventually(() => assert.ok(ui.$(retry)));
  assert.equal(ui.messages.filter(({ type }) => type === "AI_RETRY").length, 0);
  ui.click(retry);
  await eventually(() => {
    assert.match(ui.$("#aiReviewStatus").textContent, /queued/i);
    assert.equal(ui.$("#aiReviewContent").getAttribute("aria-busy"), "false");
  });
  await eventually(() => assert.deepEqual(ui.messages.find(({ type }) => type === "AI_RETRY"),
    { type: "AI_RETRY", jobId: "attempt" }));
});

for (const view of ["library", "sidepanel"]) {
  test(`${view} searches the original title and restores one field with AI disabled`, async (t) => {
    const ui = boot(t, view, {
      enabled: false,
      itemAttributes: {
        projectId: "docs", title: "Polished title", description: "Polished summary",
        aiWriting: {
          title: { original: "Original keyword", source: "ai", origin: "page" },
          description: { original: "", source: "ai", origin: "page" }
        }
      },
      onMessage(message, { store, set }) {
        if (message.type !== "AI_WRITE_RESTORE") return;
        if (message.fields.includes("description")) return { success: false, code: "STALE" };
        const [item, ...rest] = store.leafMoorItems;
        const restored = { ...item, title: "Original keyword", description: "Newer summary",
          aiWriting: {
            title: { ...item.aiWriting.title, source: "restored", revision: 1 },
            description: { ...item.aiWriting.description, revision: 1 }
          } };
        return set({ leafMoorItems: [restored, ...rest] }).then(() => ({ success: true, fields: ["title"], item: restored }));
      }
    });
    const card = '[data-id="a"]';
    const expected = expectedEditorItem(ui.store.leafMoorItems[0], 0);
    changeInput(ui, "#searchInput", "original keyword");
    await eventually(() => assert.equal(ui.$(`${card} h2`)?.textContent, "Polished title"));
    assert.equal(ui.$('[data-id="b"]'), null);
    const scroll = ui.scroll.length;
    ui.click(`${card} .edit`);
    await eventually(() => assert.ok(ui.$(writingAction("compare"))));
    ui.click(writingAction("compare"));
    assert.match(ui.$(".lod-writing-comparison").textContent, /CurrentPolished titleOriginal pageOriginal keyword/);
    assert.match(ui.$(".lod-writing-comparison").textContent, /Original page\(Empty\)/);
    changeInput(ui, '[data-field="description"]', "My unsaved summary");
    assert.equal(ui.$(writingAction("restore", "description")).disabled, true);
    ui.click(writingAction("restore", "title"));
    await eventually(() => assert.equal(ui.$('[data-field="title"]').value, "Original keyword"));
    assert.equal(ui.$('[data-field="description"]').value, "My unsaved summary");
    assert.equal(ui.scroll.length, scroll);
    changeInput(ui, '[data-field="description"]', "Polished summary");
    ui.click(writingAction("restore", "description"));
    await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, /saved page changed/));
    assert.deepEqual(ui.messages.filter(writingMessage), [{
      type: "AI_WRITE_RESTORE", itemId: "a", fields: ["title"], expected: { ...expected, original: { title: "Original keyword" } }
    }, {
      type: "AI_WRITE_RESTORE", itemId: "a", fields: ["description"],
      expected: { ...expected, title: "Original keyword", titleRevision: 1, original: { description: "" } }
    }]);
    assert.equal(ui.$(`${card} .description`).textContent, "Newer summary");
  });

  test(`${view} binds AI actions to the bookmark and fields originally shown in the editor`, async (t) => {
    const ui = boot(t, view, {
      generation: "from-backup",
      itemAttributes: {
        title: "AI title", description: "AI summary",
        aiWriting: { title: { original: "Page title", source: "ai", origin: "page", revision: 1 } }
      },
      onMessage(message) {
        if (writingMessage(message)) return { success: false, code: "STALE" };
      }
    });
    const card = '[data-id="a"]';
    changeInput(ui, "#searchInput", "example.test");
    await eventually(() => assert.equal(ui.$(`${card} h2`)?.textContent, "AI title"));
    ui.click(`${card} .edit`);
    await eventually(() => assert.ok(ui.$(writingAction("compare"))));
    const [before, ...rest] = ui.store.leafMoorItems;
    const after = view === "library"
      ? { ...before, title: "Newer manual title", aiWriting: { title: { ...before.aiWriting.title, source: "manual", revision: 2 } } }
      : { ...before, aiWriting: { title: { ...before.aiWriting.title, original: "Imported original" } } };
    await ui.set({
      leafMoorItems: [after, ...rest],
      ...(view === "sidepanel" ? { leafMoorCollectionGeneration: "replacement-backup" } : {})
    });
    ui.click(writingAction("compare"));
    ui.click(writingAction("restore", "title"));
    await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, /saved page changed/));
    ui.click(writingAction("preview"));
    await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, /saved page changed/));
    const expected = { ...expectedEditorItem(before, "from-backup"), titleRevision: 1 };
    assert.deepEqual(ui.messages.filter(writingMessage), [
      { type: "AI_WRITE_RESTORE", itemId: "a", fields: ["title"], expected: { ...expected, original: { title: "Page title" } } },
      { type: "AI_WRITE_PREVIEW", itemId: "a", expected, allowPublicFetch: true }
    ]);
    assert.equal(ui.$('[data-field="title"]').value, "AI title");
    assert.match(ui.$(".lod-writing-comparison").textContent, /Original pagePage title/);
    assert.equal(ui.store.leafMoorItems[0], after);
  });

  test(`${view} lets a historical bookmark use public text once or recover with a pasted excerpt`, async (t) => {
    const excerpt = "The article explains how to record a recovery timeline and compare service metrics.";
    const ui = boot(t, view, {
      itemAttributes: { title: "example.test/a", description: "No summary" },
      onMessage(message) {
        if (message.type !== "AI_WRITE_PREVIEW") return;
        if (message.excerpt === excerpt) return {
          success: true, token: "from-excerpt", source: "provided",
          draft: { title: "Service recovery timeline", description: "The article compares service metrics after an outage." }
        };
        return { success: false, code: "NO_WRITING_EVIDENCE" };
      }
    });
    changeInput(ui, "#searchInput", "example.test");
    await eventually(() => assert.ok(ui.$('[data-id="a"] .edit')));
    ui.click('[data-id="a"] .edit');
    await eventually(() => assert.ok(ui.$(writingAction("preview"))));
    assert.equal(ui.$(".lod-writing-consent").open, false);
    ui.click(writingAction("preview"));
    await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, /no model request/i));
    assert.equal(ui.$(".lod-writing-consent").open, true);
    changeInput(ui, ".lod-writing-excerpt textarea", excerpt);
    ui.click(writingAction("preview"));
    await eventually(() => assert.ok(ui.$(writingAction("adopt", "description"))));
    const requests = ui.messages.filter(writingMessage);
    assert.deepEqual(requests.map(({ allowPublicFetch }) => allowPublicFetch), [true, false]);
    assert.equal(requests[1].excerpt, excerpt);
    assert.match(ui.$(".lod-writing-status").textContent, /Draft ready/i);
    assert.equal(ui.store.leafMoorItems[0].title, "example.test/a");
  });

  test(`${view} saving a manual title preserves an AI summary saved after opening the editor`, async (t) => {
    const ui = boot(t, view, {
      itemAttributes: { description: "Original summary" },
      onMessage(message, { store, set }) {
        if (message.type !== "MUTATE_ITEMS") return;
        const [item, ...rest] = store.leafMoorItems;
        return set({ leafMoorItems: [{ ...item, ...message.patch }, ...rest] }).then(() => ({ ok: true, affected: 1 }));
      }
    });
    const card = '[data-id="a"]';
    changeInput(ui, "#searchInput", "example.test");
    await eventually(() => assert.ok(ui.$(`${card} .edit`)));
    ui.click(`${card} .edit`);
    await eventually(() => assert.equal(ui.$('[data-field="description"]')?.value, "Original summary"));
    const [saved, ...rest] = ui.store.leafMoorItems;
    await ui.set({ leafMoorItems: [{ ...saved, description: "AI summary from background",
      aiWriting: { description: { original: "Original summary", source: "ai", origin: "page", revision: 1 } } }, ...rest] });
    changeInput(ui, '[data-field="title"]', "My title");
    ui.click(".lod-ok");
    await eventually(() => assert.equal(ui.$(`${card} h2`).textContent, "My title"));
    assert.deepEqual(ui.messages.find(({ type }) => type === "MUTATE_ITEMS").patch, { title: "My title", titleEdited: true });
    assert.equal(ui.$(`${card} .description`).textContent, "AI summary from background");
  });

  test(`${view} shows a historical summary and preserves an explicit clear`, async (t) => {
    const summary = "This bookmark still has the article summary saved in an older format.";
    const ui = boot(t, view, { enabled: false, itemAttributes: { description: "暂无摘要", summary } });
    require("./helpers/item-mutation")(ui.window);
    const card = '[data-id="a"]';
    changeInput(ui, "#searchInput", "example.test");
    await eventually(() => assert.equal(ui.$(`${card} .description`)?.textContent, summary));
    ui.click(`${card} .edit`);
    await eventually(() => assert.equal(ui.$('[data-field="description"]')?.value, summary));

    changeInput(ui, '[data-field="description"]', "");
    ui.click(".lod-ok");
    await eventually(() => assert.equal(ui.store.leafMoorItems[0].aiWriting?.description?.source, "manual"));
    assert.equal(ui.store.leafMoorItems[0].summary, summary);
    assert.equal(ui.store.leafMoorItems[0].aiWriting.description.original, summary);

    ui.click(`${card} .edit`);
    await eventually(() => assert.equal(ui.$('[data-field="description"]')?.value, ""));
  });
}

test("manual writing confirms transmission, presents a preview, and preserves local field edits", async (t) => {
  let attempt = 0;
  let completeAdoption;
  const ui = boot(t, "library", {
    itemAttributes: { projectId: "docs", description: "Saved summary" },
    onMessage(message, { store, set }) {
      if (message.type === "AI_WRITE_PREVIEW") {
        attempt++;
        if (attempt === 1) return { success: false, code: "NOT_READY" };
        if (attempt === 2) return { success: false, code: "NO_WRITING_EVIDENCE" };
        if (attempt === 3) throw new Error("Connection lost");
        return { success: true, token: "draft", draft: { title: "Draft title", description: "<img src=x onerror=alert(1)>" } };
      }
      if (message.type === "AI_WRITE_ADOPT") {
        const [item, ...rest] = store.leafMoorItems;
        const [field] = message.fields;
        const value = field === "title" ? "Draft title" : "<img src=x onerror=alert(1)>";
        const adopted = { ...item, [field]: value, aiWriting: { ...item.aiWriting,
          [field]: { original: item[field], source: "ai", origin: "page" } } };
        return new Promise((resolve) => {
          completeAdoption = async () => {
            await set({ leafMoorItems: [adopted, ...rest] });
            resolve({ success: true, fields: [field], item: adopted });
          };
        });
      }
      if (message.type === "MUTATE_ITEMS") return { ok: true, affected: 1 };
      return undefined;
    }
  });
  const card = '[data-id="a"]';
  await eventually(() => assert.ok(ui.$(".project-nav[data-project='docs']")));
  ui.click(".project-nav[data-project='docs']");
  await eventually(() => assert.ok(ui.$(`${card} .edit`)));
  ui.click(`${card} .edit`);
  await eventually(() => assert.ok(ui.$(writingAction("preview"))));
  assert.deepEqual(ui.messages.filter(writingMessage), []);
  assert.equal(ui.$(".lod-writing-consent").open, false);
  for (const failure of [/Enable AI/, /isn’t enough page content/, /Lost contact with the extension/]) {
    ui.click(writingAction("preview"));
    await eventually(() => assert.match(ui.$(".lod-writing-status").textContent, failure));
  }
  ui.click(writingAction("preview"));
  await eventually(() => assert.ok(ui.$(writingAction("adopt", "title"))));
  assert.equal(ui.$(".lod-writing-drafts img"), null);
  assert.match(ui.$(".lod-writing-drafts").textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(ui.$(`${card} h2`).textContent, "Page a");
  changeInput(ui, '[data-field="description"]', "Manual draft");
  assert.equal(ui.$(writingAction("adopt", "description")).disabled, true);
  ui.click(writingAction("adopt", "title"));
  assert.equal(ui.$(".lod-ok").disabled, true);
  await completeAdoption();
  await eventually(() => assert.equal(ui.$('[data-field="title"]').value, "Draft title"));
  assert.equal(ui.$('[data-field="description"]').value, "Manual draft");
  assert.equal(ui.$(`${card} h2`).textContent, "Draft title");

  changeInput(ui, '[data-field="description"]', "Saved summary");
  changeInput(ui, '[data-field="title"]', "My final title");
  ui.click(writingAction("adopt", "description"));
  await completeAdoption();
  await eventually(() => assert.equal(ui.$('[data-field="description"]').value, "<img src=x onerror=alert(1)>"));
  assert.equal(ui.$('[data-field="title"]').value, "My final title");
  assert.deepEqual(ui.messages.filter(({ type }) => type === "AI_WRITE_ADOPT"), [
    { type: "AI_WRITE_ADOPT", itemId: "a", fields: ["title"], token: "draft" },
    { type: "AI_WRITE_ADOPT", itemId: "a", fields: ["description"], token: "draft" }
  ]);
  ui.click(".lod-ok");
  await eventually(() => assert.deepEqual(ui.messages.find(({ type }) => type === "MUTATE_ITEMS")?.patch,
    { title: "My final title", titleEdited: true }));
});

test("review history distinguishes writing updates, skips with reasons, and route suggestions", async (t) => {
  const ui = boot(t, "library", {
    jobs: [
      suggestion("written", "a", { status: "written", canApply: false, canDismiss: false, targetId: null }),
      suggestion("skipped", "b", { status: "writing_skipped", code: "NO_WRITING_EVIDENCE", canApply: false, canDismiss: false, targetId: null }),
      suggestion("combined", "a", { writingApplied: true })
    ]
  });
  await eventually(() => assert.ok(ui.messages.some(({ type }) => type === "AI_REVIEW_STATE")));
  ui.click(".project-nav[data-project='unfiled']");
  await eventually(() => assert.equal(ui.$("#openAIReview").hidden, false));
  ui.click("#openAIReview");
  await eventually(() => assert.match(ui.$("[data-ai-job='combined']")?.textContent || "", /Updated the title or summary/));
  assert.equal(ui.$("[data-ai-job='written']"), null);
  ui.click("#aiReviewHistory");
  assert.match(ui.$("[data-ai-job='written']").textContent, /Text updated/);
  assert.match(ui.$("[data-ai-job='skipped']").textContent, /Text unchanged.*isn’t enough page content/);
});

test("Inbox keeps AI controls hidden until enabled and confirms eligible historical bookmarks", async (t) => {
  const approval = { revision: "config", profileId: "profile", generation: "collection" };
  const ui = boot(t, "library", {
    enabled: false,
    language: "zh-CN",
    onMessage({ type }) {
      if (type === "AI_PREVIEW_ENQUEUE") return { success: true, eligible: 1, eligibleIds: ["a"], total: 3, maxVision: 1, approval };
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
  assert.match(ui.$(".lod-message").textContent, /最多发送 1 次模型请求，服务商可能计费/);
  assert.match(ui.$(".lod-message").textContent, /最多 1 篇可能使用图片/);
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
  await ui.set({ leafMoorAIJobs: jobs });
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
    await ui.set({ leafMoorAIJobs: [...jobs], leafMoorAIJobBatches: [{ id: "batch", open: true, planned: 15, total: i }] });
  }
  assert.deepEqual(requests(), [{ type: "AI_REVIEW_STATE", summaryOnly: true }]);

  await ui.disable();
  await eventually(() => assert.equal(ui.$("#openAIReview").textContent, "AI sorting history"));
  assert.equal(ui.$("#openAIReview").hidden, false);
  jobs.length = 0;
  await ui.set({ leafMoorAIJobs: [] });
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
  await ui.set({ leafMoorAIRevision: "config-changed" });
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
    await ui.set({ leafMoorAIJobs: [...jobs] });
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
      return set({ leafMoorItems: store.leafMoorItems.map((item) => item.id === "a" ? { ...item, projectId: "docs" } : item) })
        .then(() => ({ success: true, projectId: "docs" }));
    }
  });
  await eventually(() => assert.ok(ui.$("[data-ai-job='current']")));
  assert.equal(ui.$("[data-ai-job='second']"), null);
  const projectFilters = ui.$("#projectFilters");
  [...projectFilters.querySelectorAll("button")].find((button) => button.textContent.startsWith("Other")).click();
  await eventually(() => assert.equal(ui.store.leafMoorActiveProject, "other"));
  const scrollCalls = ui.scroll.length;
  projectFilters.scrollLeft = 58;
  ui.click("[data-ai-focus='current-aiApply']");
  await eventually(() => assert.ok(ui.$("[data-ai-focus='current-aiUndo']")));
  assert.equal(ui.store.leafMoorActiveProject, "other");
  assert.equal(projectFilters.scrollLeft, 58);
  assert.equal(ui.scroll.length, scrollCalls);
  holdNext = true;
  await ui.set({ leafMoorAIJobs: jobs });
  await eventually(() => assert.equal(staleRequested, true));
  const currentRequests = ui.messages.filter(({ type, itemId }) => type === "AI_REVIEW_STATE" && itemId === "a").length;
  for (let i = 0; i < 15; i++) await ui.set({ leafMoorAIJobs: jobs });
  assert.equal(ui.messages.filter(({ type, itemId }) => type === "AI_REVIEW_STATE" && itemId === "a").length, currentRequests);
  await ui.activate(ui.store.leafMoorItems[1].url);
  await eventually(() => assert.ok(ui.$("[data-ai-job='second']")));
  hold();
  await tick();
  assert.equal(ui.$("[data-ai-job='current']"), null);
  assert.ok(ui.$("[data-ai-job='second']"));
  assert.equal(ui.messages.filter(({ type, itemId }) => type === "AI_REVIEW_STATE" && itemId === "a").length, currentRequests);
  await ui.activate("https://example.test/unsaved");
  await eventually(() => assert.equal(ui.$("#aiCurrentReview").hidden, true));
});
