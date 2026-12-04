const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const PENDING_KEY = "leafMoorPendingTabPacks";
const WATCHES_KEY = "leafMoorTabPackCloseWatches";
const ITEMS_KEY = "leafMoorItems";
const PROJECTS_KEY = "leafMoorProjects";
const GROUPS_KEY = "leafMoorProjectGroups";
const RECENT_KEY = "leafMoorRecentProjectIds";
const extensionUrl = (file) => `chrome-extension://fixture/${file}`;
const readScript = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function event() {
  const listeners = [];
  return {
    addListener(listener) { listeners.push(listener); },
    emit(...args) { return listeners.map(listener => listener(...args)); }
  };
}

function sourceTab(id, url, properties = {}) {
  return { id, url, title: `Tab ${id}`, windowId: 1, index: id, ...properties };
}

function harness(tabs = []) {
  const local = { leafMoorStorageVersion: 1, [ITEMS_KEY]: [], [PROJECTS_KEY]: [], leafMoorSettings: { language: "en" } };
  const session = {};
  const operations = [];
  const browser = { tabs, local, session, operations, picked: [], menus: [], removeErrors: new Set(), createErrors: new Set() };

  function storage(data, beforeSet = () => {}) {
    return {
      async get(keys) {
        const selected = Array.isArray(keys) ? keys : [keys];
        return structuredClone(Object.fromEntries(selected.filter(key => key in data).map(key => [key, data[key]])));
      },
      async set(patch) {
        beforeSet(patch);
        Object.assign(data, structuredClone(patch));
      },
      async remove(key) { delete data[key]; }
    };
  }

  function bootstrap() {
    const chrome = {
      contextMenus: {
        onClicked: event(), removeAll(callback) { browser.menus.length = 0; callback(); },
        create(menu) { browser.menus.push(menu); }
      },
      commands: { onCommand: event() },
      runtime: { getURL: extensionUrl, onInstalled: event(), onStartup: event(), onMessage: event() },
      storage: {
        onChanged: event(), session: storage(session), local: storage(local, patch => {
          if (!patch[ITEMS_KEY]?.some(item => item.kind === "tabs")) return;
          if (browser.failPackWrite) throw new Error("Storage unavailable");
          operations.push({ type: "persist", patch: structuredClone(patch) });
        })
      },
      tabs: {
        onUpdated: event(), onActivated: event(), onMoved: event(), onDetached: event(), onRemoved: event(), onReplaced: event(),
        async query({ windowId }) { return structuredClone(tabs.filter(tab => tab.windowId === windowId)); },
        async remove(id) {
          operations.push({ type: "remove", id });
          if (browser.removeErrors.has(id)) throw new Error("Tab is being dragged");
          tabs.splice(tabs.findIndex(tab => tab.id === id), 1);
          chrome.tabs.onRemoved.emit(id, { windowId: 1 });
        },
        async create(options) {
          operations.push({ type: "create", ...options });
          if (browser.createErrors.has(options.url)) throw new Error("Tab creation failed");
          const id = 200 + tabs.length;
          const tab = { id, url: options.url ? "" : "chrome://newtab/", pendingUrl: options.url,
            windowId: options.windowId, index: options.index ?? tabs.length };
          tabs.push(tab);
          browser.afterCreate?.(options);
          return tab;
        }
      },
      windows: {
        onRemoved: event(),
        async create(options) {
          const windowId = 100 + browser.picked.length;
          browser.picked.push({ url: options.url, frameId: 0, tab: { id: windowId + 10, windowId } });
          return { id: windowId, tabs: [{ id: windowId + 10 }] };
        },
        async remove(windowId) { chrome.windows.onRemoved.emit(windowId); }
      }
    };
    const context = vm.createContext({ chrome, URL, crypto: webcrypto, setTimeout, clearTimeout, console });
    context.importScripts = (...scripts) => {
      for (const script of scripts) vm.runInContext(readScript(script), context, { filename: script });
    };
    vm.runInContext(readScript("background.js"), context, { filename: "background.js" });
    browser.chrome = chrome;
    browser.context = context;
  }

  browser.restart = bootstrap;
  browser.open = async (windowId = 1) => {
    await browser.context.LeafMoorTabPacks.open(windowId);
    return browser.picked.at(-1);
  };
  browser.request = (type, sender, patch = {}) => new Promise(resolve => {
    const token = sender?.url?.split("#")[1];
    const handled = browser.chrome.runtime.onMessage.emit({ type, token, ...patch }, sender, resolve);
    if (!handled.some(Boolean)) resolve(undefined);
  });
  bootstrap();
  return browser;
}

test("context menu captures ordered web tabs privately and closes only safe tabs after saving", async () => {
  const extraWindowTab = sourceTab(9, "https://other.test", { windowId: 2 });
  const browser = harness([
    sourceTab(3, "https://example.test/moved"), sourceTab(1, "https://example.test/safe"),
    sourceTab(2, "https://example.test/pinned", { pinned: true }), sourceTab(4, "https://example.test/navigated"),
    sourceTab(5, "", { pendingUrl: "https://example.test/next" }),
    sourceTab(6, "https://example.test/dragged"), sourceTab(7, "chrome://settings"), extraWindowTab
  ]);
  browser.local[PROJECTS_KEY] = [
    { id: "work", name: "Work", groupId: "tools", pinned: true },
    { id: "notes", name: "Notes" },
    { id: "archived", name: "Archived", archived: true }
  ];
  browser.local[GROUPS_KEY] = [{ id: "tools", name: "Tools", collapsed: true }];
  browser.local[RECENT_KEY] = ["archived", "notes", "deleted"];
  browser.removeErrors.add(6);
  await new Promise(resolve => setImmediate(resolve));
  const menu = browser.menus.find(item => item.id === "leafmoor-save-tab-pack");
  assert.equal(menu.title, "Save window as a tab pack");
  assert.deepEqual(Array.from(menu.contexts), ["page", "action"]);
  browser.chrome.contextMenus.onClicked.emit({ menuItemId: menu.id }, { windowId: 1 });
  await new Promise(resolve => setImmediate(resolve));

  const picker = browser.picked[0];
  const preview = await browser.request("GET_TAB_PACK", picker);
  assert.deepEqual(Object.keys(preview.tabs[0]).sort(), ["title", "url"]);
  assert.deepEqual(Array.from(preview.tabs, tab => tab.title), ["Tab 1", "Tab 2", "Tab 3", "Tab 4", "https://example.test/next", "Tab 6"]);
  assert.equal(preview.tabs[4].url, "https://example.test/next");
  assert.deepEqual(Array.from(preview.projects, project => project.id), ["work", "notes"]);
  assert.equal(preview.projects[0].groupId, "tools");
  assert.equal(preview.projects[0].pinned, true);
  assert.deepEqual(structuredClone(preview.groups), [{ id: "tools", name: "Tools" }]);
  assert.deepEqual(Array.from(preview.recentProjectIds), ["notes"]);
  assert.match(preview.dateName, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal((await browser.request("GET_TAB_PACK", { ...picker, frameId: 1 })).ok, false);
  assert.equal((await browser.request("GET_TAB_PACK", { ...picker, tab: { ...picker.tab, id: 99 } })).ok, false);

  browser.chrome.tabs.onDetached.emit(3, { oldWindowId: 1 });
  browser.chrome.tabs.onUpdated.emit(4, { url: "https://example.test/away" });
  browser.tabs.push(sourceTab(8, "https://example.test/added-after-preview"));
  const result = await browser.request("CONFIRM_TAB_PACK", picker, { title: "  Collected tabs  ", projectId: "work", closeTabs: true });
  assert.deepEqual(structuredClone(result), { ok: true, title: "Collected tabs", count: 6, closed: 1, closeFailed: 1 });
  assert.deepEqual(browser.operations.map(({ type, id }) => [type, id]), [["persist", undefined], ["remove", 1], ["remove", 6]]);
  assert.deepEqual(browser.tabs.map(tab => tab.id).sort(), [2, 3, 4, 5, 6, 7, 8, 9]);
  const [item] = browser.local[ITEMS_KEY];
  assert.equal(item.kind, "tabs");
  assert.equal(item.title, "Collected tabs");
  assert.equal(item.url, "");
  assert.equal(item.projectId, "work");
  assert.deepEqual(browser.operations[0].patch[RECENT_KEY], ["work", "notes"]);
  assert.equal(item.status, "unread");
  assert.equal(item.read, false);
  assert.deepEqual(item.tabs, structuredClone(preview.tabs));
  assert.equal((await browser.request("CONFIRM_TAB_PACK", picker)).ok, false);
});

test("a project imported with the ID @date is selectable and only dated packs advance the suggested name", async () => {
  const browser = harness([sourceTab(1, "https://example.test/one")]);
  browser.local[PROJECTS_KEY] = [{ id: "@date", name: "Imported" }];
  const picker = await browser.open();
  const { dateName } = await browser.request("GET_TAB_PACK", picker);
  browser.local[ITEMS_KEY] = [
    { kind: "tabs", title: dateName + "-02" },
    { url: "https://example.test/guide", title: dateName + "-03" }
  ];
  const preview = await browser.request("GET_TAB_PACK", picker);
  assert.equal(preview.suggestedTitle, dateName + "-03");
  const saved = await browser.request("CONFIRM_TAB_PACK", picker, { projectId: "@date" });
  assert.equal(saved.ok, true);
  assert.equal(saved.title, dateName + "-03");
  assert.equal(browser.local[ITEMS_KEY][0].projectId, "@date");
  assert.equal(browser.local[PROJECTS_KEY].length, 1);
});

test("date project and suffix are assigned together, storage failure is retryable and a placeholder preserves the source window", async () => {
  const browser = harness([sourceTab(1, "https://example.test/only")]);
  const first = await browser.open();
  const second = await browser.open();
  const { dateName } = await browser.request("GET_TAB_PACK", first);
  browser.failPackWrite = true;
  assert.equal((await browser.request("CONFIRM_TAB_PACK", first, { closeTabs: true })).ok, false);
  assert.deepEqual(browser.operations, []);
  assert.deepEqual(browser.local[PROJECTS_KEY], []);
  assert.equal((await browser.request("GET_TAB_PACK", first)).ok, true);
  browser.failPackWrite = false;

  const results = await Promise.all([
    browser.request("CONFIRM_TAB_PACK", first, { title: "  ", closeTabs: true }),
    browser.request("CONFIRM_TAB_PACK", second, { projectId: null })
  ]);
  assert.deepEqual(structuredClone(results), [
    { ok: true, title: dateName + "-01", count: 1, closed: 1, closeFailed: 0 },
    { ok: true, title: dateName + "-02", count: 1, closed: 0, closeFailed: 0 }
  ]);
  const [project] = browser.local[PROJECTS_KEY];
  assert.equal(project.aiEligible, false, "only newly created date projects opt out of AI");
  assert.equal(browser.local[PROJECTS_KEY].length, 1);
  assert.equal(project.name, dateName);
  assert.equal(browser.local[RECENT_KEY], undefined, "automatic date projects stay out of recent uses");
  assert.deepEqual(browser.local[ITEMS_KEY].map(item => item.title), [`${dateName}-02`, `${dateName}-01`]);
  assert.ok(browser.local[ITEMS_KEY].every(item => item.projectId === project.id));
  assert.deepEqual(browser.operations.map(operation => operation.type), ["persist", "create", "remove", "persist"]);
  assert.deepEqual(browser.operations[1], { type: "create", windowId: 1, active: false });
  assert.equal(browser.operations[0].patch[PROJECTS_KEY][0].id, browser.operations[0].patch[ITEMS_KEY][0].projectId);
  assert.equal(browser.tabs.length, 1);
  assert.equal(browser.tabs[0].url, "chrome://newtab/");

  project.archived = true;
  browser.tabs.push(sourceTab(2, "https://example.test/another"));
  const third = await browser.open();
  assert.match((await browser.request("CONFIRM_TAB_PACK", third)).error, /archived/);
  assert.equal((await browser.request("CONFIRM_TAB_PACK", third, { projectId: "" })).ok, true);
  assert.equal(browser.local[ITEMS_KEY][0].projectId, null);
});

test("review survives worker restart, and opening, expiry, cancel, window close and collection clear isolate tokens", async () => {
  const browser = harness([sourceTab(1, "https://example.test/one"), sourceTab(2, "https://example.test/two")]);
  const first = await browser.open();
  const second = await browser.open();
  const third = await browser.open();
  browser.restart();
  // A move can wake an idle service worker. Its effect must survive the next suspension.
  browser.chrome.tabs.onDetached.emit(1, { oldWindowId: 1 });
  await new Promise(resolve => setImmediate(resolve));
  const firstToken = first.url.split("#")[1];
  assert.deepEqual(browser.session[WATCHES_KEY][firstToken], [2]);
  browser.restart();

  assert.equal((await browser.request("GET_TAB_PACK", first)).ok, true);
  assert.equal((await browser.request("GET_TAB_PACK", { ...first, tab: second.tab })).ok, false);
  assert.equal((await browser.request("CANCEL_TAB_PACK", second)).ok, true);
  assert.equal((await browser.request("GET_TAB_PACK", second)).ok, false);
  browser.chrome.windows.onRemoved.emit(third.tab.windowId);
  assert.equal((await browser.request("GET_TAB_PACK", third)).ok, false);
  assert.equal((await browser.request("CONFIRM_TAB_PACK", first, { closeTabs: true })).closed, 1);
  assert.deepEqual(browser.tabs.map(tab => tab.id), [1]);

  const expired = await browser.open();
  browser.session[PENDING_KEY][expired.url.split("#")[1]].expiresAt = 0;
  assert.equal((await browser.request("GET_TAB_PACK", expired)).expired, true);

  const pending = await browser.open();
  assert.equal((await browser.request("CLEAR_COLLECTION", { url: extensionUrl("settings.html") })).ok, true);
  assert.equal((await browser.request("CONFIRM_TAB_PACK", pending, { closeTabs: true })).ok, false);
  assert.equal(browser.session[PENDING_KEY], undefined);
  assert.equal(browser.session[WATCHES_KEY], undefined);
  assert.deepEqual(browser.local[ITEMS_KEY], []);
});

test("placeholder failure preserves the final source tab and reports a partial close", async () => {
  const browser = harness([sourceTab(1, "https://example.test/only")]);
  const picker = await browser.open();
  browser.createErrors.add(undefined);
  const result = await browser.request("CONFIRM_TAB_PACK", picker, { title: "Closed", closeTabs: true });
  assert.deepEqual(structuredClone(result), { ok: true, title: "Closed", count: 1, closed: 0, closeFailed: 1 });
  assert.deepEqual(browser.operations.map(operation => operation.type), ["persist", "create"]);
  assert.deepEqual(browser.tabs.map(tab => tab.id), [1]);
});

test("the final source tab is checked again after the placeholder opens", async () => {
  const browser = harness([sourceTab(1, "https://example.test/only", { status: "complete" })]);
  const picker = await browser.open();
  browser.afterCreate = () => {
    browser.tabs[0].status = "loading";
    browser.tabs[0].pendingUrl = "https://example.test/next";
  };
  const result = await browser.request("CONFIRM_TAB_PACK", picker, { title: "Pending", closeTabs: true });
  assert.deepEqual(structuredClone(result), { ok: true, title: "Pending", count: 1, closed: 0, closeFailed: 0 });
  assert.deepEqual(browser.operations.map(operation => operation.type), ["persist", "create"]);
  assert.deepEqual(browser.tabs.map(tab => tab.url), ["https://example.test/only", "chrome://newtab/"]);
});

test("restoring serializes concurrent requests, skips open and pending URLs and preserves order without activating tabs", async () => {
  const browser = harness([
    sourceTab(1, "https://example.test/old?utm_medium=foo", { active: true, pendingUrl: "https://example.test/pending" }),
    sourceTab(2, "https://example.test/new", { windowId: 2 })
  ]);
  browser.local[ITEMS_KEY] = [{ id: "pack", kind: "tabs", tabs: [
    { url: "https://example.test/old" }, { url: "https://example.test/pending" },
    { url: "https://example.test/new" }, { url: "javascript:alert('unsafe')" },
    { url: "https://example.test/broken" }, { url: "https://example.test/final" },
    { url: "https://example.test/final?utm_source=dup" }
  ] }];
  browser.createErrors.add("https://example.test/broken");
  const library = { url: extensionUrl("library.html?from=sidepanel"), frameId: 0, tab: { windowId: 1 } };
  assert.equal((await browser.request("RESTORE_TAB_PACK", { url: "https://example.test/page" }, { id: "pack", windowId: 1 })).ok, false);
  assert.equal((await browser.request("RESTORE_TAB_PACK", library, { id: "pack", windowId: 2 })).ok, false);
  const [first, next] = await Promise.all([
    browser.request("RESTORE_TAB_PACK", library, { id: "pack", windowId: 1 }),
    browser.request("RESTORE_TAB_PACK", library, { id: "pack", windowId: 1 })
  ]);
  assert.deepEqual(structuredClone(first), { ok: true, opened: 3, skipped: 2, failed: 2 });
  assert.deepEqual(structuredClone(next), { ok: true, opened: 0, skipped: 5, failed: 2 });
  assert.deepEqual(browser.operations.filter(operation => operation.type === "create" && !browser.createErrors.has(operation.url)), [
    { type: "create", url: "https://example.test/old", windowId: 1, active: false, index: 1 },
    { type: "create", url: "https://example.test/new", windowId: 1, active: false, index: 2 },
    { type: "create", url: "https://example.test/final", windowId: 1, active: false, index: 3 }
  ]);
});
