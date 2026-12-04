(() => {
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const settingsActions = new Set([
    "AI_CONFIG_GET", "AI_PROFILE_CONNECT", "AI_PROFILE_SAVE", "AI_PROFILE_TEST", "AI_PROFILE_TEST_VISION", "AI_PROFILE_DELETE", "AI_CONFIG_UPDATE"
  ]);
  const singleReviewActions = new Set([
    "AI_REVIEW_STATE", "AI_APPLY", "AI_DISMISS", "AI_RETRY", "AI_UNDO", "AI_CANCEL",
    "AI_WRITE_PREVIEW", "AI_WRITE_ADOPT", "AI_WRITE_RESTORE", "AI_QUICK_WRITE", "AI_UNDO_QUICK_WRITE", "AI_FILL_X_POST"
  ]);
  const libraryActions = new Set([
    "AI_PREVIEW_ENQUEUE", "AI_ENQUEUE_SELECTED", "AI_APPLY_BULK", "AI_PREVIEW_QUICK_WRITE", "AI_ENQUEUE_QUICK_WRITE"
  ]);

  function extensionOrigin() {
    return chrome.runtime.getURL("").replace(/\/$/, "");
  }

  function matchesPage(sender, file) {
    return !!chrome.runtime.id && sender?.id === chrome.runtime.id &&
      (sender.origin === undefined || sender.origin === extensionOrigin()) &&
      sender.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL(file);
  }

  function isTrustedPage(sender, file) {
    return matchesPage(sender, file) && sender.frameId === 0;
  }

  async function isTrustedSidePanel(sender) {
    if (!matchesPage(sender, "sidepanel.html")) return false;
    if (sender.frameId === 0) return true;
    // Native side panels can omit both frameId and documentId.
    if (sender.tab || sender.frameId !== undefined || sender.origin !== extensionOrigin()) return false;
    const documentIds = typeof sender.documentId === "string" && sender.documentId
      ? [sender.documentId] : undefined;
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["SIDE_PANEL"], documentUrls: [sender.url], ...(documentIds ? { documentIds } : {})
    });
    return contexts.some(({ documentUrl, documentOrigin }) =>
      documentUrl === sender.url && documentOrigin === extensionOrigin());
  }

  async function status() {
    try {
      const config = await globalThis.LeafMoorAIModel.getConfig();
      if (config.unavailable) return { ok: false, error: "STORAGE_UNAVAILABLE" };
      const active = config.profiles.find(({ id, tested }) => id === config.activeId && tested);
      return {
        ok: true, enabled: config.enabled === true, autoOnSave: config.autoOnSave !== false,
        autoWrite: config.autoWrite === true, autoClassify: config.autoClassify !== false, autoApply: config.autoApply === true,
        ready: !!active, activeName: active?.name || ""
      };
    } catch {
      return { ok: false, error: "STORAGE_UNAVAILABLE" };
    }
  }

  async function isReady() {
    const state = await status();
    return state.ok && state.enabled && state.ready;
  }

  async function settings(message) {
    const result = await globalThis.LeafMoorAIModel.handleSettings(message);
    if (result.ok && result.changed) {
      globalThis.LeafMoorAIJobs?.configChanged?.();
      await localStore.set({ leafMoorAIRevision: crypto.randomUUID() }).catch(() => {});
    }
    return result;
  }

  function handleMessage(message, sender, respond) {
    let result;
    if (message.type === "AI_SETTINGS_STATUS") {
      if (!isTrustedPage(sender, "settings.html")) return;
      result = status();
    } else if (message.type === "AI_DEEP_EXPORT") {
      if (!isTrustedPage(sender, "settings.html") || !Array.isArray(message.items) || message.items.length > 32) return;
      result = globalThis.LeafMoorDeep.exportRecords(message.items).then(records => ({ ok: true, records }));
    } else if (message.type.startsWith("AI_DEEP_") || message.type.startsWith("REFRESH_")) {
      const service = message.type.startsWith("REFRESH_") ? globalThis.LeafMoorRefresh : globalThis.LeafMoorDeep;
      if (isTrustedPage(sender, "library.html")) result = service.handle(message);
      else if (matchesPage(sender, "sidepanel.html")) {
        result = isTrustedSidePanel(sender).then(allowed =>
          allowed ? service.handle(message) : { ok: false, error: "FORBIDDEN" });
      } else return;
    } else if (settingsActions.has(message.type)) {
      if (!isTrustedPage(sender, "ai-settings.html")) return;
      result = settings(message);
    } else if (singleReviewActions.has(message.type) || libraryActions.has(message.type)) {
      if (isTrustedPage(sender, "library.html")) {
        result = globalThis.LeafMoorAIJobs.handle(message);
      } else if (singleReviewActions.has(message.type) && matchesPage(sender, "sidepanel.html")) {
        const oneItem = typeof message.itemId === "string" && Boolean(message.itemId);
        const summaryOnly = message.itemId === undefined && message.summaryOnly === true;
        if (message.type === "AI_REVIEW_STATE" && !oneItem && !summaryOnly) return;
        if ((message.type === "AI_QUICK_WRITE" || message.type === "AI_UNDO_QUICK_WRITE") && !oneItem) return;
        if (message.type === "AI_CANCEL" && (message.batchId != null || !message.jobId)) return;
        result = isTrustedSidePanel(sender).then((allowed) =>
          allowed ? globalThis.LeafMoorAIJobs.handle(message) : { ok: false, error: "FORBIDDEN" });
      } else {
        return;
      }
    } else {
      return;
    }
    Promise.resolve(result).then(respond, () => respond({ ok: false, error: "STORAGE_UNAVAILABLE" }));
    return true;
  }

  globalThis.LeafMoorAIRouter = { handleMessage, isReady, isTrustedPage };
})();
