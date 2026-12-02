(() => {
  const settingsActions = new Set([
    "AI_CONFIG_GET", "AI_PROFILE_SAVE", "AI_PROFILE_TEST", "AI_PROFILE_DELETE", "AI_CONFIG_UPDATE"
  ]);
  const singleReviewActions = new Set([
    "AI_REVIEW_STATE", "AI_APPLY", "AI_DISMISS", "AI_RETRY", "AI_UNDO", "AI_CANCEL"
  ]);
  const libraryActions = new Set(["AI_PREVIEW_ENQUEUE", "AI_ENQUEUE_SELECTED", "AI_APPLY_BULK"]);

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
      const config = await globalThis.LaterOnAIModel.getConfig();
      if (config.unavailable) return { ok: false, error: "STORAGE_UNAVAILABLE" };
      const active = config.profiles.find(({ id, tested }) => id === config.activeId && tested);
      return {
        ok: true, enabled: config.enabled === true, autoApply: config.autoApply === true,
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
    const result = await globalThis.LaterOnAIModel.handleSettings(message);
    if (result.ok && result.changed) {
      globalThis.LaterOnAIJobs?.configChanged?.();
      await chrome.storage.local.set({ laterOnAIRevision: crypto.randomUUID() }).catch(() => {});
    }
    return result;
  }

  function handleMessage(message, sender, respond) {
    let result;
    if (message.type === "AI_SETTINGS_STATUS") {
      if (!isTrustedPage(sender, "settings.html")) return;
      result = status();
    } else if (settingsActions.has(message.type)) {
      if (!isTrustedPage(sender, "ai-settings.html")) return;
      result = settings(message);
    } else if (singleReviewActions.has(message.type) || libraryActions.has(message.type)) {
      if (isTrustedPage(sender, "library.html")) {
        result = globalThis.LaterOnAIJobs.handle(message);
      } else if (singleReviewActions.has(message.type) && matchesPage(sender, "sidepanel.html")) {
        if (message.type === "AI_REVIEW_STATE" && (typeof message.itemId !== "string" || !message.itemId)) return;
        if (message.type === "AI_CANCEL" && (message.batchId != null || !message.jobId)) return;
        result = isTrustedSidePanel(sender).then((allowed) =>
          allowed ? globalThis.LaterOnAIJobs.handle(message) : { ok: false, error: "FORBIDDEN" });
      } else {
        return;
      }
    } else {
      return;
    }
    Promise.resolve(result).then(respond, () => respond({ ok: false, error: "STORAGE_UNAVAILABLE" }));
    return true;
  }

  globalThis.LaterOnAIRouter = { handleMessage, isReady, isTrustedPage };
})();
