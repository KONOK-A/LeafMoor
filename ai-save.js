(() => {
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const ITEMS = "leafMoorItems";
  const trustedPicker = (sender) => globalThis.LeafMoorAIRouter?.isTrustedPage(sender, "batch-picker.html");

  async function readyOffer(generation) {
    try {
      const approval = await globalThis.LeafMoorAIJobs?.approvalFor?.(generation);
      if (!approval) return null;
      const config = await globalThis.LeafMoorAIModel?.getConfig();
      const revision = config?.executionRevision ?? config?.revision;
      if (config?.unavailable || config?.enabled !== true || config.activeId !== approval.profileId ||
          (revision !== undefined && revision !== approval.revision) ||
          !config.profiles?.some(({ id, tested }) => id === config.activeId && tested === true)) return null;
      return { approval, config };
    } catch {
      return null;
    }
  }

  function canSend(tab, config) {
    return !tab.incognito && !globalThis.LeafMoorAIModel.blocked?.(tab, config);
  }

  function singleWriting(offer, tab) {
    return !!offer && offer.config.autoOnSave !== false && offer.config.autoWrite === true && canSend(tab, offer.config);
  }

  function sameApproval(previous, current) {
    return previous && current && previous.revision === current.revision &&
      previous.profileId === current.profileId && previous.generation === current.generation;
  }

  async function pickerOffer(batch, sender, seenUrls) {
    if (!trustedPicker(sender) || (!batch.aiOnly && !batch.tabs.some((tab) => !tab.incognito))) return {};
    if (batch.singleSave) {
      batch.aiSingleNew = !seenUrls.size;
      const offer = batch.aiSingleNew ? await readyOffer(batch.generation) : null;
      batch.aiSingleApproval = singleWriting(offer, batch.tabs[0]) ? offer.approval : null;
      return batch.aiSingleApproval ? { writeSingle: true } : {};
    }
    if (!batch.allowAI && !batch.aiOnly) return {};
    const offer = await readyOffer(batch.generation);
    const candidates = [];
    let duplicateSkips = 0;
    for (const tab of batch.tabs) {
      const url = LeafMoorUrl.normalize(tab.url);
      if (seenUrls.has(url)) duplicateSkips++;
      else if (offer && canSend(tab, offer.config)) candidates.push(url);
      seenUrls.add(url);
    }
    batch.aiCandidateUrls = candidates;
    batch.aiApproval = offer?.approval;
    batch.aiAutoMove = offer?.config.autoApply === true;
    if (!candidates.length && !batch.aiOnly) return {};
    const vision = offer && globalThis.LeafMoorAIModel?.visionReady?.(offer.config);
    return { ai: { only: batch.aiOnly, maxRequests: candidates.length, duplicateSkips,
      autoMove: batch.aiAutoMove,
      ...(vision && { maxVision: candidates.length }), ...(candidates.length > 0 && { writing: true }) } };
  }

  async function confirmIntent(batch, sender, mode, batchId) {
    if (mode === undefined) {
      if (batch.aiOnly) return null;
      if (!batch.singleSave || !batch.aiSingleNew || !trustedPicker(sender)) return {};
      const previous = batch.aiSingleApproval;
      const offer = await readyOffer(batch.generation);
      const writes = singleWriting(offer, batch.tabs[0]);
      if (!writes && !previous) return {};
      if (!writes || !sameApproval(previous, offer.approval)) return { staleApproval: true };
      return { aiIntent: "write-only", aiBatch: { total: 1, approval: previous, policy: {
        write: true, classify: false, movePolicy: "keep"
      } } };
    }
    if (!trustedPicker(sender)) return null;
    if (mode === "plain") return batch.aiOnly && batch.aiCandidateUrls?.length === 0 ? {} : null;
    if (!batch.aiCandidateUrls?.length) return { staleApproval: true };
    if (mode !== "ai" && (mode !== "write" || batch.aiOnly)) return null;
    const previous = batch.aiApproval;
    const offer = await readyOffer(batch.generation);
    if (!sameApproval(previous, offer?.approval)) {
      return { staleApproval: true };
    }
    const aiCandidateUrls = new Set(batch.aiCandidateUrls);
    return {
      aiIntent: mode === "write" ? "write-only" : "organize",
      aiCandidateUrls,
      aiBatch: { batchId, total: aiCandidateUrls.size, approval: previous, policy: {
        write: true, classify: mode === "ai",
        movePolicy: mode === "write" ? "keep" : batch.aiAutoMove ? "auto" : "suggest"
      } }
    };
  }

  function entry(item, tab, meta, intent) {
    return { item, intent, tab: {
      tabId: tab.id, windowId: tab.windowId, url: tab.url,
      ...(meta.imageCandidates?.length && { metadata: { imageCandidates: meta.imageCandidates } }),
      documentId: meta.documentId, navigationEntryId: meta.navigationEntryId, incognito: tab.incognito === true
    } };
  }

  async function commit(items, entries, generation, batch, collectionPatch) {
    const ordinary = { ...collectionPatch, [ITEMS]: items };
    if (!entries.length || !globalThis.LeafMoorAIJobs) {
      await localStore.set(ordinary);
      return batch ? entries.length : 0;
    }
    const staged = { ...ordinary };
    let before;
    let keys;
    let skipped = 0;
    try {
      const queued = await globalThis.LeafMoorAIJobs.stageNew(staged, entries, generation, batch);
      if (batch) skipped = entries.length - queued;
      keys = Object.keys(staged);
      if (keys.some(key => !Object.hasOwn(ordinary, key))) before = await localStore.get(keys);
    } catch {
      skipped = entries.length;
    }
    if (!before) {
      await localStore.set(ordinary);
      return skipped;
    }
    try {
      await localStore.set(staged);
    } catch (error) {
      // A rejected combined write may already have reached storage.
      const current = await localStore.get(keys);
      const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
      if (equal(current[ITEMS], items)) {
        return keys.every((key) => equal(current[key], staged[key])) ? skipped : entries.length;
      }
      if (!keys.every((key) => equal(current[key], before[key]))) throw error;
      await localStore.set(ordinary);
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
    if (!item || tab.incognito || item.aiExcluded || globalThis.LeafMoorAIJobs?.hasPendingTab?.(item.id)) return;
    const reference = entry(item, tab, meta).tab;
    Promise.resolve(globalThis.LeafMoorMaterials?.warm(item, reference, meta, generation)).catch(() => {});
  }

  globalThis.LeafMoorAISave = { pickerOffer, confirmIntent, entry, commit, skippedNotice, warm };
})();
