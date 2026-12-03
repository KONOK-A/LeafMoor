const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const read = name => readFileSync(path.join(root, name), "utf8");
const text = "记录一个让收藏更好找的办法：先保存原文，再按主题整理。";
const date = "2026-05-10T14:00:00.000Z";
const author = "fixture";
const postUrl = "https://x.com/fixture/status/123456789012345678";
const otherUrl = "https://twitter.com/fixture/status/223456789012345678";
const event = { addListener() {} };

function postHtml(url, content = text) {
  return `<article data-testid="tweet">
    <div data-testid="User-Name"><a href="/${author}">@${author}</a></div>
    <a href="${url}"><time datetime="${date}">May 10</time></a>
    <div data-testid="tweetText">${content}</div>
  </article>`;
}

function fixture(t) {
  const tabs = new Map();
  const captures = [];
  const store = { leafMoorStorageVersion: 1, leafMoorCleanupV165: true, leafMoorItems: [], leafMoorSettings: {} };
  let beforeProbe;
  let backup;
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          return structuredClone(Object.fromEntries([keys].flat().map(key => [key, store[key]])));
        },
        async set(patch) { Object.assign(store, structuredClone(patch)); }
      },
      onChanged: event
    },
    runtime: {
      id: "fixture", getURL: file => `chrome-extension://fixture/${file}`,
      onInstalled: event, onStartup: event, onMessage: event
    },
    tabs: {
      async get(id) { return { ...tabs.get(id)?.tab }; },
      onUpdated: event, onRemoved: event, onActivated: event
    },
    scripting: {
      async executeScript(details) {
        const { tabId, documentIds } = details.target;
        if (!documentIds && details.func) await beforeProbe?.();
        const { tab, dom, documentId } = tabs.get(tabId);
        const result = { frameId: 0, documentId };
        if (details.files?.includes("content-metadata.js")) {
          return [{ ...result, result: {
            url: dom.window.location.href, navigationEntryId: dom.window.navigation.currentEntry.id,
            title: "Previous post and account's name", description: "A stale description with the wrong post",
            image: "https://pbs.twimg.com/media/card.jpg"
          } }];
        }
        assert.equal(details.world, "ISOLATED");
        if (documentIds) assert.equal(documentIds[0], documentId);
        const window = dom.window;
        if (details.files) {
          assert.deepEqual(Array.from(details.files), ["x-post.js"]);
          captures.push(tab.id);
          window.eval(read("x-post.js"));
        } else {
          result.result = await window.eval(`(${details.func})(...${JSON.stringify(details.args || [])})`);
        }
        return [result];
      }
    },
    contextMenus: { removeAll(callback) { callback(); }, create() {}, onClicked: event },
    commands: { onCommand: event }
  };
  const context = vm.createContext({
    chrome, console, URL, setTimeout, clearTimeout, AbortController, crypto: webcrypto,
    fetch: async (input) => {
      assert.equal(input, "blob:chrome-extension://fixture/backup");
      return { ok: true, json: async () => structuredClone(backup) };
    },
    importScripts: (...names) => names.forEach(load)
  });
  function load(file) {
    vm.runInContext(read(file), context, { filename: file });
  }
  load("background.js");
  context.showActionFeedback = async () => {};
  context.notifyTab = async () => {};
  function open(url, extra = {}, markup = postHtml(url)) {
    const id = tabs.size + 1;
    const tab = { id, url, windowId: 1, title: "Generic X title", status: "complete", ...extra };
    const dom = new JSDOM(markup, { url, runScripts: "outside-only" });
    dom.window.navigation = { currentEntry: { id: `history-${id}` } };
    t.after(() => dom.window.close());
    const entry = { tab, dom, documentId: `document-${id}` };
    tabs.set(id, entry);
    return entry;
  }
  const save = tab => context.quickSave(tab, "shortcut");
  const mutate = (id, patch) => context.mutateItems({ operation: "update", ids: [id], patch });
  const importBackup = (items) => {
    backup = { type: "leafmoor-backup", version: 5, items };
    return context.LeafMoorCollectionBackup.importFile({ file: "blob:chrome-extension://fixture/backup", commit: true },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("settings.html") });
  };
  return { context, captures, store, open, save, mutate, importBackup, onProbe: fn => { beforeProbe = fn; } };
}

test("ordinary X saves and whole-window saves capture just the correct post with AI off", async t => {
  const { context, captures, store, open, save } = fixture(t);
  const { tab } = open(postUrl, {}, postHtml(otherUrl, "Earlier post") + postHtml(postUrl));
  const { tab: closedThread } = open(otherUrl);
  const preview = await context.extractTabMetadataById(tab.id, tab.url);
  assert.equal(preview.ok, true);
  assert.equal(preview.metadata.xPost, undefined);
  assert.deepEqual(captures, []);
  assert.equal((await save(tab)).ok, true);
  const saved = store.leafMoorItems.find(item => item.url === postUrl);
  assert.equal(saved.title, "@fixture");
  assert.equal(saved.description, "");
  assert.equal(saved.source, "X");
  assert.equal(saved.xPost.text, text);
  assert.equal(saved.xPost.source, "local");
  assert.equal(saved.xPost.publishedAt, date);
  const batch = await context.runBatchSave({ tabs: [tab, closedThread] });
  assert.equal(batch.added, 1);
  assert.equal(batch.duplicated, 1);
  assert.equal(store.leafMoorItems.find(item => item.url === otherUrl).xPost.text, text);
});

test("repeat saves complete a historical bookmark without replacing hand-written fields", async t => {
  const { store, open, save, mutate } = fixture(t);
  const { tab } = open(postUrl);
  store.leafMoorItems.push({
    id: "original", url: postUrl, projectId: "work", status: "done",
    title: "My title", description: "My notes", titleEdited: true, descriptionEdited: true
  });
  const saved = await save(tab);
  assert.equal(saved.duplicated, true);
  assert.equal(saved.refreshed, true);
  const [record] = store.leafMoorItems;
  assert.equal(record.title, "My title");
  assert.equal(record.description, "My notes");
  assert.equal(record.projectId, "work");
  assert.equal(record.status, "done");
  assert.equal(record.xPost.text, text);
  // Only validated captures and imports may write to this field.
  await mutate(record.id, { xPost: { ...record.xPost, text: "Forged" }, url: `${postUrl}?s=20` });
  assert.equal(store.leafMoorItems[0].xPost.text, text);
  await mutate(record.id, { url: otherUrl });
  assert.equal(store.leafMoorItems[0].xPost, undefined);
});

test("capture waits briefly for rendering and drops results if the active document was replaced", async t => {
  const { store, open, save, onProbe } = fixture(t);
  const { tab, dom } = open(postUrl, {}, postHtml(otherUrl));
  const render = setTimeout(() => { dom.window.document.body.innerHTML = postHtml(postUrl); }, 150);
  t.after(() => clearTimeout(render));
  assert.equal((await save(tab)).ok, true);
  assert.equal(store.leafMoorItems[0].xPost.text, text);
  const replacement = open(otherUrl);
  onProbe(() => { replacement.documentId = "reloaded-same-url"; });
  assert.equal((await save(replacement.tab)).ok, true);
  const saved = store.leafMoorItems.find(item => item.url === otherUrl);
  assert.equal(saved.xPost, undefined);
  assert.equal(saved.title, "@fixture · #223456789012345678");
});

test("discarded X tabs preserve a post-shaped browser title without waking the tab", async t => {
  const { captures, store, open, save } = fixture(t);
  const title = 'Fixture on X: "Take notes before closing the post" / X';
  const { tab } = open(postUrl, { discarded: true, title });
  const { tab: generic } = open(otherUrl, { discarded: true, title: "Log in to X" });
  await save(tab);
  await save(generic);
  assert.equal(store.leafMoorItems.find(item => item.url === postUrl).title, title);
  assert.equal(store.leafMoorItems.find(item => item.url === otherUrl).title, "@fixture · #223456789012345678");
  assert.deepEqual(captures, []);
});

test("incognito bookmarks do not collect a snapshot and backup import only restores matching snapshots", async t => {
  const { captures, store, open, save, importBackup } = fixture(t);
  const { tab } = open(postUrl, { incognito: true });
  await save(tab);
  assert.equal(store.leafMoorItems[0].xPost, undefined);
  assert.equal(store.leafMoorItems[0].aiExcluded, true);
  assert.equal(store.leafMoorItems[0].description, "");
  assert.deepEqual(captures, []);
  const xPost = { id: "223456789012345678", text, author: "@fixture", publishedAt: date, source: "public" };
  const result = await importBackup([
    { id: "good", title: "Good", url: otherUrl, xPost },
    { id: "wrong-post", url: "https://x.com/fixture/status/323456789012345678", xPost },
    { id: "other-site", url: "https://example.org/posts/223456789012345678", xPost },
    { id: "pack", kind: "tabs", tabs: [{ url: otherUrl }], xPost }
  ]);
  assert.equal(result.summary.added, 4);
  assert.deepEqual(store.leafMoorItems.find(item => item.id === "good").xPost, { ...xPost, source: "local" });
  for (const id of ["wrong-post", "other-site", "pack"]) assert.equal(store.leafMoorItems.find(item => item.id === id).xPost, undefined);
});
