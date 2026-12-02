const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const cover = "data:image/png;base64,AAAA";
const localCover = "data:image/png;base64,BBBB";
const extension = "chrome-extension://lateron/";
const file = `blob:${extension}fixture`;
const sender = { id: "lateron", url: `${extension}settings.html` };
const page = (id, url, details = {}) => ({ id, url, title: url, ...details });
const restoredUrl = "https://a.test/#/article/restore";
const store = {
  laterOnCleanupV165: true,
  laterOnItems: [
    page("same-id", "https://a.test/#/article/local", { title: "Local edit", image: "local://same-id", projectId: "local", savedAt: 900 }),
    page("youtube", "https://www.youtube.com/watch?v=ss-ufzKALnI", { title: "Local YouTube title" })
  ],
  laterOnProjects: [{ id: "local", name: "Current name" }],
  laterOnCovers: { "same-id": localCover },
  laterOnOrder: { all: ["same-id"], local: ["same-id"] },
  laterOnReadingPositions: { "same-id": 425 }
};
const payload = {
  type: "lateron-backup",
  version: 3,
  projects: [
    { id: "local", name: "Old name" },
    { id: "added-project", name: "Collected", cover, coverPick: ["same-id", "ghost"], aiEligible: false,
      aiKeywords: ["  Game   Engines ", "game engines", "ＵＥ", "引擎", 8, ""] }
  ],
  items: [
    page("repeat-youtube", "https://youtu.be/ss-ufzKALnI?t=15", { title: "Old video title", image: "local://repeat-youtube" }),
    page("old-id", "https://a.test/#/article/local", { title: "Old edit", image: "local://old-id", projectId: "local", savedAt: 5 }),
    page("same-id", restoredUrl, { image: "local://same-id", projectId: "added-project", aiExcluded: true, aiRevision: 900 }),
    page("ambiguous", "https://b.test/one"),
    page("ambiguous", "https://b.test/two"),
    page("unfiled", "https://b.test/three", { projectId: "ghost" }),
    page("invalid", "file:///example.txt")
  ],
  covers: { "same-id": cover, "old-id": cover, "repeat-youtube": cover, ghost: cover },
  order: { all: ["same-id", "old-id", "ghost"], local: ["old-id"], "added-project": ["same-id", "ambiguous", "ghost"] },
  positions: { "same-id": 78, "old-id": 1, ghost: 3 }
};
let availableFile = payload;
let writes = 0;
let fetches = 0;
let rejectNextWrite = false;
let nextId = 0;
let receive;
const event = { addListener() {} };
const context = vm.createContext({
  URL,
  importScripts: (...files) => files.forEach(load),
  fetch: async (request) => {
    assert.equal(request, file);
    fetches += 1;
    return { ok: true, json: async () => structuredClone(availableFile) };
  },
  crypto: { randomUUID: () => `new-id-${++nextId}` },
  chrome: {
    runtime: {
      id: "lateron", getURL: (path) => extension + path, onInstalled: event, onStartup: event,
      onMessage: { addListener(listener) { receive = listener; } }
    },
    tabs: { onActivated: event, onRemoved: event, onUpdated: event },
    contextMenus: { onClicked: event }, commands: { onCommand: event },
    storage: {
      onChanged: event,
      local: {
        async get(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          return structuredClone(Object.fromEntries(list.map((key) => [key, store[key]])));
        },
        async set(patch) {
          if (rejectNextWrite) throw Error("fixture write failure");
          writes += 1;
          Object.assign(store, structuredClone(patch));
        }
      }
    }
  }
});

function load(filename) {
  vm.runInContext(fs.readFileSync(path.join(root, filename), "utf8"), context, { filename });
}
const plain = (value) => JSON.parse(JSON.stringify(value));
async function run() {
  load("background.js");
  const importFile = (commit = false) => new Promise((resolve) => {
    assert.equal(receive({ type: "IMPORT_COLLECTION_BACKUP", file, commit }, sender, resolve), true);
  });

  const before = structuredClone(store);
  const preview = await importFile();
  assert.equal(preview.ok, true);
  assert.deepEqual(plain(preview.summary), { added: 2, projects: 1, duplicates: 2, skipped: 3, remapped: 1 });
  assert.deepEqual(store, before);
  assert.equal(writes, 0);
  const priorFetches = fetches;
  assert.equal((await context.LaterOnCollectionBackup.importFile({ file }, { ...sender, url: "https://host.test/" })).ok, false);
  assert.equal((await context.LaterOnCollectionBackup.importFile({ file: "https://host.test/file" }, sender)).ok, false);
  assert.equal(fetches, priorFetches);

  // 写入队列里先有一次与预览不同的保存。确认导入必须和最新记录合并。
  const localSave = context.queueItemWrite(async () => {
    store.laterOnItems.push(page("recent", "https://c.test/recent", { savedAt: 1000 }));
    store.laterOnOrder.all.unshift("recent");
  });
  const confirmed = importFile(true);
  await localSave;
  assert.deepEqual(plain((await confirmed).summary), plain(preview.summary));
  assert.equal(writes, 1);
  const restored = store.laterOnItems.find((item) => item.url === restoredUrl);
  assert.notEqual(restored.id, "same-id");
  assert.equal(restored.aiExcluded, true, "a private save remains excluded after restoring");
  assert.equal(restored.aiRevision, undefined, "a previous device's operation versions never restore");
  assert.equal(restored.image, `local://${restored.id}`);
  assert.equal(store.laterOnItems.find((item) => item.id === "same-id").title, "Local edit");
  assert.equal(store.laterOnItems.find((item) => item.id === "unfiled").projectId, null);
  assert.equal(store.laterOnProjects[0].name, "Current name");
  assert.deepEqual(store.laterOnProjects[1].coverPick, [restored.id]);
  assert.equal(store.laterOnProjects[1].aiEligible, false);
  assert.deepEqual(store.laterOnProjects[1].aiKeywords, ["Game Engines", "UE", "引擎"]);
  assert.equal(store.laterOnProjects[0].aiEligible, undefined, "older projects retain the opt-out default");
  assert.deepEqual(store.laterOnCovers, { "same-id": localCover, [restored.id]: cover });
  assert.deepEqual(store.laterOnReadingPositions, { "same-id": 425, [restored.id]: 78 });
  assert.deepEqual(store.laterOnOrder, { all: ["recent", "same-id", "youtube", restored.id], local: ["same-id"], "added-project": [restored.id] });

  const imported = structuredClone(store);
  const retry = await importFile(true);
  assert.equal(retry.summary.added, 0);
  assert.deepEqual(store, imported);
  assert.equal(writes, 1);

  availableFile = { items: [page("legacy", "https://legacy.test/", { read: true, image: cover })] };
  rejectNextWrite = true;
  assert.deepEqual(plain(await importFile(true)), { ok: false, error: "backup-write-failed" });
  assert.deepEqual(store, imported);
  rejectNextWrite = false;
  assert.equal((await importFile(true)).summary.added, 1);
  const legacy = store.laterOnItems.at(-1);
  assert.equal(legacy.status, "done");
  assert.equal(legacy.image, "local://legacy");
  assert.equal(store.laterOnCovers.legacy, cover);

  // 老备份可能没有阅读位置，或者使用已删除条目的 ID。
  store.laterOnReadingPositions.orphan = 999;
  availableFile = { type: "lateron-backup", version: 2, items: [page("orphan", "https://legacy.test/second")] };
  assert.equal((await importFile(true)).summary.remapped, 1);
  assert.notEqual(store.laterOnItems.at(-1).id, "orphan");
  assert.equal(store.laterOnReadingPositions[store.laterOnItems.at(-1).id], undefined);
  availableFile = { type: "lateron-backup", version: 1, items: [page("v1", "https://legacy.test/first")] };
  assert.equal((await importFile(true)).summary.added, 1);

  availableFile = { ...payload, version: 99 };
  assert.equal((await importFile()).ok, false);
  availableFile = { items: [], projects: "invalid" };
  assert.equal((await importFile()).ok, false);

  store.laterOnProjects = [];
  availableFile = {
    version: 3,
    items: [],
    projects: [
      { id: "middle", name: "Middle", pinned: true, pinFrom: 1 },
      { id: "first", name: "First", pinFrom: 8 },
      { id: "last", name: "Last" }
    ]
  };
  await importFile(true);
  assert.equal(store.laterOnProjects[0].pinFrom, 1);
  assert.equal(store.laterOnProjects[1].pinFrom, undefined);
  await context.toggleProjectPin("middle");
  assert.deepEqual(store.laterOnProjects.map((project) => project.id), ["first", "middle", "last"]);

  availableFile.projects = [
    { id: "first", name: "Stale name" },
    { id: "restored-pin", name: "Restored pin", pinned: true, pinFrom: 0 },
    { id: "invalid-rank", name: "Invalid rank", pinned: true, pinFrom: -1 }
  ];
  await importFile(true);
  assert.deepEqual(store.laterOnProjects.map((project) => project.id), ["restored-pin", "invalid-rank", "first", "middle", "last"]);
  assert.equal(store.laterOnProjects[1].pinFrom, undefined);
  assert.equal(store.laterOnProjects[2].name, "First");
  await context.toggleProjectPin("restored-pin");
  assert.deepEqual(store.laterOnProjects.map((project) => project.id), ["invalid-rank", "restored-pin", "first", "middle", "last"]);
  console.log("PASS backup validation, isolated preview, serialized merge, and idempotent restore");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
