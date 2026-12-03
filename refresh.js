// Background refreshes use the collection writer to commit each group and its undo receipt together.
(() => {
  "use strict";
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;

  const KEY = "leafMoorRefreshBatch";
  const TEMP = "leafMoorRefreshTab";
  const ALARM = "leafMoorRefreshRecovery";
  const ITEMS = "leafMoorItems";
  const GENERATION = "leafMoorCollectionGeneration";
  const empty = { ok: true, batch: null };
  const controllers = new Map();
  const writingFields = ["title", "description"];
  const metadataFields = [...writingFields, "image", "favicon", "source"];
  let pumping;
  let wakeAgain = false;
  let temporary;
  let temporaryQueue = Promise.resolve();

  const fail = code => ({ ok: false, error: code });
  const currentGeneration = stored => stored[GENERATION] ?? 0;
  const currentBatch = stored => stored[KEY]?.generation === currentGeneration(stored) ? stored[KEY] : null;
  const same = (a, b) => a === b || (a && b && typeof a === "object" &&
    typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
  const itemIdentity = item => [item.url, item.savedAt ?? null, item.aiWriting?.identityRevision ?? null];
  const canRefresh = item => item && item.kind !== "tabs" && safeUrl(item.url);
  const fieldRevision = (item, field) => item.aiWriting?.[field]?.revision ?? 0;
  const fieldApprovals = item => writingFields.map(field => [fieldRevision(item, field), item[field + "Edited"] === true]);
  const protectedField = (item, field) => item[field + "Edited"] === true ||
    globalThis.LeafMoorWriting?.protects(item, field) === true;
  const hasWork = batch => batch && (batch.entries.some(entry => entry.status === "queued") || batch.rewritePending);
  const readBatch = () => localStore.get([KEY, GENERATION]);
  const readCollection = () => localStore.get([KEY, GENERATION, ITEMS]);

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
    } catch {
      return null;
    }
  }

  function uniqueItems(items) {
    const result = new Map();
    for (const item of items || []) {
      if (!item || typeof item.id !== "string") continue;
      result.set(item.id, result.has(item.id) ? null : item);
    }
    return result;
  }

  function configStamp(config) {
    return {
      revision: config?.executionRevision ?? config?.revision,
      activeId: config?.activeId ?? null,
      visionProfileId: config?.visionProfileId ?? null
    };
  }

  async function getConfig() {
    try {
      return await globalThis.LeafMoorAIModel?.getConfig();
    } catch {
      return null;
    }
  }

  function ready(config) {
    return config?.enabled === true && config.profiles?.some(profile => profile.id === config.activeId && profile.tested === true);
  }

  function status(batch) {
    if (!batch) return empty;
    const counts = { queued: 0, updated: 0, skipped: 0, failed: 0, canceled: 0, undone: 0 };
    const reasons = {};
    let canUndo = false;
    for (const entry of batch.entries) {
      counts[entry.status]++;
      if (entry.status === "failed") reasons[entry.reason] = (reasons[entry.reason] || 0) + 1;
      if (entry.receipt?.length) canUndo = true;
    }
    return { ok: true, batch: {
      id: batch.id, total: batch.entries.length, ...counts, reasons,
      failures: counts.failed && !hasWork(batch) ? batch.entries.filter(entry => entry.status === "failed")
        .map(({ id, reason }) => ({ id, reason })) : [],
      running: Boolean(hasWork(batch)), rewritePending: batch.rewritePending === true,
      writing: batch.writing ?? 0, writingError: batch.writingError ?? "", canUndo
    } };
  }

  async function preview(message) {
    if (!validIds(message.ids)) return fail("INVALID_REQUEST");
    const [stored, config] = await Promise.all([readCollection(), getConfig()]);
    const generation = currentGeneration(stored);
    if (message.generation !== undefined && message.generation !== generation) return fail("STALE");
    const items = uniqueItems(stored[ITEMS]);
    const ids = [...new Set(message.ids)];
    const refreshable = ids.map(id => items.get(id)).filter(canRefresh);
    const selected = ready(config) ? refreshable.filter(item => !globalThis.LeafMoorAIModel.blocked(item, config)) : [];
    const vision = globalThis.LeafMoorAIModel?.visionReady?.(config) === true;
    return { ok: true, generation, revision: configStamp(config).revision, selected: ids.length,
      refreshable: refreshable.length, writing: selected.length, vision: vision ? selected.length : 0 };
  }

  function validIds(ids) {
    return Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === "string" && id.length > 0);
  }

  async function start(message) {
    const flags = ["onlyMissing", "rewrite", "overwriteHandwritten", "allowBackgroundTabs"];
    if (!validIds(message.ids) || flags.some(key => message[key] !== undefined && typeof message[key] !== "boolean")) {
      return fail("INVALID_REQUEST");
    }
    const config = message.rewrite ? await getConfig() : null;
    if (message.rewrite && (!ready(config) || configStamp(config).revision !== message.revision)) return fail("CONFIG_CHANGED");
    return queueItemWrite(async () => {
      const stored = await readCollection();
      const generation = currentGeneration(stored);
      if (message.generation !== generation) return fail("STALE");
      if (hasWork(currentBatch(stored))) return fail("BUSY");
      const items = uniqueItems(stored[ITEMS]);
      const entries = [...new Set(message.ids)].map(id => {
        const item = items.get(id);
        return canRefresh(item)
          ? { id, identity: itemIdentity(item), status: "queued",
            ...(message.rewrite && { approval: fieldApprovals(item) }) }
          : { id, status: "skipped" };
      });
      const batch = {
        id: crypto.randomUUID(), generation, entries, attempt: 0,
        options: Object.fromEntries(flags.map(key => [key, message[key] === true])),
        ...(message.rewrite && { model: configStamp(config), rewritePending: entries.some(entry => entry.status === "queued") })
      };
      await localStore.set({ [KEY]: batch });
      return status(batch);
    });
  }

  function publicUrl(item, config) {
    // Anonymous refresh shares the model's site exclusions and article fetch URL policy.
    if (item.incognito || item.aiExcluded || !config || config.unavailable ||
        globalThis.LeafMoorAIModel?.blocked(item, config)) return "";
    const source = globalThis.LeafMoorAIBody?.anonymousTarget?.(item.url);
    if (!source) return "";
    const watch = globalThis.LeafMoorBili?.watchUrl(source.url);
    if (!watch) return source.url;
    return globalThis.LeafMoorAIModel.blocked({ url: watch }, config) ? "" : watch;
  }

  function matchingUrl(left, right) {
    const from = safeUrl(left);
    const to = safeUrl(right);
    if (!from || !to) return false;
    const video = globalThis.LeafMoorBili?.video(right);
    if (video) return globalThis.LeafMoorBili.video(left)?.key === video.key;
    if (left === right || (typeof normalizeUrl === "function" && normalizeUrl(left) === normalizeUrl(right))) return true;
    const samePage = from.host === to.host && from.pathname === to.pathname &&
      from.search === to.search && from.hash === to.hash;
    return samePage && from.protocol === "https:" && to.protocol === "http:";
  }

  function usableTab(tab, url) {
    return tab && !tab.incognito && !tab.discarded && !tab.frozen && tab.status === "complete" &&
      (!tab.pendingUrl || tab.pendingUrl === tab.url) && matchingUrl(tab.url, url);
  }

  function relinquish(id, taken = false, uncertain = false) {
    if (temporary?.id !== id || temporary.closing) return;
    temporary.released = true;
    temporary.taken ||= taken;
    if (uncertain) temporary.uncertain = true;
    const session = chrome.storage.session;
    if (!session) return;
    void session.get(TEMP).then(stored => {
      if (stored[TEMP]?.id === id) return session.remove(TEMP);
    }).catch(() => {});
  }

  chrome.tabs?.onActivated?.addListener(({ tabId }) => relinquish(tabId, true));
  chrome.tabs?.onRemoved?.addListener(tabId => relinquish(tabId));
  chrome.tabs?.onUpdated?.addListener((tabId, change, tab) => {
    if (tabId !== temporary?.id) return;
    const changedPage = change.url && change.url !== temporary.blank && !matchingUrl(change.url, temporary.url);
    if (tab.active || changedPage) relinquish(tabId, tab.active, changedPage && !tab.active && !temporary.taken);
  });

  async function disposeTemporary(owner) {
    if (!owner) return;
    try {
      const tab = await chrome.tabs.get(owner.id);
      if (!tab || tab.incognito || tab.windowId !== owner.windowId) return;
      const differentPage = tab.url !== owner.blank && !matchingUrl(tab.url, owner.url);
      const differentPending = tab.pendingUrl && tab.pendingUrl !== owner.blank && !matchingUrl(tab.pendingUrl, owner.url);
      if (tab.active || differentPage || differentPending) owner.released = true;
      if (!tab.active && !owner.taken && (differentPage || differentPending)) owner.uncertain = true;
      if (owner.released && !owner.wasMuted && tab.mutedInfo?.muted &&
          tab.mutedInfo.extensionId === chrome.runtime?.id) await chrome.tabs.update(tab.id, { muted: false });
      if (owner.released) return;
      owner.closing = true;
      await chrome.tabs.remove(tab.id);
    } catch { /* A user may already have closed the tab. */ }
    finally {
      if (temporary === owner) temporary = null;
      const session = chrome.storage.session;
      if (session) {
        const current = (await session.get(TEMP).catch(() => ({})))[TEMP];
        if (current?.id === owner.id) await session.remove(TEMP).catch(() => {});
      }
    }
  }

  async function waitForTab(owner, signal) {
    const until = Date.now() + 12000;
    while (!owner.released && !signal.aborted && Date.now() < until) {
      const tab = await chrome.tabs.get(owner.id).catch(() => null);
      if (!tab || tab.active || tab.windowId !== owner.windowId) return null;
      if (usableTab(tab, owner.url)) return tab;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return null;
  }

  function inTemporaryTab(url, batch, signal, read) {
    const pending = temporaryQueue.then(async () => {
      if (signal.aborted) return null;
      const latest = currentBatch(await readBatch());
      if (latest?.id !== batch.id || signal.aborted) return null;
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
      const window = windows.find(entry => entry.focused && !entry.incognito) || windows.find(entry => !entry.incognito);
      if (!window || signal.aborted) return null;
      const blank = "about:blank#leafmoor-refresh-" + crypto.randomUUID();
      const tab = await chrome.tabs.create({ url: blank, active: false, windowId: window.id });
      const owner = { id: tab.id, windowId: window.id, blank, url, released: tab.active === true,
        wasMuted: tab.mutedInfo?.muted === true };
      temporary = owner;
      let result;
      try {
        if (owner.released || signal.aborted) return null;
        if (chrome.storage.session) await chrome.storage.session.set({ [TEMP]: { ...owner } });
        if (owner.released || signal.aborted) return null;
        await chrome.tabs.update(tab.id, { muted: true, url });
        const loaded = await waitForTab(owner, signal);
        if (loaded && !owner.released && !signal.aborted) result = await read(loaded);
      } finally {
        await disposeTemporary(owner);
      }
      // An unrelated navigation relinquishes this tab only. Other bookmarks can still load.
      if (owner.uncertain) return { reason: "TAB_REDIRECTED" };
      return owner.released ? null : result;
    });
    temporaryQueue = pending.catch(() => {});
    return pending;
  }

  async function collect(item, tab, metadata, config, signal, generation, allowPublicFetch) {
    const tabRef = tab && metadata?.documentId ? {
      tabId: tab.id, windowId: tab.windowId, url: tab.url, documentId: metadata.documentId,
      navigationEntryId: metadata.navigationEntryId
    } : null;
    try {
      return await globalThis.LeafMoorMaterials?.collect(item, tabRef, config, signal, {
        refresh: true, generation, metadata, allowPublicFetch
      });
    } catch {
      // Material acquisition can fail independently of refreshed page information.
      return null;
    }
  }

  function metadataValues(metadata, item) {
    if (!metadata) return {};
    const values = {};
    const title = globalThis.LeafMoorBili?.videoId(item.url) ? globalThis.LeafMoorBili.cleanTitle(metadata.title) : metadata.title;
    if (title && !["none", "tab"].includes(metadata.titleFrom) &&
        !isPlaceholderText(title, metadata.source || item.source)) values.title = title;
    if (hasSummary(metadata.description)) values.description = metadata.description;
    if (safeUrl(metadata.image) && !isIconLikeImage(metadata.image)) values.image = metadata.image;
    if (safeUrl(metadata.favicon)) values.favicon = metadata.favicon;
    if (metadata.source && metadata.source !== safeHostname(item.url)) values.source = metadata.source;
    return values;
  }

  function freshPart(material, part) {
    const value = material?.[part];
    return Boolean(value && (!Array.isArray(value) || value.length) && (material.fresh === undefined || material.fresh[part]));
  }

  function freshMaterials(material) {
    return ["text", "images", "captions"].some(part => freshPart(material, part));
  }

  function newerMaterials(live, fetched) {
    if (!live || !fetched) return live || fetched;
    const result = { ...live, fresh: {} };
    for (const part of ["text", "images", "captions"]) {
      if (!freshPart(live, part) && freshPart(fetched, part)) {
        result[part] = fetched[part];
        if (part === "text") result.source = fetched.source;
      }
      result.fresh[part] = freshPart(live, part) || freshPart(fetched, part);
    }
    return result;
  }

  async function readItem(item, batch, signal) {
    const config = await getConfig();
    const publicTarget = publicUrl(item, config);
    const readTab = async tab => {
      if (new URL(tab.url).hostname !== new URL(item.url).hostname &&
          globalThis.LeafMoorAIModel?.blocked({ url: tab.url }, config)) return null;
      const metadata = await extractTabMetadata(tab, { allowServerFallback: false });
      if (signal.aborted || !metadata?.documentId || !matchingUrl(metadata.url, item.url)) return null;
      const verified = await chrome.tabs.get(tab.id).catch(() => null);
      if (signal.aborted || !usableTab(verified, item.url)) return null;
      const materials = await collect(item, tab, metadata, config, signal, batch.generation, false);
      return { metadata, materials };
    };
    const tabs = await chrome.tabs.query({});
    const open = tabs.find(tab => usableTab(tab, item.url) && tab.url === item.url) ||
      tabs.find(tab => usableTab(tab, item.url));
    let result = open ? await readTab(open) : null;
    if (signal.aborted) return {};
    if (publicTarget && !Object.keys(metadataValues(result?.metadata, item)).length && !freshPart(result?.materials, "text")) {
      const metadata = await refetchMetaFromServer(publicTarget, { signal, publicOnly: true });
      const materials = await collect(item, null, metadata, config, signal, batch.generation, true);
      result = { metadata, materials };
    }
    if (signal.aborted) return {};
    const values = metadataValues(result?.metadata, item);
    const material = result?.materials;
    const missingMaterial = globalThis.LeafMoorAIModel?.liveBodyAllowed?.(item, config) &&
      (!freshPart(material, "text") || (globalThis.LeafMoorCaptions?.identity(item.url) && !freshPart(material, "captions")));
    const needsPage = !values.title || !values.description || !values.image || missingMaterial;
    if (!open && publicTarget && needsPage && batch.options.allowBackgroundTabs) {
      const target = globalThis.LeafMoorBili?.videoId(item.url) ? publicTarget : item.url;
      const temporaryResult = await inTemporaryTab(target, batch, signal, readTab)
        .catch(() => ({ reason: "UNAVAILABLE" }));
      // Opening a tab is optional enrichment. Keep verified public metadata if that step fails.
      if (temporaryResult?.reason && !Object.keys(values).length && !freshMaterials(material) &&
          !result?.metadata?.xPost && !result?.metadata?.githubText) return temporaryResult;
      const liveValues = metadataValues(temporaryResult?.metadata, item);
      if (Object.keys(liveValues).length || freshMaterials(temporaryResult?.materials)) {
        const metadata = { ...result?.metadata, ...temporaryResult.metadata, ...values, ...liveValues };
        // The player heading can describe the entire series, even on a specific part's page.
        if (values.title && (!liveValues.title || globalThis.LeafMoorBili?.video(item.url)?.part > 1)) {
          metadata.title = values.title;
          metadata.titleFrom = result.metadata.titleFrom || "page";
        }
        result = { metadata, materials: newerMaterials(temporaryResult.materials, material) };
      }
    }
    if (freshPart(result?.materials, "text") && !metadataValues(result.metadata, item).description) {
      const text = result.materials.text.replace(/\s+/g, " ").trim();
      if (hasSummary(text)) result.metadata = { ...result.metadata, description: text.length > 500
        ? Array.from(text).slice(0, 499).join("").trimEnd() + "…" : text };
    }
    if (result?.metadata && !Object.keys(metadataValues(result.metadata, item)).length &&
        !result.metadata.xPost && !result.metadata.githubText) {
      delete result.metadata;
    }
    return result || {};
  }

  async function valueHash(value) {
    if (typeof value === "string" && value.length <= 512) return "text:" + value;
    if (value === undefined) return null;
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    return "sha256:" + Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
      .map(byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async function applyResult(item, before, result, options) {
    const updated = { ...item };
    const receipt = [];
    const original = { ...item.originalMetadata };
    const values = metadataValues(result.metadata, item);
    let originalChanged = false;

    async function update(target, field, next, scope, mirrorPrevious) {
      const previous = target[field];
      if (same(previous, next)) return;
      const revision = !scope && writingFields.includes(field) ? fieldRevision(item, field) : undefined;
      receipt.push({ field, scope, previous, expected: await valueHash(next),
        ...(mirrorPrevious !== undefined && { mirrorPrevious }), ...(revision !== undefined && { revision }) });
      target[field] = next;
      if (scope) originalChanged = true;
    }

    for (const field of metadataFields) {
      const next = values[field];
      if (next === undefined || !same(item[field], before[field]) ||
          fieldRevision(item, field) !== fieldRevision(before, field)) continue;
      if (field === "image" && (item.imageEdited || item.image?.startsWith?.("local://"))) continue;
      const protectedText = writingFields.includes(field) && protectedField(item, field);
      const separate = writingFields.includes(field) && (protectedText || Object.hasOwn(original, field));
      const target = separate ? original : updated;
      const storedOriginal = item.aiWriting?.[field]?.origin === "page"
        ? globalThis.LeafMoorWriting?.restoreValue(item, field) : undefined;
      const current = separate ? target[field] ?? storedOriginal :
        field === "description" ? globalThis.LeafMoorWriting?.description(item) ?? target[field] : target[field];
      const present = field === "title" ? !isPlaceholderText(current, item.source) :
        field === "description" ? hasSummary(current) :
          field === "image" ? Boolean(current) && !isIconLikeImage(current) : Boolean(current);
      if (options.onlyMissing && present) continue;
      const mirror = protectedText ? target[field] ?? storedOriginal : undefined;
      await update(target, field, next, separate ? "originalMetadata" : undefined, mirror);
      if (separate && !protectedText) await update(updated, field, next);
    }
    if (originalChanged) updated.originalMetadata = original;
    if (!item.incognito && !item.aiExcluded && same(item.xPost, before.xPost) && (!options.onlyMissing || !item.xPost)) {
      const candidate = { ...updated };
      if (globalThis.LeafMoorXSave?.remember(candidate, result.metadata?.xPost)) await update(updated, "xPost", candidate.xPost);
    }
    if (!item.incognito && !item.aiExcluded && result.metadata?.githubText &&
        item.githubText === before.githubText && (!options.onlyMissing || !item.githubText)) {
      await update(updated, "githubText", result.metadata.githubText);
    }
    if (receipt.length) updated.aiRevision = nextRevision(updated.aiRevision);
    return { updated, receipt };
  }

  function nextRevision(value) {
    return (Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER ? value : 0) + 1;
  }

  async function commitChunk(batch, results) {
    return queueItemWrite(async () => {
      const stored = await readCollection();
      const latest = currentBatch(stored);
      if (latest?.id !== batch.id) return;
      const items = stored[ITEMS] || [];
      const index = new Map(items.map((item, at) => [item.id, at]));
      const unique = uniqueItems(items);
      const entries = new Map(latest.entries.map(entry => [entry.id, entry]));
      let changed = false;
      for (const { task, before, result } of results) {
        const entry = entries.get(task.id);
        if (entry?.status !== "queued") continue;
        const item = unique.get(task.id);
        if (!item || !before || !same(entry.identity, itemIdentity(item))) {
          entry.status = "skipped";
          continue;
        }
        const hasMaterials = freshMaterials(result.materials);
        if (result.reason || (!result.metadata && !hasMaterials)) {
          entry.status = "failed";
          entry.reason = result.reason || "UNAVAILABLE";
          continue;
        }
        const { updated, receipt } = await applyResult(item, before, result, latest.options);
        if (receipt.length || hasMaterials) {
          changed = true;
          updated.originalMetadataRevision = nextRevision(updated.originalMetadataRevision);
          items[index.get(item.id)] = updated;
        }
        if (receipt.length) {
          entry.receipt = receipt;
        }
        entry.status = receipt.length || hasMaterials ? "updated" : "skipped";
        if (latest.rewritePending && entry.approval) {
          const snapshot = globalThis.LeafMoorWriting.snapshot(updated);
          const current = fieldApprovals(item);
          let fields = 0;
          for (const [index, field] of writingFields.entries()) {
            if (item[field] !== before[field] || !same(current[index], entry.approval[index])) snapshot[field + "Revision"] = -1;
            else fields++;
          }
          if (fields) {
            entry.snapshot = snapshot;
            entry.rewriteAttempt = latest.attempt;
          }
        }
      }
      await localStore.set({ [KEY]: latest, ...(changed && { [ITEMS]: items }) });
    });
  }

  async function rewrite(batch) {
    const entries = batch.entries.filter(entry => entry.snapshot && entry.rewriteAttempt === batch.attempt);
    let result;
    if (entries.length && globalThis.LeafMoorAIJobs?.enqueueRefreshed) {
      result = await globalThis.LeafMoorAIJobs.enqueueRefreshed(
        entries.map(entry => entry.id), batch.options.overwriteHandwritten, batch.generation,
        enqueueId(batch), {
          ...batch.model, snapshots: Object.fromEntries(entries.map(entry => [entry.id, entry.snapshot]))
        }
      );
    }
    await queueItemWrite(async () => {
      const latest = currentBatch(await readBatch());
      if (latest?.id !== batch.id || latest.attempt !== batch.attempt || !latest.rewritePending) return;
      finishEnqueue(latest, result);
      await localStore.set({ [KEY]: latest });
    });
  }

  function enqueueId(batch) {
    return batch.attempt ? `${batch.id}-${batch.attempt}` : batch.id;
  }

  function finishEnqueue(batch, result) {
    batch.rewritePending = false;
    for (const entry of batch.entries) {
      delete entry.snapshot;
      delete entry.rewriteAttempt;
    }
    batch.writing = (batch.writing || 0) + (result?.queued || 0);
    batch.writingError = result?.ok === false ? result.error : "";
  }

  async function pump() {
    const session = chrome.storage.session;
    if (session && !temporary) {
      const orphan = (await session.get(TEMP).catch(() => ({})))[TEMP];
      if (orphan) await disposeTemporary(orphan);
    }
    let recoveryChecked = false;
    for (;;) {
      const stored = await readCollection();
      const batch = currentBatch(stored);
      if (!hasWork(batch)) {
        await chrome.alarms?.clear(ALARM);
        return;
      }
      if (!recoveryChecked) {
        // Restored batches may have lost their alarm. Never reset it on every chunk.
        await scheduleRecovery();
        recoveryChecked = true;
      }
      const tasks = batch.entries.filter(entry => entry.status === "queued").slice(0, 2);
      if (!tasks.length) {
        await rewrite(batch);
        continue;
      }
      const items = uniqueItems(stored[ITEMS]);
      const results = await Promise.all(tasks.map(async task => {
        const before = items.get(task.id);
        if (!before || !same(task.identity, itemIdentity(before))) return { task, before: null, result: {} };
        const controller = new AbortController();
        controllers.set(task.id, controller);
        try {
          return { task, before, result: await readItem(before, batch, controller.signal) };
        } catch {
          return { task, before, result: {} };
        } finally {
          controllers.delete(task.id);
        }
      }));
      await commitChunk(batch, results);
    }
  }

  function wake() {
    if (pumping) {
      wakeAgain = true;
      return pumping;
    }
    pumping = pump().catch(() => {}).finally(() => {
      pumping = null;
      if (wakeAgain) {
        wakeAgain = false;
        void wake();
      }
    });
    return pumping;
  }

  async function stop(batch) {
    for (const entry of batch.entries) {
      if (entry.status === "queued") {
        controllers.get(entry.id)?.abort();
        entry.status = "canceled";
      }
    }
    batch.rewritePending = false;
    await localStore.set({ [KEY]: batch });
    return status(batch);
  }

  async function retry(batch) {
    if (hasWork(batch)) return fail("BUSY");
    const failed = batch.entries.filter(entry => entry.status === "failed");
    if (!failed.length) return status(batch);
    for (const entry of failed) {
      entry.status = "queued";
      delete entry.reason;
    }
    delete batch.backgroundPaused;
    batch.attempt++;
    batch.rewritePending = batch.options.rewrite;
    await localStore.set({ [KEY]: batch });
    return status(batch);
  }

  async function undo(batch, stored) {
    if (hasWork(batch)) return fail("BUSY");
    const items = stored[ITEMS] || [];
    const unique = uniqueItems(items);
    const records = new Map(batch.entries.filter(entry => entry.receipt?.length).map(entry => [entry.id, entry]));
    const changed = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const entry = records.get(item.id);
      if (!entry || unique.get(item.id) !== item || !same(entry.identity, itemIdentity(item))) continue;
      const updated = { ...item };
      const original = { ...item.originalMetadata };
      const pending = [];
      let restored = false;
      for (const record of entry.receipt) {
        const { field, scope, previous, expected, revision, mirrorPrevious } = record;
        const target = scope ? original : updated;
        if ((!scope && protectedField(item, field)) ||
            (revision !== undefined && fieldRevision(item, field) !== revision &&
             !(item.aiWriting?.[field]?.source === "page" && fieldRevision(item, field) === revision + 2)) ||
            !same(await valueHash(target[field]), expected)) {
          pending.push(record);
          continue;
        }
        if (previous === undefined) delete target[field];
        else target[field] = previous;
        // Undoing AI can reveal the refreshed original as a visible page field.
        if (scope && mirrorPrevious !== undefined && item.aiWriting?.[field]?.source === "page" &&
            !protectedField(item, field) && same(await valueHash(item[field]), expected)) {
          updated[field] = mirrorPrevious;
        }
        restored = true;
      }
      if (!restored) continue;
      if (Object.keys(original).length) updated.originalMetadata = original;
      else delete updated.originalMetadata;
      updated.aiRevision = nextRevision(updated.aiRevision);
      updated.originalMetadataRevision = nextRevision(updated.originalMetadataRevision);
      items[i] = updated;
      changed.push(item.id);
      if (pending.length) entry.receipt = pending;
      else {
        delete entry.receipt;
        entry.status = "undone";
      }
    }
    if (changed.length) {
      await localStore.set({ [KEY]: batch, [ITEMS]: items });
      try { await globalThis.LeafMoorMaterials?.invalidate?.(changed); } catch { /* The cache is derived. */ }
    }
    return { ...status(batch), undone: changed.length };
  }

  async function control(message) {
    return queueItemWrite(async () => {
      const stored = message.type === "REFRESH_UNDO" ? await readCollection() : await readBatch();
      const batch = currentBatch(stored);
      if (!batch || batch.id !== message.batchId) return fail("STALE");
      if (message.type === "REFRESH_CANCEL") return stop(batch);
      if (message.type === "REFRESH_RETRY") return retry(batch);
      return undo(batch, stored);
    });
  }

  async function scheduleRecovery() {
    try {
      if (!await chrome.alarms?.get?.(ALARM)) {
        await chrome.alarms?.create(ALARM, { periodInMinutes: 0.5 });
      }
    } catch { /* Continue the active refresh. The next worker start also resumes pending work. */ }
  }

  async function handle(message) {
    if (message.type === "REFRESH_PREVIEW") return preview(message);
    if (message.type === "REFRESH_STATUS") return status(currentBatch(await readBatch()));
    let result;
    if (message.type === "REFRESH_START") result = await start(message);
    else if (["REFRESH_CANCEL", "REFRESH_RETRY", "REFRESH_UNDO"].includes(message.type)) result = await control(message);
    else return fail("INVALID_REQUEST");
    if (result.ok && result.batch?.running) {
      await scheduleRecovery();
      void wake();
    }
    return result;
  }

  async function purgeItems(write, deletedIds) {
    if (deletedIds === null) {
      for (const controller of controllers.values()) controller.abort();
      write[KEY] = null;
      return;
    }
    for (const id of deletedIds) controllers.get(id)?.abort();
    const batch = currentBatch(await readBatch());
    if (!batch) return;
    const entries = batch.entries.filter(entry => !deletedIds.has(entry.id));
    if (entries.length !== batch.entries.length) write[KEY] = entries.length ? { ...batch, entries } : null;
  }

  async function pendingEnqueue(id, generation) {
    const batch = currentBatch(await readBatch());
    if (!batch?.rewritePending || batch.generation !== generation || enqueueId(batch) !== id ||
        batch.entries.some(entry => entry.status === "queued")) return null;
    return batch;
  }

  async function recordEnqueue(write, id, generation, result) {
    const batch = await pendingEnqueue(id, generation);
    if (!batch) return false;
    finishEnqueue(batch, result);
    write[KEY] = batch;
    return true;
  }

  chrome.alarms?.onAlarm?.addListener(alarm => { if (alarm.name === ALARM) void wake(); });
  globalThis.LeafMoorRefresh = {
    handle, wake, purgeItems, canEnqueue: async (id, generation) => Boolean(await pendingEnqueue(id, generation)),
    recordEnqueue, storageKey: KEY
  };
})();
