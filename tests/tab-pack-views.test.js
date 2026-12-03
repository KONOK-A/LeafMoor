const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM, VirtualConsole } = require("jsdom");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function openView(t, view, language) {
  const consoleErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => consoleErrors.push(error));
  const { window } = new JSDOM(read(`${view}.html`), {
    url: `https://leafmoor.test/${view}.html`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole
  });
  t.after(() => { window.close(); assert.deepEqual(consoleErrors, []); });
  window.scrollTo = () => {};
  // jsdom does not implement the native dialog open/close lifecycle.
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };
  const { document } = window;
  const $ = (selector) => document.querySelector(selector);
  const tick = (ms = 15) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const click = (element, options) => element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ...options }));
  const search = async (text) => {
    $("#searchInput").value = text;
    $("#searchInput").dispatchEvent(new window.Event("input", { bubbles: true }));
    await tick(160);
  };
  const savedAt = Date.now();
  const page = { id: "page", title: "Saved page", url: "https://example.test/page", source: "example.test", projectId: "work", status: "unread", savedAt };
  const tabs = [
    { title: "Reading notes", url: "https://docs.example.test/notes" },
    { title: "Other tab", url: "https://example.test/unique-member-url" },
    { title: "Third tab", url: "https://example.test/third" }
  ];
  const pack = { id: "pack", title: "Work session", kind: "tabs", tabs, url: "", projectId: "work", status: "unread", savedAt };
  const store = {
    leafMoorItems: [page, pack],
    leafMoorProjects: [{ id: "work", name: "Work" }, { id: "later", name: "Later" }],
    leafMoorActiveProject: "work", leafMoorFilter: "all", leafMoorFilterChosen: true, leafMoorSettings: { language }
  };
  const listeners = [];
  const restoreCalls = [];
  const openedTabs = [];
  const openedWindows = [];
  const dialogs = [];
  let ownWindowId = 9;
  let restoreResult = { ok: true, opened: 1, skipped: 1, failed: 1 };
  window.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([keys].flat().filter((key) => key in store).map((key) => [key, store[key]])),
        set: async (patch) => {
          const changes = {};
          for (const [key, value] of Object.entries(patch)) {
            changes[key] = { oldValue: store[key], newValue: value };
            store[key] = value;
          }
          window.setTimeout(() => listeners.forEach((listener) => listener(changes, "local")), 0);
        }
      },
      onChanged: { addListener: (listener) => listeners.push(listener) }
    },
    tabs: {
      query: async () => [{ id: 12, windowId: 9, active: true, url: "https://unrelated.example.test/" }],
      getCurrent: async () => ({ id: 12, windowId: ownWindowId }),
      create: async (options) => { openedTabs.push(options); return { id: 44 }; },
      update: async (id, options) => { openedTabs.push(options); return { id }; },
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} }
    },
    windows: {
      getCurrent: async () => ({ id: 9 }),
      create: async ({ url }) => { openedWindows.push([...url]); return { id: 54 }; }
    },
    runtime: {
      getURL: (file) => `https://leafmoor.test/${file}`,
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type !== "RESTORE_TAB_PACK") return { ok: false };
        restoreCalls.push({ ...message });
        return restoreResult;
      }
    }
  };
  window.LeafMoorDialog = {
    prompt: async (options) => { dialogs.push(options); return { ok: true, values: { title: "Renamed pack" } }; },
    confirm: async (options) => { dialogs.push(options); return true; }
  };
  require("./helpers/item-mutation")(window);
  for (const file of ["i18n.js", "url-utils.js", "tab-navigation.js", "tab-pack-preview.js", `${view}.js`]) window.eval(read(file));
  return {
    window, $, tick, click, search, store, pack, page, restoreCalls, openedTabs, openedWindows, dialogs,
    moveLibraryToWindow: (id) => { ownWindowId = id; },
    setRestoreResult: (result) => { restoreResult = result; }
  };
}

test("library treats tab packs as saved items and keeps page and pack bulk actions distinct", async (t) => {
  const { $, tick, click, search, store, pack, page, restoreCalls, openedTabs, openedWindows, moveLibraryToWindow, setRestoreResult } = openView(t, "library", "en");
  await tick(60);
  assert.match($("#countText").textContent, /1 tab pack/);
  click($(".board-card[data-project='work'] .board-open"));
  const card = () => $(".card[data-id='pack']");
  assert.match(card().querySelector(".source-name").textContent, /Tab pack · 3 tabs/);
  assert.equal(card().querySelectorAll("a[href]").length, 0);
  assert.equal(card().querySelector(".read-toggle").hidden, true);
  assert.equal($(".card[data-id='page'] .title-link").getAttribute("href"), page.url);
  click(card().querySelector(".title-link h2"));
  click(card().querySelector(".cover-link"), { ctrlKey: true });
  assert.equal($(".tab-pack-preview"), null);
  const previewButton = card().querySelector(".view-tab-pack");
  assert.equal(previewButton.textContent, "View contents");
  click(previewButton);
  const preview = $(".tab-pack-preview[open]");
  assert.equal(preview.querySelector("h2").textContent, pack.title);
  assert.deepEqual(Array.from(preview.querySelectorAll("li a"), ({ href }) => href), pack.tabs.map(({ url }) => url));
  click(preview.querySelector("button"));
  assert.equal($(".tab-pack-preview"), null);
  assert.deepEqual(openedTabs, []);
  assert.deepEqual(restoreCalls, []);

  await search("unique-member-url");
  assert.ok(card());
  assert.equal($(".card[data-id='page']"), null);
  assert.match($("#countText").textContent, /1 tab pack/);
  moveLibraryToWindow(13);
  click(card().querySelector(".restore-tab-pack"));
  await tick();
  assert.deepEqual(restoreCalls, [{ type: "RESTORE_TAB_PACK", id: "pack", windowId: 13 }]);
  assert.equal($("#toast").textContent, "Opened 1 · Skipped 1 · Failed 1");
  assert.equal(store.leafMoorItems.find(({ id }) => id === "pack").status, "unread");
  assert.notEqual(store.leafMoorCurrentItem, "pack");

  await search("");
  click($("#selectMode"));
  click($("#bulkSelectAll"));
  assert.equal($("#bulkRestorePacks").hidden, false);
  assert.equal($("#bulkOpenWindow").textContent, "Open selected pages in new window");
  click($("#bulkOpenWindow"));
  await tick();
  assert.deepEqual(openedWindows, [[page.url]]);
  assert.ok(card().classList.contains("selected"));
  assert.equal($("#bulkOpenWindow").hidden, true);
  assert.equal($("#bulkRead").hidden, true);
  setRestoreResult({ ok: true, opened: 3, skipped: 0, failed: 0 });
  click($("#bulkRestorePacks"));
  await tick();
  assert.deepEqual(restoreCalls[1], restoreCalls[0]);
  assert.equal(card().classList.contains("selected"), false);
  click($("[data-filter='done']"));
  assert.equal(card(), null);
  assert.deepEqual(openedTabs, []);
});

test("library source sort handles missing sources and preserves the order of ties", async (t) => {
  const { window, $, tick, click, store, pack, page } = openView(t, "library", "en");
  store.leafMoorItems = [page, pack, { ...pack, id: "second-pack", title: "Second pack" }];
  await tick(60);
  click($(".board-card[data-project='work'] .board-open"));
  const sort = $("#sortSelect");
  sort.value = "source";
  sort.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.deepEqual(Array.from($("#cardGrid").children, (card) => card.dataset.id), ["pack", "second-pack", "page"]);
});

test("library shortcuts resume only after the tab pack preview closes", async (t) => {
  const { window, $, tick, click } = openView(t, "library", "en");
  await tick(60);
  click($(".board-card[data-project='work'] .board-open"));
  const previewButton = $(".card[data-id='pack'] .view-tab-pack");
  click(previewButton);
  const close = $(".tab-pack-preview[open] button");
  const press = (target, key, options) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
  };
  assert.equal(press(close, "F2").defaultPrevented, false);
  assert.equal($(".project-rename"), null);
  assert.equal(press(close, "k", { ctrlKey: true }).defaultPrevented, false);
  assert.equal(press(close, "Escape").defaultPrevented, false);
  click(close);
  assert.equal(press(previewButton, "F2").defaultPrevented, true);
  assert.ok($(".project-rename"));
});

for (const view of ["library", "sidepanel"]) {
  test(`${view} search ignores omitted metadata but finds literal matches`, async (t) => {
    const { $, tick, search, store, page, pack } = openView(t, view, "en");
    store.leafMoorItems = [page, pack, { ...page, id: "literal", title: "An undefined value" }];
    await tick(75);
    await search("undefined");
    const list = $(view === "library" ? "#cardGrid" : "#items");
    assert.deepEqual(Array.from(list.children, (card) => card.dataset.id), ["literal"]);
  });
}

test("side panel project choices follow external moves and renames during and after focus", async (t) => {
  const { window, $, tick, search, store } = openView(t, "sidepanel", "en");
  await tick(75);
  await search("reading notes");
  const select = $(".item[data-id='pack'] .tab-pack-project");
  assert.equal(select.options.length, 1);
  select.focus();
  assert.equal(select.value, "work");
  assert.equal(select.options.length, 3);

  await window.chrome.storage.local.set({ leafMoorItems: store.leafMoorItems.map((item) => item.id === "pack" ? { ...item, projectId: "later" } : item) });
  await tick();
  assert.equal(window.document.activeElement, select);
  assert.equal(select.value, "later");
  assert.equal(select.selectedOptions[0].textContent, "Later");
  await window.chrome.storage.local.set({ leafMoorProjects: [{ id: "work", name: "New Work" }, { id: "later", name: "New Later" }] });
  await tick();
  assert.deepEqual(Array.from(select.options, (option) => option.textContent), ["Inbox", "New Work", "New Later"]);
  assert.equal(select.selectedOptions[0].textContent, "New Later");

  select.blur();
  assert.deepEqual(Array.from(select.options, (option) => [option.value, option.textContent]), [["later", "New Later"]]);
  select.focus();
  assert.equal(select.value, "later");
  assert.deepEqual(Array.from(select.options, (option) => option.textContent), ["Inbox", "New Work", "New Later"]);
  select.value = "work";
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  select.blur();
  await tick();
  assert.equal(store.leafMoorItems.find(({ id }) => id === "pack").projectId, "work");
  assert.deepEqual(Array.from(select.options, (option) => [option.value, option.textContent]), [["work", "New Work"]]);
});

test("side panel restores, searches, renames, moves, and deletes a localized tab pack", async (t) => {
  const { window, $, tick, click, search, store, pack, restoreCalls, openedTabs, dialogs, setRestoreResult } = openView(t, "sidepanel", "zh-CN");
  await tick(75);
  const card = () => $(".item[data-id='pack']");
  assert.equal(card().querySelector(".source").textContent, "标签包 · 3 个标签页");
  assert.match($("#itemCount").textContent, /1 个标签包/);
  assert.equal(card().querySelector(".open-item").hasAttribute("href"), false);
  assert.equal(card().querySelector(".restore-tab-pack").textContent, "恢复全部标签");
  const previewButton = card().querySelector(".view-tab-pack");
  assert.equal(previewButton.textContent, "查看内容");
  click(previewButton);
  assert.equal($(".tab-pack-preview[open] li").textContent, pack.tabs[0].title + pack.tabs[0].url);
  click($(".tab-pack-preview button"));
  click(card().querySelector("h2"));
  assert.deepEqual(restoreCalls, []);
  await search("reading notes");
  assert.ok(card());
  assert.equal($(".item[data-id='page']"), null);
  card().querySelector("h2").dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  assert.equal($(".folder-menu-item").textContent, "恢复全部标签");
  click($(".folder-menu-item"));
  await tick();
  assert.deepEqual(restoreCalls, [{ type: "RESTORE_TAB_PACK", id: "pack", windowId: 9 }]);
  assert.equal($("#status").textContent, "已打开 1 个标签页 · 跳过 1 个 · 失败 1 个");
  assert.notEqual(store.leafMoorCurrentItem, "pack");
  assert.deepEqual(openedTabs, []);
  setRestoreResult({ ok: false, error: "windowUnavailable" });
  click(card().querySelector(".restore-tab-pack"));
  await tick();
  assert.match($("#status").textContent, /无法恢复标签包/);

  click(card().querySelector(".edit"));
  await tick();
  assert.deepEqual(Array.from(dialogs[0].fields, ({ name }) => name), ["title"]);
  assert.equal(card().querySelector("h2").textContent, "Renamed pack");
  assert.deepEqual(store.leafMoorItems.find(({ id }) => id === "pack").tabs, pack.tabs);

  const project = card().querySelector(".tab-pack-project");
  project.focus();
  project.value = "later";
  project.dispatchEvent(new window.Event("change", { bubbles: true }));
  await tick();
  assert.equal(store.leafMoorItems.find(({ id }) => id === "pack").projectId, "later");
  await search("");
  assert.equal(card(), null);
  click($("#projectFilters .project-filter:last-child"));
  assert.ok(card());
  click(card().querySelector(".delete"));
  await tick();
  assert.equal(card(), null);
  assert.equal(store.leafMoorItems.some(({ id }) => id === "pack"), false);
  assert.equal($("#status").textContent, "已删除标签包");
});
