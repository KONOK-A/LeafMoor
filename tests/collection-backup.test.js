const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const cover = "data:image/png;base64,AAAA";
const localCover = "data:image/png;base64,BBBB";
const extension = "chrome-extension://leafmoor/";
const file = `blob:${extension}fixture`;
const sender = { id: "leafmoor", url: `${extension}settings.html` };
const page = (id, url, details = {}) => ({ id, url, title: url, ...details });
const restoredUrl = "https://a.test/#/article/restore";
const store = {
  leafMoorStorageVersion: 1,
  leafMoorCleanupV165: true,
  leafMoorItems: [
    page("same-id", "https://a.test/#/article/local", { title: "Local edit", image: "local://same-id", projectId: "local", savedAt: 900 }),
    page("youtube", "https://www.youtube.com/watch?v=ss-ufzKALnI", { title: "Local YouTube title" })
  ],
  leafMoorProjects: [{ id: "local", name: "Current name" }],
  leafMoorCovers: { "same-id": localCover },
  leafMoorOrder: { all: ["same-id"], local: ["same-id"] },
  leafMoorReadingPositions: { "same-id": 425 }
};
const payload = {
  type: "leafmoor-backup",
  version: 3,
  projects: [
    { id: "local", name: "Old name" },
    { id: "added-project", name: "Collected", cover, coverPick: ["same-id", "ghost"], aiEligible: false,
      aiKeywords: ["  Game   Engines ", "game engines", "ＵＥ", "引擎", 8, ""] }
  ],
  items: [
    page("repeat-youtube", "https://youtu.be/ss-ufzKALnI?t=15", { title: "Old video title", image: "local://repeat-youtube" }),
    page("old-id", "https://a.test/#/article/local", { title: "Old edit", image: "local://old-id", projectId: "local", savedAt: 5 }),
    page("same-id", restoredUrl, { image: "local://same-id", projectId: "added-project", aiExcluded: true, aiRevision: 900,
      aiWriting: { identityRevision: "previous-device-stamp" } }),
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
  AbortController, TextEncoder, URL,
  importScripts: (...files) => files.forEach(load),
  fetch: async (request) => {
    assert.equal(request, file);
    fetches += 1;
    return { ok: true, json: async () => structuredClone(availableFile) };
  },
  crypto: { randomUUID: () => `new-id-${++nextId}`, subtle: webcrypto.subtle },
  chrome: {
    runtime: {
      id: "leafmoor", getURL: (path) => extension + path, onInstalled: event, onStartup: event,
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
const send = (message, from) => new Promise((resolve) => {
  assert.equal(receive(message, from, resolve), true);
});
const importFile = (commit = false) => send({ type: "IMPORT_COLLECTION_BACKUP", file, commit }, sender);

async function verifyProjectGroups() {
  store.leafMoorProjectGroups = [{ id: "existing-group", name: "Local name", collapsed: false }];
  store.leafMoorProjects = [{ id: "existing-project", name: "Local Project", groupId: "existing-group" }];
  availableFile = {
    version: 6, items: [],
    projectGroups: [
      { id: "existing-group", name: "Old name", collapsed: true },
      { id: "alias", name: "local name", collapsed: true },
      { id: "research", name: "   Research    Notes ", collapsed: true },
      { id: "empty-group", name: "Empty" },
      { id: "repeated", name: "Ambiguous" }, { id: "repeated", name: "Ambiguous duplicate" },
      { id: "constructor", name: "Invalid" }
    ],
    projects: [
      { id: "existing-project", name: "Earlier Project", groupId: "research" },
      { id: "research-one", name: "Research", groupId: "research", pinned: true },
      { id: "archived-note", name: "Historic", groupId: "alias", archived: true },
      { id: "renamed-group", name: "Renamed Group Member", groupId: "existing-group" },
      { id: "orphan-project", name: "Orphan", groupId: "repeated" }
    ]
  };
  const before = structuredClone(store);
  const preview = await importFile();
  assert.equal(preview.summary.groups, 2);
  assert.deepEqual(store, before);
  rejectNextWrite = true;
  assert.equal((await importFile(true)).ok, false);
  rejectNextWrite = false;
  assert.deepEqual(store, before);
  assert.deepEqual(plain((await importFile(true)).summary), plain(preview.summary));
  assert.deepEqual(store.leafMoorProjectGroups, [
    { id: "existing-group", name: "Local name", collapsed: false },
    { id: "research", name: "Research Notes", collapsed: true },
    { id: "empty-group", name: "Empty", collapsed: false }
  ]);
  const project = id => store.leafMoorProjects.find(project => project.id === id);
  assert.equal(project("existing-project").groupId, "existing-group");
  assert.equal(project("research-one").groupId, "research");
  assert.equal(project("research-one").pinned, true);
  assert.equal(project("renamed-group").groupId, "existing-group");
  assert.equal(project("archived-note").groupId, "existing-group");
  assert.equal(project("archived-note").archived, true);
  assert.equal(project("orphan-project").groupId, undefined);
  const after = structuredClone(store);
  assert.equal((await importFile(true)).summary.groups, 0);
  assert.deepEqual(store, after);

  availableFile = { version: 6, items: [], projectGroups: [{ id: "solo", name: "Group only", collapsed: true }] };
  assert.equal((await importFile()).summary.groups, 1);
  assert.equal((await importFile(true)).summary.groups, 1);
  assert.deepEqual(store.leafMoorProjectGroups.at(-1), { id: "solo", name: "Group only", collapsed: true });
  assert.deepEqual(store.leafMoorItems, after.leafMoorItems);
  assert.deepEqual(store.leafMoorProjects, after.leafMoorProjects);
}

async function verifyDelayedQuickWrite() {
  const id = "handwritten";
  const original = page(id, "https://writing.test/article", {
    title: "Handwritten title", description: "Saved article summary", source: "writing.test", savedAt: 100, titleEdited: true
  });
  store.leafMoorItems.push(original);
  availableFile = { type: "leafmoor-backup", version: 3, items: [original] };
  let captures = 0;
  let requests = 0;
  const generatedTitle = "New title from model";
  context.LeafMoorMaterials = { ...context.LeafMoorMaterials, async collect() { captures++; } };
  context.LeafMoorAIModel = {
    async getConfig() { return { enabled: true, revision: 1, activeId: "fixture", profiles: [{ id: "fixture", tested: true }] }; },
    blocked: () => false,
    projectDefinition: () => null,
    hasWritingEvidence: () => true,
    async classify() { requests++; return { writing: { title: generatedTitle } }; }
  };
  const panel = { id: "leafmoor", url: `${extension}sidepanel.html`, origin: extension.slice(0, -1) };
  const contexts = [{ documentUrl: panel.url, documentOrigin: panel.origin }];
  let authorize;
  context.chrome.runtime.getContexts = () => new Promise((resolve) => { authorize = resolve; });
  const quickWrite = (item) => send({ type: "AI_QUICK_WRITE", itemId: item.id, overwriteHandwritten: true, expected: {
    url: item.url, savedAt: item.savedAt, source: item.source, kind: item.kind, generation: 0,
    ...context.LeafMoorWriting.snapshot(item)
  } }, panel);

  // Native side panels can await getContexts before the original request enters the writer queue.
  const delayed = quickWrite(original);
  assert.equal(typeof authorize, "function");
  assert.equal((await send({ type: "MUTATE_ITEMS", operation: "delete", ids: [id] },
    { id: "leafmoor", url: `${extension}library.html`, frameId: 0 })).affected, 1);
  assert.deepEqual(plain((await importFile(true)).summary), { added: 1, projects: 0, duplicates: 0, skipped: 0, remapped: 0 });
  const readRestored = () => store.leafMoorItems.find((item) => item.id === id);
  authorize(contexts);
  assert.deepEqual(plain(await delayed), { success: false, code: "STALE" });
  await context.LeafMoorAIJobs.wake();
  assert.equal(captures, 0);
  assert.equal(requests, 0);
  assert.equal(readRestored().title, original.title);

  context.chrome.runtime.getContexts = async () => contexts;
  assert.equal((await quickWrite(readRestored())).queued, 1);
  const deadline = Date.now() + 2000;
  while (readRestored().title !== generatedTitle && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(readRestored().title, generatedTitle);
  assert.equal(captures, 1);
  assert.equal(requests, 1);
}

async function verifyPortableOrder() {
  const writer = context.LeafMoorWriting;
  const generation = store.leafMoorCollectionGeneration ?? 0;
  const first = Date.now() - 3000;
  const last = first + 1000;
  const item = page("reverse-fields", "https://backup-undo.test/reverse-fields", {
    title: "AI title", description: "AI summary",
    aiWriting: {
      title: { source: "ai", origin: "page", original: "Publisher title" },
      description: { source: "ai", origin: "page", original: "Publisher summary" }
    },
    aiUndo: { fields: {
      title: { operationId: "write-title-after-summary", appliedAt: last,
        previous: { value: "Publisher title", source: "page", edited: false } },
      description: { operationId: "write-summary-first", appliedAt: first,
        previous: { value: "Publisher summary", source: "page", edited: false } }
    } }
  });
  const legacy = page("missing-timestamp", "https://backup-undo.test/missing-timestamp", {
    title: "AI title", description: "AI summary", aiWriting: item.aiWriting,
    aiUndo: { fields: {
      title: { ...item.aiUndo.fields.title, operationId: "legacy-title", appliedAt: first, order: 2 },
      description: { ...item.aiUndo.fields.description, operationId: "legacy-summary", appliedAt: Number.MAX_SAFE_INTEGER }
    } }
  });
  const tied = page("equal-timestamps", "https://backup-undo.test/equal-timestamps", {
    title: "AI title", description: "AI summary", aiWriting: item.aiWriting,
    aiUndo: { fields: {
      title: { ...item.aiUndo.fields.title, operationId: "tied-title", appliedAt: first, order: 2 },
      description: { ...item.aiUndo.fields.description, operationId: "tied-summary", appliedAt: first, order: 1 }
    } }
  });
  availableFile = { type: "leafmoor-backup", version: 6, exportedAt: Date.now() - 500, items: [item, legacy, tied] };
  assert.equal((await importFile(true)).summary.added, 3);
  const imported = store.leafMoorItems.find(entry => entry.id === item.id);
  const titleBatch = imported.aiWriting.title.quickWrite.batchId;
  const library = { id: "leafmoor", url: extension + "library.html", frameId: 0 };
  const overview = await send({ type: "AI_REVIEW_STATE", summaryOnly: true }, library);
  assert.equal(overview.latestWritingBatch.id, titleBatch, "summary follows application order, regardless of field iteration order");
  assert.equal(writer.quickWriteId(imported), titleBatch);
  assert.equal(imported.aiWriting.title.quickWrite.appliedAt, last);
  assert.equal(imported.aiWriting.description.quickWrite.appliedAt, first);
  const detailed = await send({ type: "AI_REVIEW_STATE", itemId: imported.id }, library);
  assert.deepEqual(plain(detailed.jobs.map(job => job.undoFields)), [["title"], ["description"]]);
  assert.deepEqual(plain(await writer.undoFields(imported, generation, titleBatch)), ["title"]);
  for (const id of [legacy.id, tied.id]) {
    const restored = store.leafMoorItems.find(entry => entry.id === id);
    assert.equal(writer.quickWriteId(restored), restored.aiWriting.title.quickWrite.batchId);
    assert.equal(restored.aiWriting.description.quickWrite.appliedAt, first, "invalid date uses caller fallback");
  }

  const older = page("older", "https://backup-undo.test/older", {
    title: "AI title", aiWriting: { title: item.aiWriting.title },
    aiUndo: { fields: { title: { ...item.aiUndo.fields.title, operationId: "older-title", appliedAt: first - 100 } } }
  });
  availableFile = { type: "leafmoor-backup", version: 6, items: [older] };
  assert.equal((await importFile(true)).summary.added, 1);
  const afterOlder = await send({ type: "AI_REVIEW_STATE", summaryOnly: true }, library);
  assert.equal(afterOlder.latestWritingBatch.id, titleBatch, "an older import must not replace the most recent operation");
}

async function verifyPortableUndo() {
  const writer = context.LeafMoorWriting;
  const generation = store.leafMoorCollectionGeneration ?? 0;
  const sourceUrl = "https://backup-undo.test/reading";
  const pageBefore = page("same-id", sourceUrl, {
    title: "A handwritten title", titleEdited: true, description: "Publisher summary",
    projectId: null, savedAt: 25, source: "backup-undo.test"
  });
  const applied = writer.apply(pageBefore, {
    title: "An AI title", description: "An AI summary"
  }, writer.snapshot(pageBefore), { manual: true });
  await writer.recordAIWrite(pageBefore, applied, 331, "exported-batch", ["title", "description"]);
  const undoFields = await writer.portableUndo(applied, 331);
  availableFile = {
    type: "leafmoor-backup", version: 6,
    projects: [{ id: "restored-destination", name: "Restored destination" }],
    items: [
      {
        ...applied, aiWriting: writer.portable(applied), projectId: "restored-destination",
        aiUndo: {
          fields: undoFields,
          project: { operationId: "exported-batch", targetId: "restored-destination", previousId: "deleted-on-source" }
        }
      },
      {
        ...applied, id: "portable-project", url: sourceUrl + "/project", aiWriting: writer.portable(applied),
        projectId: "restored-destination",
        aiUndo: { fields: undoFields, project: { operationId: "exported-batch", targetId: "restored-destination", previousId: null } }
      }
    ]
  };
  const priorJobs = store.leafMoorAIJobs?.length ?? 0;
  assert.equal((await importFile()).summary.remapped, 1);
  assert.equal(store.leafMoorAIJobs?.length ?? 0, priorJobs, "preflight stays read-only");
  assert.equal((await importFile(true)).summary.added, 2);
  const restored = store.leafMoorItems.find(item => item.url === sourceUrl);
  const project = store.leafMoorItems.find(item => item.id === "portable-project");
  assert.notEqual(restored.id, "same-id");
  assert.equal(restored.aiUndo, undefined, "portable records are rebound, not stored directly");
  assert.equal(restored.aiWriting.projectMove, undefined, "a missing prior project never gets restored");
  const batchId = writer.quickWriteId(restored);
  assert.notEqual(batchId, "exported-batch");
  assert.equal(project.aiWriting.projectMove.batchId, batchId);
  assert.equal(store.leafMoorAIJobBatches.find(entry => entry.id === batchId).applied, 2);
  assert.deepEqual(plain(await writer.undoFields(restored, generation, batchId)), ["title", "description"]);
  assert.equal(writer.restore(restored, ["title"], { quickWrite: true }).title, pageBefore.title);
  assert.equal(writer.restore(restored, ["title"], { quickWrite: true }).titleEdited, true);
  const library = { id: "leafmoor", url: extension + "library.html", frameId: 0 };
  const review = await send({ type: "AI_REVIEW_STATE", itemId: project.id }, library);
  assert.equal(review.jobs[0].status, "applied");
  assert.equal(review.jobs[0].writingApplied, true);
  assert.equal(review.jobs[0].writingStatus, "written");
  assert.deepEqual(plain(review.jobs[0].undoFields), ["title", "description", "projectId"]);
  const persisted = structuredClone(store);
  assert.equal((await importFile(true)).summary.duplicates, 2);
  assert.deepEqual(store, persisted, "duplicate imports leave receipt IDs untouched");

  // Choosing the same project manually invalidates its move receipt, without undoing AI text.
  await context.mutateItems({ operation: "update", ids: [project.id], patch: { projectId: project.projectId } });
  const manuallyAssigned = store.leafMoorItems.find(item => item.id === project.id);
  assert.equal(manuallyAssigned.aiWriting.projectMove, undefined);
  assert.deepEqual(plain(await writer.undoFields(manuallyAssigned, generation, batchId)), ["title", "description"]);

  const result = await send({ type: "AI_UNDO_QUICK_WRITE", batchId }, library);
  assert.equal(result.undone, 2);
  for (const id of [restored.id, project.id]) {
    const item = store.leafMoorItems.find(item => item.id === id);
    assert.equal(item.title, pageBefore.title);
    assert.equal(item.titleEdited, true);
    assert.equal(item.description, pageBefore.description);
    assert.equal(item.projectId, "restored-destination");
  }
}

async function run() {
  load("background.js");

  const before = structuredClone(store);
  const originalIdCount = nextId;
  const preview = await importFile();
  assert.equal(preview.ok, true);
  assert.deepEqual(plain(preview.summary), { added: 2, projects: 1, duplicates: 2, skipped: 3, remapped: 1 });
  assert.deepEqual(store, before);
  assert.equal(writes, 0);
  assert.equal(nextId, originalIdCount, "preview does not allocate local identities");
  const priorFetches = fetches;
  assert.equal((await context.LeafMoorCollectionBackup.importFile({ file }, { ...sender, url: "https://host.test/" })).ok, false);
  assert.equal((await context.LeafMoorCollectionBackup.importFile({ file: "https://host.test/file" }, sender)).ok, false);
  assert.equal(fetches, priorFetches);
  availableFile = { ...payload, type: "unrelated-backup" };
  assert.deepEqual(plain(await importFile(true)), { ok: false, error: "invalid-backup" });
  assert.equal(writes, 0);
  availableFile = payload;

  // 写入队列里先有一次与预览不同的保存。确认导入必须和最新记录合并。
  const localSave = context.queueItemWrite(async () => {
    store.leafMoorItems.push(page("recent", "https://c.test/recent", { savedAt: 1000 }));
    store.leafMoorOrder.all.unshift("recent");
  });
  const confirmed = importFile(true);
  await localSave;
  assert.deepEqual(plain((await confirmed).summary), plain(preview.summary));
  assert.equal(writes, 1);
  const restored = store.leafMoorItems.find((item) => item.url === restoredUrl);
  assert.notEqual(restored.id, "same-id");
  assert.equal(restored.aiExcluded, true, "a private save remains excluded after restoring");
  assert.equal(restored.aiRevision, undefined, "a previous device's operation versions never restore");
  assert.match(restored.aiWriting.identityRevision, /^new-id-\d+$/);
  assert.equal(restored.image, `local://${restored.id}`);
  assert.equal(store.leafMoorItems.find((item) => item.id === "same-id").title, "Local edit");
  assert.equal(store.leafMoorItems.find((item) => item.id === "unfiled").projectId, null);
  assert.equal(store.leafMoorProjects[0].name, "Current name");
  assert.deepEqual(store.leafMoorProjects[1].coverPick, [restored.id]);
  assert.equal(store.leafMoorProjects[1].aiEligible, false);
  assert.deepEqual(store.leafMoorProjects[1].aiKeywords, ["Game Engines", "UE", "引擎"]);
  assert.equal(store.leafMoorProjects[0].aiEligible, undefined, "older projects retain the opt-out default");
  assert.deepEqual(store.leafMoorCovers, { "same-id": localCover, [restored.id]: cover });
  assert.deepEqual(store.leafMoorReadingPositions, { "same-id": 425, [restored.id]: 78 });
  assert.deepEqual(store.leafMoorOrder, { all: ["recent", "same-id", "youtube", restored.id], local: ["same-id"], "added-project": [restored.id] });

  const imported = structuredClone(store);
  const importedIdCount = nextId;
  const retry = await importFile(true);
  assert.equal(retry.summary.added, 0);
  assert.deepEqual(store, imported);
  assert.equal(writes, 1);
  assert.equal(nextId, importedIdCount, "duplicates do not allocate new local identities");

  availableFile = { items: [page("legacy", "https://legacy.test/", { read: true, image: cover })] };
  rejectNextWrite = true;
  assert.deepEqual(plain(await importFile(true)), { ok: false, error: "backup-write-failed" });
  assert.deepEqual(store, imported);
  rejectNextWrite = false;
  assert.equal((await importFile(true)).summary.added, 1);
  const legacy = store.leafMoorItems.at(-1);
  assert.equal(legacy.status, "done");
  assert.equal(legacy.image, "local://legacy");
  assert.equal(store.leafMoorCovers.legacy, cover);

  // 老备份可能没有阅读位置，或者使用已删除条目的 ID。
  store.leafMoorReadingPositions.orphan = 999;
  availableFile = { type: "leafmoor-backup", version: 2, items: [page("orphan", "https://legacy.test/second")] };
  assert.equal((await importFile(true)).summary.remapped, 1);
  assert.notEqual(store.leafMoorItems.at(-1).id, "orphan");
  assert.equal(store.leafMoorReadingPositions[store.leafMoorItems.at(-1).id], undefined);
  availableFile = { type: "leafmoor-backup", version: 1, items: [page("v1", "https://legacy.test/first")] };
  assert.equal((await importFile(true)).summary.added, 1);

  const summary = "The original article summary from an older version.";
  for (const version of [1, 2, 3, 4]) {
    const id = `summary-v${version}`;
    availableFile = { type: "leafmoor-backup", version, items: [
      page(id, `https://legacy.test/${id}`, { description: version % 2 ? "暂无摘要" : "", summary }),
      page(`${id}-clear`, `https://legacy.test/${id}/clear`, { description: "", descriptionEdited: true, summary }),
      page(`${id}-new`, `https://legacy.test/${id}/new`, { description: "Current article summary", summary })
    ] };
    assert.equal((await importFile(true)).summary.added, 3);
    assert.deepEqual(store.leafMoorItems.slice(-3).map(item => item.description), [summary, "", "Current article summary"]);
  }

  availableFile = { ...payload, version: 99 };
  assert.equal((await importFile()).ok, false);
  availableFile = { items: [], projects: "invalid" };
  assert.equal((await importFile()).ok, false);

  store.leafMoorProjects = [];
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
  assert.equal(store.leafMoorProjects[0].pinFrom, 1);
  assert.equal(store.leafMoorProjects[1].pinFrom, undefined);
  await context.toggleProjectPin("middle");
  assert.deepEqual(store.leafMoorProjects.map((project) => project.id), ["first", "middle", "last"]);

  availableFile.projects = [
    { id: "first", name: "Stale name" },
    { id: "restored-pin", name: "Restored pin", pinned: true, pinFrom: 0 },
    { id: "invalid-rank", name: "Invalid rank", pinned: true, pinFrom: -1 }
  ];
  await importFile(true);
  assert.deepEqual(store.leafMoorProjects.map((project) => project.id), ["restored-pin", "invalid-rank", "first", "middle", "last"]);
  assert.equal(store.leafMoorProjects[1].pinFrom, undefined);
  assert.equal(store.leafMoorProjects[2].name, "First");
  await context.toggleProjectPin("restored-pin");
  assert.deepEqual(store.leafMoorProjects.map((project) => project.id), ["invalid-rank", "restored-pin", "first", "middle", "last"]);
  await verifyPortableOrder();
  await verifyDelayedQuickWrite();
  await verifyPortableUndo();
  availableFile = { version: 5, items: [
    page("repo", "https://github.com/example/notes", { githubText: "Saved README" }),
    page("other", "https://example.org/notes", { githubText: "Unrelated text" })
  ] };
  assert.equal((await importFile(true)).summary.added, 2);
  assert.equal(store.leafMoorItems.find(item => item.id === "repo").githubText, "Saved README");
  assert.equal(store.leafMoorItems.find(item => item.id === "other").githubText, undefined);
  await verifyProjectGroups();
  console.log("PASS backup validation, isolated preview, serialized merge, idempotent restore, and delayed quick writing");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
