(() => {
  const ITEMS = "laterOnItems";
  const trustedPicker = (sender) => globalThis.LaterOnAIRouter?.isTrustedPage(sender, "batch-picker.html");

  async function writingConfig() {
    try {
      const config = await globalThis.LaterOnAIModel?.getConfig();
      if (config?.unavailable || config?.enabled !== true || config.autoWrite !== true) return null;
      return config.profiles?.some(({ id, tested }) => id === config.activeId && tested === true) ? config : null;
    } catch {
      return null;
    }
  }

  function canSend(tab, config) {
    return !tab.incognito && (!config || !globalThis.LaterOnAIModel.blocked?.(tab, config));
  }

  async function pickerOffer(batch, sender, seenUrls) {
    if (!trustedPicker(sender) || (!batch.aiOnly && !batch.tabs.some((tab) => !tab.incognito))) return {};
    if (batch.singleSave) {
      if (seenUrls.size) return {};
      const config = await writingConfig();
      return config && config.autoOnSave !== false && canSend(batch.tabs[0], config) ? { writeSingle: true } : {};
    }
    if (!batch.allowAI && !batch.aiOnly) return {};
    const approval = await globalThis.LaterOnAIJobs?.approvalFor?.(batch.generation);
    if (!approval && !batch.aiOnly) return {};
    const config = approval ? await writingConfig() : null;
    const writing = !!config;
    const candidates = [];
    let duplicateSkips = 0;
    for (const tab of batch.tabs) {
      const url = LaterOnUrl.normalize(tab.url);
      if (seenUrls.has(url)) duplicateSkips++;
      else if (approval && canSend(tab, config)) candidates.push(url);
      seenUrls.add(url);
    }
    batch.aiCandidateUrls = candidates;
    batch.aiApproval = approval;
    batch.aiWriting = writing;
    const vision = globalThis.LaterOnAIModel?.visionReady?.(config || await globalThis.LaterOnAIModel?.getConfig?.());
    return { ai: { only: batch.aiOnly, maxRequests: candidates.length, duplicateSkips,
      ...(vision && { maxVision: candidates.length }), ...(writing ? { writing } : {}) } };
  }

  async function confirmIntent(batch, sender, mode, batchId) {
    if (mode === undefined) {
      if (batch.aiOnly) return null;
      const config = batch.singleSave && trustedPicker(sender) && await writingConfig();
      return config && config.autoOnSave !== false && canSend(batch.tabs[0], config) ? { aiIntent: "write-only" } : {};
    }
    if (!trustedPicker(sender) || !Array.isArray(batch.aiCandidateUrls)) return null;
    if (mode !== "ai" && (mode !== "write" || batch.aiOnly || !batch.aiWriting)) return null;
    const previous = batch.aiApproval;
    const current = await globalThis.LaterOnAIJobs?.approvalFor?.(batch.generation);
    if (!previous || !current || previous.revision !== current.revision ||
        previous.profileId !== current.profileId || previous.generation !== current.generation ||
        (mode === "write" && !await writingConfig())) {
      return { staleApproval: true };
    }
    const aiCandidateUrls = new Set(batch.aiCandidateUrls);
    return {
      aiIntent: mode === "write" ? "write-only" : "organize",
      aiCandidateUrls,
      aiBatch: { batchId, total: aiCandidateUrls.size, approval: previous }
    };
  }

  function entry(item, tab, meta, intent) {
    return { item, intent, tab: {
      tabId: tab.id, windowId: tab.windowId, url: tab.url,
      ...(meta.imageCandidates?.length && { metadata: { imageCandidates: meta.imageCandidates } }),
      documentId: meta.documentId, navigationEntryId: meta.navigationEntryId, incognito: tab.incognito === true
    } };
  }

  async function commit(items, entries, generation, batch) {
    const ordinary = { [ITEMS]: items };
    if (!entries.length || !globalThis.LaterOnAIJobs) {
      await chrome.storage.local.set(ordinary);
      return batch ? entries.length : 0;
    }
    const staged = { ...ordinary };
    let before;
    let keys;
    let skipped = 0;
    try {
      const queued = await globalThis.LaterOnAIJobs.stageNew(staged, entries, generation, batch);
      if (batch) skipped = entries.length - queued;
      keys = Object.keys(staged);
      if (keys.length > 1) before = await chrome.storage.local.get(keys);
    } catch {
      skipped = entries.length;
    }
    if (!before) {
      await chrome.storage.local.set(ordinary);
      return skipped;
    }
    try {
      await chrome.storage.local.set(staged);
    } catch (error) {
      // A rejected combined write may already have reached storage.
      const current = await chrome.storage.local.get(keys);
      const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
      if (equal(current[ITEMS], items)) {
        return keys.every((key) => equal(current[key], staged[key])) ? skipped : entries.length;
      }
      if (!keys.every((key) => equal(current[key], before[key]))) throw error;
      await chrome.storage.local.set(ordinary);
      return entries.length;
    }
    return skipped;
  }

  function skippedNotice(count, en, intent) {
    if (!count) return undefined;
    if (intent === "write-only") {
      return en ? `Pages saved. AI writing skipped for ${count}.` : `网页已保存。有 ${count} 篇未启动 AI 写作。`;
    }
    return en
      ? `Pages saved. AI organization skipped for ${count}.`
      : `网页已保存。有 ${count} 篇未启动 AI 整理。`;
  }

  function warm(item, tab, meta, generation) {
    if (!item || tab.incognito || item.aiExcluded || globalThis.LaterOnAIJobs?.hasPendingTab?.(item.id)) return;
    const reference = entry(item, tab, meta).tab;
    Promise.resolve(globalThis.LaterOnMaterials?.warm(item, reference, meta, generation)).catch(() => {});
  }

  globalThis.LaterOnAISave = { pickerOffer, confirmIntent, entry, commit, skippedNotice, warm };
})();
