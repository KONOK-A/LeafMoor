// 后台只给已收藏网页注入位置脚本，并用独立键保存 scrollY。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const urlSource = fs.readFileSync(path.join(ROOT, "url-utils.js"), "utf8");
const source = fs.readFileSync(path.join(ROOT, "reading-position-background.js"), "utf8");
const store = {
  leafMoorItems: [{ id: "a", url: "https://example.com/article?utm_source=x", title: "A" }],
  leafMoorReadingPositions: { a: 720, orphan: 400 },
  leafMoorSettings: { language: "en" }
};
const tab = { id: 7, active: true, windowId: 1, url: "https://example.com/article" };
const listeners = { storage: [], runtime: [] };
let tabs = [tab];
const injected = [];
const sent = [];
const reads = [];
const chrome = {
  storage: {
    local: {
      async get(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        reads.push(list);
        return Object.fromEntries(list.map((key) => [key, store[key]]));
      },
      async set(patch) { Object.assign(store, patch); }
    },
    onChanged: { addListener(fn) { listeners.storage.push(fn); } }
  },
  tabs: {
    get: async id => tabs.find(t => t.id === id),
    query: async () => tabs,
    onRemoved: { addListener(fn) { listeners.removed = fn; } },
    onReplaced: { addListener(fn) { listeners.replaced = fn; } },
    sendMessage: async (tabId, message, options) => { sent.push({ tabId, message, options }); },
    onUpdated: { addListener(fn) { listeners.updated = fn; } },
    onActivated: { addListener(fn) { listeners.activated = fn; } }
  },
  scripting: { async executeScript(details) {
    injected.push(details);
    return [{ documentId: "document-7", result: tab.url }];
  } },
  runtime: { onMessage: { addListener(fn) { listeners.runtime.push(fn); } } }
};
let queue = Promise.resolve();
function queueItemWrite(task) {
  const next = queue.then(task);
  queue = next.catch(() => {});
  return next;
}
const sandbox = { chrome, URL, console, Promise, Object, Array, Set, Map, String, Number, Math, queueItemWrite };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(urlSource, sandbox, { filename: "url-utils.js" });
vm.runInContext(source, sandbox, { filename: "reading-position-background.js" });

let failures = 0;
const check = (label, ok, extra = "") => {
  console.log(`${ok ? "✅" : "❌"} ${label}${extra ? `  → ${extra}` : ""}`);
  if (!ok) failures += 1;
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

(async () => {
  const unsaved = { id: 8, url: "https://example.com/unsaved" };
  listeners.updated(unsaved.id, { url: unsaved.url }, unsaved);
  listeners.updated(unsaved.id, { status: "complete" }, unsaved);
  await tick();
  check("未收藏网页的 URL 与加载完成事件只建立一次轻量索引",
    reads.filter(keys => keys.includes("leafMoorItems")).length === 1 &&
    reads.length <= 2 && reads.flat().every(key => ["leafMoorItems", "leafMoorCurrentItem"].includes(key)), JSON.stringify(reads));
  check("未收藏网页不注入、不发送阅读位置", injected.length === 0 && sent.length === 0);

  listeners.updated(tab.id, { status: "complete" }, tab);
  listeners.activated({ tabId: tab.id });
  await tick();
  check("同一收藏文档只注入一次位置脚本", injected.length === 1 && injected[0]?.files?.[0] === "content-reading-position.js", JSON.stringify(injected[0]));
  check("把保存的位置和语言发给网页", sent[0]?.message?.itemId === "a" && sent[0]?.message?.y === 720 && sent[0]?.message?.language === "en", JSON.stringify(sent[0]));
  check("只给实际注入的文档发送位置消息", sent[0]?.options?.documentId === "document-7");

  const sender = { url: tab.url, tab, frameId: 0, documentId: "document-7" };
  const save = (itemId, y, source = sender) => new Promise((resolve) =>
    listeners.runtime[0]({ type: "SAVE_READING_POSITION", itemId, y }, source, resolve));

  await save("a", 965);
  check("后台只保存纵向像素位置", store.leafMoorReadingPositions.a === 965, JSON.stringify(store.leafMoorReadingPositions));
  await save("a", 1100, { ...sender, url: "https://elsewhere.test/another-document" });
  check("其他页面不能更改此收藏的位置", store.leafMoorReadingPositions.a === 965);
  await save("a", 990, { ...sender, url: unsaved.url });
  check("站内路由变化后以同源标签页的新网址验证位置保存", store.leafMoorReadingPositions.a === 990);

  listeners.storage.forEach((fn) => fn({ leafMoorItems: { oldValue: store.leafMoorItems, newValue: [{ ...store.leafMoorItems[0], status: "done" }] } }, "local"));
  await tick();
  check("仅修改阅读状态不会重新初始化当前页面", injected.length === 1 && sent.length === 1);

  listeners.updated(tab.id, { status: "loading" }, tab);
  listeners.updated(tab.id, { status: "complete" }, tab);
  await tick();
  check("同一网址完整重载后重新绑定位置脚本", injected.length === 2);

  check("实际查看收藏后记下当前文章", store.leafMoorCurrentItem === "a");
  const other = { id: 9, windowId: 2, active: true, url: tab.url + "?utm_medium=copy" };
  const library = { id: 10, active: true, url: "chrome-extension://leafmoor/library.html" };
  tabs = [library, other];
  listeners.activated({ tabId: library.id });
  listeners.removed(tab.id);
  await tick();
  check("切回收藏库或关闭重复标签时保留另一窗口仍打开的同一篇", store.leafMoorCurrentItem === "a");
  other.url += "#/different";
  listeners.updated(other.id, { status: "loading", url: other.url }, other);
  await tick();
  check("最后一个匹配标签跳到其他页面即取消标记", store.leafMoorCurrentItem === null);
  check("取消标记保留原阅读位置", store.leafMoorReadingPositions.a === 990);
  tabs = [tab, library];
  listeners.activated({ tabId: tab.id });
  await tick();
  check("重开原网页恢复标记", store.leafMoorCurrentItem === "a");
  tabs = [library];
  listeners.removed(tab.id);
  await tick();
  check("最后一个匹配标签关闭即取消标记", store.leafMoorCurrentItem === null);
  store.leafMoorCurrentItem = "a";
  listeners.activated({ tabId: library.id });
  await tick();
  check("切回收藏库会校正上次遗留的标记", store.leafMoorCurrentItem === null);

  const background = { ...tab, id: 17, active: false };
  tabs = [library, background];
  listeners.updated(background.id, { url: background.url }, background);
  await tick();
  check("只在后台打开的收藏不抢占正在读", store.leafMoorCurrentItem === null);
  listeners.activated({ tabId: background.id });
  await tick();
  const replacement = { ...background, id: 18 };
  tabs = [library, replacement];
  listeners.replaced(replacement.id, background.id);
  await tick();
  check("浏览器替换标签但网址不变时保留标记", store.leafMoorCurrentItem === "a");
  replacement.pendingUrl = replacement.url;
  replacement.url = "https://example.com/unrelated";
  listeners.updated(replacement.id, { url: replacement.url }, replacement);
  await tick();
  check("待跳转地址不能冒充已经打开的收藏", store.leafMoorCurrentItem === null);

  const oldItems = store.leafMoorItems;
  store.leafMoorItems = [];
  listeners.storage.forEach((fn) => fn({ leafMoorItems: { oldValue: oldItems, newValue: [] } }, "local"));
  await tick();
  check("收藏删除后位置记录也会清理", Object.keys(store.leafMoorReadingPositions).length === 0, JSON.stringify(store.leafMoorReadingPositions));

  store.leafMoorCollectionGeneration = "after-clear";
  store.leafMoorItems = oldItems;
  const staleSave = await save("a", 500);
  check("清空后导入同一条目，旧页面不能写回原位置", staleSave?.ok === false && !store.leafMoorReadingPositions.a);

  console.log(failures ? `\n❌ 有 ${failures} 项失败` : "\n🎉 全部通过");
  if (failures) process.exitCode = 1;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
