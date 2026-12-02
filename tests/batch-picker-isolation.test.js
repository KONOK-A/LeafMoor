const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const root = path.resolve(__dirname, "..");
const load = (name) => fs.readFileSync(path.join(root, name), "utf8");
const event = () => ({ addListener() {} });
const store = {
  laterOnItems: [],
  laterOnProjects: [{ id: "work", name: "Personal project" }],
  laterOnSettings: { language: "en" }
};
const session = {};
const createStorage = (data) => ({
  async get(keys) {
    const selected = typeof keys === "string" ? [keys] : keys || Object.keys(data);
    return structuredClone(Object.fromEntries(selected.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]])));
  },
  async set(patch) { Object.assign(data, structuredClone(patch)); },
  async remove(key) { delete data[key]; }
});
const opened = [];
const injected = [];
const tabs = [
  { id: 11, windowId: 1, url: "https://fixture.test/first", title: "First window" },
  { id: 22, windowId: 2, url: "https://fixture.test/second", title: "Second window" }
];
let receive;
let onWindowRemoved;
const chrome = {
  storage: { local: createStorage(store), session: createStorage(session), onChanged: event() },
  alarms: { create() {}, onAlarm: event() },
  contextMenus: { create() {}, removeAll(callback) { callback(); }, onClicked: event() },
  commands: { onCommand: event() },
  runtime: { getURL: (route) => `chrome-extension://fixture/${route}`, onInstalled: event(), onStartup: event(), onMessage: { addListener(listener) { receive = listener; } } },
  tabs: { onUpdated: event(), onRemoved: event(), onCreated: event(), async get(id) { return tabs.find((tab) => tab.id === id); } },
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
if (fs.existsSync(path.join(root, "collection-storage.js"))) vm.runInContext(load("collection-storage.js"), context);
vm.runInContext(load("background.js"), context);
context.extractTabMetadata = async (tab) => ({ ...tab, description: "Fixture summary", image: "https://fixture.test/image.png" });
context.showActionFeedback = async () => {};

const tokenFrom = (url) => new URL(url).hash.slice(1);
const source = (picker) => ({ url: picker.url, frameId: 0, tab: { id: picker.windowId + 100, windowId: picker.windowId } });
const request = (type, picker, patch = {}, sender = source(picker)) => new Promise((resolve) => {
  if (!receive({ type, batchId: tokenFrom(picker.url), ...patch }, sender, resolve)) resolve(undefined);
});
const start = (tab) => context.askFolderThenSave({ tabs: [tab], activeTab: tab });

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
  while (!store.laterOnItems.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(store.laterOnItems.map((item) => [item.url, item.projectId]), [[tabs[0].url, "work"]]);

  await start(tabs[0]);
  const closed = opened.at(-1);
  onWindowRemoved(closed.windowId);
  assert.equal((await request("GET_BATCH_PICKER", closed)).ok, false, "关闭窗口后撤销待处理批次");
  console.log("PASS 收藏批次独立、扩展窗口校验、重复确认和关闭窗口清理");
})().catch((error) => { console.error(error); process.exitCode = 1; });
