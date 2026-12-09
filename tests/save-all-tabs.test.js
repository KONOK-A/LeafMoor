// 运行真实后台，验证独立项目选择窗口、分批收藏和通用网页通知。
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { webcrypto } = require("crypto");
const { URL } = require("url");

const SOURCE = path.resolve(__dirname, "..", "background.js");
const src = fs.readFileSync(SOURCE, "utf8");
const TIMEOUT_MS = Number(/const EXTRACT_TIMEOUT_MS = (\d+)/.exec(src)[1]);

const PENDING_KEY = "leafMoorPendingBatch";
const LAST_PROJECT_KEY = "leafMoorLastProjectId";

const HANG_ID = 3;      // 卡死、永不返回的标签
const DISCARDED_ID = 8; // 休眠标签
const DUP_URL = "https://dup.com/old";
const FOLDER_ID = "folder-work";

function makeTab(id, url, title, extra = {}) {
  return { id, url, title, favIconUrl: `https://${new URL(url).hostname}/favicon.ico`, windowId: 1, active: false, status: "complete", ...extra };
}

const tabs = [
  makeTab(1, "https://site1.com/a", "文章一"),
  makeTab(2, "https://site2.com/b", "文章二"),
  makeTab(HANG_ID, "https://slow.com/hang", "卡死页面"),
  makeTab(4, "https://site4.com/d", "文章四"),
  makeTab(5, DUP_URL, "重复的老文章"),
  makeTab(6, "https://site6.com/f", "文章六"),
  makeTab(7, "https://site7.com/g", "文章七"),
  makeTab(DISCARDED_ID, "https://site8.com/h", "休眠标签", { discarded: true, status: "unloaded" }),
  makeTab(9, "https://site9.com/i", "文章九"),
  makeTab(10, "https://site10.com/j", "没有封面摘要的页面"),
  makeTab(11, "https://site11.com/k", "文章十一"),
  makeTab(12, "https://site12.com/l", "文章十二")
];
tabs[0].active = true;

const store = {
  leafMoorItems: [
    { id: "old-1", title: "重复的老文章", description: "暂无摘要", image: "", favicon: "", source: "dup.com", projectId: null, url: DUP_URL, savedAt: 1, read: false },
    { id: "old-2", title: "无关的老收藏", description: "摘要", image: "https://img/x.jpg", favicon: "", source: "x.com", projectId: null, url: "https://x.com/y", savedAt: 2, read: false }
  ],
  leafMoorProjects: [{ id: FOLDER_ID, name: "工作", createdAt: 1 }],
  leafMoorSettings: {},
  // 上次用过的项目：触发浮层时应该默认选中它。
  [LAST_PROJECT_KEY]: FOLDER_ID
};
const session = {};

const pills = [];         // 收到的药丸通知
const badge = [];         // 角标变化
const windowsCreated = [];
const bus = {};           // 页面 → 后台的消息通道（模拟 chrome.runtime.onMessage）
const extractionLog = [];
let inflight = 0;
let inflightMax = 0;
let itemCommits = 0;

const chrome = {
  storage: {
    local: {
      async get(keys) {
        if (typeof keys === "string") return { [keys]: store[keys] };
        if (Array.isArray(keys)) {
          const out = {};
          keys.forEach((k) => { out[k] = store[k]; });
          return out;
        }
        return { ...store };
      },
      async set(obj) {
        if (Object.hasOwn(obj, "leafMoorItems")) itemCommits++;
        Object.assign(store, obj);
      },
      async remove(key) { delete store[key]; }
    },
    session: {
      async get(keys) {
        if (typeof keys === "string") return { [keys]: session[keys] };
        return { ...session };
      },
      async set(obj) { Object.assign(session, obj); },
      async remove(key) { delete session[key]; }
    },
    onChanged: { addListener() {} }
  },
  tabs: {
    query(filter = {}) {
      if (filter.active && filter.currentWindow) return Promise.resolve(tabs.filter((t) => t.active));
      if (filter.currentWindow) return Promise.resolve(tabs.slice());
      return Promise.resolve([]);
    },
    get: (id) => {
      const tab = tabs.find((t) => t.id === id);
      return tab ? Promise.resolve(tab) : Promise.reject(new Error("no tab"));
    },
    update: async () => {},
    onUpdated: { addListener() {} },
    onRemoved: { addListener() {} },
    onCreated: { addListener() {} }
  },
  windows: {
    get: async () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    create: async (options) => {
      const id = windowsCreated.length + 100;
      windowsCreated.push({ ...options, id });
      return { id };
    },
    remove: async () => {},
    update: async () => {}
  },
  scripting: {
    insertCSS: async () => {},
    executeScript(options) {
      const tabId = options.target?.tabId;
      if (Array.isArray(options.args)) {
        pills.push({ tabId, items: options.args[0], at: Date.now() - start });
        return Promise.resolve([{ result: true }]);
      }
      if (!options.files?.includes("content-metadata.js")) return Promise.resolve([{ result: undefined }]);
      extractionLog.push(tabId);
      inflight += 1;
      inflightMax = Math.max(inflightMax, inflight);
      if (tabId === HANG_ID) {
        setTimeout(() => { inflight -= 1; }, TIMEOUT_MS);
        return new Promise(() => {});
      }
      const tab = tabs.find((t) => t.id === tabId);
      const bare = tabId === 10;
      return new Promise((resolve) => {
        setTimeout(() => {
          inflight -= 1;
          resolve([{
            result: {
              title: tab.title,
              description: bare ? "" : `这是 ${tab.title} 的摘要文字`,
              image: bare ? "" : `https://img.example.com/${tabId}.jpg`,
              favicon: tab.favIconUrl,
              source: new URL(tab.url).hostname,
              url: tab.url
            }
          }]);
        }, 40);
      });
    }
  },
  action: {
    setBadgeText: async ({ text }) => { badge.push(text); },
    setBadgeBackgroundColor: async () => {}
  },
  contextMenus: { removeAll: (cb) => cb && cb(), create() {}, onClicked: { addListener() {} } },
  runtime: {
    getURL: (path) => `chrome-extension://leafmoor/${path}`,
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: { addListener(fn) { bus.listener = fn; } }
  },
  commands: { onCommand: { addListener() {} } }
};

// 模拟「网页里的浮层给后台发消息」：走真正的 onMessage 通道，拿到 sendResponse 的结果。
function sendFromPicker(message) {
  const picker = windowsCreated.at(-1);
  const batchId = new URL(picker.url).hash.slice(1);
  return new Promise((resolve) => {
    const kept = bus.listener({ ...message, batchId }, {
      url: picker.url, frameId: 0, tab: { id: picker.id + 100, windowId: picker.id }
    }, resolve);
    if (!kept) resolve(undefined);
  });
}

// 确认之后后台是异步「一篇一篇」收的，这里等它真正跑完。
// 注意：调用前要先清掉上一次的 lastStage，否则可能一进来就以为是「完成」。
async function waitForBatchDone(deadlineMs = 12000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const stage = store.leafMoorDiag?.lastStage;
    if (stage === "完成" || stage === "失败") return stage;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return store.leafMoorDiag?.lastStage;
}

const sandbox = {
  chrome, crypto: webcrypto, URL, AbortController, TextDecoder, setTimeout, clearTimeout, console, Date, Promise, JSON, Set, Map,
  importScripts() {},
  LeafMoorUrl: { normalize(value) { try { const url = new URL(value); url.hash = ""; return url.href.replace(/\/$/, ""); } catch { return String(value || ""); } } }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const start = Date.now();
vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "collection-storage.js"), "utf8"), sandbox);
vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "ai-save.js"), "utf8"), sandbox);
vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "page-pills.js"), "utf8"), sandbox);
vm.runInContext(src, sandbox, { filename: "background.js" });

let failures = 0;
const check = (label, ok, extra = "") => {
  console.log(`${ok ? "✅" : "❌"} ${label}${extra ? "  → " + extra : ""}`);
  if (!ok) failures += 1;
};

(async () => {
  // ── 第 1 步：触发快捷键，应该只弹窗、不收藏 ──────────────────
  console.log("── 第 1 步：按下快捷键 ──");
  const triggered = await sandbox.saveAllTabsInWindow("shortcut");

  check("触发了「等待选择项目」", triggered?.pending === true, JSON.stringify(triggered));
  check("告诉了这次涉及几个标签页", triggered?.tabCount === 12, `tabCount=${triggered?.tabCount}`);
  check("没有立刻收藏任何东西", store.leafMoorItems.length === 2, `${store.leafMoorItems.length} 条`);
  const picker = windowsCreated[0];
  check("只在扩展自己的窗口显示选择器", windowsCreated.length === 1 && new URL(picker.url).pathname === "/batch-picker.html", picker.url);
  check("打开窗口时尚未向网页发送通知或开始抓取", pills.length === 0 && extractionLog.length === 0);

  const pickerData = await sendFromPicker({ type: "GET_BATCH_PICKER" });
  const folderPayload = pickerData.payload.folders;
  const unfiledRow = folderPayload.find((folder) => folder.id === "");
  const workRow = folderPayload.find((folder) => folder.id === FOLDER_ID);
  check("浮层里列出了「等待整理」和已有项目", !!unfiledRow && !!workRow, folderPayload.map((f) => `${f.name}(${f.count})`).join(" / "));
  check("每个项目都带上了已收藏数量", unfiledRow?.count === 2 && workRow?.count === 0, `等待整理=${unfiledRow?.count} 工作=${workRow?.count}`);
  check("浮层默认选中上次用过的项目", pickerData.payload.selected === FOLDER_ID, `selected=${JSON.stringify(pickerData.payload.selected)}`);
  check("浮层里带上了将要收藏的页面清单", pickerData.payload.pages?.length === 12 && pickerData.payload.pages[0].title === "文章一", `${pickerData.payload.pages?.length} 个页面`);
  check("浮层的主题跟着扩展设置走", pickerData.payload.theme === "light", `theme=${pickerData.payload.theme}`);
  check("提前告诉用户这一批里有几篇已经收藏过", pickerData.payload.savedCount === 1, `savedCount=${pickerData.payload.savedCount}`);

  check("这一批标签页被暂存下来了", Object.values(session[PENDING_KEY] || {})[0]?.tabs?.length === 12, `${Object.values(session[PENDING_KEY] || {})[0]?.tabs?.length} 个`);
  check("暂存里记下了「按键那一刻的活动标签页」", Object.values(session[PENDING_KEY] || {})[0]?.notifySource?.id === 1, `notifyTabId=${Object.values(session[PENDING_KEY] || {})[0]?.notifySource?.id}`);

  // ── 第 2 步：在浮层里选中「工作」并确认（走真实的「页面 → 后台」消息通道）──
  console.log("\n── 第 2 步：选了「工作」项目并确认 ──");
  const beforeCommits = itemCommits;
  const confirmReply = await sendFromPicker({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  check("浮层点确认后立刻收到回执（好让它马上关闭）", confirmReply?.ok === true && confirmReply?.tabCount === 12, JSON.stringify(confirmReply));

  // 回执之后后台才逐篇收藏，这里等它跑完（平时它同时会往网页里弹药丸，我们看最终结果）。
  const deadline = Date.now() + 8000;
  while (store.leafMoorDiag?.lastStage !== "完成" && store.leafMoorDiag?.lastStage !== "失败" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const elapsed = Date.now() - start;

  const items = store.leafMoorItems;
  const addedItems = items.filter((i) => i.url !== "https://x.com/y" && i.id !== "old-1");
  const patched = items.find((i) => i.id === "old-1");
  const diag = store.leafMoorDiag || {};
  const result = { added: diag.lastAdded, duplicated: diag.lastDuplicated, enriched: diag.lastEnriched, degraded: diag.lastDegraded };

  console.log(`耗时 ${elapsed}ms | 结果 ${JSON.stringify(result)}`);
  console.log(`同时在跑的最大数量 ${inflightMax} | 药丸通知 ${pills.length} 条\n`);

  check("新增 11 篇", result.added === 11, `added=${result.added}`);
  check("跳过 1 篇重复", result.duplicated === 1, `duplicated=${result.duplicated}`);
  check("新收藏全部放进了所选项目", addedItems.length === 11 && addedItems.every((i) => i.projectId === FOLDER_ID), `${addedItems.filter((i) => i.projectId === FOLDER_ID).length}/11 带 projectId`);
  check("重复的那条也被移进了所选项目", patched.projectId === FOLDER_ID, `projectId=${patched.projectId}`);
  check("回填了重复那条的封面和摘要", !!patched.image && patched.description !== "暂无摘要", `image=${patched.image ? "有" : "无"}`);
  check("重复那条没有被重复插入（还是原来的 id）", items.filter((i) => i.url === DUP_URL).length === 1, `${items.filter((i) => i.url === DUP_URL).length} 条`);
  check("诊断里记下了搬家数量", diag.lastMoved === 1, `lastMoved=${diag.lastMoved}`);
  check("记住了这次选的项目（下次默认选中）", store[LAST_PROJECT_KEY] === FOLDER_ID, store[LAST_PROJECT_KEY]);
  check("待处理批次已清空（不会重复执行）", session[PENDING_KEY] === undefined);
  check("元数据抓取保持有限并发", inflightMax === 4, `最大并发 ${inflightMax}`);
  check("12 个标签页合并为 3 次收藏写入", itemCommits - beforeCommits === 3, `${itemCommits - beforeCommits} 次写入`);
  check("休眠标签被跳过、没有白等", !extractionLog.includes(DISCARDED_ID));
  check("通知全部发到按键那一刻的活动标签页", pills.every((p) => p.tabId === 1));
  const notices = pills.flatMap((p) => p.items.map((item) => item.text));
  check("旧收藏库的整窗收藏不重复提示侧栏", pills.every(({ items }) => items.every((item) => !item.guide)));
  check("开始、结束和缺少元数据提示仅包含状态与计数", notices.length === 3 && notices[0].includes("12 个标签页") && notices[1].includes("新收藏 11 篇") && notices[1].includes("移动 1 篇") && notices[2].includes("3 篇"), notices.join(" | "));
  check("网页通知不带项目名、其他标签页标题或网址", notices.every((notice) => !notice.includes("工作") && tabs.every((tab) => !notice.includes(tab.title) && !notice.includes(tab.url))), notices.join(" | "));
  check("收藏库新增 11 条、按标签页顺序排列", addedItems.length === 11 && items[0].title === "文章一", `最上面是「${items[0].title}」`);
  check("卡死的页面降级为新收藏（没有丢）", items.some((i) => i.title === "卡死页面"));
  check("未抓全的 3 篇被标记", result.degraded === 3, `degraded=${result.degraded}`);
  check("诊断记录为「完成」", diag.lastStage === "完成", JSON.stringify({ stage: diag.lastStage, added: diag.lastAdded, dup: diag.lastDuplicated }));

  // ── 第 3 步：取消 / 重复触发 / 新建项目 ────────────────────
  console.log("\n── 第 3 步：取消 / 重复触发 / 新建项目 ──");
  await sandbox.saveAllTabsInWindow("menu");
  const before = store.leafMoorItems.length;
  check("再次触发打开一个选择窗口", windowsCreated.length === 2);
  const cancelled = await sendFromPicker({ type: "CANCEL_BATCH_SAVE" });
  check("取消后清掉了待处理批次", cancelled?.cancelled === true && session[PENDING_KEY] === undefined, JSON.stringify(cancelled));
  check("取消不会收藏任何东西", store.leafMoorItems.length === before, `${store.leafMoorItems.length} 条`);
  const again = await sendFromPicker({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  check("没有待处理批次时，确认会被拒绝", again?.ok === false, JSON.stringify(again));

  await sandbox.saveAllTabsInWindow("shortcut");
  const created = await sendFromPicker({ type: "CREATE_PROJECT", name: "  临时收藏  " });
  check("新建项目成功（名称去掉首尾空格）", created?.ok === true && created.project?.name === "临时收藏", JSON.stringify(created?.project));
  check("新项目写进同一份数据、形状一致", (store.leafMoorProjects || []).some((p) => p.id === created.project.id && typeof p.createdAt === "number"), (store.leafMoorProjects || []).map((p) => p.name).join(" / "));
  const sameName = await sendFromPicker({ type: "CREATE_PROJECT", name: "临时收藏" });
  check("同名项目不重复创建、直接选用已有那个", sameName?.project?.id === created.project.id && (store.leafMoorProjects || []).filter((p) => p.name === "临时收藏").length === 1, `同名 ${(store.leafMoorProjects || []).filter((p) => p.name === "临时收藏").length} 个`);
  const emptyName = await sendFromPicker({ type: "CREATE_PROJECT", name: "   " });
  check("空名称会被拒绝", emptyName?.ok === false, JSON.stringify(emptyName));


  // 普通网页和浏览器内部页面都不会承担项目选择界面。
  await sendFromPicker({ type: "CANCEL_BATCH_SAVE" });
  tabs[0].active = false;
  tabs.push(makeTab(20, "chrome://settings", "设置", { active: true }));
  const pickerCount = windowsCreated.length;
  const fromInternal = await sandbox.saveAllTabsInWindow("shortcut");
  check("内部活动页也能打开扩展自己的选择窗口", fromInternal?.pending && windowsCreated.length === pickerCount + 1);
  const internalPayload = await sendFromPicker({ type: "GET_BATCH_PICKER" });
  check("待收藏列表仍只包含 HTTP(S) 网页", internalPayload.payload.pages.length === 12);
  await sendFromPicker({ type: "CANCEL_BATCH_SAVE" });
  tabs.pop();
  tabs[0].active = true;

  // ── 第 5 步：设置里关掉「先选项目」 ──────────────────────
  console.log("\n── 第 5 步：关掉「先选项目」后直接收藏 ──");
  store.leafMoorItems = [];
  store.leafMoorSettings = { askFolderOnBatch: false };
  const createdBefore = windowsCreated.length;
  const pillsBefore5 = pills.length;
  const direct = await sandbox.saveAllTabsInWindow("shortcut");
  check("直接收藏、不再弹浮层、也不再开窗口", windowsCreated.length === createdBefore && direct.pending !== true, JSON.stringify(direct));
  check("仍然全部放进上次用过的项目", store.leafMoorItems.length === 12 && store.leafMoorItems.every((i) => i.projectId === FOLDER_ID), `${store.leafMoorItems.filter((i) => i.projectId === FOLDER_ID).length}/12`);
  const batchGuides = pills.slice(pillsBefore5).flatMap(({ items }) => items.filter((item) => item.guide));
  check("首次整窗收藏只在成功总结上提示一次", batchGuides.length === 1 && /新收藏 12 篇/.test(batchGuides[0].text) &&
    /工具栏.*侧栏/.test(batchGuides[0].guide.text) && store.leafMoorTipSaved === true);

  // ── 第 6 步：无选择器的批量重复收藏只能补元数据 ──
  console.log("\n── 第 6 步：未明确选择项目时，已收藏的链接保留归属 ──");
  const before6 = store.leafMoorItems.length;
  const pillsBefore6 = pills.length;
  store[LAST_PROJECT_KEY] = ""; // 这次「上次用过的项目」是空的 → 目标为「等待整理」
  await sandbox.saveAllTabsInWindow("shortcut");
  const diag6 = store.leafMoorDiag || {};
  check("一条也没新增（12 篇都已在库里）", diag6.lastAdded === 0 && store.leafMoorItems.length === before6, `added=${diag6.lastAdded} / ${store.leafMoorItems.length} 条`);
  check("12 篇都留在「工作」", store.leafMoorItems.every((i) => i.projectId === FOLDER_ID), `仍在「工作」的 ${store.leafMoorItems.filter((i) => i.projectId === FOLDER_ID).length} 篇`);
  check("原记录没有被复制成两条", store.leafMoorItems.length === 12, `${store.leafMoorItems.length} 条`);
  check("诊断里没有搬家", diag6.lastMoved === 0, `lastMoved=${diag6.lastMoved}`);

  const pills6 = pills.slice(pillsBefore6).map((p) => p.items[0]);
  check("一次总结报告重复数量，避免逐篇通知", pills6.filter((p) => p.text.includes("12 篇已收藏过")).length === 1);

  // 项目确认前失效时保留批次，确认后失效时保存剩余网页。
  console.log("\n── 第 7 步：项目失效时重选或保留确认后的收藏 ──");
  store.leafMoorItems = [{ ...store.leafMoorItems.find((item) => item.url === DUP_URL), projectId: "other-project" }];
  store.leafMoorSettings = {}; // 重新打开「先选项目」
  store.leafMoorProjects = [{ id: FOLDER_ID, name: "工作", createdAt: 1 }];
  store.leafMoorDiag = {};
  await sandbox.saveAllTabsInWindow("shortcut");
  const freshPicker = await sendFromPicker({ type: "GET_BATCH_PICKER" });
  check("选择窗口显示已有的一条重复收藏", freshPicker.payload.savedCount === 1);
  store.leafMoorProjects = []; // 模拟：用户在这期间把「工作」删了
  const rejected = await sendFromPicker({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  check("确认时已失效的项目要求重选", rejected?.code === "PROJECT_UNAVAILABLE");
  check("重选前不启动收藏", store.leafMoorItems.length === 1 && !!session[PENDING_KEY]);
  store.leafMoorProjects = [{ id: FOLDER_ID, name: "工作", createdAt: 1 }];
  const confirmed = await sendFromPicker({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  check("选择仍存在的项目后开始收藏", confirmed?.ok === true);
  store.leafMoorProjects = []; // 确认后、元数据提取前项目失效。
  await waitForBatchDone();
  check("项目已经不存在时，新收藏退回「等待整理」",
    store.leafMoorItems.length === 12 && store.leafMoorItems.filter((item) => item.url !== DUP_URL).every((item) => item.projectId === null));
  check("项目已经不存在时，重复条目保留原归属",
    store.leafMoorItems.find((item) => item.url === DUP_URL).projectId === "other-project");
  check("也不会再把它记成「上次用过的项目」", !store[LAST_PROJECT_KEY], JSON.stringify(store[LAST_PROJECT_KEY]));
  check("告知用户新收藏进入等待整理", pills.some(({ items }) =>
    items.some(({ text }) => text.includes("原项目不在了，已把 11 篇新网页存进「等待整理」。"))));

  console.log(failures === 0 ? "\n全部检查通过 🎉" : `\n有 ${failures} 项失败`);
  if (failures) process.exitCode = 1;
})().catch((error) => {
  console.error("测试脚本自身出错：", error);
  process.exitCode = 1;
});

// 说明：最后一步依赖「设置里 askFolderOnBatch 为 false」，这里在跑之前改一下。
