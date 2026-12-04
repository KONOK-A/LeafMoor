(function () {
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const PENDING_PACKS_KEY = "leafMoorPendingTabPacks";
  const CLOSE_WATCHES_KEY = "leafMoorTabPackCloseWatches";
  const PICKER_TTL = 10 * 60 * 1000;
  let closeWatches;
  let loadingWatches;
  let watchWriteQueue = Promise.resolve();
  let captureChanges;
  let restoreQueue = Promise.resolve();

  function webUrl(value) {
    if (typeof value !== "string") return "";
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function localDateName(date) {
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
  }

  function defaultTitle(dateName, items) {
    const pattern = new RegExp(`^${dateName}-(\\d+)$`);
    const numbers = new Set();
    let highest = 0;
    for (const item of items) {
      if (item.kind !== "tabs") continue;
      const match = pattern.exec(item.title);
      if (!match) continue;
      const number = Number(match[1]);
      if (!Number.isSafeInteger(number)) continue;
      numbers.add(number);
      highest = Math.max(highest, number);
    }
    // An imported title can already use the largest representable sequence number.
    let next = highest < Number.MAX_SAFE_INTEGER ? highest + 1 : 1;
    while (numbers.has(next)) next++;
    return `${dateName}-${String(next).padStart(2, "0")}`;
  }

  function pickerUrl(token) {
    return `${chrome.runtime.getURL("tab-pack.html")}#${token}`;
  }

  async function pendingPacks() {
    return (await chrome.storage.session.get(PENDING_PACKS_KEY))[PENDING_PACKS_KEY] || {};
  }

  async function writePendingPacks(packs) {
    if (Object.keys(packs).length) await chrome.storage.session.set({ [PENDING_PACKS_KEY]: packs });
    else await chrome.storage.session.remove(PENDING_PACKS_KEY);
  }

  async function failure(en, zh) {
    const english = await usesEnglish();
    return { ok: false, error: english ? en : zh, language: english ? "en" : "zh-CN" };
  }

  async function unavailable() {
    const result = await failure("This preview is no longer available. Start the save again.", "此预览已失效，请重新打包标签页。");
    return { ...result, expired: true };
  }

  function loadCloseWatches() {
    loadingWatches ??= (async () => {
      const stored = await chrome.storage.session.get(CLOSE_WATCHES_KEY).catch(async () => {
        await chrome.storage.session.remove(CLOSE_WATCHES_KEY).catch(() => {});
        return {};
      });
      closeWatches = new Map(Object.entries(stored[CLOSE_WATCHES_KEY] || {}).map(([token, ids]) => [token, new Set(ids)]));
      return closeWatches;
    })();
    return loadingWatches;
  }

  function persistCloseWatches() {
    const result = watchWriteQueue.then(async () => {
      const watches = Object.fromEntries([...closeWatches].map(([token, ids]) => [token, [...ids]]));
      if (closeWatches.size) await chrome.storage.session.set({ [CLOSE_WATCHES_KEY]: watches });
      else await chrome.storage.session.remove(CLOSE_WATCHES_KEY);
    });
    watchWriteQueue = result.catch(() => chrome.storage.session.remove(CLOSE_WATCHES_KEY).catch(() => {}));
    return watchWriteQueue;
  }

  async function stopWatching(token) {
    if ((await loadCloseWatches()).delete(token)) await persistCloseWatches();
  }

  function invalidateTab(tabId) {
    captureChanges?.add(tabId);
    const markChanged = watches => {
      let changed = false;
      for (const ids of watches.values()) {
        if (ids.delete(tabId)) changed = true;
      }
      if (changed) persistCloseWatches();
    };
    if (closeWatches) {
      markChanged(closeWatches);
    } else {
      loadCloseWatches().then(markChanged).catch(() => {});
    }
  }

  function onTabUpdated(tabId, change) {
    if (typeof change.url === "string" || change.status === "loading" || change.pinned === true) invalidateTab(tabId);
  }

  chrome.tabs.onMoved?.addListener(invalidateTab);
  chrome.tabs.onDetached?.addListener(invalidateTab);
  chrome.tabs.onReplaced?.addListener((_addedTabId, removedTabId) => invalidateTab(removedTabId));

  async function open(windowId) {
    if (!Number.isInteger(windowId) || windowId < 0) throw new Error("No source window");
    const generation = await getCollectionGeneration();
    return queueItemWrite(async () => {
      if (generation !== await getCollectionGeneration()) throw new Error("Collection was cleared");
      const now = new Date();
      const packs = await pendingPacks();
      const watches = await loadCloseWatches();
      for (const [key, pack] of Object.entries(packs)) {
        if (pack.generation === generation && pack.expiresAt > now.getTime()) continue;
        delete packs[key];
      }
      for (const key of watches.keys()) {
        if (!Object.hasOwn(packs, key)) watches.delete(key);
      }

      const token = crypto.randomUUID();
      let picker;
      try {
        captureChanges = new Set();
        const tabs = (await chrome.tabs.query({ windowId }))
          .filter(tab => tab.windowId === windowId && Number.isInteger(tab.id) && tab.id >= 0 && webUrl(tab.pendingUrl || tab.url))
          .sort((a, b) => a.index - b.index);
        if (!tabs.length) throw new Error("No web tabs to save");
        const eligible = tabs.filter(tab => !tab.pinned && !tab.pendingUrl && tab.status !== "loading" && !captureChanges.has(tab.id));
        watches.set(token, new Set(eligible.map(tab => tab.id)));
        captureChanges = null;
        await persistCloseWatches();

        const url = pickerUrl(token);
        picker = await chrome.windows.create({ url, type: "popup", width: 510, height: 710, focused: true });
        if (picker?.id == null) throw new Error("Could not open the tab pack preview");
        const pickerTab = picker.tabs?.[0] ?? (await chrome.tabs.query({ windowId: picker.id }))
          .find(tab => tab.url === url || tab.pendingUrl === url);
        if (pickerTab?.id == null) throw new Error("Could not identify the tab pack preview");

        // The confirmation page may request the preview as soon as the window opens.
        packs[token] = {
          generation, expiresAt: now.getTime() + PICKER_TTL, dateName: localDateName(now), windowId,
          pickerWindowId: picker.id, pickerTabId: pickerTab.id,
          tabs: tabs.map(({ id, url, pendingUrl, title }) => ({
            id, url: pendingUrl || url, title: pendingUrl && pendingUrl !== url ? pendingUrl : title || url
          }))
        };
        await writePendingPacks(packs);
        return { ok: true, count: tabs.length };
      } catch (error) {
        captureChanges = null;
        await stopWatching(token);
        if (picker?.id != null) await chrome.windows.remove(picker.id).catch(() => {});
        throw error;
      }
    });
  }

  function withPendingPack({ token }, sender, task) {
    return queueItemWrite(async () => {
      if (typeof token !== "string" || !/^[a-f0-9-]{36}$/i.test(token) || sender?.frameId !== 0 ||
          sender.url !== pickerUrl(token) || sender.tab?.id == null) return unavailable();
      const packs = await pendingPacks();
      const pack = packs[token];
      if (!pack || pack.pickerWindowId !== sender.tab.windowId || pack.pickerTabId !== sender.tab.id) return unavailable();
      if (pack.expiresAt <= Date.now() || pack.generation !== await getCollectionGeneration()) {
        await stopWatching(token);
        delete packs[token];
        await writePendingPacks(packs);
        return unavailable();
      }
      return task(pack, packs, token);
    });
  }

  function getPreview(message, sender) {
    return withPendingPack(message, sender, async pack => {
      const { settings, items, destinations } = await readProjectDirectory();
      const [inbox, ...projects] = destinations.folders;
      return {
        ok: true, dateName: pack.dateName, suggestedTitle: defaultTitle(pack.dateName, items),
        language: settings.language === "en" ? "en" : "zh-CN",
        theme: settings.theme || "light",
        tabs: pack.tabs.map(({ url, title }) => ({ url, title })),
        projects, inboxCount: inbox.count, groups: destinations.groups, recentProjectIds: destinations.recentProjectIds
      };
    });
  }

  async function closeSourceTabs(pack, ids) {
    let closed = 0;
    let closeFailed = 0;
    if (!ids) return { closed, closeFailed };
    const sourceTabs = async () => (await chrome.tabs.query({ windowId: pack.windowId }))
      .filter(tab => tab.windowId === pack.windowId);
    for (const target of pack.tabs) {
      if (!ids.has(target.id)) continue;
      const canClose = tabs => {
        const live = tabs.find(tab => tab.id === target.id);
        return ids.has(target.id) && live && !live.pinned && !live.pendingUrl && live.status !== "loading" && live.url === target.url;
      };
      try {
        let tabs = await sourceTabs();
        if (!canClose(tabs)) continue;
        if (tabs.length === 1) {
          await chrome.tabs.create({ windowId: pack.windowId, active: false });
          tabs = await sourceTabs();
          if (tabs.length <= 1 || !canClose(tabs)) continue;
        }
        // This token has already been consumed. Its own tab removal event needs no persistence.
        ids.delete(target.id);
        await chrome.tabs.remove(target.id);
        closed++;
      } catch {
        closeFailed++;
      }
    }
    return { closed, closeFailed };
  }

  function saveConfirmedPack(message, sender) {
    return withPendingPack(message, sender, async (pack, packs, token) => {
      const stored = await localStore.get([STORAGE_KEY, PROJECTS_KEY, RECENT_PROJECT_IDS_KEY]);
      const items = stored[STORAGE_KEY] || [];
      const projects = stored[PROJECTS_KEY] || [];
      const selected = message.projectId;
      const now = Date.now();
      let project;
      let created = false;

      if (selected == null) {
        project = projects.find(entry => entry.name === pack.dateName && !entry.archived);
        if (!project) {
          if (projects.some(entry => entry.name === pack.dateName)) {
            return failure("The date project is archived. Choose another project or Inbox.", "日期项目已归档，请选择其他项目或等待整理。");
          }
          project = { id: crypto.randomUUID(), name: pack.dateName, createdAt: now, aiEligible: false };
          created = true;
        }
      } else if (selected !== "") {
        project = projects.find(entry => entry.id === selected && !entry.archived);
        if (!project) return failure("This project is no longer available. Choose another project.", "该项目已不可用，请选择其他项目。");
      }

      const title = typeof message.title === "string" ? message.title.trim() : "";
      const item = {
        id: crypto.randomUUID(), kind: "tabs", title: title || defaultTitle(pack.dateName, items), url: "",
        tabs: pack.tabs.map(({ url, title }) => ({ url, title })),
        projectId: project?.id || null, savedAt: now, status: "unread", read: false
      };
      // Consume the token before writing so two confirmations can never save the same snapshot.
      delete packs[token];
      await writePendingPacks(packs);
      try {
        const write = {
          [STORAGE_KEY]: [item, ...items], ...(created ? { [PROJECTS_KEY]: [...projects, project] } : {})
        };
        if (selected && project) rememberProjectUse(write, projects, stored[RECENT_PROJECT_IDS_KEY], project.id);
        await localStore.set(write);
      } catch (error) {
        packs[token] = pack;
        await writePendingPacks(packs).catch(() => {});
        throw error;
      }

      try {
        const watches = await loadCloseWatches();
        const result = message.closeTabs === true
          ? await closeSourceTabs(pack, watches.get(token))
          : { closed: 0, closeFailed: 0 };
        return { ok: true, title: item.title, count: item.tabs.length, ...result };
      } finally {
        await stopWatching(token);
      }
    });
  }

  function cancel(message, sender) {
    return withPendingPack(message, sender, async (_pack, packs, token) => {
      delete packs[token];
      await writePendingPacks(packs);
      await stopWatching(token);
      return { ok: true };
    });
  }

  function onWindowRemoved(windowId) {
    queueItemWrite(async () => {
      const packs = await pendingPacks();
      const token = Object.keys(packs).find(key => packs[key].pickerWindowId === windowId);
      if (!token) return;
      await stopWatching(token);
      delete packs[token];
      await writePendingPacks(packs);
    }).catch(() => {});
  }

  async function invalidate() {
    (await loadCloseWatches()).clear();
    await persistCloseWatches();
    try { await chrome.storage.session.remove(PENDING_PACKS_KEY); } catch {}
  }

  async function restore({ id, windowId }, sender) {
    const page = sender?.url?.split(/[?#]/, 1)[0];
    if (![chrome.runtime.getURL("library.html"), chrome.runtime.getURL("sidepanel.html")].includes(page) ||
        (sender.frameId != null && sender.frameId !== 0)) {
      return failure("Tab packs can only be opened from LeafMoor.", "请在 LeafMoor 中打开标签包。");
    }
    if (typeof id !== "string" || !Number.isInteger(windowId) || windowId < 0 ||
        (sender.tab?.windowId != null && sender.tab.windowId !== windowId)) {
      return failure("Browser window is no longer available.", "浏览器窗口已不可用。");
    }
    const stored = await localStore.get(STORAGE_KEY);
    const pack = (stored[STORAGE_KEY] || []).find(item => item.id === id && item.kind === "tabs");
    if (!Array.isArray(pack?.tabs) || !pack.tabs.length) return failure("This tab pack is no longer available.", "该标签包已不可用。");
    const existing = await chrome.tabs.query({ windowId }).catch(() => []);
    if (!existing.length) return failure("Browser window is no longer available.", "浏览器窗口已不可用。");
    const openUrls = new Set();
    for (const tab of existing) {
      const url = webUrl(tab.pendingUrl || tab.url);
      if (url) openUrls.add(normalizeUrl(url));
    }
    let opened = 0;
    let skipped = 0;
    let failed = 0;
    for (const tab of pack.tabs) {
      const url = webUrl(tab?.url);
      if (!url) {
        failed++;
        continue;
      }
      const key = normalizeUrl(url);
      if (openUrls.has(key)) {
        skipped++;
        continue;
      }
      try {
        await chrome.tabs.create({ url, windowId, active: false, index: existing.length + opened });
        openUrls.add(key);
        opened++;
      } catch {
        failed++;
      }
    }
    return { ok: true, opened, skipped, failed };
  }

  function enqueueRestore(message, sender) {
    const result = restoreQueue.then(() => restore(message, sender));
    restoreQueue = result.catch(() => {});
    return result;
  }

  const handlers = {
    GET_TAB_PACK: getPreview,
    CONFIRM_TAB_PACK: saveConfirmedPack,
    CANCEL_TAB_PACK: cancel,
    RESTORE_TAB_PACK: enqueueRestore
  };

  function handleMessage(message, sender, reply) {
    if (!Object.hasOwn(handlers, message.type)) return false;
    handlers[message.type](message, sender)
      .catch(() => failure("Could not finish the tab pack action. Try again.", "标签包操作失败，请重试。"))
      .then(reply);
    return true;
  }

  globalThis.LeafMoorTabPacks = { open, handleMessage, invalidate, onWindowRemoved, onTabUpdated, onTabRemoved: invalidateTab };
})();
