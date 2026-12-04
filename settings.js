const settingsStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
const settings = window.LeafMoorSettings;
// 翻译助手：设置页的动态文字（拼出来的句子、对话框、诊断行）统一走 i18n 词典。
// 兜底：个别环境（如测试）没加载 i18n.js 时，直接返回词条 key，不让页面崩掉。
const t = (...args) => (window.LeafMoorI18n ? window.LeafMoorI18n.t(...args) : String(args[0] ?? ""));
// 当前是不是英文界面（影响标点全角/半角和日期格式这类细节）。
const isEn = () => document.documentElement.lang === "en";

window.LeafMoorTabs?.bindBackLink(document.querySelector("#back"));
document.querySelector("#openAiSettings")?.addEventListener("click", (event) => {
  window.LeafMoorTabs?.rememberPage(event);
});

// 「已读收藏自动清除」的天数：最短 30 天、最长 180 天，默认 30 天。
// 用户手打的数字可能是 5 或 999，这里统一夹回合法区间再存。
const MIN_CLEAN_DAYS = 30;
const MAX_CLEAN_DAYS = 180;
function clampDays(value) {
  const days = Number(value);
  if (!Number.isFinite(days)) return MIN_CLEAN_DAYS;
  return Math.min(MAX_CLEAN_DAYS, Math.max(MIN_CLEAN_DAYS, Math.round(days)));
}

function showSegmentValue(segment, value) {
  for (const button of segment.querySelectorAll("button")) {
    const selected = button.dataset.value === value;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
}

async function init() {
  await window.LeafMoorI18n?.getLanguage();
  window.LeafMoorI18n?.applyStatic();
  // 浏览器标签页的标题也跟着语言走（HTML 里的 <title> 只是中文默认值）。
  document.title = `LeafMoor · ${t("settings")}`;
  const current = await settings.get();

  function showCurrentSettings(current) {
    document.querySelectorAll("[data-setting]").forEach(el => {
      const value = current[el.dataset.setting];
      if (el.type === "checkbox") el.checked = !!value;
      else if (el.type === "number") el.value = clampDays(value);
      else if (el.tagName === "SELECT") el.value = value;
      else if (el.classList.contains("segmented")) showSegmentValue(el, value);
    });
  }
  showCurrentSettings(current);

  async function saveSettings(patch) {
    try {
      await settings.set(patch);
      return true;
    } catch {
      const saved = await settings.get().catch(() => current);
      showCurrentSettings(saved);
      await LeafMoorDialog.alert({ tone: "danger", title: t("settings"), message: t("operationFailed") });
      return false;
    }
  }

  // 开关 / 下拉：改动即保存
  document.querySelectorAll("[data-setting]").forEach((el) => {
    if (el.classList.contains("segmented")) return;
    const handler = () => {
      if (el.type === "number") {
        // 天数输入：非数字或超出 30–180 就夹回合法范围，并把框里的数改回夹过的值。
        const clamped = clampDays(el.value);
        el.value = clamped;
        saveSettings({ [el.dataset.setting]: clamped });
        return;
      }
      const value = el.type === "checkbox" ? el.checked : el.value;
      saveSettings({ [el.dataset.setting]: value });
    };
    el.addEventListener("change", handler);
  });

  // 分段按钮（语言 / 主题）
  document.querySelectorAll(".segmented").forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll("button").forEach((button) => {
      button.addEventListener("click", async () => {
        showSegmentValue(seg, button.dataset.value);
        if (await saveSettings({ [key]: button.dataset.value }) && key === "language") {
          window.setTimeout(() => window.location.reload(), 0);
        }
      });
    });
  });

  // 快捷键：展示当前绑定
  try {
    const commands = await chrome.commands.getAll();
    const save = commands.find((c) => c.name === "quick-save");
    const translate = commands.find((c) => c.name === "toggle-translation");
    const saveAll = commands.find((c) => c.name === "save-all-tabs");
    document.querySelector("#cmdSave").textContent = save?.shortcut ? t("shortcutDefault", { shortcut: save.shortcut, def: "Alt+1" }) : t("shortcutNotSet", { def: "Alt+1" });
    document.querySelector("#cmdTranslate").textContent = translate?.shortcut ? t("shortcutDefault", { shortcut: translate.shortcut, def: "Alt+2" }) : t("shortcutNotSet", { def: "Alt+2" });
    document.querySelector("#cmdSaveAll").textContent = saveAll?.shortcut ? t("shortcutDefault", { shortcut: saveAll.shortcut, def: "Alt+Shift+1" }) : t("shortcutNotSet", { def: "Alt+Shift+1" });
  } catch {
    document.querySelector("#cmdSave").textContent = t("shortcutNotSet", { def: "Alt+1" });
    document.querySelector("#cmdTranslate").textContent = t("shortcutNotSet", { def: "Alt+2" });
    document.querySelector("#cmdSaveAll").textContent = t("shortcutNotSet", { def: "Alt+Shift+1" });
  }

  document.querySelector("#openShortcuts").addEventListener("click", () => {
    chrome.tabs.create({ url: "chrome://extensions/shortcuts" }).catch(() => {
      LeafMoorDialog.alert({
        title: t("openShortcutsFailTitle"),
        message: t("openShortcutsFailMsg")
      });
    });
  });

  document.querySelector("#replayOnboarding")?.addEventListener("click", async () => {
    const url = `${chrome.runtime.getURL("library.html")}?guide=1`;
    const tab = await chrome.tabs.getCurrent().catch(() => null);
    if (tab?.id) await chrome.tabs.update(tab.id, { url });
    else window.location.href = url;
  });

  // 快捷键自检：实时刷新「最近一次触发」，方便判断按键有没有到达扩展。
  await renderDiag();
  setInterval(() => { renderDiag().catch(() => {}); }, 2000);

  // 点左上角的品牌标识 = 回全屏首页。
  // 和右边那个「返回收藏」刻意做得不一样：返回是「退回上一步」（可能是某个项目、某个滚动位置），
  // 品牌标识是「回首页」——所以先把「当前项目」复位成全部项目再跳过去，
  // 无论刚才钻在哪个项目里，过去都是首页那一屏。
  document.querySelector("#settingsHome").addEventListener("click", async (event) => {
    event.preventDefault();
    const url = chrome.runtime.getURL("library.html");
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      chrome.tabs.create({ url });
      return;
    }
    try {
      await settingsStore.set({ leafMoorActiveProject: "all" });
    } catch {
      // 存不下也得让人回得去：跳过去就是了，大不了还是上次那个项目。
    }
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id) await chrome.tabs.update(tab.id, { url });
    else window.location.href = url;
  });

  // 导出收藏
  document.querySelector("#exportBtn").addEventListener("click", async () => {
    try {
      const data = await settingsStore.get([
        "leafMoorItems", "leafMoorProjects", "leafMoorCovers", "leafMoorOrder", "leafMoorReadingPositions",
        "leafMoorCollectionGeneration", "leafMoorProjectGroups"
      ]);
      const generation = data.leafMoorCollectionGeneration ?? 0;
      const projects = data.leafMoorProjects || [];
      const activeProjects = new Set(projects.filter(project => !project.archived).map(project => project.id));
      const writing = globalThis.LeafMoorWriting;
      const items = await Promise.all((data.leafMoorItems || []).map(async (item) => {
        if (!item || (item.aiRevision === undefined && !item.aiWriting && !item.originalMetadataRevision)) return item;
        const { aiRevision, aiWriting, originalMetadataRevision, ...exported } = item;
        const provenance = writing?.portable(item);
        if (provenance) exported.aiWriting = provenance;
        if (item.kind !== "tabs" && aiWriting) {
          const fields = await writing?.portableUndo(item, generation) || {};
          const move = aiWriting.projectMove;
          const operationId = move?.batchId || move?.jobId;
          const project = move?.generation === generation && !move.previousMissing &&
            typeof operationId === "string" && move.targetId === item.projectId && activeProjects.has(move.targetId) &&
            (move.previousId === null || activeProjects.has(move.previousId))
            ? { operationId, previousId: move.previousId, targetId: move.targetId, ...writing?.receiptTiming(move) } : null;
          if (Object.keys(fields).length || project) {
            exported.aiUndo = { fields, ...(project && { project }) };
          }
        }
        return exported;
      }));
      const summaries = items.filter(item => item?.videoSummaryId)
        .map(({ id, url, videoSummaryId }) => ({ id, url, videoSummaryId }));
      const videoSummaries = Object.create(null);
      for (let i = 0; i < summaries.length; i += 32) {
        const group = summaries.slice(i, i + 32);
        const result = await chrome.runtime.sendMessage({ type: "AI_DEEP_EXPORT", items: group });
        if (!result?.ok || group.some(item => !result.records?.[item.videoSummaryId])) throw new Error("Incomplete video backup");
        Object.assign(videoSummaries, result.records);
      }
      const payload = {
        type: "leafmoor-backup",
        version: 6,
        ...(summaries.length && { videoSummaries }),
        exportedAt: Date.now(),
        items,
        projects,
        ...(data.leafMoorProjectGroups?.length && { projectGroups: data.leafMoorProjectGroups }),
        covers: data.leafMoorCovers || {},
        order: data.leafMoorOrder || {},
        positions: data.leafMoorReadingPositions || {}
      };
      const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `leafmoor-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      // 给浏览器一次事件循环去接管下载，再释放 URL。
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      await LeafMoorDialog.alert({ tone: "danger", title: t("exportFailTitle"), message: t("exportFailMsg") });
    }
  });

  // 先预览合并结果，再由后台读最新的收藏并提交。
  const fileInput = document.querySelector("#importFile");
  const importButton = document.querySelector("#importBtn");
  importButton.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    importButton.disabled = true;
    let fileUrl;
    try {
      fileUrl = URL.createObjectURL(file);
      const request = { type: "IMPORT_COLLECTION_BACKUP", file: fileUrl };
      const preview = await chrome.runtime.sendMessage(request);
      if (!preview?.ok) throw new Error(preview?.error);
      const summarize = summary => [
        t("importSummary", summary),
        summary.groups ? t("importGroups", summary) : ""
      ].filter(Boolean).join("\n");
      const message = summarize(preview.summary);
      const title = t("importPreviewTitle");
      if (!preview.summary.added && !preview.summary.projects && !preview.summary.groups) {
        await LeafMoorDialog.alert({ title, message });
        return;
      }
      const confirmed = await LeafMoorDialog.confirm({
        title,
        message: `${message}\n\n${t("importPreservesLocal")}`,
        confirmText: t("import")
      });
      if (!confirmed) return;
      const result = await chrome.runtime.sendMessage({ ...request, commit: true });
      if (!result?.ok) throw new Error(result?.error);
      await LeafMoorDialog.alert({
        tone: "success",
        title: t("importDoneTitle"),
        message: summarize(result.summary)
      });
    } catch (error) {
      await LeafMoorDialog.alert({
        tone: "danger",
        title: t("importFailTitle"),
        message: t(error?.message === "invalid-backup" ? "importBadFile" : "importWriteFailed")
      });
    } finally {
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      fileInput.value = "";
      importButton.disabled = false;
    }
  });

  // 清空所有收藏
  document.querySelector("#wipeBtn").addEventListener("click", async () => {
    const confirmed = await LeafMoorDialog.confirm({
      tone: "danger",
      title: t("wipeConfirmTitle"),
      message: t("wipeConfirmMsg"),
      confirmText: t("wipeConfirmBtn")
    });
    if (!confirmed) return;
    const result = await chrome.runtime.sendMessage({ type: "CLEAR_COLLECTION" }).catch(() => null);
    if (!result?.ok) {
      await LeafMoorDialog.alert({ tone: "danger", title: t("wipe"), message: t("operationFailed") });
      return;
    }
    try { localStorage.removeItem("leafMoorPanelCache"); } catch { /* 清缓存失败不影响清空收藏 */ }
    await LeafMoorDialog.alert({
      tone: "success",
      title: t("wipeDoneTitle"),
      message: t("wipeDoneMsg")
    });
  });
}

// ── 快捷键自检 ──────────────────────────────────────────────
// 这些映射存的是 i18n 词条 key，显示时用 t() 按当前语言取词。
const COMMAND_KEYS = {
  "quick-save": "cmdSavePage",
  "toggle-translation": "cmdTranslatePage",
  "save-all-tabs": "cmdSaveAllTabs"
};
const TRIGGER_KEYS = { shortcut: "triggerShortcut", menu: "triggerMenu", panel: "triggerPanel" };
// 「封面是从哪一层拿到的」的词条 key（对应提取函数里的 imageFrom）。
const COVER_SOURCE_KEYS = {
  share: "coverShare",
  image_src: "coverImageSrc",
  itemprop: "coverItemprop",
  jsonld: "coverJsonld",
  poster: "coverPoster",
  background: "coverBackground",
  lazy: "coverLazy",
  biggest: "coverBiggest",
  youtube: "coverYoutube",
  "generic-skipped": "coverGenericSkipped",
  none: "coverNone"
};
// 「标题是从哪一层拿到的」的词条 key（对应提取函数里的 titleFrom）。
const TITLE_SOURCE_KEYS = {
  "dom-headline": "titleDomHeadline",
  share: "titleShare",
  twitter: "titleTwitter",
  "meta-title": "titleMetaTitle",
  jsonld: "coverJsonld",
  "page-title": "titlePageTitle",
  youtube: "titleYoutube",
  tab: "titleTab",
  fallback: "titleFallback",
  none: "titleNone"
};

function relativeTime(timestamp) {
  if (!timestamp) return "";
  const diff = Date.now() - timestamp;
  if (diff < 60000) return t("justNow");
  if (diff < 3600000) return t("minutesAgo", { n: Math.floor(diff / 60000) });
  if (diff < 86400000) return t("hoursAgo", { n: Math.floor(diff / 3600000) });
  return new Date(timestamp).toLocaleString(isEn() ? "en-US" : "zh-CN");
}

async function renderDiag() {
  const stored = await settingsStore.get(["leafMoorDiag", "leafMoorPanelDiag", "leafMoorLocateDiag"]);
  const diag = stored.leafMoorDiag || {};

  // 侧栏打开速度：分段耗时慢在哪一步，看这一行就知道（排查「打开慢」用）。
  const speedEl = document.querySelector("#diagPanelSpeed");
  if (speedEl) {
    const panel = stored.leafMoorPanelDiag;
    if (!panel?.at) {
      speedEl.textContent = t("panelNever");
    } else {
      // 各段含义：page = 页面/脚本就绪，cache = 读秒开快照，paint = 画第一屏，
      // data = 等存储返回，migrate = 整理旧封面，other = 没被任何一段认领的剩余时间。
      const segEntries = [
        ["page", "segPage"],
        ["cache", "segCache"],
        ["paint", "segPaint"],
        ["data", "segData"],
        ["migrate", "segMigrate"],
        ["other", "segOther"]
      ].filter(([key]) => (panel[key] ?? 0) > 0);
      const parts = [
        relativeTime(panel.at),
        t("totalSeconds", { n: (panel.total / 1000).toFixed(1) }),
        // 给个判断，免得看到数字不知道算快还是算慢。
        panel.total <= 1000 ? t("speedOk") : panel.total <= 2000 ? t("speedSlowish") : t("speedSlow"),
        ...segEntries.map(([key, label]) => `${t(label)} ${t("msUnit", { n: panel[key] })}`)
      ];
      if (panel.bytes) parts.push(t("dataSizeKB", { n: Math.round(panel.bytes / 1024) }));
      if (panel.localStorageSlow) parts.push(t("localStorageSlow"));
      if (panel.cacheHit === false) parts.push(t("cacheOff"));
      if (panel.cacheHit === true) parts.push(t("cacheOn"));
      if (panel.items != null) parts.push(t("itemsCount", { n: panel.items }));
      if (Array.isArray(panel.slow) && panel.slow.length) {
        parts.push(t("slowestFiles", { list: panel.slow.map((entry) => `${entry.name} ${t("msUnit", { n: entry.ms })}`).join(isEn() ? ", " : "、") }));
      }
      speedEl.textContent = parts.join(" · ");
    }
  }

  // 侧栏「滚到正在读那篇」的诊断：到底找没找到那张卡、滚没滚、滚完在不在视野里。
  const locateEl = document.querySelector("#diagLocate");
  if (locateEl) {
    const loc = stored.leafMoorLocateDiag;
    if (!loc?.at) {
      locateEl.textContent = t("locateNever");
    } else {
      const parts = [relativeTime(loc.at)];
      if (loc.found === false) {
        parts.push(t("locateNotFound"));
      } else {
        parts.push(loc.inView === false ? t("locateOutOfView") : t("locateInView"));
        if (loc.scrolled === false) parts.push(t("locateNoScroll"));
        if (loc.attempts != null) parts.push(t("locateAttempts", { n: loc.attempts }));
      }
      if (loc.viewport) parts.push(t("viewportPx", { n: loc.viewport }));
      locateEl.textContent = parts.join(" · ");
    }
  }

  const shortcutEl = document.querySelector("#diagShortcut");
  if (shortcutEl) {
    shortcutEl.textContent = diag.lastCommandAt
      ? t("shortcutLine", { time: relativeTime(diag.lastCommandAt), cmd: COMMAND_KEYS[diag.lastCommand] ? t(COMMAND_KEYS[diag.lastCommand]) : diag.lastCommand })
      : t("neverTriggered");
  }

  const runEl = document.querySelector("#diagRun");
  if (runEl) {
    const at = diag.lastResultAt || diag.lastRunAt;
    if (!at) {
      runEl.textContent = t("neverRan");
    } else {
      const triggerLabel = TRIGGER_KEYS[diag.lastTrigger] ? t(TRIGGER_KEYS[diag.lastTrigger]) : (diag.lastTrigger || t("triggerShortcut"));
      const parts = [
        relativeTime(at),
        t("fromTrigger", { trigger: triggerLabel }),
        t("addedCount", { n: diag.lastAdded ?? 0 }),
        t("duplicateCount", { n: diag.lastDuplicated ?? 0 })
      ];
      if (diag.lastMoved) parts.push(t("movedCount", { n: diag.lastMoved }));
      if (diag.lastEnriched) parts.push(t("enrichedCount", { n: diag.lastEnriched }));
      if (diag.lastDegraded) parts.push(t("degradedCount", { n: diag.lastDegraded }));
      runEl.textContent = parts.join(" · ");
    }
  }

  const errorRow = document.querySelector("#diagErrorRow");
  const errorEl = document.querySelector("#diagError");
  if (errorRow && errorEl) {
    const hasError = !!diag.lastError;
    errorRow.hidden = !hasError;
    if (hasError) errorEl.textContent = t("errorLine", { time: relativeTime(diag.lastErrorAt), msg: diag.lastError });
  }

  const stageEl = document.querySelector("#diagStage");
  if (stageEl) {
    if (!diag.lastStage) {
      stageEl.textContent = t("neverRan");
    } else {
      const parts = [t("stageLine", { stage: diag.lastStage, time: relativeTime(diag.lastStageAt || diag.lastRunAt) })];
      if (diag.lastProgress) parts.push(t("progressLabel", { p: diag.lastProgress }));
      if (diag.lastTabCount != null) parts.push(t("tabCount", { n: diag.lastTabCount }));
      stageEl.textContent = parts.join(" · ");
    }
  }

  // 标题和封面分别是从哪一层拿到的——抓不全的站点，看一眼这里就知道卡在哪一步。
  const coverEl = document.querySelector("#diagCover");
  if (coverEl) {
    if (!diag.lastCoverAt) {
      coverEl.textContent = t("coverNever");
    } else {
      const titleLabel = TITLE_SOURCE_KEYS[diag.lastTitleFrom] ? t(TITLE_SOURCE_KEYS[diag.lastTitleFrom]) : (diag.lastTitleFrom || t("unknown"));
      const coverLabel = COVER_SOURCE_KEYS[diag.lastCoverFrom] ? t(COVER_SOURCE_KEYS[diag.lastCoverFrom]) : (diag.lastCoverFrom || t("unknown"));
      const extra = diag.lastCoverTitle ? (isEn() ? ` (${diag.lastCoverTitle})` : `（${diag.lastCoverTitle}）`) : "";
      coverEl.textContent = [relativeTime(diag.lastCoverAt), t("coverLine", { title: titleLabel, cover: coverLabel }) + extra].join(" · ");
    }
  }
}

init();
