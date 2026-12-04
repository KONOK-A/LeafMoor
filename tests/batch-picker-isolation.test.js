const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const root = path.resolve(__dirname, "..");
const load = (name) => fs.readFileSync(path.join(root, name), "utf8");
const event = () => ({ addListener() {} });
const store = {
  leafMoorItems: [],
  leafMoorProjects: [{ id: "work", name: "Personal project" }],
  leafMoorSettings: { language: "en" }
};
const session = {};
let rejectJobWrite = false;
let rejectItemWrite = false;
const createStorage = (data) => ({
  async get(keys) {
    const selected = typeof keys === "string" ? [keys] : keys || Object.keys(data);
    return structuredClone(Object.fromEntries(selected.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]])));
  },
  async set(patch) {
    if (rejectItemWrite && patch.leafMoorItems) {
      rejectItemWrite = false;
      throw new Error("Storage quota exceeded");
    }
    if (rejectJobWrite && patch.leafMoorAIJobs) {
      rejectJobWrite = false;
      throw new Error("Storage quota exceeded");
    }
    Object.assign(data, structuredClone(patch));
  },
  async remove(key) { delete data[key]; }
});
const opened = [];
const injected = [];
const menus = [];
const tabs = [
  { id: 11, windowId: 1, url: "https://fixture.test/first", title: "First window" },
  { id: 22, windowId: 2, url: "https://fixture.test/second", title: "Second window" },
  { id: 31, windowId: 2, url: "https://fixture.test/private", title: "Private tab", incognito: true }
];
let receive;
let onWindowRemoved;
let clickMenu;
const chrome = {
  storage: { local: createStorage(store), session: createStorage(session), onChanged: event() },
  alarms: { create() {}, onAlarm: event() },
  contextMenus: {
    create(options) { menus.push(options); },
    removeAll(callback) { menus.length = 0; callback(); },
    onClicked: { addListener(listener) { clickMenu = listener; } }
  },
  commands: { onCommand: event() },
  runtime: {
    id: "fixture", getURL: (route) => `chrome-extension://fixture/${route}`,
    onInstalled: event(), onStartup: event(), onMessage: { addListener(listener) { receive = listener; } }
  },
  tabs: {
    onUpdated: event(), onRemoved: event(), onCreated: event(),
    async get(id) { return tabs.find((tab) => tab.id === id); },
    async query({ windowId }) { return tabs.filter((tab) => tab.windowId === windowId); }
  },
  windows: {
    onRemoved: { addListener(listener) { onWindowRemoved = listener; } },
    async create(options) {
      const windowId = opened.length + 100;
      opened.push({ windowId, url: options.url });
      return { id: windowId, tabs: [{ id: windowId + 100 }] };
    }
  },
  scripting: {
    async insertCSS() {},
    async executeScript(options) { injected.push(options); return [{ result: true }]; }
  },
  action: {}
};
const context = vm.createContext({ chrome, URL, crypto: webcrypto, setTimeout, clearTimeout, console, importScripts() {} });
vm.runInContext(load("url-utils.js"), context);
vm.runInContext(load("ai-writing.js"), context);
if (fs.existsSync(path.join(root, "collection-storage.js"))) vm.runInContext(load("collection-storage.js"), context);
vm.runInContext(load("ai-router.js"), context);
vm.runInContext(load("ai-save.js"), context);
vm.runInContext(load("page-pills.js"), context);
vm.runInContext(load("background.js"), context);
context.extractTabMetadata = async (tab) => ({
  ...tab, description: "Fixture summary", image: "https://fixture.test/image.png",
  documentId: `doc-${tab.id}`, navigationEntryId: `nav-${tab.id}`
});
context.showActionFeedback = async () => {};

const tokenFrom = (url) => new URL(url).hash.slice(1);
const source = (picker) => ({
  id: "fixture", origin: "chrome-extension://fixture", url: picker.url, frameId: 0,
  tab: { id: picker.windowId + 100, windowId: picker.windowId }
});
const request = (type, picker, patch = {}, sender = source(picker)) => new Promise((resolve) => {
  if (!receive({ type, batchId: tokenFrom(picker.url), ...patch }, sender, resolve)) resolve(undefined);
});
const start = (tab) => context.askFolderThenSave({ tabs: [tab], activeTab: tab });
async function awaitRecord(url) {
  const deadline = Date.now() + 1000;
  while (!store.leafMoorItems.some((item) => item.url === url) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

(async () => {
  await start(tabs[0]);
  await start(tabs[1]);
  assert.equal(opened.length, 2, "每批收藏应打开独立的扩展窗口");
  assert.equal(injected.length, 0, "项目选择之前不向普通网页注入任何数据");
  const [first, second] = opened;
  assert.equal(new URL(first.url).pathname, "/batch-picker.html");
  assert.notEqual(tokenFrom(first.url), tokenFrom(second.url));

  assert.equal((await request("GET_BATCH_PICKER", first)).payload.pages[0].url, tabs[0].url);
  assert.equal((await request("GET_BATCH_PICKER", second)).payload.pages[0].url, tabs[1].url);
  assert.equal((await request("GET_BATCH_PICKER", first, {}, source(second))).ok, false);
  assert.equal((await request("GET_BATCH_PICKER", first, {}, { ...source(first), tab: { ...source(first).tab, id: 9999 } })).ok, false);
  assert.equal((await request("CANCEL_BATCH_SAVE", first, {}, { ...source(first), url: tabs[0].url })).ok, false);
  assert.equal((await request("CANCEL_BATCH_SAVE", second)).cancelled, true);
  assert.equal((await request("GET_BATCH_PICKER", first)).ok, true);

  const replies = await Promise.all([
    request("CONFIRM_BATCH_SAVE", first, { projectId: "work" }),
    request("CONFIRM_BATCH_SAVE", first, { projectId: "work" })
  ]);
  assert.equal(replies.filter((reply) => reply.ok).length, 1, "每个批次只能确认一次");
  assert.equal((await request("GET_BATCH_PICKER", first)).ok, false);
  const deadline = Date.now() + 1000;
  while (!store.leafMoorItems.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(store.leafMoorItems.map((item) => [item.url, item.projectId]), [[tabs[0].url, "work"]]);
  assert.deepEqual(store.leafMoorRecentProjectIds, ["work"]);

  await start(tabs[0]);
  const closed = opened.at(-1);
  onWindowRemoved(closed.windowId);
  assert.equal((await request("GET_BATCH_PICKER", closed)).ok, false, "关闭窗口后撤销待处理批次");

  context.LeafMoorAIModel = {
    async getConfig() {
      return {
        enabled: true, activeId: "tested", profiles: [{ id: "tested", tested: true, name: "Fixture model", model: "private model" }]
      };
    },
    async handleSettings(message) {
      return { ok: true, changed: message.type === "AI_CONFIG_UPDATE" };
    }
  };
  const staged = [];
  const reviews = [];
  let configChanges = 0;
  let approvalRevision = 1;
  context.LeafMoorAIJobs = {
    async approvalFor(generation) { return { revision: approvalRevision, profileId: "tested", generation }; },
    async stageNew(write, entries, generation, batch) {
      for (const { item, tab, intent } of entries) {
        assert(write.leafMoorItems.some(({ id }) => id === item.id));
        staged.push({ item, tab, intent, batch, generation });
      }
      write.leafMoorAIJobs = entries.map(({ item }) => ({ itemId: item.id }));
      return entries.length;
    },
    async handle(message) { reviews.push(message); return { ok: true }; },
    configChanged() { configChanges++; }
  };

  const extensionPage = (page) => ({ ...source(first), url: chrome.runtime.getURL(`${page}.html`) });
  assert.equal(await request("AI_PROFILE_CONNECT", first, {}, extensionPage("library")), undefined);
  assert.equal(await request("AI_PROFILE_CONNECT", first, {}, { ...extensionPage("ai-settings"), frameId: 1 }), undefined);
  assert.equal((await request("AI_PROFILE_CONNECT", first, {}, extensionPage("ai-settings")))?.ok, true);
  assert.equal(await request("AI_CONFIG_GET", first, {}, extensionPage("settings")), undefined);
  assert.equal(await request("AI_CONFIG_GET", first, {}, { ...extensionPage("ai-settings"), frameId: 1 }), undefined);
  assert.equal(await request("AI_CONFIG_GET", first, {}, { ...extensionPage("ai-settings"), url: tabs[0].url }), undefined);
  assert.equal((await request("AI_CONFIG_GET", first, {}, extensionPage("ai-settings"))).ok, true);
  const aiStatus = await request("AI_SETTINGS_STATUS", first, {}, extensionPage("settings"));
  assert.deepEqual({ ...aiStatus }, {
    ok: true, enabled: true, autoOnSave: true, autoWrite: false, autoClassify: true, autoApply: false, ready: true, activeName: "Fixture model"
  });
  assert.equal((await request("AI_CONFIG_UPDATE", first, {}, extensionPage("ai-settings"))).ok, true);
  assert.equal(configChanges, 1);
  assert.match(store.leafMoorAIRevision, /^[a-f0-9-]{36}$/);
  const panel = extensionPage("sidepanel");
  assert.equal(await request("AI_ENQUEUE_SELECTED", first, { itemIds: ["item"] }, panel), undefined);
  assert.equal(await request("AI_REVIEW_STATE", first, {}, panel), undefined);
  assert.equal(await request("AI_CANCEL", first, { batchId: "batch" }, panel), undefined);
  assert.equal((await request("AI_REVIEW_STATE", first, { itemId: "item" }, panel)).ok, true);
  const detachedPanel = { ...panel, tab: undefined, frameId: undefined, documentId: "panel-doc" };
  let panelOpen = true;
  chrome.runtime.getContexts = async ({ contextTypes, documentUrls, documentIds }) => {
    assert.deepEqual([...contextTypes], ["SIDE_PANEL"]);
    assert.deepEqual([...documentUrls], [detachedPanel.url]);
    if (!panelOpen || (documentIds && documentIds[0] !== "panel-doc")) return [];
    return [{ documentUrl: detachedPanel.url, documentOrigin: detachedPanel.origin }];
  };
  assert.equal((await request("AI_REVIEW_STATE", first, { itemId: "item" }, detachedPanel)).ok, true);
  assert.equal((await request("AI_REVIEW_STATE", first, { itemId: "item" }, { ...detachedPanel, documentId: "outside" })).ok, false);
  const nativePanel = { ...detachedPanel, documentId: undefined };
  assert.equal((await request("AI_REVIEW_STATE", first, { itemId: "item" }, nativePanel)).ok, true);
  assert.equal((await request("AI_REVIEW_STATE", first, { itemId: "item" }, { ...nativePanel, origin: undefined })).ok, false);
  panelOpen = false;
  assert.equal((await request("AI_REVIEW_STATE", first, { itemId: "item" }, nativePanel)).ok, false);
  assert.equal((await request("AI_ENQUEUE_SELECTED", first, { itemIds: ["item"] }, extensionPage("library"))).ok, true);
  assert.deepEqual(reviews.map(({ type }) => type), ["AI_REVIEW_STATE", "AI_REVIEW_STATE", "AI_REVIEW_STATE", "AI_ENQUEUE_SELECTED"]);

  assert.equal((await request("AI_REVIEW_STATE", first, { summaryOnly: true }, panel))?.ok, true);
  assert.equal(await request("AI_REVIEW_STATE", first, { summaryOnly: "true" }, panel), undefined);
  for (const type of ["AI_PREVIEW_QUICK_WRITE", "AI_ENQUEUE_QUICK_WRITE"]) {
    assert.equal(await request(type, first, { itemIds: ["item"] }, panel), undefined);
    assert.equal((await request(type, first, { itemIds: ["item"] }, extensionPage("library")))?.ok, true);
  }
  for (const type of ["AI_QUICK_WRITE", "AI_UNDO_QUICK_WRITE"]) {
    assert.equal(await request(type, first, { batchId: "batch" }, panel), undefined);
    assert.equal(await request(type, first, { itemId: "item" }, { ...panel, origin: "null" }), undefined);
    assert.equal((await request(type, first, { itemId: "item", batchId: "batch" }, panel))?.ok, true);
  }
  assert.equal((await request("AI_UNDO_QUICK_WRITE", first, { batchId: "batch" }, extensionPage("library")))?.ok, true);

  await context.askFolderThenSave({ tabs: [tabs[0], tabs[1], tabs[1], tabs[2]], allowAI: true });
  const aiPicker = opened.at(-1);
  const preview = await request("GET_BATCH_PICKER", aiPicker);
  assert.equal(preview.payload.ai.maxRequests, 1);
  assert.equal(preview.payload.ai.duplicateSkips, 2);
  assert.equal((await request("GET_BATCH_PICKER", aiPicker, {}, { ...source(aiPicker), id: "outside" })).payload.ai, undefined);
  assert.equal((await request("CONFIRM_BATCH_SAVE", aiPicker, { mode: "ai" }, { ...source(aiPicker), origin: "null" })).ok, false);
  assert.equal(staged.length, 0);
  assert.equal((await request("CONFIRM_BATCH_SAVE", aiPicker, { mode: "ai" })).ok, true);
  await awaitRecord(tabs[2].url);
  assert.deepEqual(store.leafMoorItems.map(({ url, projectId }) => [url, projectId]), [
    [tabs[1].url, null], [tabs[2].url, null], [tabs[0].url, "work"]
  ]);
  assert.equal(store.leafMoorItems.find(({ url }) => url === tabs[2].url).aiExcluded, true);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].tab.documentId, "doc-22");
  assert.equal(staged[0].tab.navigationEntryId, "nav-22");
  assert.equal(staged[0].batch.batchId, tokenFrom(aiPicker.url));
  assert.deepEqual({ ...staged[0].batch.policy }, { write: true, classify: true, movePolicy: "suggest" });
  assert.equal(staged[0].batch.total, 1);
  assert.deepEqual(staged[0].batch.approval, { revision: 1, profileId: "tested", generation: staged[0].generation });
  assert.equal(store.leafMoorAIJobs[0].itemId, staged[0].item.id);
  assert.equal(store.leafMoorLastProjectId, "work");

  rejectJobWrite = true;
  const next = { ...tabs[1], id: 33, url: "https://fixture.test/next" };
  assert.equal((await context.quickSave(next)).ok, true);
  assert(store.leafMoorItems.some(({ url }) => url === next.url), "AI 写入失败时照常保存网页");
  assert.equal(store.leafMoorAIJobs[0].itemId, staged[0].item.id, "降级保存保留原有任务");

  await start(tabs[0]);
  const inboxPicker = opened.at(-1);
  const targetId = store.leafMoorItems.find(({ url }) => url === tabs[0].url).id;
  assert.equal((await request("CONFIRM_BATCH_SAVE", inboxPicker, { projectId: null })).ok, true);
  const movedDeadline = Date.now() + 1000;
  while (store.leafMoorItems.find(({ id }) => id === targetId).projectId !== null && Date.now() < movedDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const moved = store.leafMoorItems.find(({ id }) => id === targetId);
  assert.equal(moved.projectId, null, "明确选择等待整理可以移动旧收藏");
  assert.equal(moved.aiRevision, 1);
  await context.runBatchSave({ tabs: [tabs[0]], explicit: true });
  assert.equal(store.leafMoorItems.find(({ id }) => id === targetId).aiRevision, 2, "明确选择同一项目也使旧建议失效");

  await context.setupContextMenus();
  assert(!menus.some(({ id }) => id === "leafmoor-save-all-tabs-ai"));
  store.leafMoorSettings.askFolderOnBatch = false;
  await context.setupContextMenus();
  assert(menus.some(({ id }) => id === "leafmoor-save-all-tabs-ai"));
  const openCount = opened.length;
  const beforeMenuCount = staged.length;
  clickMenu({ menuItemId: "leafmoor-save-all-tabs-ai" }, tabs[1]);
  const popupDeadline = Date.now() + 1000;
  while (opened.length === openCount && Date.now() < popupDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const menuPicker = opened.at(-1);
  assert.equal((await request("GET_BATCH_PICKER", menuPicker)).payload.ai.only, true);
  assert.equal(staged.length, beforeMenuCount, "右键 AI 批量收藏也必须等确认");
  assert.equal((await request("CANCEL_BATCH_SAVE", menuPicker)).cancelled, true);

  const publicRecord = {
    id: "public-youtube", url: "https://youtube.com/watch?v=abcdefghijk",
    title: "Public video", description: "Public description", image: "https://fixture.test/public.png",
    source: "YouTube", projectId: "work", savedAt: 1
  };
  const privateTab = {
    id: 42, windowId: 4, url: publicRecord.url, title: "Private video",
    active: true, incognito: true
  };
  tabs.push(privateTab);
  store.leafMoorItems.push({ ...publicRecord });
  const privacyBefore = staged.length;
  const privateSave = await request("QUICK_SAVE_TAB", first, {
    tabId: privateTab.id, url: privateTab.url, windowId: privateTab.windowId
  }, panel);
  const afterPrivateSave = store.leafMoorItems.find(({ id }) => id === publicRecord.id);
  await start(privateTab);
  const privatePicker = opened.at(-1);
  await request("CONFIRM_BATCH_SAVE", privatePicker, { projectId: null });
  const privateDeadline = Date.now() + 1000;
  while (store.leafMoorItems.find(({ id }) => id === publicRecord.id).projectId !== null && Date.now() < privateDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const afterPrivateBatch = store.leafMoorItems.find(({ id }) => id === publicRecord.id);
  assert.equal(privateSave.duplicated, true);
  assert.equal(privateSave.refreshed, false, "无痕单篇不能更新普通收藏");
  assert.deepEqual(afterPrivateSave, publicRecord);
  assert.deepEqual(afterPrivateBatch, { ...publicRecord, projectId: null, aiRevision: 1 }, "无痕项目选择只能移动普通收藏");
  assert.equal(staged.length, privacyBefore, "无痕重复项不会进入 AI 队列");

  const privateRecord = store.leafMoorItems.find(({ url }) => url === tabs[2].url);
  await context.quickSave({ ...tabs[2], incognito: false });
  assert.equal(store.leafMoorItems.find(({ id }) => id === privateRecord.id).aiExcluded, true, "普通重复收藏不会解除已存条目的隐私排除");

  const excludedTab = { ...privateTab, incognito: false, title: "Excluded alias", url: "https://youtu.be/abcdefghijk" };
  context.LeafMoorAIModel.getConfig = async () => ({
    enabled: true, activeId: "tested", profiles: [{ id: "tested", tested: true }], excludedDomains: ["youtu.be"]
  });
  context.LeafMoorAIModel.blocked = (item, config) => config.excludedDomains.includes(new URL(item.url).hostname);
  const excludedSave = await context.quickSave(excludedTab);
  assert.equal(excludedSave.duplicated, true);
  assert.equal(excludedSave.refreshed, false, "排除域名内容不能借网址别名更新其他域名的收藏");
  assert.deepEqual(store.leafMoorItems.find(({ id }) => id === publicRecord.id), afterPrivateBatch);

  const nextBatchTab = { ...tabs[1], id: 43, url: "https://fixture.test/new-batch-page" };
  await context.askFolderThenSave({ tabs: [nextBatchTab], allowAI: true });
  const stalePicker = opened.at(-1);
  const stalePreview = await request("GET_BATCH_PICKER", stalePicker);
  assert.equal(stalePreview.payload.ai.maxRequests, 1);
  approvalRevision++;
  const stale = await request("CONFIRM_BATCH_SAVE", stalePicker, { mode: "ai" });
  assert.equal(stale.ok, false, "配置变更后旧确认不能启动批次");
  assert.equal(stale.code, "AI_CONFIG_CHANGED");
  assert.match(stale.error, /settings changed/);
  assert.equal(staged.length, privacyBefore);
  await request("GET_BATCH_PICKER", stalePicker);
  rejectJobWrite = true;
  assert.equal((await request("CONFIRM_BATCH_SAVE", stalePicker, { mode: "ai" })).ok, true);
  await awaitRecord(nextBatchTab.url);
  const diagDeadline = Date.now() + 1000;
  while (store.leafMoorDiag?.lastAiSkipped !== 1 && Date.now() < diagDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(store.leafMoorDiag?.lastAiSkipped, 1, "已保存的普通收藏会报告跳过的 AI 任务");

  let autoWrite = true;
  let autoOnSave = true;
  context.LeafMoorAIModel.getConfig = async () => ({
    enabled: true, autoOnSave, autoWrite, activeId: "tested", profiles: [{ id: "tested", tested: true }]
  });
  context.LeafMoorAIModel.blocked = () => false;
  const sample = (id, path) => ({ ...tabs[1], id, windowId: 99, url: `https://fixture.test/${path}` });
  const selectedTab = sample(51, "manual-destination");
  const plainTab = sample(52, "plain-window");
  const excludedWritingTab = { ...sample(59, "excluded-writing"), url: "https://excluded.fixture.test/no-writing" };
  context.LeafMoorAIModel.blocked = ({ url }) => url === excludedWritingTab.url;
  await context.askFolderThenSave({ tabs: [selectedTab, tabs[0], selectedTab, selectedTab, selectedTab, excludedWritingTab], allowAI: true });
  const writingPicker = opened.at(-1);
  const writingPreview = (await request("GET_BATCH_PICKER", writingPicker)).payload.ai;
  assert.equal(writingPreview.writing, true);
  assert.equal(writingPreview.maxRequests, 1);
  assert.equal(writingPreview.duplicateSkips, 4);
  const stagedBefore = staged.length;
  approvalRevision++;
  const staleWriting = await request("CONFIRM_BATCH_SAVE", writingPicker, { mode: "write", projectId: "work" });
  assert.equal(staleWriting.ok, false, "选择项目后的写作仍需匹配确认时的配置");
  assert.equal(staleWriting.code, "AI_CONFIG_CHANGED");
  assert.match(staleWriting.error, /settings changed/);
  assert.equal(staged.length, stagedBefore);
  await request("GET_BATCH_PICKER", writingPicker);
  assert.equal((await request("CONFIRM_BATCH_SAVE", writingPicker, { mode: "write", projectId: "work" })).ok, true);
  await awaitRecord(excludedWritingTab.url);
  assert.equal(staged.length, stagedBefore + 1);
  assert.equal(staged.at(-1).intent, "write-only");
  assert.deepEqual({ ...staged.at(-1).batch.policy }, { write: true, classify: false, movePolicy: "keep" });
  assert.equal(staged.at(-1).item.projectId, "work");
  assert.equal(store.leafMoorItems.find(({ url }) => url === excludedWritingTab.url).projectId, "work");

  await context.askFolderThenSave({ tabs: [plainTab], allowAI: true });
  const oneTabWindowPicker = opened.at(-1);
  assert.equal((await request("GET_BATCH_PICKER", oneTabWindowPicker)).payload.ai.writing, true);
  assert.equal((await request("CONFIRM_BATCH_SAVE", oneTabWindowPicker, { projectId: null })).ok, true);
  await awaitRecord(plainTab.url);
  assert.equal(staged.length, stagedBefore + 1, "只有一页的窗口批次仍需确认 AI");

  store.leafMoorSettings.askFolderOnSingle = true;
  store.leafMoorSettings.askFolderOnSingleOptIn = true;
  const singleTab = sample(53, "single-inbox");
  await context.quickSave(singleTab);
  const singlePicker = opened.at(-1);
  const singlePreview = (await request("GET_BATCH_PICKER", singlePicker)).payload;
  assert.equal(singlePreview.writeSingle, true);
  assert.equal(singlePreview.ai, undefined);
  assert.equal((await request("CONFIRM_BATCH_SAVE", singlePicker, { projectId: null })).ok, true);
  await awaitRecord(singleTab.url);
  assert.equal(staged.at(-1).intent, "write-only");
  assert.equal(staged.at(-1).item.projectId, null, "明确选了等待整理就保持该去向");
  assert.equal(staged.length, stagedBefore + 2);

  const changedTab = sample(61, "single-settings-changed");
  await context.quickSave(changedTab);
  const changedPicker = opened.at(-1);
  assert.equal((await request("GET_BATCH_PICKER", changedPicker)).payload.writeSingle, true);
  autoOnSave = false;
  const staleSingle = await request("CONFIRM_BATCH_SAVE", changedPicker, { projectId: null });
  assert.equal(staleSingle.code, "AI_CONFIG_CHANGED");
  assert.ok(!store.leafMoorItems.some(({ url }) => url === changedTab.url));
  assert.equal(staged.length, stagedBefore + 2);
  assert.equal((await request("GET_BATCH_PICKER", changedPicker)).payload.writeSingle, undefined);
  await request("CONFIRM_BATCH_SAVE", changedPicker, { projectId: null });
  await awaitRecord(changedTab.url);

  autoOnSave = false;
  const manualOnlyTab = sample(60, "manual-only");
  await context.quickSave(manualOnlyTab);
  const manualOnlyPicker = opened.at(-1);
  assert.equal((await request("GET_BATCH_PICKER", manualOnlyPicker)).payload.writeSingle, undefined);
  autoOnSave = true;
  assert.equal((await request("CONFIRM_BATCH_SAVE", manualOnlyPicker, { projectId: "work" })).code, "AI_CONFIG_CHANGED");
  assert.ok(!store.leafMoorItems.some(({ url }) => url === manualOnlyTab.url));
  autoOnSave = false;
  await request("CONFIRM_BATCH_SAVE", manualOnlyPicker, { projectId: "work" });
  await awaitRecord(manualOnlyTab.url);
  assert.equal(staged.length, stagedBefore + 2);
  autoOnSave = true;

  autoWrite = false;
  const disabledTab = sample(54, "single-writing-off");
  await context.quickSave(disabledTab);
  const disabledPicker = opened.at(-1);
  assert.equal((await request("GET_BATCH_PICKER", disabledPicker)).payload.writeSingle, undefined);
  await request("CONFIRM_BATCH_SAVE", disabledPicker, { projectId: "work" });
  await awaitRecord(disabledTab.url);
  assert.equal(staged.length, stagedBefore + 2);

  assert.equal(store.leafMoorItems.find(({ url }) => url === selectedTab.url).aiRevision, undefined,
    "同一批次后续重复标签不会更改新收藏文案或令对应的 AI 任务失效");

  for (const type of ["AI_WRITE_PREVIEW", "AI_WRITE_ADOPT", "AI_WRITE_RESTORE"]) {
    assert.equal(await request(type, first, { itemId: "item" }, extensionPage("settings")), undefined);
    assert.equal(await request(type, first, { itemId: "item" }, { ...panel, id: "outside" }), undefined);
    assert.equal((await request(type, first, { itemId: "item" }, panel)).ok, true);
    assert.equal((await request(type, first, { itemId: "item" }, extensionPage("library"))).ok, true);
  }

  const writing = context.LeafMoorWriting;
  const original = { ...publicRecord, id: "managed-video", url: "https://youtube.com/watch?v=0123456789a", description: "" };
  const adopted = writing.apply(original, { title: "Adopted title", description: "Draft description" }, writing.snapshot(original), { manual: true });
  const restored = writing.restore(adopted, ["description"]);
  store.leafMoorItems.push(restored);
  store.leafMoorSettings.askFolderOnSingle = false;
  const rewritten = await context.quickSave({ ...sample(55, "managed-video"), url: original.url });
  const retained = store.leafMoorItems.find(({ id }) => id === original.id);
  assert.equal(rewritten.duplicated, true);
  assert.equal(retained.title, adopted.title, "重复收藏时保留已采用的标题");
  assert.equal(retained.description, "", "重复收藏时保留已还原的空摘要");
  assert.equal(retained.aiRevision, restored.aiRevision);
  assert.equal(staged.length, stagedBefore + 2);

  autoWrite = true;
  const noPickerTab = { ...sample(56, "window-without-picker"), windowId: 98 };
  tabs.push(noPickerTab);
  const windowsBefore = opened.length;
  assert.equal((await context.saveAllTabsInWindow("menu", noPickerTab.windowId)).ok, true);
  assert.equal(opened.length, windowsBefore);
  assert(store.leafMoorItems.some(({ url }) => url === noPickerTab.url));
  assert.equal(staged.length, stagedBefore + 3, "跳过整窗选择窗口时按自动整理设置准备任务");
  assert.equal(staged.at(-1).intent, "write-only", "保留上次明确选择的项目");
  assert.equal(staged.at(-1).item.projectId, "work");

  const deletedTab = sample(57, "deleted-mid-batch");
  const laterCopy = { ...deletedTab, id: 58 };
  const extract = context.extractTabMetadata;
  context.extractTabMetadata = async (tab) => {
    if (tab.id === laterCopy.id) {
      store.leafMoorItems = store.leafMoorItems.filter(({ url }) => url !== deletedTab.url);
    }
    return extract(tab);
  };
  const deletedBatch = await context.runBatchSave({
    tabs: [deletedTab, deletedTab, deletedTab, deletedTab, laterCopy],
    aiIntent: "organize", aiCandidateUrls: new Set([deletedTab.url]), aiBatch: { batchId: "deleted", total: 1 }
  });
  assert.equal(deletedBatch.ok, true);
  assert(!store.leafMoorItems.some(({ url }) => url === deletedTab.url), "后续重复标签不会还原用户已删除的新收藏");
  assert.equal(staged.length, stagedBefore + 4, "同一已确认网址最多安排一次模型请求");

  context.LeafMoorAIModel.getConfig = async () => ({
    enabled: true, autoOnSave: false, autoWrite: false, autoClassify: false, autoApply: true,
    activeId: "tested", profiles: [{ id: "tested", tested: true }]
  });
  const manualBatchTab = sample(62, "paused-manual-batch");
  await context.askFolderThenSave({ tabs: [manualBatchTab], allowAI: true });
  const manualBatchPicker = opened.at(-1);
  const manualBatchOffer = (await request("GET_BATCH_PICKER", manualBatchPicker)).payload.ai;
  assert.equal(manualBatchOffer.writing, true, "显式拟写不受自动收藏模式限制");
  assert.equal(manualBatchOffer.autoMove, true);
  assert.equal((await request("CONFIRM_BATCH_SAVE", manualBatchPicker, { mode: "ai" })).ok, true);
  await awaitRecord(manualBatchTab.url);
  assert.deepEqual({ ...staged.at(-1).batch.policy }, { write: true, classify: true, movePolicy: "auto" });

  context.LeafMoorAIModel.getConfig = async () => ({ enabled: false, profiles: [] });
  const unavailableBatchTab = sample(63, "unavailable-manual-batch");
  await context.askFolderThenSave({ tabs: [unavailableBatchTab], aiOnly: true, allowAI: true });
  const unavailablePicker = opened.at(-1);
  assert.equal((await request("GET_BATCH_PICKER", unavailablePicker)).payload.ai.maxRequests, 0);
  const noTasksBefore = staged.length;
  assert.equal((await request("CONFIRM_BATCH_SAVE", unavailablePicker, { mode: "plain" })).ok, true);
  await awaitRecord(unavailableBatchTab.url);
  assert.equal(staged.length, noTasksBefore);

  store.leafMoorProjectGroups = [{ id: "research", name: "Research", collapsed: true }];
  store.leafMoorProjects.push(
    { id: "sample", name: "Sample", groupId: "research", pinned: true },
    { id: "archived", name: "Archived", archived: true }
  );
  store.leafMoorRecentProjectIds = ["sample", "archived", "sample", "missing", "work"];
  store.leafMoorLastProjectId = "work";
  const groupedTab = sample(64, "grouped-save");
  await start(groupedTab);
  const groupedPicker = opened.at(-1);
  const grouped = (await request("GET_BATCH_PICKER", groupedPicker)).payload;
  assert.deepEqual(structuredClone(grouped.groups), [{ id: "research", name: "Research" }]);
  assert.deepEqual(structuredClone(grouped.recentProjectIds), ["sample", "work"]);
  assert.deepEqual(structuredClone(grouped.folders.find(({ id }) => id === "sample")), {
    id: "sample", name: "Sample", count: 0, groupId: "research", pinned: true
  });
  assert.equal(grouped.selected, "work", "recent use does not change the remembered default");
  assert.equal((await request("CREATE_PROJECT", groupedPicker, {
    name: "An invalid destination", groupId: "missing"
  })).error, "invalidGroup");
  const { project: created } = await request("CREATE_PROJECT", groupedPicker, {
    name: "From the picker", groupId: "research"
  });
  assert.equal(created.groupId, "research");
  const updatedDestinations = (await request("GET_BATCH_PICKER", groupedPicker, { projectsOnly: true })).payload;
  assert.equal(updatedDestinations.pages, undefined);
  assert.equal(updatedDestinations.ai, undefined);
  assert(updatedDestinations.folders.some(folder => folder.id === created.id));
  assert.equal((await request("CONFIRM_BATCH_SAVE", groupedPicker, { projectId: "research" })).code, "PROJECT_UNAVAILABLE");
  assert.equal((await request("CONFIRM_BATCH_SAVE", groupedPicker, { projectId: created.id })).ok, true);
  await awaitRecord(groupedTab.url);
  assert.equal(store.leafMoorItems.find(({ url }) => url === groupedTab.url).projectId, created.id);
  assert.equal(store.leafMoorLastProjectId, created.id);
  assert.deepEqual(store.leafMoorRecentProjectIds, [created.id, "sample", "work"]);

  rejectItemWrite = true;
  const failedTab = sample(65, "rejected-save");
  assert.equal((await context.runBatchSave({ tabs: [failedTab], explicit: true, projectId: "work" })).ok, false);
  assert(!store.leafMoorItems.some(({ url }) => url === failedTab.url));
  assert.equal(store.leafMoorLastProjectId, created.id);
  assert.deepEqual(store.leafMoorRecentProjectIds, [created.id, "sample", "work"]);

  const itemId = store.leafMoorItems.find(({ url }) => url === groupedTab.url).id;
  await context.mutateItems({ operation: "update", ids: [itemId], patch: { projectId: "work" } });
  assert.deepEqual(store.leafMoorRecentProjectIds, ["work", created.id, "sample"]);
  assert.equal(store.leafMoorLastProjectId, created.id, "moving pages cannot change the default for future saves");
  rejectJobWrite = true;
  const fallbackTab = sample(66, "grouped-save-with-ai-fallback");
  const fallback = await context.runBatchSave({
    tabs: [fallbackTab], explicit: true, projectId: "sample", aiIntent: "write-only",
    aiBatch: { batchId: "fixture-fallback", total: 1 }
  });
  assert.equal(fallback.ok, true);
  assert.equal(store.leafMoorItems.find(({ url }) => url === fallbackTab.url).projectId, "sample");
  assert.equal(store.leafMoorLastProjectId, "sample");
  assert.deepEqual(store.leafMoorRecentProjectIds, ["sample", "work", created.id]);
  await context.updateProject("work", { archived: true });
  assert.deepEqual(store.leafMoorRecentProjectIds, ["sample", created.id]);
  await context.deleteProject(created.id);
  assert.deepEqual(store.leafMoorRecentProjectIds, ["sample"]);
  console.log("PASS 收藏批次独立、扩展窗口校验、重复确认、关闭窗口清理和 AI 保存回退");
})().catch((error) => { console.error(error); process.exitCode = 1; });
