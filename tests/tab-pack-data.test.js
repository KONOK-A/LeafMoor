const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const root = path.resolve(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const extension = "chrome-extension://leafmoor/";
const file = `blob:${extension}fixture`;
const cover = "data:image/png;base64,AAAA";
const old = Date.now() - 60 * 86400000;
const tabs = [
  { url: "https://first.test/#route", title: "First" },
  { url: "http://second.test/?page=two", title: "Second" },
  { url: "https://first.test/#route", title: "Another first tab" }
];
const page = (id, url, extra) => ({ id, url, title: id, ...extra });
const pack = (id, members, extra) => ({ id, kind: "tabs", tabs: members, url: "", title: id, ...extra });
const store = {
  leafMoorStorageVersion: 1,
  leafMoorCleanupV165: true,
  leafMoorSettings: { autoCleanDays: 30 },
  leafMoorItems: [
    page("shared", tabs[0].url, { title: "Local page" }),
    page("expired", "https://expired.test/", { status: "done", doneAt: old }),
    pack("kept", tabs, { url: "https://pack-only.test/", status: "done", read: true, doneAt: old })
  ],
  leafMoorReadingPositions: { shared: 230 },
  leafMoorCovers: { shared: "data:image/png;base64,BBBB" }
};
let backup = {
  type: "leafmoor-backup",
  version: 4,
  items: [
    pack("shared", [tabs[0], { url: "javascript:void(0)", title: "Invalid" }, null, ...tabs.slice(1)], {
      url: "https://malformed-pack.test/", projectId: "project", image: "local://shared", status: "done", read: true, doneAt: old
    }),
    pack("other", tabs),
    pack("invalid", [{ url: "chrome://settings" }, { url: "https://", title: "Malformed" }], { url: "https://ignored.test/" })
  ],
  projects: [{ id: "project", name: "Project", coverPick: ["shared", "invalid"] }],
  order: { all: ["other", "shared", "invalid"], project: ["shared"] },
  covers: { shared: cover },
  positions: { shared: 80, other: 90 }
};
const updated = [];
const messages = [];
const injected = [];
const event = { addListener() {} };
const chrome = {
  commands: { onCommand: event, getAll: async () => [] },
  contextMenus: { onClicked: event },
  runtime: {
    id: "leafmoor", getURL: (name) => extension + name, onInstalled: event, onStartup: event,
    onMessage: { addListener: (listener) => messages.push(listener) }
  },
  scripting: { executeScript: async (request) => { injected.push(request); return []; } },
  tabs: {
    onUpdated: { addListener: (listener) => updated.push(listener) },
    onActivated: event, onRemoved: event
  },
  storage: {
    onChanged: event,
    local: {
      async get(keys) {
        const names = Array.isArray(keys) ? keys : [keys];
        return structuredClone(Object.fromEntries(names.map((key) => [key, store[key]])));
      },
      async set(patch) { Object.assign(store, structuredClone(patch)); }
    }
  }
};
let nextId = 0;
const context = vm.createContext({
  chrome, URL,
  importScripts: (...files) => files.forEach(load),
  fetch: async (url) => {
    assert.equal(url, file);
    return { ok: true, json: async () => structuredClone(backup) };
  },
  crypto: { randomUUID: () => `remapped-${++nextId}` }
});
function load(file) {
  vm.runInContext(source(file), context, { filename: file });
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = () => new Promise((resolve) => setImmediate(resolve));
function send(message, sender = {}) {
  return new Promise((resolve) => {
    assert(messages.some((listener) => listener(message, { id: "leafmoor", ...sender }, resolve) === true));
  });
}
const importFile = (commit = false) => send({ type: "IMPORT_COLLECTION_BACKUP", file, commit }, { url: `${extension}settings.html` });
const library = (message) => send(message, { url: `${extension}library.html` });

async function exportFile() {
  const { window } = new JSDOM(source("settings.html"), { runScripts: "outside-only", url: `${extension}settings.html` });
  try {
    window.chrome = chrome;
    window.LeafMoorSettings = { get: async () => ({}) };
    window.Blob = Blob;
    let blob;
    window.URL.createObjectURL = (value) => { blob = value; return file; };
    window.URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = () => {};
    window.eval(source("ai-writing.js"));
    window.eval(source("settings.js"));
    await tick();
    window.document.querySelector("#exportBtn").click();
    await tick();
    assert(blob, "clicking Export starts the JSON download");
    return JSON.parse(await blob.text());
  } finally {
    window.close();
  }
}

async function run() {
  load("background.js");
  const before = structuredClone(store);
  const preview = await importFile();
  assert.deepEqual(plain(preview.summary), { added: 2, projects: 1, duplicates: 0, skipped: 1, remapped: 1 });
  assert.deepEqual(store, before, "preview leaves the collection unchanged");
  assert.deepEqual(plain((await importFile(true)).summary), plain(preview.summary));
  const restored = store.leafMoorItems.find((item) => item.id === "remapped-1");
  assert.deepEqual(restored.tabs, tabs, "valid members retain their order and same-URL tabs remain distinct");
  assert.equal(restored.url, "");
  assert.equal(restored.status, "unread");
  assert.equal(restored.read, false);
  assert.equal(restored.doneAt, null);
  assert.deepEqual(store.leafMoorItems.find((item) => item.id === "other").tabs, tabs);
  assert.deepEqual(store.leafMoorCovers, { shared: before.leafMoorCovers.shared, [restored.id]: cover });
  assert.deepEqual(store.leafMoorOrder.project, [restored.id]);
  assert.deepEqual(store.leafMoorOrder.all.slice(-2), ["other", restored.id]);
  assert.deepEqual(store.leafMoorProjects[0].coverPick, [restored.id]);
  assert.deepEqual(store.leafMoorReadingPositions, { shared: 230 });
  assert.deepEqual(store.leafMoorItems[0], before.leafMoorItems[0]);

  store.leafMoorSettings.autoCleanEnabled = true;
  assert.equal((await context.purgeExpiredItems()), 1);
  assert(store.leafMoorItems.some((item) => item.id === "kept"), "even a legacy read pack survives cleanup");
  const tab = { id: 1, url: "https://pack-only.test/", active: true };
  for (const listener of updated) listener(tab.id, { status: "complete" }, tab);
  await tick();
  assert.equal(injected.length, 0, "legacy pack URLs never enter the reading-position index");
  const sender = { tab, url: tab.url, documentId: "doc", frameId: 0 };
  assert.equal((await send({ type: "SAVE_READING_POSITION", itemId: "kept", y: 500 }, sender)).ok, false);
  assert.deepEqual(store.leafMoorReadingPositions, { shared: 230 });

  assert.equal((await library({ type: "MUTATE_ITEMS", operation: "update", ids: [restored.id],
    patch: { title: "Renamed", status: "done" } })).affected, 1);
  assert.equal(store.leafMoorItems.find((item) => item.id === restored.id).status, "unread");
  const edited = structuredClone(store);
  assert.equal((await importFile(true)).summary.duplicates, 2);
  assert.deepEqual(store, edited, "reimport retains the edited pack and does not make another remapped copy");

  const grouping = await library({ type: "PROJECT_GROUP", operation: "create", name: "Research folder", projectId: "project" });
  assert.equal(grouping.ok, true);
  await library({ type: "PROJECT_GROUP", operation: "collapse", id: grouping.group.id, collapsed: true });
  const exported = await exportFile();
  assert.equal(exported.version, 6);
  assert.deepEqual(exported.projectGroups, [{ id: grouping.group.id, name: "Research folder", collapsed: true }]);
  assert.equal(exported.projects.find(project => project.id === "project").groupId, grouping.group.id);
  assert.equal(exported.items.find((item) => item.id === restored.id).title, "Renamed");
  assert.deepEqual(exported.items.find((item) => item.id === restored.id).tabs, tabs);
  const originalBackup = backup;
  backup = exported;
  store.leafMoorItems = [before.leafMoorItems[0]];
  store.leafMoorProjects = [];
  store.leafMoorProjectGroups = [];
  store.leafMoorCovers = before.leafMoorCovers;
  store.leafMoorOrder = {};
  assert.equal((await exportFile()).version, 6, "page-only exports use the same v6 format");
  assert.deepEqual(plain((await importFile(true)).summary), { added: 3, projects: 1, groups: 1, duplicates: 1, skipped: 0, remapped: 0 });
  assert.deepEqual(store.leafMoorProjectGroups, exported.projectGroups);
  assert.equal(store.leafMoorProjects.find(project => project.id === "project").groupId, grouping.group.id);
  backup = originalBackup;
  assert.equal((await importFile(true)).summary.duplicates, 2, "the re-export preserves the identity of a remapped pack");
  assert.equal((await library({ type: "MUTATE_ITEMS", operation: "update", ids: ["other"],
    patch: { projectId: "project" }, cover })).affected, 1);
  assert.deepEqual(plain((await library({ type: "ORDER_ITEMS", scope: "project", ids: ["other", restored.id] })).order), ["other", restored.id]);
  assert.equal((await library({ type: "DELETE_PROJECT", id: "project" })).affected, 2);
  assert.deepEqual(store.leafMoorItems.map((item) => item.id), ["shared", "kept"]);
  assert.deepEqual(store.leafMoorCovers, before.leafMoorCovers);
  assert.equal(store.leafMoorOrder.project, undefined);
  assert(!store.leafMoorOrder.all.includes(restored.id) && !store.leafMoorOrder.all.includes("other"));
  assert.deepEqual(store.leafMoorReadingPositions, { shared: 230 });

  const writer = context.LeafMoorWriting;
  const sourcePage = { id: "drafted", url: "https://writing.example.com/guide",
    title: "Source title", description: "Source summary", projectId: null, savedAt: 100 };
  const drafted = writer.apply(sourcePage, { title: "AI 标题", description: "AI 摘要" }, writer.snapshot(sourcePage));
  store.leafMoorItems = [drafted, pack("pack-to-keep", tabs)];
  await library({ type: "MUTATE_ITEMS", operation: "update", ids: ["drafted"], patch: { description: "My note", descriptionEdited: true } });
  store.leafMoorAIJobs = [{ body: "private-test-sentinel" }];
  backup = await exportFile();
  assert.equal(backup.version, 6);
  assert.deepEqual(backup.items[0].aiWriting, {
    title: { original: "Source title", origin: "page", source: "ai" },
    description: { original: "Source summary", origin: "page", source: "manual" }
  });
  assert.ok(!JSON.stringify(backup).includes("private-test-sentinel"));
  assert.ok(!Object.hasOwn(backup.items[0], "aiRevision"));
  store.leafMoorItems = [];
  assert.equal((await importFile(true)).summary.added, 2);
  const importedPage = store.leafMoorItems.find(item => item.id === "drafted");
  assert.equal(importedPage.title, "AI 标题");
  assert.equal(importedPage.description, "My note");
  assert.equal(importedPage.descriptionEdited, true);
  const { identityRevision, ...provenance } = importedPage.aiWriting;
  assert.equal(typeof identityRevision, "string");
  assert.deepEqual(provenance, backup.items[0].aiWriting);
  const importedPack = store.leafMoorItems.find(item => item.id === "pack-to-keep");
  assert.deepEqual(importedPack.tabs, tabs);
  assert.equal(importedPack.aiWriting, undefined);
  const reexported = await exportFile();
  assert.deepEqual(reexported.items.find(item => item.id === "drafted").aiWriting, provenance);
  const restoredTitle = writer.restore(importedPage, ["title"]);
  assert.equal(restoredTitle.title, "Source title");
  assert.equal(restoredTitle.description, "My note");
  assert.equal((await importFile(true)).summary.duplicates, 2);
  console.log("PASS tab pack and writing-provenance backups, reimport, project mutations and reading-position exclusion");
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
