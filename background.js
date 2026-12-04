importScripts(
  "database-upgrade.js", "storage-upgrade.js", "storage.js",
  "url-utils.js", "bilibili.js", "github-page.js", "youtube-page.js", "site-content.js",
  "page-content.js", "ai-writing.js", "collection-storage.js", "reading-position-background.js",
  "x-post.js", "x-post-save.js", "collection-backup.js", "tab-pack-background.js",
  "ai-model.js", "ai-body.js", "captions.js", "material-cache.js", "materials.js",
  "ai-jobs.js", "deep-summary.js", "refresh.js", "ai-router.js", "ai-save.js", "page-pills.js"
);
const workerStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
const normalizeUrl = LeafMoorUrl.normalize;

const STORAGE_KEY = "leafMoorItems";
const COLLECTION_GENERATION_KEY = "leafMoorCollectionGeneration";
const PROJECTS_KEY = "leafMoorProjects";
const SETTINGS_KEY = "leafMoorSettings";
const CURRENT_ITEM_KEY = "leafMoorCurrentItem";
async function usesEnglish() {
  try { return (await workerStore.get(SETTINGS_KEY))[SETTINGS_KEY]?.language === "en"; }
  catch { return false; }
}
// 收藏卡片的自定义顺序（全屏 / 侧栏共用）：清掉收藏时也要把顺序里的 id 一并去掉。
const ORDER_KEY = "leafMoorOrder";
// 用户自己上传的封面（体积大）：单独一个键存放 { 收藏 id: dataURL }，
// 收藏条目里只记 local://<id> 指针；清除过期收藏时要把对应封面也删掉。
const COVERS_KEY = "leafMoorCovers";
// 待处理的收藏批次只在当前浏览器会话保留。
const PENDING_KEY = "leafMoorPendingBatch";
// 上次用过的项目：下次弹窗时默认选中它。
const LAST_PROJECT_KEY = "leafMoorLastProjectId";

// translation.css 只需给每个标签页注入一次，避免反复收藏时堆叠重复样式表。
const injectedCssTabs = new Set();
async function ensureTranslationCss(tabId) {
  if (!tabId || injectedCssTabs.has(tabId)) return;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["translation.css"] });
    injectedCssTabs.add(tabId);
  } catch {
    // 页面受保护或已关闭，忽略即可。
  }
}

// 页面跳转后注入的样式会失效、标签关闭后记录也没意义，这里及时清掉标记，
// 保证下次提示时样式能重新注入（否则药丸会变成没有样式的裸文本）。
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  globalThis.LeafMoorTabPacks?.onTabUpdated(tabId, changeInfo);
  if (changeInfo.status === "loading" || typeof changeInfo.url === "string") {
    injectedCssTabs.delete(tabId);
    pendingMetadataPreviews.delete(tabId);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  globalThis.LeafMoorTabPacks?.onTabRemoved(tabId);
  injectedCssTabs.delete(tabId);
  pendingMetadataPreviews.delete(tabId);
});

// ── 工具栏图标反馈 ──────────────────────────────────────────
// 品牌图标保持干净，不再常驻显示“当前网页已收藏”的 ✓；只有用户主动收藏时的
// 进度或错误会短暂出现，结束后恢复无角标的默认状态。
let actionFeedbackTimer = null;
let actionFeedbackUntil = 0;

async function resetActionAppearance() {
  if (Date.now() < actionFeedbackUntil) return;
  const en = await usesEnglish();
  const baseTitle = en ? "Open the LeafMoor side panel" : "打开 LeafMoor 侧栏";
  await chrome.action?.setBadgeText?.({ text: "" });
  await chrome.action?.setTitle?.({ title: baseTitle });
}

async function showActionFeedback(text, color, duration, title) {
  actionFeedbackUntil = Date.now() + duration;
  clearTimeout(actionFeedbackTimer);
  await chrome.action?.setBadgeText?.({ text });
  await chrome.action?.setBadgeBackgroundColor?.({ color });
  if (title) {
    try { await chrome.action?.setTitle?.({ title }); } catch {}
  }
  actionFeedbackTimer = setTimeout(() => {
    actionFeedbackUntil = 0;
    resetActionAppearance().catch(() => {});
  }, duration);
}

resetActionAppearance().catch(() => {});

// ── 地址栏搜索：输入 `lo` + 空格后直接查 LeafMoor ─────────────
function escapeOmniboxText(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function omniboxMatches(items, projects, text) {
  const words = String(text || "").trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const projectNames = new Map((projects || []).map((project) => [project.id, project.name]));
  return (items || [])
    .filter((item) => item.kind !== "tabs" && isWebUrl(item.url) && !(projects || []).some((project) => project.id === item.projectId && project.archived))
    .map((item) => {
      const title = String(item.title || item.url || "");
      const project = projectNames.get(item.projectId) || "";
      const originalTitle = item.aiWriting?.title ? globalThis.LeafMoorWriting?.original(item, "title") || "" : "";
      const description = globalThis.LeafMoorWriting?.description?.(item) ?? item.description ?? "";
      const haystack = `${title} ${originalTitle} ${description} ${item.source || ""} ${item.url || ""} ${project}`.toLocaleLowerCase();
      if (words.some((word) => !haystack.includes(word))) return null;
      const loweredTitle = title.toLocaleLowerCase();
      const phrase = words.join(" ");
      const score = !words.length ? 0
        : loweredTitle.startsWith(phrase) ? 4
          : loweredTitle.includes(phrase) ? 3
            : words.every((word) => loweredTitle.includes(word)) ? 2 : 1;
      return { item, project, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || Number(b.item.savedAt || 0) - Number(a.item.savedAt || 0))
    .slice(0, 5);
}

async function setOmniboxDefault(text = "") {
  if (!chrome.omnibox?.setDefaultSuggestion) return;
  const en = await usesEnglish();
  const value = escapeOmniboxText(String(text || "").trim());
  const description = value
    ? (en ? `Search LeafMoor for <match>${value}</match>` : `在 LeafMoor 中搜索 <match>${value}</match>`)
    : (en ? "Search your LeafMoor pages" : "搜索 LeafMoor 网页");
  await chrome.omnibox.setDefaultSuggestion({ description }).catch(() => {});
}

let omniboxGeneration = 0;
chrome.omnibox?.onInputStarted?.addListener(() => { setOmniboxDefault().catch(() => {}); });
chrome.omnibox?.onInputChanged?.addListener((text, suggest) => {
  const generation = ++omniboxGeneration;
  Promise.all([
    workerStore.get([STORAGE_KEY, PROJECTS_KEY]),
    usesEnglish(),
    setOmniboxDefault(text)
  ]).then(([stored, en]) => {
    if (generation !== omniboxGeneration) return;
    const inbox = en ? "Inbox" : "等待整理";
    const suggestions = omniboxMatches(stored[STORAGE_KEY] || [], stored[PROJECTS_KEY] || [], text).map(({ item, project }) => ({
      content: item.url,
      description: `<match>${escapeOmniboxText(String(item.title || item.url).slice(0, 100))}</match> <dim>— ${escapeOmniboxText(project || inbox)} · ${escapeOmniboxText(item.source || "")}</dim>`
    }));
    suggest(suggestions);
  }).catch(() => suggest([]));
});

async function openFromOmnibox(url, disposition) {
  if (disposition === "newForegroundTab" || disposition === "newBackgroundTab") {
    await chrome.tabs.create({ url, active: disposition === "newForegroundTab" });
    return;
  }
  try { await chrome.tabs.update({ url }); }
  catch { await chrome.tabs.create({ url }); }
}

chrome.omnibox?.onInputEntered?.addListener((text, disposition) => {
  (async () => {
    const value = String(text || "").trim();
    if (isWebUrl(value)) {
      const stored = await workerStore.get(STORAGE_KEY);
      const item = (stored[STORAGE_KEY] || []).find((entry) => entry.kind !== "tabs" && normalizeUrl(entry.url) === normalizeUrl(value));
      if (item && isWebUrl(item.url)) {
        await workerStore.set({ [CURRENT_ITEM_KEY]: item.id });
        await openFromOmnibox(item.url, disposition);
        return;
      }
    }
    const url = new URL(chrome.runtime.getURL("library.html"));
    if (value) url.searchParams.set("q", value);
    url.searchParams.set("from", "omnibox");
    await openFromOmnibox(url.href, disposition);
  })().catch(() => {});
});

// ── 诊断记录 ────────────────────────────────────────────────
// 快捷键有可能被 macOS 或其他软件半路截走，导致「按了没反应」。
// 这里把「是否收到按键 / 执行结果 / 报错」记到本地，设置页会展示出来，
// 一眼就能判断到底是按键没到达扩展，还是扩展执行时出错了。
const DIAG_KEY = "leafMoorDiag";
function recordDiag(patch, expectedGeneration) {
  return queueItemWrite(async () => {
    const keys = expectedGeneration === undefined ? [DIAG_KEY] : [DIAG_KEY, COLLECTION_GENERATION_KEY];
    const stored = await workerStore.get(keys);
    if (expectedGeneration !== undefined && (stored[COLLECTION_GENERATION_KEY] ?? 0) !== expectedGeneration) return;
    await workerStore.set({ [DIAG_KEY]: { ...(stored[DIAG_KEY] || {}), ...patch } });
  }).catch(() => {});
}

// ── 右键菜单：不依赖快捷键的备用入口 ────────────────────────
// 快捷键只在「扩展首次安装」时由 Chrome 绑定，且可能被系统占用；
// 右键菜单任何时候都能用，作为兜底。
const MENU_SAVE_ALL = "leafmoor-save-all-tabs";
const MENU_SAVE_ALL_AI = "leafmoor-save-all-tabs-ai";
const MENU_SAVE_PAGE = "leafmoor-save-page";
const MENU_SAVE_TAB_PACK = "leafmoor-save-tab-pack";
let contextMenuRefresh = Promise.resolve();

function setupContextMenus() {
  // onStartup / onInstalled / 设置变更可能同时触发刷新；串行执行 removeAll → create，
  // 避免两个回调交错后创建出 duplicate id。每次 create 都消费 lastError，
  // 防止 Chrome 把竞态错误冒泡成「Unchecked runtime.lastError」。
  contextMenuRefresh = contextMenuRefresh.catch(() => {}).then(async () => {
    const stored = await workerStore.get(SETTINGS_KEY).catch(() => ({}));
    const language = stored[SETTINGS_KEY]?.language === "en" ? "en" : "zh-CN";
    const titles = language === "en"
      ? { page: "Add this page to LeafMoor", all: "Add all tabs in this window to LeafMoor", pack: "Save window as a tab pack" }
      : { page: "添加此页面到 LeafMoor", all: "添加本窗口所有标签页到 LeafMoor", pack: "打包本窗口标签页" };
    await new Promise((resolve) => {
      try {
        chrome.contextMenus.removeAll(() => {
          void chrome.runtime.lastError;
          resolve();
        });
      } catch {
        resolve();
      }
    });
    const create = (options) => {
      try {
        chrome.contextMenus.create(options, () => { void chrome.runtime.lastError; });
      } catch {
        // 菜单已存在或权限未就绪时忽略。
      }
    };
    create({ id: MENU_SAVE_PAGE, title: titles.page, contexts: ["page", "action"] });
    create({ id: MENU_SAVE_ALL, title: titles.all, contexts: ["page", "action"] });
    if (stored[SETTINGS_KEY]?.askFolderOnBatch === false && await globalThis.LeafMoorAIRouter?.isReady()) {
      const title = language === "en" ? "Add and organize all tabs with AI" : "添加本窗口所有标签页并用 AI 整理";
      create({ id: MENU_SAVE_ALL_AI, title, contexts: ["page", "action"] });
    }
    create({ id: MENU_SAVE_TAB_PACK, title: titles.pack, contexts: ["page", "action"] });
  });
  return contextMenuRefresh;
}

// Chrome 与 Edge 共用 Side Panel API。manifest 里不再绑定 default_popup，
// 再显式开启 openPanelOnActionClick，工具栏图标便会在两端直接切换 LeafMoor 侧栏。
// 该偏好由浏览器保存；service worker 冷启动、浏览器启动和扩展升级时都重新确认一次，
// 避免 Edge 更新、扩展重新加载或浏览器同步后退回默认的“图标无动作”。
async function setupSidePanelAction() {
  if (typeof chrome.sidePanel?.setPanelBehavior !== "function") return false;
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    return true;
  } catch {
    return false;
  }
}

setupContextMenus();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes[SETTINGS_KEY] || changes.leafMoorAIRevision)) setupContextMenus();
});
setupSidePanelAction();
chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  setupSidePanelAction();
});
chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
  setupSidePanelAction();
});

// ── 自动清除过期的「已读」收藏 ────────────────────────────────
// 默认关闭。开启后，从「标为已读的那一天」起算，超过设定天数就自动删掉。
const CLEAN_ALARM = "leafMoorAutoClean";
// 定时跑：服务worker 会被浏览器回收，用 alarms 才能在后台稳定触发。
// 每 12 小时扫一次（粒度足够，删除时间差半天不影响体验）。
if (chrome.alarms) {
  chrome.alarms.onAlarm?.addListener((alarm) => {
    if (alarm?.name === CLEAN_ALARM) purgeExpiredItems().catch(() => {});
  });
  chrome.alarms.create?.(CLEAN_ALARM, { delayInMinutes: 2, periodInMinutes: 720 });
}
// 扩展启动 / service worker 每次被唤醒时也顺手扫一遍。
purgeExpiredItems().catch(() => {});
// 开启自动清除或调整天数后立即生效（不用等下一次定时）。
chrome.storage.onChanged?.addListener((changes, area) => {
  const change = area === "local" && changes[SETTINGS_KEY];
  if (!change) return;
  const previous = change.oldValue || {};
  const next = change.newValue || {};
  if (next.autoCleanEnabled === true && (previous.autoCleanEnabled !== true || previous.autoCleanDays !== next.autoCleanDays)) {
    purgeExpiredItems().catch(() => {});
  }
  if (previous.language !== next.language) resetActionAppearance().catch(() => {});
});

// ── 新标签页劫持（已移除）──
// 曾经支持「把新标签页换成 LeafMoor 全屏收藏墙」（设置项 newTabPage + onCreated 监听），
// 现已下线：新标签恢复浏览器默认行为，不再有任何劫持。

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_SAVE_ALL) {
    saveAllTabsInWindow("menu", tab?.windowId).catch((error) => reportFailure(error));
  } else if (info.menuItemId === MENU_SAVE_ALL_AI) {
    saveAllTabsInWindow("menu", tab?.windowId, { aiOnly: true }).catch((error) => reportFailure(error));
  } else if (info.menuItemId === MENU_SAVE_PAGE && tab?.id) {
    quickSave(tab, "menu").catch((error) => reportFailure(error));
  } else if (info.menuItemId === MENU_SAVE_TAB_PACK) {
    globalThis.LeafMoorTabPacks?.open(tab?.windowId).catch(() => showActionError());
  }
});

// 工具栏图标的左键行为由上面的 setPanelBehavior 交给浏览器原生处理：
// 点击直接打开 / 聚焦 LeafMoor 侧栏，不再经过缩略图 popup。

// 一次性迁移（1.14.0）：清掉旧版本保存的网页正文字段。
// 不依赖 onInstalled —— 因为「重新加载扩展」不会触发 onInstalled，
// 这里放在脚本启动时执行，并用标记位保证只真正清理一次。
ensureLegacyCleanup().catch(() => {});
globalThis.LeafMoorMaterials?.prune().catch(() => {});
void globalThis.LeafMoorDeep?.wake();
void globalThis.LeafMoorRefresh?.wake();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return;
  if (message.type === "LEAFMOOR_STORAGE_READY") {
    if (_sender?.id !== chrome.runtime.id) return;
    globalThis.LeafMoorStorage.ready().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message.type.startsWith("AI_") || message.type.startsWith("REFRESH_")) {
    return globalThis.LeafMoorAIRouter?.handleMessage(message, _sender, sendResponse);
  }
  if (globalThis.LeafMoorTabPacks?.handleMessage(message, _sender, sendResponse)) return true;
  const page = _sender?.url?.split(/[?#]/, 1)[0];
  const handlers = {
    MUTATE_ITEMS: () => mutateItems(message),
    DELETE_PROJECT: () => deleteProject(message.id),
    UPDATE_PROJECT: () => updateProject(message.id, message.patch),
    REORDER_PROJECTS: () => reorderProjects(message.ids),
    TOGGLE_PROJECT_PIN: () => toggleProjectPin(message.id),
    ORDER_ITEMS: () => updateItemOrder(message.scope, message.ids),
    MIGRATE_COLLECTION: () => migrateCollectionItems(message.withDates === true),
    CLEAR_COLLECTION: () => clearCollection(),
    UPDATE_SETTINGS: () => updateCollectionSettings(message.patch)
  };
  if (Object.hasOwn(handlers, message?.type)) {
    const allowed = message.type === "CLEAR_COLLECTION"
      ? page === chrome.runtime.getURL("settings.html")
      : (message.type === "UPDATE_SETTINGS" && page === chrome.runtime.getURL("settings.html"))
        || page === chrome.runtime.getURL("library.html")
        || (page === chrome.runtime.getURL("sidepanel.html")
          && ["MUTATE_ITEMS", "MIGRATE_COLLECTION", "ORDER_ITEMS"].includes(message.type));
    if (!allowed) return;
    Promise.resolve().then(handlers[message.type])
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === "IMPORT_COLLECTION_BACKUP") {
    LeafMoorCollectionBackup.importFile(message, _sender)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: "backup-write-failed" }));
    return true;
  }
  if (message.type === "OPEN_LIBRARY") {
    if (page !== chrome.runtime.getURL("sidepanel.html")) return;
    openLibrary(message.context)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  // 「选择项目」窗口点了确认：先回执让它马上关闭，再在后台继续收藏。
  if (message.type === "GET_BATCH_PICKER") {
    getBatchPicker(message.batchId, _sender).then(sendResponse)
      .catch(() => pickerUnavailable().then(sendResponse));
    return true;
  }
  if (message.type === "CONFIRM_BATCH_SAVE") {
    let replied = false;
    const reply = (payload) => {
      if (replied) return;
      replied = true;
      try {
        sendResponse(payload);
      } catch {
        // 窗口已经关掉时端口可能已断开，忽略即可。
      }
    };
    confirmBatchSave(message.batchId, _sender, message, reply)
      .then((result) => reply(result && result.ok === false ? result : { ok: true }))
      .catch((error) => reply({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message.type === "CANCEL_BATCH_SAVE") {
    cancelPendingBatch(message.batchId, _sender)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  // 确认窗口和收藏库共用后台的项目写入流程。
  if (message.type === "CREATE_PROJECT") {
    (async () => {
      const libraryUrl = chrome.runtime.getURL("library.html");
      if (_sender?.url?.split(/[?#]/)[0] !== libraryUrl &&
          !await queueItemWrite(() => getPendingBatch(message.batchId, _sender))) {
        return pickerUnavailable();
      }
      return createProject(message.name);
    })().then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  // 侧栏预览只读取已加载的文档。主动收藏另行补全缺失的元数据。
  if (message.type === "EXTRACT_METADATA") {
    if (page !== chrome.runtime.getURL("sidepanel.html")) return;
    extractTabMetadataById(message.tabId, message.url)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  // 侧边栏 / 工具栏小窗口里的「收藏当前网页」按钮。
  // 交给后台统一处理，这样它们和快捷键走的是同一条链路——
  // 开启「收藏单篇前先选项目」后，按钮也会打开项目选择窗口。
  if (message.type === "QUICK_SAVE_TAB") {
    if (page !== chrome.runtime.getURL("sidepanel.html")) return;
    (async () => {
      try {
        const tab = message.tabId
          ? await chrome.tabs.get(message.tabId).catch(() => null)
          : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        const hasSnapshot = message.url !== undefined || message.windowId !== undefined;
        const matchesSnapshot = !hasSnapshot || (message.tabId === tab?.id && tab.active === true &&
          message.url === tab.url && message.windowId === tab.windowId &&
          (!tab.pendingUrl || tab.pendingUrl === tab.url));
        if (!tab?.id || !isWebUrl(tab.url) || !matchesSnapshot) {
          sendResponse({ ok: false, error: (await usesEnglish()) ? "The current page can’t be added" : "当前页面无法添加" });
          return;
        }
        const result = await quickSave(tab, message.source || "panel");
        // pending 表示项目选择窗口已经打开，收藏会在用户确认后开始。
        sendResponse({ ok: true, ...(result || {}) });
      } catch (error) {
        sendResponse({ ok: false, error: String(error?.message || error) });
      }
    })();
    return true;
  }
});

// 快捷键触发：先记一笔「确实收到了按键」，再执行。
// 这样即使后面执行失败，也能在设置页看出按键有没有到达扩展。
chrome.commands.onCommand.addListener((command, tab) => {
  (async () => {
    await recordDiag({ lastCommand: command, lastTrigger: "shortcut", lastCommandAt: Date.now() });
    try {
      await handleCommand(command, tab);
    } catch (error) {
      await reportFailure(error);
    }
  })();
});

async function handleCommand(command, commandTab) {
  // 「收藏当前窗口所有标签页」不依赖当前激活页是否为网页，单独处理。
  if (command === "save-all-tabs") {
    await saveAllTabsInWindow("shortcut", commandTab?.windowId);
    return;
  }

  const tab = commandTab?.id
    ? commandTab
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

  if (!tab?.id || !isWebUrl(tab.url)) {
    // 在 LeafMoor 全屏收藏库里按 Alt+1 时，不能只在工具栏图标上挂一个「!」：
    // 页面本身已有 toast，就把“为什么不能收藏”直接说在人眼正在看的地方。
    // Chrome 设置页等其它受保护页面收不到扩展页消息，仍保留角标兜底。
    const explained = await showLibraryCommandNotice(tab, command);
    if (!explained) await showActionError();
    return;
  }

  if (command === "quick-save") {
    await quickSave(tab);
  } else if (command === "toggle-translation") {
    await toggleTranslation(tab);
  }
}

async function quickSave(tab, source = "shortcut") {
  const generation = await getCollectionGeneration();
  const en = await usesEnglish();
  if (await shouldAskFolderForSingle()) {
    await recordDiag({
      lastTrigger: source,
      lastStage: "等待选择项目",
      lastStageAt: Date.now(),
      lastRunAt: Date.now(),
      lastTabCount: 1
    }, generation);
    return askFolderThenSave({ tabs: [tab], source, activeTab: tab, generation, singleSave: true });
  }

  // 统一走 extractTabMetadata：它会在抓取前处理抖音「站内切换视频」的滞后问题，
  // 也自带超时兜底（原先直接注入的写法，遇到卡死的页面会一直挂着）。
  const meta = await extractTabMetadata(tab);

  const fallbackUrl = tab.url || "";
  const baseItem = {
    title: meta.title || tab.title || fallbackUrl,
    titleFrom: meta.titleFrom,
    ...(meta.githubText ? { githubText: meta.githubText } : {}),
    description: meta.description ?? "暂无摘要",
    image: meta.image || "",
    favicon: meta.favicon || tab.favIconUrl || "",
    source: meta.source || safeHostname(fallbackUrl),
    url: meta.url || fallbackUrl,
    ...(meta.xPost ? { xPost: meta.xPost } : {})
  };
  const saved = await saveItem(baseItem, { generation, entry: { tab, meta } });
  // 记一笔封面来源（设置页的「自检」会显示），万一某个站点抓不到封面就知道卡在哪层。
  await recordDiag({
    lastCoverFrom: meta.imageFrom || "none",
    lastTitleFrom: meta.titleFrom || "none",
    lastCoverTitle: tab.incognito ? "" : String(baseItem.title || "").slice(0, 60),
    lastCoverAt: Date.now(),
    lastAiSkipped: saved.aiSkipped || 0
  }, generation);
  const message = saved.refreshed
    ? (en ? "Page details updated" : "已更新网页信息")
    : saved.duplicated
      ? (en ? "This page is already added" : "这个网页已经添加过了")
      : (en ? "Page added" : "已添加网页");
  await notifyTab(tab, message, "", saved.firstPage && source !== "panel" ? generation : undefined);
  // 把结果回传，好让侧边栏 / 工具栏小窗口的按钮显示正确的字样。
  return {
    ok: true, duplicated: !!saved.duplicated, refreshed: !!saved.refreshed, updated: !!saved.updated,
    ...(saved.aiSkipped ? { aiSkipped: saved.aiSkipped } : {})
  };
}

async function toggleTranslation(tab) {
  await ensureTranslationCss(tab.id);
  const injection = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    files: ["content-translation.js"]
  });
  if (injection[0]?.result?.ok === false) await showActionError();
}

async function showActionError() {
  await showActionFeedback("!", "#d94841", 2200);
}

// 给全屏收藏库发送页内提示。runtime.sendMessage 能到达扩展自己的页面，
// 消息带 tabId，避免同时开着多个收藏库标签时每一页都弹一次。
async function showLibraryCommandNotice(tab, command) {
  if (!tab?.id) return false;
  const libraryUrl = chrome.runtime.getURL("library.html");
  if (!String(tab.url || "").startsWith(libraryUrl)) return false;
  const en = await usesEnglish();
  const message = command === "toggle-translation"
    ? (en ? "You’re in LeafMoor. Open the page you want to translate, then press Alt+2." : "当前是 LeafMoor，请打开需要翻译的网页后再按 Alt+2")
    : (en ? "You’re in LeafMoor. Open the page you want to add, then press Alt+1." : "当前是 LeafMoor，请先打开想添加的网页，再按 Alt+1");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "SHOW_LIBRARY_NOTICE",
      tabId: tab.id,
      message
    });
    return response?.shown === true;
  } catch {
    return false;
  }
}

// 统一处理失败：记录原因（设置页可查）+ 角标提示 + 在页面上弹药丸，
// 避免出现「按了完全没反应、也不知道哪里错了」的情况。
async function reportFailure(error) {
  const en = await usesEnglish();
  const message = String(error?.message || error || (en ? "Unknown error" : "未知错误"));
  await recordDiag({ lastError: message, lastErrorAt: Date.now() });
  await showActionError();
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id && isWebUrl(tab.url)) {
      await showPagePills(tab.id, [en ? "Couldn’t add the page. Try again." : "添加网页失败，请重试"]);
    }
  } catch {
    // 页面不支持注入时只保留角标提示。
  }
}

// 在页面上弹「药丸」通知：显示在右上角（工具栏图标正下方）。
// messages 支持纯文本和带类型或引导的通知。
// kind="skip" 显示为灰色的次要提示；kind="move" 显示为橙色的「已搬家」提示。
// 逐条收藏时会一次弹一条，这里限制同屏最多 6 条，超出就让最早的先退场。
async function showPagePills(tabId, messages, expectedUrl) {
  const list = (messages || [])
    .map((item) => (typeof item === "string" ? { text: item, kind: "" } : item))
    .filter((item) => item && item.text);
  if (!tabId || !list.length) return;

  const MAX_PILLS = 10;
  const shown = list.slice(0, MAX_PILLS);
  const overflow = list.length - shown.length;
  const en = await usesEnglish();

  await ensureTranslationCss(tabId);
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: globalThis.LeafMoorPagePills.render,
    args: [shown, overflow, en ? `${overflow} more added` : `还有 ${overflow} 篇已添加`, expectedUrl || ""]
  });
  return injection?.result === true;
}

// 判断一条已有收藏的文案是不是「没意义的占位值」——空、或者只是站点通用名
// （例如在 YouTube 首页级别的页面收藏到的标题就是 "YouTube"）。
function isPlaceholderText(value, source) {
  const text = (value || "").trim();
  if (!text) return true;
  if (/^youtube$/i.test(text)) return true;
  if (source && text.toLowerCase() === String(source).trim().toLowerCase()) return true;
  // 标题被存成了网址，说明当初根本没抓到标题（页面还没渲染完等）。
  if (/^https?:\/\//i.test(text)) return true;
  // 标题被存成了域名（example.com 这种兜底值）也算没抓到。
  if (/^[a-z0-9-]+(\.[a-z]{2,}){1,2}$/i.test(text)) return true;
  // 明显的导航词 / 通用词，同样视为「没抓到标题」。
  // 这样重复收藏一次，就会自动把标题补成正确的。
  if (/^(首页|主页|登录|注册|搜索|搜索结果|全部|分类|列表|购物车|loading|untitled|无标题|error|not found|404)$/i.test(text)) return true;
  return false;
}

// 标题里混着站点名（「文章标题 - 某某网」这类）也算「不干净」，
// 允许重复收藏时用新抓到的、更干净的标题替换掉它。
// 两类都算：
//  · 整个站点名出现在标题里（某某网 / example.com）；
//  · 标题尾巴是站点名的某一段（en.wikipedia.org → wikipedia）。
function titleHasSiteNoise(title, source) {
  const text = (title || "").trim();
  const site = (source || "").trim();
  if (!text) return false;
  if (site.length >= 2 && text.toLowerCase().includes(site.toLowerCase())) return true;
  const words = site
    .toLowerCase()
    .split(/[.\s/]+/)
    .filter((word) => word.length >= 3 && word !== "www" && word !== "com");
  if (!words.length) return false;
  const tail = /[|·•\-–—_/]\s*([\p{Script=Han}A-Za-z0-9]{2,10})$/u.exec(text);
  return !!tail && words.includes(tail[1].toLowerCase());
}

// 重复收藏同一条网址时，决定要不要用「新抓到的信息」刷新旧记录。
// · 用户亲手改过的字段（titleEdited / descriptionEdited / imageEdited）一律不碰，优先级最高。
// · YouTube：元数据按视频 id 唯一确定，而且历史上很容易抓到「上一个页面」的错误信息
//   （详见提取函数里的说明），所以一律刷新，这样重新收藏一次就能把旧的错误信息修好。
// · B 站视频和 GitHub：用站点专用提取结果刷新旧分享文案。
// · 其它网站：只补「缺的」，不无谓改动你已经看到的内容。
// 返回值表示是否真的改动了内容。
function mergeDuplicateMetadata(existing, meta) {
  const url = meta.url || existing.url || "";
  const hostname = safeHostname(url).toLowerCase();
  const isYouTube = /(^|\.)youtube(-nocookie)?\.com$/.test(hostname) || hostname === "youtu.be";
  const site = globalThis.LeafMoorSites?.match(url);
  const refreshGitHub = site?.name === "github" && ["github", "server"].includes(meta.titleFrom);
  let changed = false;

  // 保留用户修改、采用 AI 文案或恢复原文后的标题和摘要。
  const writing = globalThis.LeafMoorWriting;
  const titleLocked = existing.titleEdited === true || writing?.protects(existing, "title") || globalThis.LeafMoorX?.id(url);
  const descriptionLocked = existing.descriptionEdited === true || writing?.protects(existing, "description");

  // 新标题必须是个「像样的标题」才允许替换，免得把好标题换成 example.com 这种兜底值。
  const nextTitleUsable = !!meta.title && !isPlaceholderText(meta.title, meta.source);
  const existingTitleWeak =
    isPlaceholderText(existing.title, existing.source) || titleHasSiteNoise(existing.title, existing.source);
  // 还有一种情况：新标题正好是老标题「去掉尾巴」的结果
  // （老：「富贵少爷…名场面 - 小红书」→ 新：「富贵少爷…名场面」）。
  // 这时新的一定更干净，可以放心替换。这条能覆盖那些中文站点——
  // 它们在页面上从不声明自己的名字，光靠 source 判断不出来。
  const existingTitleIsNoisier =
    nextTitleUsable &&
    typeof existing.title === "string" &&
    existing.title.length > meta.title.length &&
    existing.title.startsWith(meta.title) &&
    /^[\s|·•\-–—_/]/.test(existing.title.slice(meta.title.length));
  if (!titleLocked && nextTitleUsable && meta.title !== existing.title && (isYouTube || refreshGitHub || existingTitleWeak || existingTitleIsNoisier)) {
    existing.title = meta.title;
    changed = true;
  }
  // 用户自己上传/移除过的封面一律锁住：重复收藏时不拿自动抓取的图顶掉它。
  const imageLocked = existing.imageEdited === true;
  // 旧封面是「站点图标」（topbook 弹窗类站点的历史遗留）时也允许替换，
  // 否则重复收藏永远修不好那个错误的封面。
  if (!imageLocked && meta.image && meta.image !== existing.image && (isYouTube || refreshGitHub || !existing.image || isIconLikeImage(existing.image))) {
    existing.image = meta.image;
    changed = true;
  }
  const hasNewDescription = hasSummary(meta.description);
  const descriptionIsMissing = !hasSummary(existing.description);
  if (!descriptionLocked && hasNewDescription && meta.description !== existing.description && (isYouTube || site || descriptionIsMissing)) {
    existing.description = meta.description;
    changed = true;
  }
  return changed;
}

function hasSummary(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return !!text && !/^(暂无摘要|no summary)[.!。！]?$/i.test(text);
}

async function mayRefreshSavedPage(existing, metadata, incognito) {
  if (existing.aiExcluded === true) return true;
  if (incognito) return false;
  const model = globalThis.LeafMoorAIModel;
  if (!model || existing.url === metadata.url) return true;
  try {
    // YouTube aliases can normalize to the same video while belonging to different domains.
    if (new URL(existing.url).hostname === new URL(metadata.url).hostname) return true;
    const config = await model.getConfig();
    return !config.unavailable && !model.blocked(metadata, config);
  } catch {
    return false;
  }
}

async function mergeSavedPage(existing, metadata, { incognito, explicit = false, target = null } = {}) {
  const title = existing.title;
  const description = existing.description;
  let refreshed = await mayRefreshSavedPage(existing, metadata, incognito) && mergeDuplicateMetadata(existing, metadata);
  if (!incognito && globalThis.LeafMoorXSave?.remember(existing, metadata.xPost)) refreshed = true;
  const githubText = !incognito && !existing.aiExcluded && metadata.githubText;
  const updatedText = Boolean(githubText && githubText !== existing.githubText);
  if (updatedText) {
    existing.githubText = githubText;
    refreshed = true;
  }
  const moved = explicit && (existing.projectId || null) !== target;
  if (moved) existing.projectId = target;
  if (explicit) globalThis.LeafMoorWriting?.clearProjectMove?.(existing);
  const changedInput = updatedText || existing.title !== title || existing.description !== description;
  if (changedInput) existing.originalMetadataRevision = (existing.originalMetadataRevision || 0) + 1;
  if (explicit || changedInput) {
    existing.aiRevision = (Number.isSafeInteger(existing.aiRevision) ? existing.aiRevision : 0) + 1;
  }
  return { refreshed, moved, changed: refreshed || explicit };
}

// 一条收藏的信息是不是「不完整」（缺封面或摘要）。收尾时用它提醒用户哪几篇没抓全。
// 注意是看「最终存下来的状态」，而不是「这次抓取有没有成功」——
// 否则一条本来就有封面摘要的旧收藏，只是这次抓取失败，也会被误报成「没抓全」。
function isIncomplete(record) {
  return !record?.xPost && (!record?.image || !hasSummary(record.description));
}

// 校验一个项目 id 是否还存在，并取出它的名字。
// 用途：用户可能在浮层开着的时候把项目删了，或上次用过的项目早已被删，
// 这时要退回「待整理」，否则收藏会带上一个指向不存在项目的归属。
async function resolveProject(projectId) {
  if (!projectId) return { id: null, name: "等待整理" };
  const projects = (await workerStore.get(PROJECTS_KEY))[PROJECTS_KEY] || [];
  const matched = projects.find((project) => project.id === projectId && !project.archived);
  return matched ? { id: matched.id, name: matched.name } : { id: null, name: "等待整理" };
}

async function saveItem(item, options = {}) {
  const generation = options.generation ?? await getCollectionGeneration();
  const saved = await queueItemWrite(async () => {
    const result = await workerStore.get([STORAGE_KEY, COLLECTION_GENERATION_KEY]);
    if ((result[COLLECTION_GENERATION_KEY] ?? 0) !== generation) throw new Error("Collection was cleared");
    const items = result[STORAGE_KEY] || [];
    const normalizedUrl = normalizeUrl(item.url);
    const index = items.findIndex((entry) => entry.kind !== "tabs" && normalizeUrl(entry.url) === normalizedUrl);
    const entry = options.entry;
    const incognito = entry?.tab.incognito === true;

    // 已存在相同网址：视为重复收藏——不新建、不挪动顺序；
    // 但会把「缺的 / 明显过期的」信息补上（YouTube 一律刷新，见 mergeDuplicateMetadata）。
    if (index >= 0) {
      const existing = items[index];
      const { refreshed } = await mergeSavedPage(existing, item, { incognito });
      if (refreshed) await workerStore.set({ [STORAGE_KEY]: items });
      if (entry) globalThis.LeafMoorAISave?.warm?.(existing, entry.tab, entry.meta, generation);
      return { ok: true, item: existing, updated: true, duplicated: true, refreshed };
    }

    const normalized = {
      id: crypto.randomUUID(),
      title: item.title || item.url,
      description: item.description || (globalThis.LeafMoorX?.id(item.url) ? "" : "暂无摘要"),
      image: item.image || "",
      favicon: item.favicon || "",
      source: item.source || safeHostname(item.url),
      projectId: null,
      url: item.url,
      savedAt: Date.now(),
      status: "unread"
    };
    if (incognito) normalized.aiExcluded = true;
    else globalThis.LeafMoorXSave?.remember(normalized, item.xPost);
    if (!incognito && item.githubText) normalized.githubText = item.githubText;
    const firstPage = !items.length && !incognito;
    items.unshift(normalized);
    const aiEntries = entry && !normalized.aiExcluded ? [LeafMoorAISave.entry(normalized, entry.tab, entry.meta, "organize")] : [];
    const aiSkipped = await LeafMoorAISave.commit(items, aiEntries, generation);
    if (entry) globalThis.LeafMoorAISave?.warm?.(normalized, entry.tab, entry.meta, generation);

    return { ok: true, item: normalized, updated: false, duplicated: false, aiSkipped, firstPage };
  });
  if (!options.silent && !saved.duplicated) {
    const title = saved.aiSkipped ? LeafMoorAISave.skippedNotice(saved.aiSkipped, await usesEnglish()) : undefined;
    await showActionFeedback("✓", "#111111", title ? 5000 : 1600, title);
  }
  return saved;
}

// ── 一键收藏所有标签 ────────────────────────────────────────
// 入口：快捷键 Alt+Shift+1 或右键菜单。
// 默认先打开扩展的项目选择窗口，选好项目后再开始收藏，
// 这样收进来的文章直接归到对应项目，不用事后手动整理。
// 若在设置里关掉了「先选项目」，则直接用上次用过的项目开始收藏。
async function saveAllTabsInWindow(source = "shortcut", windowId, { aiOnly = false } = {}) {
  let generation;
  const stage = (patch) => recordDiag({ lastTrigger: source, lastStageAt: Date.now(), ...patch }, generation);

  try {
    generation = await getCollectionGeneration();
    await stage({ lastStage: "开始", lastRunAt: Date.now() });

    const tabs = await chrome.tabs.query(windowId == null ? { currentWindow: true } : { windowId });
    const targets = tabs.filter((tab) => isWebUrl(tab.url));
    await stage({ lastStage: "读取标签页", lastTabCount: targets.length });

    if (!targets.length) {
      await recordDiag({
        lastStage: "结束（没有可添加的网页）",
        lastAdded: 0,
        lastDuplicated: 0,
        lastEnriched: 0,
        lastDegraded: 0,
        lastError: "当前窗口没有可添加的网页",
        lastErrorAt: Date.now(),
        lastResultAt: Date.now()
      }, generation);
      await showActionError();
      return { ok: false, added: 0, duplicated: 0 };
    }

    const activeTab = tabs.find((tab) => tab.active) || targets[0];
    const settings = (await workerStore.get(SETTINGS_KEY))[SETTINGS_KEY] || {};
    const savedProject = (await workerStore.get(LAST_PROJECT_KEY))[LAST_PROJECT_KEY] || "";
    // 上次用过的项目可能已经被删掉了：先校验一次，
    // 免得拿一个不存在的 id 去收藏、或在浮层里默认选中一个已经没了的项目。
    const remembered = await resolveProject(savedProject);

    // 用户关掉了「先选项目」：直接用上次用过的项目开始。
    if (settings.askFolderOnBatch === false && !aiOnly) {
      await stage({ lastStage: "开始添加（未启用项目选择）" });
      return runBatchSave({
        tabs: targets,
        source,
        notifySource: activeTab,
        projectId: remembered.id,
        aiIntent: remembered.id ? "write-only" : "organize",
        generation
      });
    }

    await stage({ lastStage: "等待选择项目", lastTabCount: targets.length });
    return askFolderThenSave({ tabs: targets, source, activeTab, remembered, generation, allowAI: true, aiOnly });
  } catch (error) {
    await recordDiag({
      lastStage: "失败",
      lastError: String(error?.message || error),
      lastErrorAt: Date.now()
    }, generation).catch(() => {});
    await showActionError();
    return { ok: false, added: 0, duplicated: 0 };
  }
}

// 设置里「收藏单篇前先选项目」有没有打开。
// 默认关：旧设置里没有主动开启标记时直接收进「等待整理」。
async function shouldAskFolderForSingle() {
  const settings = (await workerStore.get(SETTINGS_KEY))[SETTINGS_KEY] || {};
  return settings.askFolderOnSingle === true && settings.askFolderOnSingleOptIn === true;
}

async function getCollectionGeneration() {
  const stored = await workerStore.get(COLLECTION_GENERATION_KEY);
  return stored[COLLECTION_GENERATION_KEY] ?? 0;
}

const BATCH_PICKER_TTL = 10 * 60 * 1000;
const BATCH_SAVE_CHUNK_SIZE = 4;

function pickerUrl(batchId) {
  return chrome.runtime.getURL("batch-picker.html") + "#" + batchId;
}

async function pendingBatches() {
  const stored = await chrome.storage.session.get(PENDING_KEY);
  return stored[PENDING_KEY] || {};
}

async function savePendingBatches(batches) {
  if (Object.keys(batches).length) await chrome.storage.session.set({ [PENDING_KEY]: batches });
  else await chrome.storage.session.remove(PENDING_KEY);
}

// 清空时移除待确认的批次，已开始抓取的批次会在写入前检查持久化代次。
async function invalidatePendingSaves() {
  try { await chrome.storage.session?.remove(PENDING_KEY); } catch {}
  await globalThis.LeafMoorTabPacks?.invalidate();
}

async function askFolderThenSave({ tabs, source = "shortcut", activeTab = null, remembered, generation, allowAI = false, aiOnly = false, singleSave = false }) {
  generation ??= await getCollectionGeneration();
  const batchId = crypto.randomUUID();
  const preferred = remembered ?? await resolveProject((await workerStore.get(LAST_PROJECT_KEY))[LAST_PROJECT_KEY]);
  const targets = tabs.map(({ id, url, title, favIconUrl, discarded, status, windowId, incognito }) =>
    ({ id, url, title, favIconUrl, discarded, status, windowId, incognito: incognito === true }));
  try {
    await queueItemWrite(async () => {
      if (generation !== await getCollectionGeneration()) throw new Error("Collection was cleared");
      const batches = await pendingBatches();
      const now = Date.now();
      for (const [key, batch] of Object.entries(batches)) {
        if (batch.expiresAt <= now || batch.generation !== generation) delete batches[key];
      }
      const picker = await chrome.windows.create({
        url: pickerUrl(batchId), type: "popup", width: 510, height: 710, focused: true
      });
      if (picker?.id == null) throw new Error("Could not open project picker");
      // 窗口打开后可能马上请求数据。待处理表的读写共用同一队列。
      batches[batchId] = {
        expiresAt: now + BATCH_PICKER_TTL, generation, source,
        notifySource: activeTab ? { id: activeTab.id, url: activeTab.url, windowId: activeTab.windowId } : null,
        pickerWindowId: picker.id, pickerTabId: picker.tabs?.[0]?.id, projectId: preferred.id || "", tabs: targets, allowAI, aiOnly, singleSave
      };
      try {
        await savePendingBatches(batches);
      } catch (error) {
        try { await chrome.windows.remove(picker.id); } catch {}
        throw error;
      }
    });
    return { ok: true, pending: true, tabCount: targets.length };
  } catch {
    const en = await usesEnglish();
    const error = en ? "Couldn’t open the project picker. Try again." : "没能打开项目选择窗口，请重试";
    await recordDiag({ lastStage: "选择窗口未打开", lastStageAt: Date.now(), lastError: error, lastErrorAt: Date.now() }, generation);
    await showActionError();
    await notifyTab(activeTab, error, "skip");
    return { ok: false, pending: false, tabCount: targets.length, error };
  }
}

async function getPendingBatch(batchId, sender, batches) {
  if (typeof batchId !== "string" || !/^[a-f0-9-]{36}$/.test(batchId) ||
      sender?.frameId !== 0 || sender?.url !== pickerUrl(batchId) || sender?.tab?.id == null) return null;
  batches ??= await pendingBatches();
  const batch = batches[batchId];
  if (!batch || batch.pickerWindowId !== sender.tab.windowId ||
      (batch.pickerTabId != null && batch.pickerTabId !== sender.tab.id)) return null;
  if (batch.expiresAt <= Date.now() || batch.generation !== await getCollectionGeneration()) {
    delete batches[batchId];
    await savePendingBatches(batches);
    return null;
  }
  return batch;
}

async function pickerUnavailable() {
  const en = await usesEnglish();
  return {
    ok: false,
    error: en ? "This selection has expired. Start the save again." : "这次选择已失效，请重新发起收藏。",
    language: en ? "en" : "zh-CN"
  };
}

function getBatchPicker(batchId, sender) {
  return queueItemWrite(async () => {
    const batches = await pendingBatches();
    const batch = await getPendingBatch(batchId, sender, batches);
    if (!batch) return pickerUnavailable();
    let pendingChanged = false;
    if (batch.pickerTabId == null) {
      batch.pickerTabId = sender.tab.id;
      pendingChanged = true;
    }
    const stored = await workerStore.get([PROJECTS_KEY, STORAGE_KEY, SETTINGS_KEY]);
    const settings = stored[SETTINGS_KEY] || {};
    const projects = (stored[PROJECTS_KEY] || []).filter((project) => !project.archived);
    const counts = new Map();
    const unmatched = new Set(batch.tabs.map((tab) => normalizeUrl(tab.url)));
    const savedUrls = new Set();
    for (const item of stored[STORAGE_KEY] || []) {
      const projectId = item.projectId || "";
      counts.set(projectId, (counts.get(projectId) || 0) + 1);
      if (item.kind !== "tabs") {
        const url = normalizeUrl(item.url);
        if (unmatched.delete(url)) savedUrls.add(url);
      }
    }
    const savedCount = savedUrls.size;
    const aiOffer = await LeafMoorAISave.pickerOffer(batch, sender, savedUrls);
    if (pendingChanged || batch.singleSave || batch.allowAI || batch.aiOnly) await savePendingBatches(batches);
    const folders = [
      { id: "", name: settings.language === "en" ? "Inbox" : "等待整理", count: counts.get("") || 0 },
      ...projects.map(({ id, name }) => ({ id, name, count: counts.get(id) || 0 }))
    ];
    return { ok: true, payload: {
      theme: settings.theme || "light", language: settings.language === "en" ? "en" : "zh-CN",
      selected: projects.some((project) => project.id === batch.projectId) ? batch.projectId : "",
      savedCount, folders, pages: batch.tabs.map(({ title, url }) => ({ title: title || url, url })),
      ...aiOffer
    } };
  });
}

function cancelPendingBatch(batchId, sender) {
  return queueItemWrite(async () => {
    const batches = await pendingBatches();
    if (!await getPendingBatch(batchId, sender, batches)) return pickerUnavailable();
    delete batches[batchId];
    await savePendingBatches(batches);
    return { ok: true, cancelled: true };
  });
}

chrome.windows?.onRemoved?.addListener((windowId) => {
  globalThis.LeafMoorTabPacks?.onWindowRemoved(windowId);
  queueItemWrite(async () => {
    const batches = await pendingBatches();
    const batchId = Object.keys(batches).find((id) => batches[id].pickerWindowId === windowId);
    if (!batchId) return;
    delete batches[batchId];
    await savePendingBatches(batches);
  }).catch(() => {});
});

async function confirmBatchSave(batchId, sender, { projectId, mode }, onAccepted) {
  const claimed = await queueItemWrite(async () => {
    const batches = await pendingBatches();
    const batch = await getPendingBatch(batchId, sender, batches);
    if (!batch) return null;
    const aiSelection = await LeafMoorAISave.confirmIntent(batch, sender, mode, batchId);
    if (!aiSelection || aiSelection.staleApproval) return aiSelection;
    let chosen = null;
    let explicit = false;
    if (mode !== "ai" && mode !== "plain") {
      if (projectId !== null && typeof projectId !== "string") return null;
      chosen = (await resolveProject(projectId)).id;
      explicit = !projectId || !!chosen;
      if (chosen) await workerStore.set({ [LAST_PROJECT_KEY]: chosen });
      else await workerStore.remove(LAST_PROJECT_KEY);
    }
    delete batches[batchId];
    await savePendingBatches(batches);
    return { ...batch, projectId: chosen, explicit, ...aiSelection };
  });
  if (!claimed) return pickerUnavailable();
  if (claimed.staleApproval) {
    return { ok: false, code: "AI_CONFIG_CHANGED", error: (await usesEnglish())
      ? "The AI settings changed. Review the updated plan before saving."
      : "AI 设置已变化，请查看更新后的方案再确认。" };
  }
  onAccepted({ ok: true, tabCount: claimed.tabs.length });
  return runBatchSave(claimed);
}

// 网页通知只包含状态和数量，并且只发给原来的标签页。
async function notifyTab(source, text, kind = "", guideGeneration) {
  if (source?.id == null || !isWebUrl(source.url)) return;
  try {
    const tab = await chrome.tabs.get(source.id);
    if (tab?.url === source.url && tab.windowId === source.windowId) {
      const item = { text, kind };
      if (guideGeneration !== undefined && !tab.incognito && tab.active && !tab.pendingUrl) {
        try {
          item.guide = await LeafMoorPagePills.firstSaveGuide(guideGeneration);
          if (!item.guide) delete item.guide;
        } catch {}
      }
      if (await showPagePills(tab.id, [item], source.url) && item.guide) {
        await workerStore.set({ leafMoorTipSaved: true });
      }
    }
  } catch {
    // 原标签页已关闭、已导航或不允许注入时，保留扩展角标反馈。
  }
}

async function runBatchSave({ tabs, source = "shortcut", notifySource = null, projectId = null, explicit = false, aiIntent, aiCandidateUrls, aiBatch, generation }) {
  generation ??= await getCollectionGeneration();
  const en = await usesEnglish();
  const stage = (patch) => recordDiag({ lastTrigger: source, lastStageAt: Date.now(), ...patch }, generation);
  const notify = (text, kind = "", guideGeneration) => notifyTab(notifySource, text, kind, guideGeneration);
  const single = tabs.length === 1;
  let added = 0;
  let firstPage = false;
  let duplicated = 0;
  let movedCount = 0;
  let enriched = 0;
  let degraded = 0;
  let aiSkipped = 0;
  const stagedUrls = new Set();
  let previousAddedId = null;
  const base = Date.now();

  try {
    if (!tabs.length) throw new Error("No web pages to add");
    if (!single) await notify(en ? `Adding ${tabs.length} tabs` : `开始添加 ${tabs.length} 个标签页`);

    for (let start = 0; start < tabs.length; start += BATCH_SAVE_CHUNK_SIZE) {
      const slice = tabs.slice(start, start + BATCH_SAVE_CHUNK_SIZE);
      const metadata = await Promise.all(slice.map((tab) => extractTabMetadata(tab)));
      const chunk = await queueItemWrite(async () => {
        const stored = await workerStore.get([STORAGE_KEY, PROJECTS_KEY, LAST_PROJECT_KEY, COLLECTION_GENERATION_KEY]);
        if ((stored[COLLECTION_GENERATION_KEY] ?? 0) !== generation) return null;
        const items = stored[STORAGE_KEY] || [];
        const wasEmpty = items.length === 0;
        const targetProject = (stored[PROJECTS_KEY] || []).find((project) => project.id === projectId && !project.archived);
        const target = targetProject?.id || null;
        const shouldAssign = explicit && (!projectId || !!target);
        if (projectId && !target && stored[LAST_PROJECT_KEY] === projectId) {
          await workerStore.remove(LAST_PROJECT_KEY);
        }
        const byUrl = new Map();
        for (const entry of items) {
          if (entry.kind === "tabs") continue;
          const url = normalizeUrl(entry.url);
          if (!byUrl.has(url)) byUrl.set(url, entry);
        }

        let changed = false;
        const aiEntries = [];
        const committed = [];
        let insertAt = previousAddedId ? items.findIndex((item) => item.id === previousAddedId) + 1 : 0;
        for (const [offset, meta] of metadata.entries()) {
          const tab = slice[offset];
          const key = normalizeUrl(meta.url);
          const existing = byUrl.get(key);
          // 后续重复标签不能更改或重新添加本批已安排 AI 处理的收藏。
          if (stagedUrls.has(key)) {
            committed.push({ duplicated: true, incomplete: !!existing && isIncomplete(existing) });
            continue;
          }
          if (existing) {
            const { refreshed, moved, changed: merged } = await mergeSavedPage(existing, meta, {
              incognito: tab.incognito === true, explicit: shouldAssign, target
            });
            changed ||= merged;
            committed.push({ duplicated: true, moved, refreshed, incomplete: isIncomplete(existing), item: existing, offset });
            continue;
          }
          const record = {
            id: crypto.randomUUID(), title: meta.title || meta.url, description: meta.description ?? "暂无摘要",
            image: meta.image || "", favicon: meta.favicon || "", source: meta.source || safeHostname(meta.url),
            projectId: target, url: meta.url, savedAt: base - start - offset, status: "unread"
          };
          if (tab.incognito) record.aiExcluded = true;
          else globalThis.LeafMoorXSave?.remember(record, meta.xPost);
          if (!tab.incognito && meta.githubText) record.githubText = meta.githubText;
          if (!record.aiExcluded && aiIntent && (!aiCandidateUrls || aiCandidateUrls.has(key))) {
            aiEntries.push(LeafMoorAISave.entry(record, tab, meta, aiIntent));
            stagedUrls.add(key);
          }
          items.splice(insertAt++, 0, record);
          previousAddedId = record.id;
          byUrl.set(key, record);
          changed = true;
          committed.push({ duplicated: false, incomplete: isIncomplete(record), item: record, offset });
        }
        const skipped = changed ? await LeafMoorAISave.commit(items, aiEntries, generation, aiBatch) : 0;
        if (wasEmpty && committed.some(({ duplicated, offset }) => !duplicated && !slice[offset].incognito)) {
          firstPage = true;
        }
        for (const { item, offset } of committed) {
          if (item) globalThis.LeafMoorAISave?.warm?.(item, slice[offset], metadata[offset], generation);
        }
        return { committed, skipped };
      });
      if (!chunk) return { ok: false, added, duplicated };
      const results = chunk.committed;
      aiSkipped += chunk.skipped;
      if (single) {
        const meta = metadata[0];
        await stage({
          lastCoverFrom: meta.imageFrom || "none", lastTitleFrom: meta.titleFrom || "none",
          lastCoverTitle: slice[0].incognito ? "" : String(meta.title || "").slice(0, 60), lastCoverAt: Date.now()
        });
      }
      for (const result of results) {
        if (result.duplicated) duplicated++;
        else added++;
        if (result.moved) movedCount++;
        if (result.refreshed) enriched++;
        if (result.incomplete) degraded++;
      }
      const processed = start + results.length;
      if (processed < tabs.length) {
        await stage({ lastStage: "逐批添加中", lastProgress: `${processed}/${tabs.length}`, lastAdded: added, lastDuplicated: duplicated });
        await showActionFeedback(`${processed}/${tabs.length}`, "#2f9e44", 2600);
      }
    }

    const title = LeafMoorAISave.skippedNotice(aiSkipped, en, aiIntent);
    await showActionFeedback(added > 0 ? `+${added}` : "✓", added > 0 ? "#2f9e44" : "#111111", title ? 5000 : 2600, title);
    const stayed = duplicated - movedCount;
    const parts = [];
    if (added) parts.push(en ? `${added} added` : `新增 ${added} 篇`);
    if (movedCount) parts.push(en ? `${movedCount} moved` : `移动 ${movedCount} 篇`);
    if (stayed) parts.push(en ? `${stayed} already added` : `${stayed} 篇已添加过`);
    if (enriched) parts.push(en ? `${enriched} updated` : `更新 ${enriched} 篇信息`);
    await notify(parts.join(en ? " · " : "，"), "", firstPage && source !== "panel" ? generation : undefined);
    if (!single && degraded > 0) await notify(en ? `${degraded} saves have no cover or summary` : `有 ${degraded} 篇没有封面或摘要`, "skip");

    await stage({
      lastStage: "完成", lastAdded: added, lastDuplicated: duplicated,
      lastMoved: movedCount, lastEnriched: enriched, lastDegraded: degraded, lastAiSkipped: aiSkipped,
      lastError: "", lastResultAt: Date.now()
    });
    return { ok: true, added, duplicated, moved: movedCount, enriched, degraded, ...(aiSkipped ? { aiSkipped } : {}) };
  } catch (error) {
    await stage({ lastStage: "失败", lastError: String(error?.message || error), lastErrorAt: Date.now() });
    await showActionError();
    await notify(en ? "Couldn’t finish saving. Try again." : "有网页未能保存，请重试", "skip");
    return { ok: false, added, duplicated };
  } finally {
    if (aiBatch) {
      try { await globalThis.LeafMoorAIJobs?.closeBatch?.(aiBatch.batchId, generation); } catch {}
    }
  }
}

// 给 Promise 加超时：到点就返回兜底值，绝不让整个流程无限期卡住。
// executeScript 遇到卡死的页面（未加载完、被冻结、渲染进程无响应）可能长时间不返回，
// 批量场景下只要有标签卡住，整个「一键收藏」就会石沉大海（用户看到的就是「没反应」）。
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), ms);
    promise.then(
      (value) => finish(value),
      () => finish(fallback)
    );
  });
}

// 读取单个标签页的标题 / 摘要 / 封面 / 图标。
// 顺序处理时每个标签最多等 3 秒（比原来并发时给得更宽松，尽量把封面/摘要抓全）；
// 超时就退回浏览器已有的信息（标题 + 图标），绝不拖住后面的标签。
const EXTRACT_TIMEOUT_MS = 3000;

const pendingMetadataPreviews = new Map();

async function extractTabMetadataById(tabId, expectedUrl) {
  if (!Number.isInteger(tabId) || !isWebUrl(expectedUrl)) return { ok: false };
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.url !== expectedUrl || tab.status === "loading") return { ok: false };

  const pending = pendingMetadataPreviews.get(tabId);
  if (pending?.url === expectedUrl) return pending.promise;

  const preview = { url: expectedUrl };
  preview.promise = extractTabMetadata(tab, { allowServerFallback: false, captureXPost: false }).then(({ documentId, navigationEntryId, ...metadata }) =>
    pendingMetadataPreviews.get(tabId) === preview ? { ok: true, metadata } : { ok: false }
  ).finally(() => {
    if (pendingMetadataPreviews.get(tabId) === preview) pendingMetadataPreviews.delete(tabId);
  });
  pendingMetadataPreviews.set(tabId, preview);
  return preview.promise;
}

// ── 抖音：滑动切换视频后，先等 DOM「跟上」当前网址再抓 ──────────────
// 抖音是单页应用。实测站内切换视频时各信号的更新时间线（无头 Chrome，逐 100ms 采样）：
//   切换前  网址=76595  面板=76595  标题=第181集  封面=旧
//   +102ms  网址=96420  面板=76595 标题=第181集  封面=旧   ← 网址已换，面板还是上一条
//   +318ms  网址=96420  面板=96420 标题=第182集  封面=新   ← 全部对齐
// 也就是说「只有网址是瞬时正确的」，标题面板与封面滞后 0.15~0.3 秒（网络慢时更久）。
// 用户滑到下一条视频后立刻按快捷键，就会把上一条的标题和封面存进去——
// 这正是「刷新一下页面就好了」的原因（刷新时网址已指向新视频，重渲染后就对了）。
// 所以对抖音先等面板与网址对齐，最多等 1.5 秒；等不到就尽力而为，绝不无限期拖住。
const DOUYIN_SETTLE_MS = 1500;
const DOUYIN_POLL_MS = 100;

function isDouyinUrl(url) {
  try {
    const host = new URL(url).hostname;
    return /(^|\.)douyin\.com$/.test(host) || /(^|\.)iesdouyin\.com$/.test(host);
  } catch {
    return false;
  }
}

// 从网址里取当前视频 id。详情页是 /video/<id> 或 /note/<id>；
// 首页推荐流用 modal_id 参数承载「正在看哪一条」。
// 先验域名：否则任何网站的 /video/<数字> 都会被当成抖音视频 id（那样很危险）。
function douyinVideoIdFromUrl(url) {
  if (!isDouyinUrl(url)) return "";
  const text = String(url || "");
  const matched =
    /\/video\/(\d{10,})/.exec(text) ||
    /\/note\/(\d{10,})/.exec(text) ||
    /[?&]modal_id=(\d{10,})/.exec(text) ||
    /[?&]vid=(\d{10,})/.exec(text);
  return matched ? matched[1] : "";
}

// 注入到页面里执行（必须自包含）：只读两个 id，判断「标题面板是否已经切到当前这条视频」。
// 面板上的 data-e2e-aweme-id 就是它对应的视频 id，拿它跟「网址里的 id / lark 元数据里的 id」
// 一比，就知道画面上的标题到底属于哪一条。
function probeDouyinFreshness() {
  const idOf = (value) => (String(value || "").match(/(\d{10,})/) || [])[1] || "";
  const panel = document.querySelector('[data-e2e="detail-video-info"]');
  const iframe = document.querySelector('meta[name="lark:url:video_iframe_url"]');
  return {
    urlId:
      (/\/video\/(\d{10,})/.exec(location.href) || [])[1] ||
      (/\/note\/(\d{10,})/.exec(location.href) || [])[1] ||
      (/[?&]modal_id=(\d{10,})/.exec(location.href) || [])[1] ||
      "",
    panelId: panel ? panel.getAttribute("data-e2e-aweme-id") || "" : "",
    larkId: iframe ? idOf(iframe.getAttribute("content")) : ""
  };
}

// 等「标题面板」切到当前网址所指向的那条视频。deadline 由调用方给，
// 这样「等待」和「等完再复核」共用同一份时间预算，不会叠加成好几秒。
async function settleDouyinDom(tab, deadline = Date.now() + DOUYIN_SETTLE_MS) {
  if (!isDouyinUrl(tab?.url)) return;
  if (!tab?.id || tab.discarded || tab.status === "unloaded") return;

  const urlId = douyinVideoIdFromUrl(tab.url);

  for (;;) {
    let probe;
    try {
      const out = await withTimeout(
        chrome.scripting.executeScript({ target: { tabId: tab.id }, func: probeDouyinFreshness }),
        900,
        null
      );
      probe = out?.[0]?.result;
    } catch {
      return; // 注入失败（受保护页面等）就直接放弃，交给后面的兜底逻辑。
    }
    // 面板没有 id 属性（或页面上根本没有面板）→ 无法校验，不浪费时间。
    if (!probe || !probe.panelId) return;

    // 网址里的 id 最权威；首页推荐流没有 id 时用 lark 元数据里的 id 兜底。
    const expected = urlId || probe.larkId;
    if (!expected || probe.panelId === expected) return; // 已对齐 → DOM 是新鲜的
    if (Date.now() >= deadline) return; // 等不到就尽力而为
    await new Promise((resolve) => setTimeout(resolve, DOUYIN_POLL_MS));
  }
}

// 一眼就能看出是「站点图标」而不是内容封面的图片地址。
// 用于两处：① 触发服务端兜底（见 refetchMetaFromServer）；② 允许重复收藏时
// 用真正的封面把存成图标的旧封面替换掉。
function isIconLikeImage(url) {
  if (!url) return false;
  try {
    const file = new URL(url).pathname.split("/").pop().toLowerCase();
    return /^(favicon|apple-touch-icon|icon|logo)[.\-_@]/.test(file) || /^(favicon|icon|logo)\./.test(file);
  } catch {
    return false;
  }
}

// ── 服务端 meta 兜底 ──────────────────────────────────────────────
// 场景（topbook.cc 实测）：这类站点点开文章是「弹窗」，网址靠 pushState 变化，
// head 里的 og 标签根本不会更新——页面里能看到的还是列表页那一套
// （og:image 是站点 icon、og:title 是首页标题）。但直接向服务器请求「当前网址」，
// 返回的 HTML 里却带着这篇内容正确的 og 标签（SSR 渲染）。
// 所以当「页面里抓到的明显是站点通用值」时，由 background 重新请求一次网址补救。
const SERVER_META_TIMEOUT_MS = 8000;
const SERVER_META_MAX_BYTES = 200_000;

async function refetchMetaFromServer(url, { signal, publicOnly = false } = {}) {
  if (!/^https?:\/\//i.test(url || "")) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_META_TIMEOUT_MS);
  try {
    const options = { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal };
    const body = globalThis.LeafMoorAIBody;
    if (publicOnly) {
      const target = body.anonymousTarget(url);
      if (!target) return null;
      url = target.url;
      options.targetAddressSpace = "public";
      options.cache = "no-store";
      if (!body.supportsPublicFetch(url, options)) return null;
    }
    const response = await fetch(url, options);
    if (publicOnly && (response.redirected || response.url !== url || body.responseRequiresPrivacy(response.headers))) return null;
    if (!response.ok || !response.body || !/text\/html/i.test(response.headers.get("content-type") || "")) return null;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let remaining = SERVER_META_MAX_BYTES;
    let head = "";
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) {
        head += decoder.decode();
        break;
      }
      const chunk = value.subarray(0, remaining);
      remaining -= chunk.byteLength;
      const scanFrom = Math.max(0, head.length - 7);
      head += decoder.decode(chunk, { stream: remaining > 0 });
      const closingHead = head.slice(scanFrom).toLowerCase().indexOf("</head>");
      if (closingHead >= 0) {
        head = head.slice(0, scanFrom + closingHead);
        break;
      }
    }

    const decode = (text) =>
      (text || "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .trim();

    // og 标签的属性顺序不固定（content 可能写在 property 前面），两种写法都试。
    const metaTag = (name) => {
      const forward = new RegExp(
        `<meta[^>]+(?:property|name)=["']${name}["'][^>]*?content=(?:"([^"]*)"|'([^']*)')`,
        "i"
      ).exec(head);
      const reversed = new RegExp(
        `<meta[^>]+content=(?:"([^"]*)"|'([^']*)')[^>]*?(?:property|name)=["']${name}["']`,
        "i"
      ).exec(head);
      return decode(forward?.[1] || forward?.[2] || reversed?.[1] || reversed?.[2]);
    };
    const pageTitle = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]);

    // 相对地址（/img/cover.jpg）补全成绝对地址。
    const absolute = (value) => {
      if (!value) return "";
      try {
        return new URL(value, url).href;
      } catch {
        return value;
      }
    };

    const site = globalThis.LeafMoorSites?.match(url);
    const biliVideo = site?.name === "bilibili";
    if (biliVideo && globalThis.LeafMoorBili.differentVideo(url, metaTag("og:url"))) return null;
    const summary = name => biliVideo ? globalThis.LeafMoorBili.cleanDescription(metaTag(name)) : metaTag(name);
    const result = {
      title: metaTag("og:title") || metaTag("twitter:title") || pageTitle,
      description: summary("og:description") || summary("twitter:description") || summary("description"),
      image: absolute(
        metaTag("og:image") || metaTag("og:image:url") || metaTag("og:image:secure_url") || metaTag("twitter:image")
      )
    };
    if (!site?.adapter.fromMeta) return result;
    const canonical = metaTag("og:url") || decode(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(head)?.[1]);
    return site.adapter.fromMeta(url, { ...result, canonical });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// 给「明显是站点通用值」的抓取结果做服务端兜底（说明见 refetchMetaFromServer）：
// 标题是标签页/文档标题兜底、或标题里混着站点名（首页 og:title 停在列表页的痕迹）、
// 或封面缺失/是站点图标时，重新请求一次网址，用服务器 HTML 里的 og 标签补齐。
// 原地修改并返回 result。
async function applyServerMetaRescue(result) {
  const site = globalThis.LeafMoorSites?.match(result.url);
  const titleIsWeak =
    ["tab", "page-title", "none", "page", "meta-title"].includes(result.titleFrom) ||
    (result.titleFrom !== "dom-headline" && (!site || result.titleFrom !== site.name) && titleHasSiteNoise(result.title, result.source));
  const imageIsWeak = !result.image || isIconLikeImage(result.image);
  if (!titleIsWeak && !imageIsWeak && !(site && !hasSummary(result.description))) return result;

  const server = await refetchMetaFromServer(result.url);
  if (server) {
    const serverTitleUsable =
      server.title &&
      server.title !== result.title &&
      server.title.toLowerCase() !== String(result.source || "").toLowerCase();
    if (titleIsWeak && serverTitleUsable) {
      result.title = server.title;
      result.titleFrom = "server";
    }
    if (imageIsWeak && server.image && !isIconLikeImage(server.image)) {
      result.image = server.image;
      result.imageFrom = "server";
    }
    if (!hasSummary(result.description) && hasSummary(server.description)) {
      result.description = server.description;
    }
  }
  return result;
}

async function extractTabMetadata(tab, { allowServerFallback = true, captureXPost = true } = {}) {
  const fallback = {
    title: tab.title || tab.url,
    titleFrom: "tab",
    description: "暂无摘要",
    image: "",
    imageFrom: "none",
    favicon: tab.favIconUrl || "",
    source: globalThis.LeafMoorSites?.match(tab.url)?.source || safeHostname(tab.url),
    url: tab.url
  };
  const xPost = captureXPost && globalThis.LeafMoorX?.id(tab.url);
  const finish = (metadata) => xPost ? globalThis.LeafMoorXSave.metadata(tab, metadata)
    : allowServerFallback ? applyServerMetaRescue(metadata) : metadata;

  // 休眠（内存被回收）或从未加载过的标签，注入脚本注定要等到超时，
  // 这种情况直接用浏览器已有的标题和图标，省下几秒白等。
  // 就算注入失败，服务端兜底也还能补救（弹窗类站点的标签页标题同样是错的）。
  if (tab.discarded || tab.status === "unloaded" || (xPost && tab.frozen)) return finish(fallback);

  // 抖音滑动切换视频后，标题面板与封面会滞后于网址；先等它对齐，否则会抓到上一条视频。
  // 等待 + 事后复核共用同一个截止时间，所以最多只耽搁 DOUYIN_SETTLE_MS。
  const expectedId = isDouyinUrl(tab.url) ? douyinVideoIdFromUrl(tab.url) : "";
  const deadline = Date.now() + DOUYIN_SETTLE_MS;
  if (isDouyinUrl(tab.url)) await settleDouyinDom(tab, deadline);

  for (;;) {
    const data = await readTabMetadata(tab);
    // 批量保存沿用发起时的标签页快照。排队期间跳转的新页面不得覆盖原网页的资料。
    if (data?.url !== tab.url) return finish(fallback);

    // 复核：提取脚本会回报它实际读到的视频 id（面板上的那个）。
    // 跟网址一对，就知道读到的标题/封面是不是这条视频的。对不上就趁剩下的时间再读一次。
    if (expectedId && data.videoId && data.videoId !== expectedId) {
      if (Date.now() >= deadline) return finish(fallback);
      await new Promise((resolve) => setTimeout(resolve, DOUYIN_POLL_MS));
      continue;
    }

    const result = {
      title: data.title || fallback.title,
      titleFrom: data.title ? data.titleFrom || "page" : "tab",
      ...(data.githubText && !tab.incognito ? { githubText: data.githubText } : {}),
      ...(data.imageCandidates?.length && { imageCandidates: data.imageCandidates }),
      description: hasSummary(data.description) ? data.description : fallback.description,
      image: data.image || "",
      imageFrom: data.imageFrom || "none",
      favicon: data.favicon || fallback.favicon,
      source: data.source || fallback.source,
      url: tab.url,
      documentId: data.documentId,
      navigationEntryId: data.navigationEntryId
    };
    return finish(result);
  }
}

// 往页面注入一次提取脚本，拿回原始结果（注入失败或超时都返回 null）。
async function readTabMetadata(tab) {
  try {
    const site = globalThis.LeafMoorSites?.match(tab.url);
    const helpers = site ? [site.file, "site-content.js"] : globalThis.LeafMoorX?.id(tab.url) ? ["x-post.js"] : [];
    const injection = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: [...helpers, "page-content.js", "content-metadata.js"]
      }),
      EXTRACT_TIMEOUT_MS,
      null
    );
    const entry = injection?.[0];
    if (!entry?.result) return null;
    return {
      ...entry.result,
      documentId: entry.frameId === 0 ? entry.documentId : undefined
    };
  } catch {
    return null;
  }
}

function ensureLegacyCleanup() {
  return queueItemWrite(async () => {
    const flagKey = "leafMoorCleanupV165";
    const stored = await workerStore.get(flagKey);
    if (stored[flagKey]) return;
    const items = (await workerStore.get(STORAGE_KEY))[STORAGE_KEY] || [];
    let changed = false;
    // 已停用网页正文和「最近在看」，清除早期版本残留的数据。
    const cleaned = items.map(item => {
      if (item.kind === "tabs") return item;
      if (!("contentHtml" in item) && !("wordCount" in item) && !("byline" in item)) return item;
      const { contentHtml, wordCount, byline, ...rest } = item;
      changed = true;
      return rest;
    });
    await workerStore.remove("leafMoorRecentItems");
    await workerStore.set({ [flagKey]: true, ...(changed ? { [STORAGE_KEY]: cleaned } : {}) });
  });
}


function safeHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "网页";
  }
}

function isWebUrl(url) {
  return /^https?:\/\//i.test(url || "");
}

async function openLibrary(context = null) {
  const baseUrl = chrome.runtime.getURL("library.html");
  const target = new URL(baseUrl);
  // 只有从侧栏明确点「展开全屏」时才携带现场；工具栏、快捷键等普通入口
  // 继续打开没有参数的首页，因此仍以「全部项目」作为默认落点。
  if (context?.source === "sidepanel") {
    target.searchParams.set("from", "sidepanel");
    if (context.projectId) target.searchParams.set("project", String(context.projectId));
    if (context.filter) target.searchParams.set("filter", String(context.filter));
    if (context.focusItemId) target.searchParams.set("focus", String(context.focusItemId));
  }
  const url = target.href;
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((tab) => {
    const candidate = tab.url || tab.pendingUrl || "";
    return candidate === baseUrl || candidate.startsWith(`${baseUrl}?`) || candidate.startsWith(`${baseUrl}#`);
  });
  if (existing?.id) {
    const patch = { active: true };
    // 已经打开的收藏库也要接住侧栏当前现场；更新 URL 会让它重新初始化，
    // 比在两个页面之间额外维护一条临时消息链更可靠。
    if ((existing.url || existing.pendingUrl) !== url) patch.url = url;
    await chrome.tabs.update(existing.id, patch);
    if (existing.windowId) await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

// 在网页里提取标题 / 摘要 / 封面 / 图标（会被注入到页面执行，必须自包含）。
// ⚠️ 性能红线：读 naturalWidth/Height 会触发布局重排，图片多的页面（信息流、图库）
// 若遍历全部图片会把主线程卡到几十秒，进而把整个批量收藏拖死。
// 所以这里一律「限量扫描」：图片最多看前 80 张，段落最多看前 200 个，够用就停。
//
// ⚠️ 单页应用（SPA）陷阱 —— 以 YouTube 为例（已实测确认）：
// 体积较大的网页执行代码已移到 content-metadata.js，仅在实际使用时注入目标网页。

// 体积较大的网页执行代码已移到 content-translation.js，仅在实际使用时注入目标网页。
