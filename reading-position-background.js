// 正在读标记跟随实际标签页。滚动位置独立保存，关闭网页不会丢失进度。
(function () {
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const ITEMS_KEY = "leafMoorItems";
  const CURRENT_KEY = "leafMoorCurrentItem";
  const POSITIONS_KEY = "leafMoorReadingPositions";
  const SETTINGS_KEY = "leafMoorSettings";
  const GENERATION_KEY = "leafMoorCollectionGeneration";
  const normalizeUrl = globalThis.LeafMoorUrl.normalize;
  const tabStates = new Map();
  let itemIndex;
  let indexRequest;

  function pageKey(url) {
    return /^https?:\/\//i.test(url || "") ? normalizeUrl(url) : "";
  }

  function readingKey(url, page = pageKey(url)) {
    // 阅读位置只在同源文档间复用。正在读标记则与收藏去重一样，允许同一视频的不同域名。
    try { return page ? `${new URL(url).origin} ${page}` : ""; }
    catch { return ""; }
  }

  function buildIndex(items, previous) {
    const byId = new Map();
    const byUrl = new Map();
    const byPage = new Map();
    for (const item of items || []) {
      if (!item?.id || item.kind === "tabs") continue;
      let entry = previous?.byId.get(item.id);
      if (!entry || entry.url !== item.url) {
        const page = pageKey(item.url);
        entry = { url: item.url, page, key: readingKey(item.url, page) };
      }
      if (entry.page && !byPage.has(entry.page)) byPage.set(entry.page, item.id);
      byId.set(item.id, entry);
      if (entry.key && !byUrl.has(entry.key)) byUrl.set(entry.key, item.id);
    }
    return { byId, byUrl, byPage };
  }

  async function getIndex() {
    if (itemIndex) return itemIndex;
    indexRequest ??= localStore.get(ITEMS_KEY)
      .then((stored) => itemIndex ??= buildIndex(stored[ITEMS_KEY]))
      .finally(() => { indexRequest = null; });
    return indexRequest;
  }

  // 全屏会切走原网页的焦点。只要同一篇仍有标签打开就保留，最后一个关闭才清除。
  // 串行处理激活、跳转和关闭，避免较慢的旧查询清掉刚切换的文章。
  let readingTab;
  function syncReading(visit = null, changed = null) {
    queueItemWrite(async () => {
      const current = (await localStore.get(CURRENT_KEY))[CURRENT_KEY] || null;
      const tab = await visit;
      const page = pageKey(tab?.url);
      if (!current && !page) return;
      const index = await getIndex();
      const next = index.byPage.get(page);
      if (next) {
        readingTab = { id: tab.id, page };
        if (current !== next) await localStore.set({ [CURRENT_KEY]: next });
        return;
      }
      if (!current) return;
      const expected = index.byId.get(current)?.page;
      // 已知匹配标签仍在，其他后台标签的变化不必遍历所有窗口。
      if (changed != null && readingTab && readingTab.page === expected && readingTab.id !== changed) return;
      const match = expected && (await chrome.tabs.query({})).find(open => pageKey(open.url) === expected);
      readingTab = match ? { id: match.id, page: expected } : null;
      if (!match) await localStore.set({ [CURRENT_KEY]: null });
    }).catch(() => {}); // 窗口可能已关闭，下次标签变化时重新核对。
  }

  function followWindow(scope) {
    const active = chrome.tabs.query({ active: true, ...scope }).then(tabs => tabs[0]).catch(() => null);
    syncReading(active);
  }

  async function bindTab(tabId, state) {
    const itemId = (await getIndex()).byUrl.get(state.key) || null;
    const isCurrent = () => tabStates.get(tabId) === state && (itemIndex.byUrl.get(state.key) || null) === itemId;
    if (!isCurrent()) return;
    if (!itemId) {
      if (state.documentId) {
        await chrome.tabs.sendMessage(tabId, {
          type: "LEAFMOOR_READING_POSITION_INIT", itemId: null, url: state.url
        }, { documentId: state.documentId }).catch(() => {});
      }
      state.itemId = null;
      return;
    }

    const stored = await localStore.get([POSITIONS_KEY, SETTINGS_KEY, GENERATION_KEY]);
    if (!isCurrent()) return;
    const [document] = await chrome.scripting.executeScript({
      target: { tabId }, files: ["content-reading-position.js"]
    });
    if (!isCurrent() || !document?.documentId || readingKey(document.result) !== state.key) return;

    state.documentId = document.documentId;
    await chrome.tabs.sendMessage(tabId, {
      type: "LEAFMOOR_READING_POSITION_INIT",
      url: document.result,
      itemId,
      y: Math.max(0, Number(stored[POSITIONS_KEY]?.[itemId]) || 0),
      language: stored[SETTINGS_KEY]?.language === "en" ? "en" : "zh-CN",
      collectionGeneration: stored[GENERATION_KEY] ?? null
    }, { documentId: document.documentId });
    state.itemId = itemId;
  }

  function observeTab(tab, refresh = false) {
    if (tab?.id == null || (tab.pendingUrl && tab.pendingUrl !== tab.url)) return;
    const previous = tabStates.get(tab.id);
    const sameUrl = previous && previous.url === tab.url;
    if (!refresh && sameUrl && (previous.pending || previous.itemId !== undefined)) return;
    const key = sameUrl ? previous.key : readingKey(tab.url);
    if (!key) { tabStates.delete(tab.id); return; }

    const state = { url: tab.url, key, documentId: previous?.documentId };
    tabStates.set(tab.id, state);
    // 一次导航常伴随多个标签事件；同一文档共享在途绑定。
    state.pending = bindTab(tab.id, state)
      .catch(() => {}) // 标签可能已关闭或属于浏览器保护页面。
      .finally(() => { state.pending = null; });
  }

  function savePosition(message, sender) {
    const frameKey = readingKey(sender.url);
    const tabKey = readingKey(sender.tab?.url);
    if (sender.frameId !== 0 || sender.tab?.id == null || !sender.documentId || !frameKey
        || !Number.isFinite(message.y)) return Promise.resolve(false);
    const y = Math.max(0, Math.round(message.y));
    return queueItemWrite(async () => {
      // 与删除、导入和清空使用同一个写队列，提交时再确认条目仍属于当前库。
      const stored = await localStore.get([ITEMS_KEY, POSITIONS_KEY, GENERATION_KEY]);
      if ((stored[GENERATION_KEY] ?? null) !== (message.collectionGeneration ?? null)) return false;
      const item = (stored[ITEMS_KEY] || []).find((entry) => entry?.id === message.itemId && entry.kind !== "tabs");
      const itemKey = readingKey(item?.url);
      // pushState 会改变标签页地址，但 Chrome 仍可能报告注入时的 frame URL。
      const sameOrigin = tabKey && new URL(sender.url).origin === new URL(sender.tab.url).origin;
      if (itemKey !== frameKey && !(sameOrigin && itemKey === tabKey)) return false;
      const positions = stored[POSITIONS_KEY] || {};
      if (Math.abs(Number(positions[item.id] || 0) - y) < 8) return true;
      await localStore.set({ [POSITIONS_KEY]: { ...positions, [item.id]: y } });
      return true;
    });
  }

  function cleanOrphanedPositions() {
    return queueItemWrite(async () => {
      const stored = await localStore.get([ITEMS_KEY, POSITIONS_KEY]);
      const known = new Set((stored[ITEMS_KEY] || []).filter((item) => item && item.kind !== "tabs").map((item) => item.id));
      const entries = Object.entries(stored[POSITIONS_KEY] || {});
      const kept = entries.filter(([id]) => known.has(id));
      if (kept.length !== entries.length) {
        await localStore.set({ [POSITIONS_KEY]: Object.fromEntries(kept) });
      }
    });
  }

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (typeof changeInfo.url === "string") syncReading(tab?.active ? tab : null, tabId);
    if (changeInfo.status === "loading") {
      // 重新加载同一个 URL 也会创建新的文档。
      tabStates.set(tabId, {});
      return;
    }
    if (changeInfo.status === "complete" || typeof changeInfo.url === "string") observeTab(tab);
  });
  chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    const previous = tabStates.get(tabId);
    const request = chrome.tabs.get(tabId).catch(() => null);
    syncReading(request);
    const tab = await request;
    if (tabStates.get(tabId) === previous) observeTab(tab);
  });
  chrome.tabs.onRemoved?.addListener(tabId => {
    tabStates.delete(tabId);
    syncReading(null, tabId);
  });
  chrome.tabs.onReplaced?.addListener((newTabId, oldTabId) => {
    tabStates.delete(oldTabId);
    const replacement = chrome.tabs.get(newTabId).then(tab => tab?.active ? tab : null).catch(() => null);
    syncReading(replacement, oldTabId);
  });
  chrome.windows?.onFocusChanged?.addListener(windowId => {
    if (windowId >= 0) followWindow({ windowId });
  });
  chrome.runtime.onStartup?.addListener(() => followWindow({ lastFocusedWindow: true }));
  chrome.runtime.onInstalled?.addListener(() => followWindow({ lastFocusedWindow: true }));

  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[ITEMS_KEY];
    if (area !== "local" || !change) return;
    const previous = itemIndex || buildIndex(change.oldValue);
    itemIndex = buildIndex(change.newValue, previous);
    const affected = new Set();
    for (const [url, id] of previous.byUrl) {
      if (itemIndex.byUrl.get(url) !== id) affected.add(url);
    }
    let needsActiveTabs = false;
    for (const [url, id] of itemIndex.byUrl) {
      if (previous.byUrl.get(url) !== id) {
        affected.add(url);
        needsActiveTabs = true;
      }
    }
    if ([...previous.byId.keys()].some((id) => !itemIndex.byId.has(id))) {
      cleanOrphanedPositions().catch(() => {});
    }
    for (const [id, state] of tabStates) {
      if (affected.has(state.key)) observeTab({ id, url: state.url }, true);
    }
    if (affected.size && !needsActiveTabs) syncReading();
    if (needsActiveTabs) {
      chrome.tabs.query({ active: true }).then((tabs) => {
        for (const tab of tabs) {
          if (!tabStates.has(tab.id) && affected.has(readingKey(tab.url))) observeTab(tab);
        }
      }).catch(() => {});
      // 刚收藏的当前网页也能成为正在读。其他窗口和后台刷新标签不抢占标记。
      followWindow({ lastFocusedWindow: true });
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== "SAVE_READING_POSITION" || typeof message.itemId !== "string") return;
    savePosition(message, sender)
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  });
})();
