const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const urlSource = fs.readFileSync(path.join(ROOT, "url-utils.js"), "utf8");
const navigationSource = fs.readFileSync(path.join(ROOT, "tab-navigation.js"), "utf8");
const librarySource = fs.readFileSync(path.join(ROOT, "library.js"), "utf8");
const sidepanelSource = fs.readFileSync(path.join(ROOT, "sidepanel.js"), "utf8");

const tabs = [
  { id: 1, windowId: 10, active: true, url: "chrome-extension://leafmoor/library.html" },
  { id: 2, windowId: 20, active: false, url: "https://www.example.com/article/?utm_source=mail&a=1#part-3" },
  { id: 3, windowId: 30, active: true, pendingUrl: "https://other.test/reading" }
];
const tabUpdates = [];
const windowUpdates = [];
const context = vm.createContext({
  URL,
  globalThis: {},
  chrome: {
    tabs: {
      query: async () => tabs,
      update: async (id, patch) => { tabUpdates.push({ id, patch }); return { id, ...patch }; }
    },
    windows: {
      update: async (id, patch) => { windowUpdates.push({ id, patch }); return { id, ...patch }; }
    }
  }
});
context.globalThis = context;
vm.runInContext(urlSource, context, { filename: "url-utils.js" });
vm.runInContext(navigationSource, context, { filename: "tab-navigation.js" });

(async () => {
  const sameArticle = "https://www.example.com/article/?a=1#part-3";
  const match = await context.LeafMoorTabs.findOpen(sameArticle);
  assert.strictEqual(match?.id, 2, "应忽略明确的跟踪参数");
  assert.strictEqual(await context.LeafMoorTabs.findOpen("https://example.com/article?a=1"), null, "通用网址保留域名、路径和片段");

  await context.LeafMoorTabs.activate(match);
  assert.strictEqual(JSON.stringify(tabUpdates.at(-1)), JSON.stringify({ id: 2, patch: { active: true } }));
  assert.strictEqual(JSON.stringify(windowUpdates.at(-1)), JSON.stringify({ id: 20, patch: { focused: true } }));

  const pendingMatch = await context.LeafMoorTabs.findOpen("https://other.test/reading");
  assert.strictEqual(pendingMatch?.id, 3, "尚在加载的标签页也应复用");

  const excluded = await context.LeafMoorTabs.findOpen(sameArticle, { excludeTabId: 2 });
  assert.strictEqual(excluded, null, "全屏收藏库可排除自身标签页");

  tabs.push({ id: 6, windowId: 30, url: "https://example.test/leaving", pendingUrl: "https://example.test/arriving" });
  assert.strictEqual(await context.LeafMoorTabs.findOpen("https://example.test/leaving"), null, "跳转中的页面不能按旧网址复用");
  assert.strictEqual((await context.LeafMoorTabs.findOpen("https://example.test/arriving"))?.id, 6, "跳转中的页面按目标网址匹配");

  const update = context.chrome.tabs.update;
  context.chrome.tabs.update = async () => { throw new Error("Tab is closed"); };
  assert.strictEqual(await context.LeafMoorTabs.activate(match), false, "标签关闭时由调用方走兜底");
  context.chrome.tabs.update = update;

  tabs.push({ id: 4, windowId: 10, active: true, url: "https://www.youtube.com/watch?v=ss-ufzKALnI&list=WL&index=23&t=15s" });
  tabs.push({ id: 5, windowId: 20, active: false, url: "https://www.youtube.com/watch?v=SS-ufzKALnI" });
  for (const target of ["https://youtu.be/ss-ufzKALnI?si=shared", "https://www.youtube.com/watch?v=ss-ufzKALnI"]) {
    for (let click = 0; click < 3; click++) {
      const videoTab = await context.LeafMoorTabs.findOpen(target);
      assert.strictEqual(videoTab?.id, 4, "重复点击同一视频应复用当前标签页，忽略时间和播放列表参数");
      await context.LeafMoorTabs.activate(videoTab);
      assert.strictEqual(tabUpdates.at(-1).id, 4);
    }
  }
  assert.strictEqual((await context.LeafMoorTabs.findOpen("https://youtu.be/SS-ufzKALnI"))?.id, 5, "不同视频不能误复用");

  assert.match(librarySource, /LeafMoorTabs\.findOpen\(target, \{ excludeTabId: libraryTabId \}\)/);
  assert.match(sidepanelSource, /LeafMoorTabs\.findOpen\(target\)/);
  console.log("PASS 已打开页面会被复用并聚焦其窗口");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
