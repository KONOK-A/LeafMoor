// 验证单篇收藏的默认直接保存、可选的项目选择窗口及通用通知。
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { webcrypto } = require("crypto");
const { URL } = require("url");

const SOURCE = path.resolve(__dirname, "..", "background.js");
const src = fs.readFileSync(SOURCE, "utf8");
const librarySource = fs.readFileSync(path.resolve(__dirname, "..", "library.js"), "utf8");
const libraryCss = fs.readFileSync(path.resolve(__dirname, "..", "library.css"), "utf8");
const webNoticeCss = fs.readFileSync(path.resolve(__dirname, "..", "translation.css"), "utf8");
const PENDING_KEY = "leafMoorPendingBatch";
const LAST_PROJECT_KEY = "leafMoorLastProjectId";
const FOLDER_ID = "folder-work";
const PAGE_URL = "https://site1.com/article";
const DUP_URL = "https://dup.com/old";

function makeTab(id, url, title, extra = {}) {
  return { id, url, title, favIconUrl: `https://${new URL(url).hostname}/favicon.ico`, windowId: 1, active: true, status: "complete", ...extra };
}
const tab = makeTab(1, PAGE_URL, "单篇文章");

const store = {
  leafMoorItems: [
    { id: "old-1", title: "早就收藏过的一篇", description: "暂无摘要", image: "", favicon: "", source: "dup.com", projectId: null, url: DUP_URL, savedAt: 1, read: false }
  ],
  leafMoorProjects: [{ id: FOLDER_ID, name: "工作", createdAt: 1 }],
  leafMoorSettings: {},
  [LAST_PROJECT_KEY]: FOLDER_ID
};
const session = {};

const pills = [];
const windowsCreated = [];
const runtimeNotices = [];
let failPicker = false;
const bus = {};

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
      async set(obj) { Object.assign(store, obj); },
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
    query: () => Promise.resolve([tab]),
    get: (id) => {
      if (id === tab.id) return Promise.resolve(tab);
      if (id === 2) return Promise.resolve(makeTab(2, DUP_URL, "早就收藏过的一篇"));
      return Promise.reject(new Error("no tab"));
    },
    update: async () => {},
    onUpdated: { addListener() {} },
    onRemoved: { addListener() {} },
    onCreated: { addListener() {} }
  },
  windows: {
    get: async () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    create: async (options) => {
      if (failPicker) throw new Error("Blocked by browser");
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
        pills.push({ tabId, items: options.args[0] });
        return Promise.resolve([{ result: true }]);
      }
      if (!options.files?.includes("content-metadata.js")) return Promise.resolve([{ result: undefined }]);
      const target = tabId === 2 ? { ...tab, url: DUP_URL, title: "早就收藏过的一篇" } : tab;
      return Promise.resolve([{
        result: {
          title: target.title,
          description: `这是 ${target.title} 的摘要`,
          image: `https://img.example.com/${tabId}.jpg`,
          favicon: target.favIconUrl,
          source: new URL(target.url).hostname,
          url: target.url,
          titleFrom: "meta-title",
          imageFrom: "share"
        }
      }]);
    }
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  contextMenus: { removeAll: (cb) => cb && cb(), create() {}, onClicked: { addListener() {} } },
  runtime: {
    getURL: (path) => `chrome-extension://leafmoor/${path}`,
    sendMessage: async (message) => {
      runtimeNotices.push(message);
      return message?.type === "SHOW_LIBRARY_NOTICE" ? { shown: true } : undefined;
    },
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: { addListener(fn) { bus.listener = fn; } }
  },
  commands: { onCommand: { addListener() {} } }
};

// 确认之后后台是异步收藏的，这里等它真正跑完（诊断里的状态会变成「完成」或「失败」）。
async function waitForDone(deadlineMs = 8000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const stage = store.leafMoorDiag?.lastStage;
    if (stage === "完成" || stage === "失败") return stage;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return store.leafMoorDiag?.lastStage;
}

function sendFromPage(message) {
  const picker = windowsCreated.at(-1);
  const panel = message.type === "QUICK_SAVE_TAB";
  const sender = panel
    ? { url: chrome.runtime.getURL("sidepanel.html"), frameId: 0 }
    : { url: picker.url, frameId: 0, tab: { id: picker.id + 100, windowId: picker.id } };
  const batchId = panel ? undefined : new URL(picker.url).hash.slice(1);
  return new Promise((resolve) => {
    const kept = bus.listener({ ...message, batchId }, sender, resolve);
    if (!kept) resolve(undefined);
  });
}

const sandbox = {
  chrome, crypto: webcrypto, URL, AbortController, TextDecoder, setTimeout, clearTimeout, console, Date, Promise, JSON, Set, Map,
  importScripts() {},
  LeafMoorUrl: { normalize(value) { try { const url = new URL(value); url.hash = ""; return url.href.replace(/\/$/, ""); } catch { return String(value || ""); } } }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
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
  // ── 第 0 步：没有存过该字段 → 默认关闭并直接收藏 ────────────
  console.log("── 第 0 步：首次使用默认关闭 ──");
  const defaultResult = await sandbox.quickSave(tab, "shortcut");
  check("没有设置记录时不弹项目选择", !defaultResult?.pending && windowsCreated.length === 0, JSON.stringify(defaultResult));
  check("默认直接收藏进等待整理", store.leafMoorItems.some((i) => i.url === PAGE_URL && !i.projectId));
  check("旧收藏库不重复提示侧栏", pills.every(({ items }) => items.every((item) => !item.guide)) && !store.leafMoorTipSaved);
  store.leafMoorItems = store.leafMoorItems.filter((i) => i.url !== PAGE_URL);
  pills.length = 0;

  // ── 第 1 步：用户明确关闭 → 直接收藏，不弹浮层 ────────────────
  console.log("── 第 1 步：用户明确关闭开关 ──");
  store.leafMoorSettings = { askFolderOnSingle: false };
  await sandbox.quickSave(tab, "shortcut");
  check("没有弹任何浮层、也没开窗口", windowsCreated.length === 0, `浮层 ${windowsCreated.length} / 窗口 ${windowsCreated.length}`);
  const saved = store.leafMoorItems.find((i) => i.url === PAGE_URL);
  check("这一篇被直接收藏了", !!saved, saved ? saved.title : "没找到");
  check("关闭后收进「等待整理」（不带项目）", saved && (saved.projectId || null) === null, `projectId=${JSON.stringify(saved?.projectId)}`);
  check("只弹了一条结果提示", pills.length === 1 && String(pills[0].items[0].text).includes("已添加网页"), pills.map((p) => p.items[0].text).join(" | "));

  // ── 第 2 步：打开开关 → 先弹浮层，此刻不收藏 ──────────────────
  console.log("\n── 第 2 步：打开「收藏单篇前先选项目」──");
  store.leafMoorSettings = { askFolderOnSingle: true, askFolderOnSingleOptIn: true };
  store.leafMoorItems = [{ id: "old-1", title: "早就收藏过的一篇", description: "暂无摘要", image: "", favicon: "", source: "dup.com", projectId: null, url: DUP_URL, savedAt: 1, read: false }];
  pills.length = 0;
  const triggered = await sandbox.quickSave(tab, "shortcut");
  check("进入了「等待选择项目」", triggered?.pending === true && triggered?.tabCount === 1, JSON.stringify(triggered));
  const picker = windowsCreated.at(-1);
  const pickerData = await sendFromPage({ type: "GET_BATCH_PICKER" });
  check("扩展窗口使用独立页面，尚未通知网页", windowsCreated.length === 1 && new URL(picker.url).pathname === "/batch-picker.html" && !pills.length);
  check("此刻还没有真正收藏", !store.leafMoorItems.some((i) => i.url === PAGE_URL), `${store.leafMoorItems.length} 条`);
  check("浮层里只有这一篇", pickerData.payload.pages?.length === 1 && pickerData.payload.pages[0].url === PAGE_URL, `${pickerData.payload.pages?.length} 个页面`);
  check("浮层默认选中上次用过的项目", pickerData.payload.selected === FOLDER_ID, pickerData.payload.selected);
  check("浮层里列出了已有项目和「等待整理」", (pickerData.payload.folders?.length || 0) === 2, (pickerData.payload.folders || []).map((f) => f.name).join(" / "));
  check("这一篇没收藏过，浮层不提示「已收藏过」", pickerData.payload.savedCount === 0, `savedCount=${pickerData.payload.savedCount}`);
  check("这一篇被暂存下来了", Object.values(session[PENDING_KEY] || {})[0]?.tabs?.length === 1, `${Object.values(session[PENDING_KEY] || {})[0]?.tabs?.length} 个`);

  // ── 第 3 步：在浮层里确认 → 收藏进所选项目 ──────────────────
  console.log("\n── 第 3 步：选好项目并确认 ──");
  const reply = await sendFromPage({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  check("确认后立刻收到回执（好让浮层马上关闭）", reply?.ok === true && reply?.tabCount === 1, JSON.stringify(reply));
  await waitForDone();
  const done = store.leafMoorItems.find((i) => i.url === PAGE_URL);
  check("收藏成功，并且带上了所选项目", !!done && done.projectId === FOLDER_ID, `projectId=${done?.projectId}`);
  check("单篇只弹一条提示（没有「开始收藏」「全部完成」）", pills.length === 1, pills.map((p) => p.items[0].text).join(" | "));
  check("网页提示只显示状态", !String(pills[0]?.items?.[0]?.text).includes("单篇文章"), pills[0]?.items?.[0]?.text);
  check("诊断里记下了封面来源（设置页自检不断更）", (store.leafMoorDiag?.lastCoverFrom || "none") !== "none", store.leafMoorDiag?.lastCoverFrom);
  check("记住了这次选的项目", store[LAST_PROJECT_KEY] === FOLDER_ID, store[LAST_PROJECT_KEY]);
  check("待处理批次已清空", session[PENDING_KEY] === undefined);

  // ── 第 4 步：已经收藏过的一篇 → 确认后被搬进所选项目 ────────
  console.log("\n── 第 4 步：收藏已存在的一篇 ──");
  pills.length = 0;
  const dupTab = makeTab(2, DUP_URL, "早就收藏过的一篇");
  await sandbox.quickSave(dupTab, "shortcut");
  const duplicatePicker = await sendFromPage({ type: "GET_BATCH_PICKER" });
  check("浮层提前说明这篇已经收藏过", duplicatePicker.payload.savedCount === 1);
  await sendFromPage({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  await waitForDone();
  const moved = store.leafMoorItems.find((i) => i.url === DUP_URL);
  check("没有新增重复的一条", store.leafMoorItems.filter((i) => i.url === DUP_URL).length === 1, `${store.leafMoorItems.filter((i) => i.url === DUP_URL).length} 条`);
  check("被搬进了所选项目", moved?.projectId === FOLDER_ID, `projectId=${moved?.projectId}`);
  const moveNotice = pills[0]?.items[0]?.text || "";
  check("网页提示只显示移动和更新数量", pills.length === 1 && moveNotice.includes("移动 1 篇") && !/工作|早就收藏过的一篇/.test(moveNotice), moveNotice);

  // ── 第 5 步：浮层里按 Esc 取消 → 什么都不收藏 ─────────────────
  console.log("\n── 第 5 步：取消 ──");
  store.leafMoorItems = [];
  pills.length = 0;
  await sandbox.quickSave(tab, "shortcut");
  const cancelled = await sendFromPage({ type: "CANCEL_BATCH_SAVE" });
  check("取消后清掉了待处理批次", cancelled?.cancelled === true && session[PENDING_KEY] === undefined, JSON.stringify(cancelled));
  check("取消不会收藏任何东西", store.leafMoorItems.length === 0, `${store.leafMoorItems.length} 条`);

  // ── 第 6 步：再关掉开关 → 回到「直接收藏」───────────────────
  console.log("\n── 第 6 步：关掉开关 ──");
  store.leafMoorSettings = { askFolderOnSingle: false };
  const overlayBefore = windowsCreated.length;
  await sandbox.quickSave(tab, "shortcut");
  check("不再弹浮层", windowsCreated.length === overlayBefore, `浮层 +${windowsCreated.length - overlayBefore}`);
  const again = store.leafMoorItems.find((i) => i.url === PAGE_URL);
  check("直接收进「等待整理」", !!again && (again.projectId || null) === null, `projectId=${JSON.stringify(again?.projectId)}`);

  // ── 第 7 步：侧边栏 / 工具栏小窗口里的「收藏」按钮 ────────────
  // 这两个入口以前各自直接写库，会绕过开关；现在统一走后台的 QUICK_SAVE_TAB。
  console.log("\n── 第 7 步：面板里的收藏按钮 ──");
  store.leafMoorItems = [];
  store.leafMoorSettings = { askFolderOnSingle: true, askFolderOnSingleOptIn: true };
  const overlaysBeforePanel = windowsCreated.length;
  const panelPending = await sendFromPage({ type: "QUICK_SAVE_TAB", source: "panel" });
  check("开关打开时，点按钮同样先弹浮层（不直接收藏）", panelPending?.ok === true && panelPending?.pending === true, JSON.stringify(panelPending));
  check("浮层确实弹出来了", windowsCreated.length === overlaysBeforePanel + 1, `浮层 +${windowsCreated.length - overlaysBeforePanel}`);
  check("此刻还没真正收藏", store.leafMoorItems.length === 0, `${store.leafMoorItems.length} 条`);
  await sendFromPage({ type: "CANCEL_BATCH_SAVE" });

  store.leafMoorSettings = { askFolderOnSingle: false };
  const overlaysBeforeDirect = windowsCreated.length;
  const panelDirect = await sendFromPage({ type: "QUICK_SAVE_TAB", source: "panel" });
  check("开关关闭时，点按钮直接收藏", panelDirect?.ok === true && panelDirect?.pending !== true, JSON.stringify(panelDirect));
  check("这时不弹浮层", windowsCreated.length === overlaysBeforeDirect, `浮层 +${windowsCreated.length - overlaysBeforeDirect}`);
  check("结果回传给按钮显示（不是重复的旧收藏）", panelDirect?.duplicated === false, JSON.stringify(panelDirect));
  const fromPanel = store.leafMoorItems.find((i) => i.url === PAGE_URL);
  check("这一篇被收进「等待整理」", !!fromPanel && (fromPanel.projectId || null) === null, `projectId=${JSON.stringify(fromPanel?.projectId)}`);
  check("诊断里记下这次来自面板按钮", store.leafMoorDiag?.lastTrigger === "panel", store.leafMoorDiag?.lastTrigger);

  const badPage = await sendFromPage({ type: "QUICK_SAVE_TAB", source: "panel", tabId: 404 });
  check("页面无法收藏时按钮收到明确的失败原因", badPage?.ok === false && !!badPage?.error, JSON.stringify(badPage));
  const navigated = await sendFromPage({
    type: "QUICK_SAVE_TAB", source: "panel", tabId: tab.id, windowId: tab.windowId, url: "https://site1.com/before"
  });
  const wrongWindow = await sendFromPage({
    type: "QUICK_SAVE_TAB", source: "panel", tabId: tab.id, windowId: 404, url: tab.url
  });
  check("侧栏按下收藏后，已导航或已移到其他窗口的标签不启动收藏",
    navigated?.ok === false && wrongWindow?.ok === false, JSON.stringify({ navigated, wrongWindow }));
  const snapshot = { type: "QUICK_SAVE_TAB", source: "panel", tabId: tab.id, windowId: tab.windowId, url: tab.url };
  tab.active = false;
  const inactive = await sendFromPage(snapshot);
  tab.active = true;
  tab.pendingUrl = "https://site1.com/next";
  const navigating = await sendFromPage(snapshot);
  delete tab.pendingUrl;
  check("侧栏拒绝已失去焦点或正导航到另一地址的预览",
    inactive?.ok === false && navigating?.ok === false, JSON.stringify({ inactive, navigating }));

  // 浏览器拒绝打开选择窗口时，报告失败且不保存该批。
  store.leafMoorSettings = { askFolderOnSingle: true, askFolderOnSingleOptIn: true };
  failPicker = true;
  const windowsBeforeFailure = windowsCreated.length;
  const failed = await sandbox.quickSave(tab, "shortcut");
  failPicker = false;
  check("窗口打开失败后返回明确的错误", failed?.ok === false && failed?.pending === false && !!failed.error);
  check("没有遗留未显示的待处理记录", windowsCreated.length === windowsBeforeFailure && !session[PENDING_KEY]);
  check("网页有通用的重试提示", pills.some((p) => p.items[0].text === "没能打开项目选择窗口，请重试"));

  // ── 第 9 步：在全屏收藏库按 Alt+1，要有页内文字反馈 ─────────
  console.log("\n── 第 9 步：全屏收藏库里的快捷键反馈 ──");
  const noticesBefore = runtimeNotices.length;
  await sandbox.handleCommand("quick-save", {
    id: 88,
    windowId: 1,
    url: "chrome-extension://leafmoor/library.html",
    title: "LeafMoor · 我的收藏"
  });
  const libraryNotice = runtimeNotices.at(-1);
  check("给全屏收藏库发送页内提示", runtimeNotices.length === noticesBefore + 1 && libraryNotice?.type === "SHOW_LIBRARY_NOTICE", JSON.stringify(libraryNotice));
  check("提示说清要先打开想添加的网页", /打开想添加的网页/.test(libraryNotice?.message || "") && /Alt\+1/.test(libraryNotice?.message || ""), libraryNotice?.message);
  check("全屏页用收藏成功通知同款药丸变体", /showToast\([^\n]+3200,\s*"pill"\)/.test(librarySource));
  const pillRule = /\.toast\.pill-toast\s*\{[\s\S]*?\}/.exec(libraryCss)?.[0] || "";
  check("药丸复用右上角位置与圆角样式", /top:\s*18px/.test(pillRule) && /right:\s*18px/.test(pillRule) && /border-radius:\s*999px/.test(pillRule), pillRule.replace(/\s+/g, " ").slice(0, 180));
  const webPillRule = /\.leafmoor-pill\s*\{[^}]*\}/.exec(webNoticeCss)?.[0] || "";
  const libraryCheckRule = /\.toast\.pill-toast::before\s*\{[^}]*\}/.exec(libraryCss)?.[0] || "";
  const webCheckRule = /\.leafmoor-pill::before\s*\{[^}]*\}/.exec(webNoticeCss)?.[0] || "";
  check("全屏与网页通知使用同一墨色背景及成功标记",
    [pillRule, webPillRule].every(rule => /background:\s*#292723\b/.test(rule)) &&
    [libraryCheckRule, webCheckRule].every(rule => /content:\s*"✓"/.test(rule) && /color:\s*#a5d9bb\b/.test(rule)));

  console.log("\n── 第 10 步：首次保存后的侧栏指引 ──");
  store.leafMoorSettings = { language: "en" };
  store.leafMoorItems = [];
  delete store.leafMoorTipSaved;
  await sandbox.quickSave(tab, "menu");
  const firstNotice = pills.at(-1).items[0];
  check("首次保存保留成功反馈，并用当前语言说明工具栏入口",
    firstNotice.text === "Page added" && /browser toolbar/.test(firstNotice.guide?.text) && firstNotice.guide.dismiss === "Dismiss tip");
  check("提示只携带通用文字，看到后记为已提示",
    !JSON.stringify(firstNotice).includes(PAGE_URL) && !JSON.stringify(firstNotice).includes(tab.title) && store.leafMoorTipSaved === true);
  store.leafMoorItems = [];
  await sandbox.quickSave(tab, "shortcut");
  check("已有已提示标记时，即使再次从空库保存也不重复", !pills.at(-1).items[0].guide);
  delete store.leafMoorTipSaved;
  await sandbox.quickSave(tab, "shortcut");
  check("重复收藏不消耗说明机会", !pills.at(-1).items[0].guide && !store.leafMoorTipSaved);

  for (const [label, settings, source, incognito] of [
    ["设置关闭情境提示", { contextualTips: false }, "shortcut", false],
    ["在侧栏点击收藏", {}, "panel", false],
    ["在隐身标签收藏", {}, "shortcut", true]
  ]) {
    store.leafMoorSettings = settings;
    store.leafMoorItems = [];
    tab.incognito = incognito;
    await sandbox.quickSave(tab, source);
    check(label, pills.at(-1).items[0].text === "已添加网页" && !pills.at(-1).items[0].guide && !store.leafMoorTipSaved);
  }
  delete tab.incognito;

  store.leafMoorSettings = { askFolderOnSingle: true, askFolderOnSingleOptIn: true };
  store.leafMoorItems = [];
  store.leafMoorDiag = {};
  const guidedPicker = await sandbox.quickSave(tab, "shortcut");
  check("首次单篇使用选择器时确认前不提示侧栏", guidedPicker.pending && !store.leafMoorTipSaved);
  await sendFromPage({ type: "CONFIRM_BATCH_SAVE", projectId: FOLDER_ID });
  await waitForDone();
  const guidedResult = pills.at(-1).items[0];
  check("项目选择器确认并成功保存后才提示侧栏", guidedResult.text === "新增 1 篇" &&
    /工具栏.*侧栏/.test(guidedResult.guide?.text) && store.leafMoorTipSaved === true);

  console.log(failures === 0 ? "\n全部检查通过 🎉" : `\n有 ${failures} 项失败`);
  if (failures) process.exitCode = 1;
})().catch((error) => {
  console.error("测试脚本自身出错：", error);
  process.exitCode = 1;
});
