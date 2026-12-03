(() => {
  const JOBS = "laterOnAIJobs";
  const BATCHES = "laterOnAIJobBatches";
  const ITEMS = "laterOnItems";
  const PROJECTS = "laterOnProjects";
  const GENERATION = "laterOnCollectionGeneration";
  const CONFIG_REVISION = "laterOnAIRevision";
  const PREVIEWS = "laterOnAIWritingPreviews";
  const QUICK_APPROVALS = "laterOnAIQuickWriteApprovals";
  const ALARM = "laterOnAIJobsRecovery";
  const HISTORY_LIMIT = 100;
  const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;
  const PARALLEL_LIMIT = 2;
  const PREVIEW_MS = 5 * 60 * 1000;
  const MAX_EXCERPT_CHARS = 6000;
  const quickWriteOptions = { manual: true, allowPublicFetch: true };
  const writingFields = ["title", "description"];
  const identityFields = ["url", "source", "kind", "savedAt"];
  const processing = new Set(["queued", "sent", "answered"]);
  const pending = new Set(["queued", "sent", "answered", "suggested"]);
  const slotWaiters = [];
  let slotsUsed = 0;

  // Wait outside the collection writer, before marking a request as sent.
  async function withModelSlot(signal, task) {
    if (signal?.aborted) throw new Error("ABORTED");
    if (slotsUsed < PARALLEL_LIMIT) slotsUsed++;
    else await new Promise(resolve => slotWaiters.push(resolve));
    try {
      if (signal?.aborted) throw new Error("ABORTED");
      return await task();
    } finally {
      const next = slotWaiters.shift();
      if (next) next();
      else slotsUsed--;
    }
  }
  const retryable = new Set(["failed", "interrupted", "stale", "no_match"]);
  const suppressed = new Set(["dismissed", "canceled", "undone"]);
  const providerCodes = new Set([
    "ABORTED", "TIMEOUT", "NETWORK_ERROR", "AUTH_ERROR", "RATE_LIMIT", "HTTP_ERROR", "INVALID_RESPONSE", "STORAGE_UNAVAILABLE"
  ]);
  const bucket = {
    queued: "queued", sent: "running", answered: "running", suggested: "suggested", applied: "applied",
    failed: "failed", interrupted: "failed", no_match: "skipped", stale: "skipped",
    undone: "skipped", dismissed: "skipped", canceled: "canceled", written: "applied", writing_skipped: "skipped"
  };
  const inFlight = new Map();
  const manualRequests = new Map();
  const fillingPosts = new Set();
  const previews = new Map();
  let previewsLoaded = false;
  const tabRefs = new Map();
  const liveBatches = new Set();
  let pumping;
  let wakeAgain = false;

  const model = () => globalThis.LaterOnAIModel;
  const writing = () => globalThis.LaterOnWriting;
  const evidenceItem = item => writing()?.evidence(item) ?? item;
  const success = (result = {}) => ({ success: true, ...result });
  const failure = code => ({ success: false, code });
  const revision = item => item.aiRevision ?? 0;
  const executionRevision = config => config.executionRevision ?? config.revision;
  const recent = (a, b) => b.updatedAt - a.updatedAt;
  const newest = (a, b) => b.createdAt - a.createdAt || recent(a, b);
  const isQuickWrite = job => job.intent === "quick-write";
  const writingOnly = job => isQuickWrite(job) || job.intent === "write-only";
  const lastWritingBatch = batches => batches.findLast(batch => batch.kind === "writing");
  const needsWritingText = job => job.code === "NO_WRITING_EVIDENCE" || job.code === "SUMMARY_NEEDS_TEXT";

  function uniqueIndex(entries) {
    const index = new Map();
    for (const entry of entries) {
      if (typeof entry?.id !== "string" || !entry.id) continue;
      index.set(entry.id, index.has(entry.id) ? null : entry);
    }
    return index;
  }

  async function hash(fields) {
    const bytes = new TextEncoder().encode(JSON.stringify(fields));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
  }

  function itemInput(item) {
    const evidence = evidenceItem(item);
    return hash([item.url, evidence.title, evidence.description ?? evidence.summary, item.source, item.kind, item.savedAt]);
  }

  function writingIdentityInput(item) {
    const identity = identityFields.map(field => item[field]);
    if (item.aiWriting?.identityRevision) identity.push(item.aiWriting.identityRevision);
    return identity;
  }

  function writingIdentity(item) {
    const input = writingIdentityInput(item);
    if (item.githubText) input.push(item.githubText);
    if (item.originalMetadata) input.push(item.originalMetadata);
    if (item.originalMetadataRevision) input.push(item.originalMetadataRevision);
    return hash(input);
  }

  function definitionInput(project) {
    return project && hash([project.id, project.name, project.note, project.keywords]);
  }

  function ordinary(item) {
    if (!item || typeof item.id !== "string" || !item.id || item.kind === "tabs" || item.aiExcluded || item.incognito) return false;
    try { return /^https?:$/.test(new URL(item.url).protocol); }
    catch { return false; }
  }

  function eligible(item, config) {
    return ordinary(item) && !item.projectId && !model().blocked(item, config);
  }

  function writingEligible(item, config) {
    return ordinary(item) && !model().blocked(item, config);
  }

  async function getConfig() {
    try {
      const config = await model()?.getConfig();
      return config?.unavailable ? null : config || null;
    }
    catch { return null; }
  }

  function ready(config) {
    return config?.enabled === true && config.profiles?.some(profile => profile.id === config.activeId && profile.tested === true);
  }

  function matchesConfig(job, config) {
    return ready(config) && job.configRevision === executionRevision(config) && job.profileId === config.activeId;
  }

  function approvalForConfig(config, generation) {
    return ready(config) ? { revision: executionRevision(config), profileId: config.activeId, generation } : null;
  }

  async function approvalFor(generation) {
    return approvalForConfig(await getConfig(), generation);
  }

  function matchesApproval(approval, config, generation) {
    return ready(config) && approval && approval.revision === executionRevision(config) && approval.profileId === config.activeId &&
      approval.generation === generation;
  }

  function fromStorage(stored, config) {
    const items = stored[ITEMS] || [];
    const projects = stored[PROJECTS] || [];
    return {
      jobs: stored[JOBS] || [], batches: stored[BATCHES] || [], items, projects,
      itemById: uniqueIndex(items), projectById: uniqueIndex(projects), config,
      generation: stored[GENERATION] ?? 0, itemHashes: new Map(), projectHashes: new Map(), write: {}
    };
  }

  async function load({ selection = false, pump = false, itemId } = {}) {
    const stored = await chrome.storage.local.get([JOBS, BATCHES]);
    const jobs = stored[JOBS] || [];
    const needCollection = selection || jobs.some(job => pump ? pending.has(job.status) : !itemId || job.itemId === itemId) ||
      (!pump && !itemId && stored[BATCHES]?.some(batch => batch.kind === "writing" && batch.applied > 0));
    if (needCollection) Object.assign(stored, await chrome.storage.local.get([ITEMS, PROJECTS, GENERATION]));
    return fromStorage(stored, needCollection || !pump ? await getConfig() : null);
  }

  function cachedHash(cache, id, read) {
    if (!cache.has(id)) cache.set(id, read());
    return cache.get(id);
  }

  function itemHash(state, item) {
    return cachedHash(state.itemHashes, item.id, () => itemInput(item));
  }

  async function itemStamp(state, item) {
    return { itemRevision: revision(item), inputHash: await itemHash(state, item) };
  }

  async function matchingItem(state, job, projectId = null) {
    const item = state.itemById.get(job.itemId);
    if (!ordinary(item) || (item.projectId || null) !== projectId || state.generation !== job.generation ||
        revision(item) !== job.itemRevision) return null;
    return await itemHash(state, item) === job.inputHash ? item : null;
  }

  function writingFieldHash(item, snapshot, field, scoped) {
    const input = [snapshot[field], snapshot[`${field}Revision`]];
    if (scoped) {
      const state = item.aiWriting?.[field];
      input.push(state?.source, state?.origin, item[field + "Edited"] === true, writing().original(item, field));
    }
    return hash(input);
  }

  async function writingStamp(item, scoped = false) {
    const snapshot = writing().snapshot(item);
    const [identityHash, ...fields] = await Promise.all([
      writingIdentity(item),
      ...writingFields.map(field => writingFieldHash(item, snapshot, field, scoped))
    ]);
    return { identityHash, fields };
  }

  function quickWriteFingerprint(item, generation, snapshot, field, previous) {
    const input = [generation, item.id, ...writingIdentityInput(item),
      snapshot[field], snapshot[field + "Revision"], writing().original(item, field)];
    if (previous !== undefined) input.push([previous?.value, previous?.source, previous?.edited]);
    return hash(input);
  }

  async function recordQuickWrite(state, before, updated, job, fields) {
    const snapshot = writing().snapshot(updated);
    const appliedAt = Date.now();
    await Promise.all(fields.map(async field => {
      if (before.aiWriting?.[field] === updated.aiWriting?.[field]) return;
      const previous = writing().quickWritePrevious(before, field);
      updated.aiWriting[field].quickWrite = {
        batchId: job.batchId, appliedAt,
        fingerprint: await quickWriteFingerprint(updated, state.generation, snapshot, field, previous),
        ...(previous !== undefined && { previous })
      };
    }));
  }

  async function quickUndoFields(item, generation, batchId) {
    if (!item?.aiWriting || !writing()) return [];
    const candidates = writingFields.filter(field => writing().quickWriteReceipt(item, field)?.batchId === batchId);
    if (!candidates.length) return [];
    const snapshot = writing().snapshot(item);
    const fields = await Promise.all(candidates.map(async field => {
      const { fingerprint, previous } = writing().quickWriteReceipt(item, field);
      return fingerprint === await quickWriteFingerprint(item, generation, snapshot, field, previous) ? field : null;
    }));
    return fields.filter(Boolean);
  }

  async function matchingWritingItem(state, job, stamp) {
    const item = state.itemById.get(job.itemId);
    if (!ordinary(item) || state.generation !== job.generation) return null;
    return await writingIdentity(item) === stamp.identityHash ? item : null;
  }

  async function availableFields(item, snapshot, stamp) {
    const scoped = Array.isArray(stamp.eligibleFields);
    const fields = await Promise.all(writingFields.map(async (field, index) =>
      await writingFieldHash(item, snapshot, field, scoped) === stamp.fields[index] ? field : null));
    return fields.filter(Boolean);
  }

  function selectFields(source, selected) {
    return Object.fromEntries(selected.map(field => [field, source[field]]));
  }

  function projectHash(state, id) {
    return cachedHash(state.projectHashes, id, () => {
      const project = state.projectById.get(id);
      return project ? definitionInput(model().projectDefinition(project)) : null;
    });
  }

  async function matchingChoices(state, job) {
    const eligibleChoices = await Promise.all((job.choices || []).map(async choice =>
      await projectHash(state, choice.id) === choice.definitionHash ? choice : null));
    return eligibleChoices.filter(Boolean);
  }

  function count(state, batchId, status, delta) {
    if (!batchId) return;
    const batch = state.batches.find(entry => entry.id === batchId);
    if (!batch) return;
    const key = batch.kind === "writing" && status === "undone" ? "undone" : bucket[status];
    batch[key] = (batch[key] || 0) + delta;
    batch.updatedAt = Date.now();
    state.write[BATCHES] = state.batches;
  }

  function transition(state, job, status, details = {}) {
    if (status !== job.status) {
      count(state, job.batchId, job.status, -1);
      count(state, job.batchId, status, 1);
    }
    const { id, itemId, batchId, source, generation, itemRevision, inputHash, configRevision, profileId, createdAt } = job;
    const next = {
      id, itemId, batchId, source, generation, itemRevision, inputHash, configRevision, profileId,
      createdAt, updatedAt: Date.now(), status, ...(job.evidence ? { evidence: job.evidence } : {}),
      ...(job.intent ? { intent: job.intent } : {}),
      ...(job.writingApplied ? { writingApplied: true } : {}),
      ...(job.writing && processing.has(status) ? { writing: job.writing } : {}),
      ...details
    };
    state.jobs[state.jobs.indexOf(job)] = next;
    state.write[JOBS] = state.jobs;
    return next;
  }

  function prune(state) {
    const cutoff = Date.now() - HISTORY_MS;
    const openBatches = new Set(state.jobs.filter(job => pending.has(job.status)).map(job => job.batchId));
    const latestWriting = lastWritingBatch(state.batches);
    const latestBulkWriting = state.batches.findLast(batch => batch.kind === "writing" && batch.total > 1);
    const inScope = new Set(openBatches);
    if (latestWriting) inScope.add(latestWriting.id);
    if (latestBulkWriting) inScope.add(latestBulkWriting.id);
    const terminal = state.jobs.filter(job => !pending.has(job.status) && job.updatedAt >= cutoff);
    const keepJobs = new Set(terminal.reverse().sort(recent).slice(0, HISTORY_LIMIT));
    const batchesWithAttention = new Set();
    for (const job of terminal) {
      if (!isQuickWrite(job) || !inScope.has(job.batchId)) continue;
      if (!retryable.has(job.status) && !needsWritingText(job) && job.code !== "NO_USABLE_DRAFT") continue;
      keepJobs.add(job);
      batchesWithAttention.add(job.batchId);
    }
    const jobs = state.jobs.filter(job => pending.has(job.status) || keepJobs.has(job));
    if (jobs.length !== state.jobs.length) state.jobs = state.write[JOBS] = jobs;
    const activeBatch = batch => batch.open || openBatches.has(batch.id);
    const keepBatches = new Set(state.batches.filter(batch => !activeBatch(batch) && batch.updatedAt >= cutoff).reverse()
      .sort(recent).slice(0, HISTORY_LIMIT));
    const batches = state.batches.filter(batch => activeBatch(batch) || keepBatches.has(batch) || batchesWithAttention.has(batch.id));
    if (batches.length !== state.batches.length) state.batches = state.write[BATCHES] = batches;
  }

  async function save(state) {
    prune(state);
    if (Object.keys(state.write).length) await chrome.storage.local.set(state.write);
  }

  async function marker(state, item, source, batchId, intent, stamp) {
    const now = Date.now();
    return {
      id: crypto.randomUUID(), itemId: item.id, batchId, source, status: "queued",
      generation: state.generation, ...(intent === "quick-write" ? {} : await itemStamp(state, item)),
      configRevision: executionRevision(state.config), profileId: state.config.activeId, createdAt: now, updatedAt: now,
      ...(intent && { intent, writing: stamp || await writingStamp(item) })
    };
  }

  // Called from the collection writer. The item and its marker share the same storage write.
  function createBatch(id, total, queued) {
    const now = Date.now();
    return {
      id, createdAt: now, updatedAt: now, total, queued, running: 0, suggested: 0,
      applied: 0, failed: 0, skipped: total - queued, canceled: 0
    };
  }

  async function stageNew(write, entries, generation, { batchId, total, approval } = {}) {
    try {
      const config = await getConfig();
      if (!ready(config) || (batchId ? !matchesApproval(approval, config, generation) : config.autoOnSave === false)) return 0;
      const items = uniqueIndex(write[ITEMS] || []);
      const stored = await chrome.storage.local.get(batchId ? [JOBS, BATCHES] : JOBS);
      const jobs = write[JOBS] || stored[JOBS] || [];
      const batches = write[BATCHES] || stored[BATCHES] || [];
      const batch = batchId && batches.find(entry => entry.id === batchId);
      const seen = new Set(jobs.filter(job => pending.has(job.status)).map(job => job.itemId));
      const additions = [];
      const state = { generation, config, itemHashes: new Map() };
      let canceled = 0;
      for (const { item: entry, tab, intent = "organize" } of entries) {
        const item = items.get(entry?.id);
        if (!item || seen.has(item.id) || manualRequests.has(item.id)) continue;
        if (intent === "write-only" ? config.autoWrite !== true || !writingEligible(item, config) : !eligible(item, config)) continue;
        const writingIntent = config.autoWrite === true && writing() ? intent : undefined;
        if (intent === "write-only" && !writingIntent) continue;
        if (batch?.cancelRequested) canceled++;
        else additions.push({ job: await marker(state, item, "automatic", batchId, writingIntent), tab });
        seen.add(item.id);
      }
      if (additions.length) write[JOBS] = [...jobs, ...additions.map(({ job }) => job)];
      const appended = additions.length + canceled;
      if (batchId && appended) {
        const entry = batch || { ...createBatch(batchId, 0, 0), open: true, planned: total };
        entry.total += appended;
        entry.queued += additions.length;
        entry.canceled += canceled;
        entry.updatedAt = Date.now();
        if (!batch) batches.push(entry);
        write[BATCHES] = batches;
        liveBatches.add(batchId);
      }
      for (const { job, tab } of additions) {
        if (tab?.documentId && Number.isInteger(tab.tabId)) tabRefs.set(job.itemId, { jobId: job.id, tab });
      }
      return additions.length;
    } catch { return 0; }
  }

  async function closeBatch(batchId, generation) {
    if (!batchId) return;
    try {
      await queueItemWrite(async () => {
        const stored = await chrome.storage.local.get([BATCHES, GENERATION]);
        if ((stored[GENERATION] ?? 0) !== generation) return;
        const batch = stored[BATCHES]?.find(entry => entry.id === batchId);
        if (!batch?.open) return;
        delete batch.open;
        batch.updatedAt = Date.now();
        await chrome.storage.local.set({ [BATCHES]: stored[BATCHES] });
      });
    } catch {
      // The recovery pump can close the progress row after the library write is available again.
    } finally {
      liveBatches.delete(batchId);
      void wake();
    }
  }

  // Call before committing a deletion or reset under the same collection writer.
  async function purgeItems(write, itemIds) {
    if (itemIds === null) {
      for (const controller of inFlight.values()) controller.abort();
      for (const { controller } of manualRequests.values()) controller.abort();
      await loadPreviews();
      previews.clear();
      await savePreviews();
      write[QUICK_APPROVALS] = [];
      write[JOBS] = [];
      write[BATCHES] = [];
      tabRefs.clear();
      liveBatches.clear();
      return;
    }
    const ids = new Set(itemIds);
    if (!ids.size) return;
    await loadPreviews();
    for (const id of ids) {
      tabRefs.delete(id);
      previews.delete(id);
      manualRequests.get(id)?.controller.abort();
    }
    await savePreviews();
    const stored = await chrome.storage.local.get([JOBS, BATCHES, QUICK_APPROVALS]);
    const approvals = stored[QUICK_APPROVALS] || [];
    if (approvals.some(entry => entry.stamps.some(stamp => ids.has(stamp.id)))) {
      write[QUICK_APPROVALS] = approvals.map(entry => ({
        ...entry, stamps: entry.stamps.filter(stamp => !ids.has(stamp.id))
      }));
    }
    const state = fromStorage(stored, null);
    const kept = state.jobs.filter(job => !ids.has(job.itemId));
    if (kept.length === state.jobs.length) return;
    for (const job of state.jobs) {
      if (!ids.has(job.itemId)) continue;
      inFlight.get(job.id)?.abort();
      if (!job.batchId) continue;
      if (isQuickWrite(job)) {
        if (processing.has(job.status)) transition(state, job, "canceled");
        continue;
      }
      const batch = state.batches.find(entry => entry.id === job.batchId);
      if (!batch) continue;
      batch.total--;
      count(state, job.batchId, job.status, -1);
    }
    write[JOBS] = kept;
    if (state.write[BATCHES]) write[BATCHES] = state.batches.filter(batch => batch.total > 0 || batch.open);
  }

  async function invalidReason(state, job) {
    const item = await matchingItem(state, job);
    if (!item) return "STALE";
    if (!state.config) return "STORAGE_UNAVAILABLE";
    if (!matchesConfig(job, state.config)) return "CONFIG_CHANGED";
    if (!eligible(item, state.config)) return "AI_EXCLUDED";
    return null;
  }

  async function jobWork(state, job) {
    if (!job.writing || job.status === "suggested") {
      const code = await invalidReason(state, job);
      return { code, route: !code, item: state.itemById.get(job.itemId) };
    }
    const item = await matchingWritingItem(state, job, job.writing);
    if (!item) return { code: "STALE" };
    if (!state.config) return { code: "STORAGE_UNAVAILABLE" };
    if (!matchesConfig(job, state.config) || (!isQuickWrite(job) && state.config.autoWrite !== true)) return { code: "CONFIG_CHANGED" };
    if (!writingEligible(item, state.config)) return { code: "AI_EXCLUDED" };
    const route = !writingOnly(job) && Boolean(await matchingItem(state, job));
    const snapshot = writing().snapshot(item);
    const available = await availableFields(item, snapshot, job.writing);
    const fields = isQuickWrite(job) ? available.filter(field =>
      (job.writing.eligibleFields?.includes(field) ?? true) &&
        writing().quickWritable(item, field, job.writing.overwriteHandwritten === true)) :
      available.filter(field => !writing().protects(item, field));
    return { item, route, snapshot, fields, write: fields.length > 0 };
  }

  async function reconcile(state, itemId) {
    if (!itemId) {
      for (const batch of state.batches) {
        if (!batch.open || liveBatches.has(batch.id)) continue;
        delete batch.open;
        batch.updatedAt = Date.now();
        state.write[BATCHES] = state.batches;
      }
    }
    for (const job of state.jobs) {
      if (itemId && job.itemId !== itemId) continue;
      if (job.status === "sent" && !inFlight.has(job.id)) {
        transition(state, job, "interrupted", { code: "INTERRUPTED" });
        continue;
      }
      if (!pending.has(job.status) || (job.status === "queued" && !inFlight.has(job.id))) continue;
      const { code } = await jobWork(state, job);
      if (code === "STORAGE_UNAVAILABLE") continue;
      const choices = job.status === "suggested" ? await matchingChoices(state, job) : [];
      if (code || (job.status === "suggested" && !choices.length)) {
        transition(state, job, "stale", { code: code || "STALE" });
        inFlight.get(job.id)?.abort();
      }
    }
  }

  function replaceItem(state, item, updated, index = state.items.indexOf(item)) {
    state.items[index] = updated;
    state.itemById.set(item.id, updated);
    state.itemHashes.delete(item.id);
    state.write[ITEMS] = state.items;
    return updated;
  }

  function updateItem(state, item, projectId) {
    return replaceItem(state, item, { ...item, projectId, aiRevision: revision(item) + 1 });
  }

  function move(state, job, item, choice) {
    const updated = updateItem(state, item, choice.id);
    transition(state, job, "applied", {
      targetId: choice.id, itemRevision: revision(updated),
      appliedBy: job.status === "answered" ? "rule" : "user",
      evidenceText: choice.id === job.targetId ? job.evidenceText : undefined
    });
  }

  function prepare(state, item) {
    const projects = state.projects.filter(project => state.projectById.get(project?.id) === project);
    return model().prepare(evidenceItem(item), projects);
  }

  function finishWriting(state, job, details = {}) {
    const status = job.writingApplied ? "written" : details.status || "writing_skipped";
    const code = job.writingApplied ? details.writtenCode : details.code || "NO_WRITING_EVIDENCE";
    transition(state, job, status, code ? { code } : {});
  }

  async function settle(state, job) {
    const code = await invalidReason(state, job);
    if (code === "STORAGE_UNAVAILABLE") return;
    if (code) {
      finishWriting(state, job, { status: "stale", code });
      return;
    }
    if (!job.choices.length) {
      finishWriting(state, job, { status: "no_match", code: "NO_MATCH" });
      return;
    }
    const choices = await matchingChoices(state, job);
    if (!choices.length) {
      finishWriting(state, job, { status: "stale", code: "STALE" });
      return;
    }
    const chosen = choices.find(choice => choice.id === job.targetId);
    const item = state.itemById.get(job.itemId);
    if (chosen && job.clear && job.source === "automatic" && state.config.autoApply === true) {
      if ((await prepare(state, item)).evidenceId === chosen.id) {
        move(state, job, item, chosen);
        return;
      }
    }
    transition(state, job, "suggested", {
      targetId: chosen?.id, choices, reason: !job.targetId || chosen ? job.reason : undefined,
      evidenceText: chosen ? job.evidenceText : undefined
    });
  }

  function allowedExcerpt(body, item, config, write, allowPublicFetch = config.autoWrite) {
    if (!body?.text) return { text: "", source: "metadata" };
    if (["public", "publicSnapshot"].includes(body.source) && write && allowPublicFetch === true) return body;
    const liveAllowed = write ? model().liveBodyAllowed ?? model().bodyAllowed : model().bodyAllowed;
    const local = body.source === "live" || body.source === "snapshot";
    return local && liveAllowed(item, config) ? body : { text: "", source: "metadata" };
  }

  function addMissingPost(state, item, post) {
    if (!post) return null;
    const updated = { ...item };
    if (!globalThis.LaterOnXSave.remember(updated, post)) return null;
    replaceItem(state, item, updated);
    return updated.xPost;
  }

  function modelMaterials(body, item, config) {
    if (!body || !model().liveBodyAllowed?.(item, config)) return {};
    return {
      ...(body.images?.length && model().visionReady?.(config) && { images: body.images }),
      ...(body.captionText && { captionText: body.captionText }),
      ...(body.materialKind && { materialKind: body.materialKind })
    };
  }

  function hasWritingEvidence(item, text, fields, materials) {
    return model().hasWritingEvidence?.(item, text, fields, materials) ?? Boolean(text || item.description || item.summary);
  }

  async function dispatch(jobId, body, controller) {
    return queueItemWrite(async () => {
      const state = await load();
      const job = state.jobs.find(entry => entry.id === jobId && entry.status === "queued");
      if (!job) return null;
      const { code, route, item, write, fields } = await jobWork(state, job);
      if (code === "STORAGE_UNAVAILABLE") return null;
      if (code) {
        transition(state, job, "stale", { code });
        await save(state);
        return null;
      }
      const page = evidenceItem(item);
      const options = isQuickWrite(job) ? { ...quickWriteOptions, fields } : undefined;
      const excerpt = allowedExcerpt(body, page, state.config, write, options?.allowPublicFetch);
      const materials = modelMaterials(body, page, state.config);
      addMissingPost(state, item, excerpt.xPost);
      const writingRequested = write && hasWritingEvidence(page, excerpt.text, options?.fields, materials);
      const { candidates, evidenceById, evidenceId } = route ? await prepare(state, item) : { candidates: [] };
      if (!candidates.length && !writingRequested) {
        if (writingOnly(job)) finishWriting(state, job, isQuickWrite(job) && !write ? { code: "CONFLICT" } : undefined);
        else if (!route) transition(state, job, "stale", { code: "STALE" });
        else transition(state, job, "no_match", { code: "NO_CANDIDATES" });
        await save(state);
        return null;
      }
      const { text, source } = writingRequested ? excerpt : allowedExcerpt(body, page, state.config, false);
      const evidence = text || materials.images || materials.captionText ? "body" : "metadata";
      const definitions = new Map(await Promise.all(candidates.map(async candidate =>
        [candidate.id, await definitionInput(candidate)])));
      transition(state, job, "sent", { evidence });
      await save(state);
      // Persist the dispatch intent before invoking the provider. Only await it outside the collection writer.
      const requestOptions = { bodySource: source, ...materials, ...(writingRequested && { write: true, ...options }) };
      const outcome = Promise.resolve()
        .then(() => model().classify(state.config, page, candidates, text, controller.signal, requestOptions))
        .then(answer => ({ answer }), error => ({ error }));
      return { definitions, evidenceById, evidenceId, outcome, writingRequested, fields, route: candidates.length > 0 };
    });
  }

  function providerFailure(error) {
    if (["CONFIG_CHANGED", "AI_EXCLUDED"].includes(error?.message)) return error.message;
    return providerCodes.has(error?.message) ? error.message : "NETWORK_ERROR";
  }

  async function finish(jobId, request) {
    const { answer, error } = await request.outcome;
    await queueItemWrite(async () => {
      const state = await load();
      const job = state.jobs.find(entry => entry.id === jobId && entry.status === "sent");
      if (!job) return;
      const { code, route, item, snapshot, fields: available } = await jobWork(state, job);
      if (code && code !== "STORAGE_UNAVAILABLE") {
        transition(state, job, "stale", { code });
      } else if (!answer) {
        const errorCode = providerFailure(error);
        transition(state, job, ["CONFIG_CHANGED", "AI_EXCLUDED"].includes(errorCode) ? "stale" : "failed", { code: errorCode });
      } else if (job.writing && code === "STORAGE_UNAVAILABLE") {
        transition(state, job, "failed", { code });
      } else {
        const fields = available?.filter(field => request.fields?.includes(field));
        if (request.writingRequested && answer.writing && fields?.length) {
          const quickWrite = isQuickWrite(job);
          const overwriteHandwritten = quickWrite && job.writing.overwriteHandwritten === true;
          const updated = writing().apply(item, selectFields(answer.writing, fields), snapshot, { quickWrite, overwriteHandwritten });
          if (updated !== item) {
            if (quickWrite) await recordQuickWrite(state, item, updated, job, fields);
            replaceItem(state, item, updated);
            job.writingApplied = true;
          }
        }
        if (job.writing && (!request.route || !route)) {
          if (isQuickWrite(job)) {
            const generated = fields.filter(field => typeof answer.writing?.[field] === "string" && answer.writing[field].trim());
            const unchanged = generated.length && generated.every(field => answer.writing[field].trim() === snapshot[field]);
            const code = !fields.length ? "CONFLICT" : unchanged ? "WRITING_UNCHANGED" : "NO_USABLE_DRAFT";
            finishWriting(state, job, { code,
              writtenCode: answer.needsSummaryEvidence && fields.includes("description") ? "SUMMARY_NEEDS_TEXT" : undefined });
          } else if (!request.route) finishWriting(state, job);
          else finishWriting(state, job, { status: "stale", code: "STALE" });
          await save(state);
          return;
        }
        const choiceIds = new Set([answer.choice, ...(answer.alternatives || [])]);
        const choices = [...choiceIds].filter(id => request.definitions.has(id))
          .map(id => ({ id, definitionHash: request.definitions.get(id) }));
        const targetId = request.definitions.has(answer.choice) ? answer.choice : undefined;
        const text = targetId && request.evidenceById && Object.hasOwn(request.evidenceById, targetId)
          ? request.evidenceById[targetId] : undefined;
        const answered = transition(state, job, "answered", {
          targetId, choices, clear: answer.clear === true && targetId === request.evidenceId,
          reason: typeof answer.reason === "string" ? answer.reason.slice(0, 240) : undefined,
          evidenceText: typeof text === "string" ? text.slice(0, 120) : undefined
        });
        // Writing and the accompanying route result share one collection commit.
        if (job.writing) await settle(state, answered);
      }
      await save(state);
    });
  }

  async function run(job, item, config, controller, hasProjects, write, generation) {
    if (controller.signal.aborted) return;
    const ref = tabRefs.get(job.itemId);
    const capture = globalThis.LaterOnAIBody;
    let body;
    if (write || (globalThis.LaterOnMaterials && hasProjects && !writingOnly(job))) {
      const quick = isQuickWrite(job);
      const tab = ref?.jobId === job.id ? ref.tab : job.source === "selected" ? undefined : null;
      body = await writingExcerpt(item, tab, config, controller.signal, {
        ...(quick && quickWriteOptions), generation, metadata: tab?.metadata, classificationOnly: !write
      });
    } else if (!writingOnly(job) && hasProjects && model().bodyAllowed(evidenceItem(item), config)) {
      try {
        const post = item.xPost && globalThis.LaterOnX.normalize(item.xPost, item.url);
        if (post) {
          body = { text: globalThis.LaterOnX.text(post), source: "snapshot" };
        } else if (globalThis.LaterOnSites?.savedGitHubText(item)) {
          body = { text: item.githubText, source: "snapshot" };
        } else {
          const tab = ref?.jobId === job.id ? ref.tab
            : job.source === "selected" ? await capture?.findOpen?.(item, controller.signal, config) : null;
          if (tab && !controller.signal.aborted) {
            tabRefs.set(item.id, { jobId: job.id, tab });
            body = { text: await capture?.extract(item, tab, controller.signal, config) || "", source: "live" };
          }
        }
      }
      catch { /* Current metadata is enough to continue. */ }
    }
    await withModelSlot(controller.signal, async () => {
      const request = await dispatch(job.id, body, controller);
      if (request) await finish(job.id, request);
    });
  }

  async function writingExcerpt(item, tab, config, signal, options) {
    const collect = globalThis.LaterOnMaterials?.collect ?? globalThis.LaterOnAIBody?.forWriting;
    try { return await collect?.(evidenceItem(item), tab, config, signal, options); }
    catch { return null; }
  }

  async function maintainAlarm(hasQueue, hasHistory) {
    const alarms = chrome.alarms;
    if (!alarms) return;
    try {
      const current = await alarms.get?.(ALARM);
      const period = hasQueue ? 1 : hasHistory ? 720 : 0;
      if (period && current?.periodInMinutes !== period) await alarms.create?.(ALARM, { periodInMinutes: period });
      if (!period && current) await alarms.clear?.(ALARM);
    } catch { /* The next storage event or worker startup can resume the queue. */ }
  }

  async function pump() {
    const { starts, hasQueue, hasHistory, hasProjects } = await queueItemWrite(async () => {
      const state = await load({ pump: true, selection: manualRequests.size > 0 });
      for (const active of manualRequests.values()) {
        const { code } = await manualWork(state, active);
        if (code && code !== "STORAGE_UNAVAILABLE") active.controller.abort();
      }
      await reconcile(state);
      for (const job of state.jobs) {
        if (job.status === "answered") await settle(state, job);
      }
      const starts = [];
      if (state.config) {
        for (const job of state.jobs) {
          if (job.status !== "queued" || inFlight.has(job.id)) continue;
          if (inFlight.size + manualRequests.size + starts.length >= PARALLEL_LIMIT) break;
          if (manualRequests.has(job.itemId)) continue;
          const { code, item, write } = await jobWork(state, job);
          if (code) transition(state, job, "stale", { code });
          else starts.push({ job, item, config: state.config, controller: new AbortController(), write, generation: state.generation });
        }
      }
      await save(state);
      const ids = new Map(state.jobs.map(job => [job.id, job]));
      for (const [jobId, controller] of inFlight) {
        if (!ids.has(jobId)) controller.abort();
      }
      for (const [itemId, { jobId }] of tabRefs) {
        const job = ids.get(jobId);
        if (!job || (!pending.has(job.status) && !retryable.has(job.status))) tabRefs.delete(itemId);
      }
      for (const { job, controller } of starts) inFlight.set(job.id, controller);
      const hasQueue = state.jobs.some(job => processing.has(job.status));
      const hasProjects = starts.length > 0 && state.projects.some(project => model().projectDefinition(project));
      return { starts, hasQueue, hasHistory: state.jobs.length > 0 || state.batches.length > 0, hasProjects };
    });
    for (const { job, item, config, controller, write, generation } of starts) {
      void run(job, item, config, controller, hasProjects, write, generation).then(
        () => { inFlight.delete(job.id); void wake(); },
        () => { inFlight.delete(job.id); }
      );
    }
    await maintainAlarm(hasQueue, hasHistory);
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

  async function canUndo(state, job) {
    return job.status === "applied" && state.projectById.get(job.targetId) &&
      await matchingItem(state, job, job.targetId);
  }

  async function manualWork(state, preview) {
    const item = await matchingWritingItem(state, preview, preview.stamp);
    if (!item) return { code: "STALE" };
    if (!state.config) return { code: "STORAGE_UNAVAILABLE" };
    if (!matchesConfig(preview, state.config)) return { code: "CONFIG_CHANGED" };
    if (!writingEligible(item, state.config)) return { code: "AI_EXCLUDED" };
    return { item };
  }

  function prunePreviews() {
    for (const [id, preview] of previews) {
      if (preview.expiresAt <= Date.now()) previews.delete(id);
    }
    if (previews.size > HISTORY_LIMIT) previews.delete(previews.keys().next().value);
  }

  async function loadPreviews() {
    if (previewsLoaded) return;
    previewsLoaded = true;
    try {
      const stored = await chrome.storage.session?.get(PREVIEWS);
      for (const preview of stored?.[PREVIEWS] || []) {
        if (preview.expiresAt > Date.now()) previews.set(preview.itemId, preview);
      }
    } catch { /* Keep previews available in the current worker. */ }
  }

  async function savePreviews() {
    try {
      if (previews.size) await chrome.storage.session?.set({ [PREVIEWS]: [...previews.values()] });
      else await chrome.storage.session?.remove(PREVIEWS);
    } catch { /* Keep previews available in the current worker. */ }
  }

  async function reservePreview(itemId, expected) {
    const state = await load({ selection: true });
    const item = state.itemById.get(itemId);
    if (!item || !matchesViewedFields(state, item, writing().snapshot(item), writingFields, expected)) return failure("STALE");
    if (!state.config) return failure("STORAGE_UNAVAILABLE");
    if (!ready(state.config)) return failure("NOT_READY");
    if (!writingEligible(item, state.config)) return failure("AI_EXCLUDED");
    if (manualRequests.has(itemId) || manualRequests.size + inFlight.size >= PARALLEL_LIMIT ||
        state.jobs.some(job => job.itemId === itemId && processing.has(job.status))) return failure("BUSY");
    await loadPreviews();
    prunePreviews();
    previews.delete(itemId);
    await savePreviews();
    const active = {
      itemId, generation: state.generation, stamp: await writingStamp(item), controller: new AbortController(),
      configRevision: executionRevision(state.config), profileId: state.config.activeId
    };
    manualRequests.set(itemId, active);
    return success({ active, item, config: state.config });
  }

  async function startPreview(active, body, excerpt, allowPublicFetch) {
    const state = await load({ selection: true });
    const { code, item } = await manualWork(state, active);
    if (code) return failure(code);
    if (active.controller.signal.aborted || (await availableFields(item, writing().snapshot(item), active.stamp)).length !== writingFields.length) {
      return failure("STALE");
    }
    const page = evidenceItem(item);
    const source = excerpt ? { text: excerpt, source: "provided" } : allowedExcerpt(body, page, state.config, true, allowPublicFetch);
    const materials = modelMaterials(body, page, state.config);
    const added = addMissingPost(state, item, source.xPost);
    if (added) await save(state);
    const xPost = added || item.xPost;
    if (!hasWritingEvidence(page, source.text, undefined, materials)) {
      return { ...failure("NO_WRITING_EVIDENCE"), ...(xPost && { xPost }) };
    }
    const outcome = Promise.resolve()
      .then(() => model().classify(state.config, page, [], source.text, active.controller.signal, {
        write: true, manual: true, bodySource: source.source, allowPublicFetch, providedExcerpt: Boolean(excerpt), reportSource: true,
        ...materials
      }))
      .then(answer => ({ answer }), error => ({ error }));
    return success({ outcome, xPost });
  }

  async function keepPreview(active, answer, error) {
    const state = await load({ selection: true });
    const { code, item } = await manualWork(state, active);
    if (code) return failure(code);
    if (!answer) return failure(providerFailure(error));
    const snapshot = writing().snapshot(item);
    const fields = await availableFields(item, snapshot, active.stamp);
    if (!fields.length) return failure("CONFLICT");
    const generated = writingFields.filter(field => typeof answer.writing?.[field] === "string" && answer.writing[field]);
    if (!generated.length) return failure("NO_USABLE_DRAFT");
    const draft = Object.fromEntries(writingFields.map(field => [field,
      generated.includes(field) && fields.includes(field) && answer.writing[field] !== snapshot[field] ? answer.writing[field] : null]));
    if (!draft.title && !draft.description) {
      return failure(generated.some(field => !fields.includes(field)) ? "CONFLICT" : "WRITING_UNCHANGED");
    }
    const original = Object.fromEntries(writingFields.map(field => [field, writing().original(item, field)]));
    const token = crypto.randomUUID();
    const source = answer.writingSource ?? "metadata";
    const { itemId, generation, stamp, configRevision, profileId } = active;
    previews.set(itemId, { itemId, generation, stamp, configRevision, profileId, token, draft, expiresAt: Date.now() + PREVIEW_MS });
    prunePreviews();
    await savePreviews();
    return success({ draft, original, token, source });
  }

  async function manualPreview(message) {
    const { itemId, expected, allowPublicFetch, excerpt, forceVision = false } = message;
    if (typeof forceVision !== "boolean") return failure("INVALID_REQUEST");
    if ((Object.hasOwn(message, "allowPublicFetch") && typeof allowPublicFetch !== "boolean") ||
        (Object.hasOwn(message, "excerpt") && (typeof excerpt !== "string" || excerpt.length > MAX_EXCERPT_CHARS))) {
      return failure("INVALID_REQUEST");
    }
    const reservation = await queueItemWrite(() => reservePreview(itemId, expected));
    if (!reservation.success) return reservation;
    const { active, item, config } = reservation;
    try {
      const provided = excerpt?.trim();
      const body = provided && !forceVision ? null : await writingExcerpt(item, undefined, config, active.controller.signal,
        { manual: true, allowPublicFetch, generation: active.generation, forceVision });
      return await withModelSlot(active.controller.signal, async () => {
        const request = await queueItemWrite(() => startPreview(active, body, provided, allowPublicFetch));
        if (!request.success) return request;
        const { answer, error } = await request.outcome;
        const result = await queueItemWrite(() => keepPreview(active, answer, error));
        if (request.xPost && result.code !== "STALE") result.xPost = request.xPost;
        return result;
      });
    } catch (error) {
      return failure(active.controller.signal.aborted ? "STALE" : providerFailure(error));
    } finally {
      manualRequests.delete(itemId);
      void wake();
    }
  }

  function matchesViewedFields(state, item, snapshot, selected, expected) {
    return expected?.generation === state.generation &&
      identityFields.every(field => expected[field] === item[field]) &&
      (expected.identityRevision ?? 0) === (snapshot.identityRevision ?? 0) &&
      selected.every(field => expected[field] === snapshot[field] &&
        expected[`${field}Revision`] === snapshot[`${field}Revision`]);
  }

  async function postTarget(itemId, expected) {
    const stored = await chrome.storage.local.get([ITEMS, GENERATION]);
    const state = fromStorage(stored, await getConfig());
    const item = state.itemById.get(itemId);
    if (!item || !matchesViewedFields(state, item, writing().snapshot(item), [], expected)) return failure("STALE");
    if (!state.config) return failure("STORAGE_UNAVAILABLE");
    if (!writingEligible(item, state.config) || !globalThis.LaterOnX.id(item.url)) return failure("AI_EXCLUDED");
    const xPost = globalThis.LaterOnX.normalize(item.xPost, item.url);
    return xPost ? success({ xPost, added: false }) : { state, item };
  }

  async function fillXPost({ itemId, expected }) {
    if (typeof itemId !== "string" || !itemId || !expected) return failure("INVALID_REQUEST");
    if (fillingPosts.has(itemId) || fillingPosts.size >= PARALLEL_LIMIT) return failure("BUSY");
    fillingPosts.add(itemId);
    try {
      const target = await postTarget(itemId, expected);
      if (!target.item) return target;
      // Network and tab reads stay outside the writer. Recheck identity and exclusions before merging.
      const post = await globalThis.LaterOnAIBody.fillXPost(target.item, target.state.config);
      if (!post) return failure("X_POST_UNAVAILABLE");
      return await queueItemWrite(async () => {
        const current = await postTarget(itemId, expected);
        if (!current.item) return current;
        if (post.source === "public" && model().blocked({ url: "https://publish.x.com/" }, current.state.config)) {
          return failure("AI_EXCLUDED");
        }
        const xPost = addMissingPost(current.state, current.item, post);
        if (!xPost) return failure("X_POST_UNAVAILABLE");
        await chrome.storage.local.set(current.state.write);
        return success({ xPost, added: true });
      });
    } finally {
      fillingPosts.delete(itemId);
    }
  }

  async function manualEdit(message) {
    if (!Array.isArray(message.fields) || !message.fields.length || message.fields.some(field => !writingFields.includes(field))) {
      return failure("INVALID_REQUEST");
    }
    const selected = [...new Set(message.fields)];
    const restoring = message.type === "AI_WRITE_RESTORE";
    const state = await load({ selection: true });
    const item = state.itemById.get(message.itemId);
    if (!item) return failure(restoring ? "STALE" : "NOT_FOUND");
    const before = writing().snapshot(item);
    let preview;
    let updated;
    if (restoring) {
      const expected = message.expected;
      if (!matchesViewedFields(state, item, before, selected, expected) ||
          selected.some(field => expected.original?.[field] !== writing().original(item, field))) return failure("STALE");
      updated = writing().restore(item, selected);
    } else {
      await loadPreviews();
      prunePreviews();
      preview = previews.get(message.itemId);
      if (!preview || preview.token !== message.token) return failure("STALE");
      if (state.config && !ready(state.config)) return failure("NOT_READY");
      const { code } = await manualWork(state, preview);
      if (code) return failure(code);
      const available = await availableFields(item, before, preview.stamp);
      const fields = selected.filter(field => available.includes(field) && preview.draft[field]);
      if (!fields.length) return failure("CONFLICT");
      updated = writing().apply(item, selectFields(preview.draft, fields), before, { manual: true });
    }
    if (updated === item) return failure("CONFLICT");
    replaceItem(state, item, updated);
    await save(state);
    const after = writing().snapshot(updated);
    const fields = selected.filter(field => before[field] !== after[field] || before[`${field}Revision`] !== after[`${field}Revision`]);
    if (preview) {
      const remaining = (await availableFields(updated, after, preview.stamp)).filter(field => preview.draft[field]);
      if (remaining.length) preview.draft = selectFields(preview.draft, remaining);
      else previews.delete(message.itemId);
      await savePreviews();
    }
    return success({ fields, item: updated });
  }

  function selection(state, itemIds) {
    if (!Array.isArray(itemIds) || itemIds.some(id => typeof id !== "string")) return null;
    const ids = [...new Set(itemIds)];
    const busy = new Set(state.jobs.filter(job => pending.has(job.status)).map(job => job.itemId));
    const items = ready(state.config) ? ids.map(id => state.itemById.get(id))
      .filter(item => eligible(item, state.config) && !busy.has(item.id) && !manualRequests.has(item.id)) : [];
    return { items, total: ids.length };
  }

  async function enqueueSelected(state, itemIds, preview, approval) {
    const requested = selection(state, itemIds);
    if (!requested) return failure("INVALID_REQUEST");
    const { items, total } = requested;
    if (preview) {
      const approval = approvalForConfig(state.config, state.generation);
      if (approval) approval.items = await Promise.all(items.map(async item => ({ id: item.id, ...await itemStamp(state, item) })));
      return success({ eligibleIds: items.map(item => item.id), eligible: items.length, total, approval,
        ...visionBudget(state.config, items.length) });
    }
    if (!ready(state.config)) return failure("NOT_READY");
    if (!matchesApproval(approval, state.config, state.generation)) return failure("CONFIG_CHANGED");
    if (!Array.isArray(approval.items)) return failure("INVALID_REQUEST");
    const stamps = uniqueIndex(approval.items);
    const checks = await Promise.all(items.map(async item => {
      const stamp = stamps.get(item.id);
      return stamp?.itemRevision === revision(item) && stamp.inputHash === await itemHash(state, item) ? item : null;
    }));
    const approved = checks.filter(Boolean);
    if (!approved.length) return success({ total, queued: 0, skipped: total });
    const batchId = crypto.randomUUID();
    state.batches.push(createBatch(batchId, total, approved.length));
    state.jobs = state.jobs.concat(await Promise.all(approved.map(item => marker(state, item, "selected", batchId))));
    state.write[JOBS] = state.jobs;
    state.write[BATCHES] = state.batches;
    return success({ batchId, total, queued: approved.length, skipped: total - approved.length });
  }

  function quickWritingFields(item, overwriteHandwritten) {
    return writingFields.filter(field => writing().quickWritable(item, field, overwriteHandwritten));
  }

  function visionBudget(config, count) {
    return count && model().visionReady?.(config) ? { maxVision: count } : {};
  }

  async function getQuickApprovals() {
    const stored = await chrome.storage.local.get(QUICK_APPROVALS);
    // An older preview did not capture the fields it allowed. A fresh preview supplies that scope.
    return (stored[QUICK_APPROVALS] || []).filter(entry => Object.hasOwn(entry, "withHandwrittenToken") && entry.expiresAt > Date.now());
  }

  async function previewQuickWriting(state, ids, items) {
    const eligibleIds = [];
    const entries = [];
    let hasHandwritten = false;
    for (const item of items) {
      const eligibleFields = quickWritingFields(item, false);
      const withHandwrittenFields = quickWritingFields(item, true);
      if (eligibleFields.length) eligibleIds.push(item.id);
      if (withHandwrittenFields.length > eligibleFields.length) hasHandwritten = true;
      if (withHandwrittenFields.length) entries.push({ item, eligibleFields, withHandwrittenFields });
    }
    const approval = eligibleIds.length ? crypto.randomUUID() : null;
    const withHandwrittenToken = hasHandwritten ? crypto.randomUUID() : null;
    if (entries.length) {
      const stamps = await Promise.all(entries.map(async ({ item, eligibleFields, withHandwrittenFields }) => ({
        id: item.id, ...await writingStamp(item, true), eligibleFields, withHandwrittenFields
      })));
      const stored = (await getQuickApprovals()).slice(-9);
      stored.push({ token: approval, withHandwrittenToken, expiresAt: Date.now() + PREVIEW_MS,
        ...approvalForConfig(state.config, state.generation), ids, stamps });
      await chrome.storage.local.set({ [QUICK_APPROVALS]: stored });
    }
    return success({ total: ids.length, eligible: eligibleIds.length, eligibleIds, approval,
      ...visionBudget(state.config, eligibleIds.length),
      ...(hasHandwritten && { withHandwritten: { eligible: entries.length, approval: withHandwrittenToken,
        ...visionBudget(state.config, entries.length) } }) });
  }

  async function queueQuickWriting(state, entries, total, source = "selected", batchId = crypto.randomUUID()) {
    const queued = entries.length;
    const skipped = total - queued;
    if (!queued) return success({ total, queued, skipped });
    state.batches.push({ ...createBatch(batchId, total, queued), kind: "writing", undone: 0 });
    state.jobs = state.jobs.concat(await Promise.all(entries.map(async ({ item, stamp, eligibleFields, overwriteHandwritten }) =>
      marker(state, item, source, batchId, "quick-write", {
        ...(stamp || await writingStamp(item, true)), eligibleFields,
        ...(overwriteHandwritten && { overwriteHandwritten })
      }))));
    state.write[JOBS] = state.jobs;
    state.write[BATCHES] = state.batches;
    return success({ batchId, total, queued, skipped });
  }

  // A refresh can resume between enqueuing the writes and recording its own completion.
  async function enqueueRefreshed(ids, overwriteHandwritten, generation, batchId, expected) {
    const result = await queueItemWrite(async () => {
      const state = await load({ selection: true });
      if (generation !== state.generation || !batchId) return { ok: false, error: "STALE" };
      const existing = state.batches.find(batch => batch.id === batchId && batch.kind === "writing");
      if (existing) {
        const queued = existing.accepted ?? existing.total - existing.skipped;
        return { ok: true, batchId, queued, skipped: existing.total - queued };
      }
      const config = state.config;
      if (!ready(config) || executionRevision(config) !== expected?.revision || config.activeId !== expected.activeId ||
          (config.visionProfileId ?? null) !== (expected.visionProfileId ?? null)) return { ok: false, error: "CONFIG_CHANGED" };
      const busy = new Set(state.jobs.filter(job => processing.has(job.status)).map(job => job.itemId));
      const entries = [];
      const selected = new Set(ids);
      for (const id of selected) {
        const item = state.itemById.get(id);
        if (!item || busy.has(id) || manualRequests.has(id) || !writingEligible(item, config)) continue;
        const before = expected.snapshots?.[id];
        const current = writing().snapshot(item);
        if (!before || (before.identityRevision || 0) !== (current.identityRevision || 0)) continue;
        const eligibleFields = quickWritingFields(item, overwriteHandwritten).filter(field =>
          current[field] === before[field] && current[field + "Revision"] === before[field + "Revision"]);
        if (eligibleFields.length) entries.push({ item, eligibleFields, overwriteHandwritten });
      }
      const queued = await queueQuickWriting(state, entries, selected.size, "selected", batchId);
      if (queued.queued) state.batches.find(batch => batch.id === batchId).accepted = queued.queued;
      const receipt = { ok: true, queued: queued.queued, skipped: queued.skipped, batchId: queued.batchId };
      if (globalThis.LaterOnRefresh && !await globalThis.LaterOnRefresh.recordEnqueue(state.write, batchId, generation, receipt)) {
        return { ok: false, error: "STALE" };
      }
      await save(state);
      return receipt;
    });
    if (result.queued) void wake();
    return result;
  }

  async function requestQuickWriting(state, message) {
    if (!writing()) return failure("INVALID_REQUEST");
    const single = message.type === "AI_QUICK_WRITE";
    const preview = message.type === "AI_PREVIEW_QUICK_WRITE";
    const overwriteHandwritten = !preview && Object.hasOwn(message, "overwriteHandwritten") ? message.overwriteHandwritten : false;
    if (typeof overwriteHandwritten !== "boolean") return failure("INVALID_REQUEST");
    const requested = single ? [message.itemId] : message.itemIds;
    if (!Array.isArray(requested) || requested.some(id => typeof id !== "string" || !id)) return failure("INVALID_REQUEST");
    const ids = [...new Set(requested)];
    const busy = new Set(state.jobs.filter(job => processing.has(job.status)).map(job => job.itemId));
    const items = ready(state.config) ? ids.map(id => state.itemById.get(id))
      .filter(item => writingEligible(item, state.config) && !busy.has(item.id) && !manualRequests.has(item.id)) : [];
    const total = ids.length;
    if (!state.config) return failure("STORAGE_UNAVAILABLE");
    if (preview) return previewQuickWriting(state, ids, items);
    if (!ready(state.config)) return failure("NOT_READY");
    if (single) {
      const item = state.itemById.get(message.itemId);
      if (!item || !matchesViewedFields(state, item, writing().snapshot(item), writingFields, message.expected)) return failure("STALE");
      const eligibleFields = items.length ? quickWritingFields(item, overwriteHandwritten) : [];
      if (!eligibleFields.length) {
        const code = !writingEligible(item, state.config) ? "AI_EXCLUDED"
          : busy.has(item.id) || manualRequests.has(item.id) ? "BUSY" : "CONFLICT";
        return success({ total, queued: 0, skipped: total, code });
      }
      return queueQuickWriting(state, [{ item, eligibleFields, overwriteHandwritten }], total);
    }
    if (typeof message.approval !== "string" || !message.approval) return failure("STALE");
    const approvals = await getQuickApprovals();
    const tokenKey = overwriteHandwritten ? "withHandwrittenToken" : "token";
    const approved = approvals.find(entry => entry[tokenKey] === message.approval);
    if (!approved) return failure("STALE");
    if (!matchesApproval(approved, state.config, state.generation)) return failure("CONFIG_CHANGED");
    const requestedIds = new Set(approved.ids);
    if (ids.some(id => !requestedIds.has(id))) return failure("STALE");
    state.write[QUICK_APPROVALS] = approvals.filter(entry => entry !== approved);
    const stamps = uniqueIndex(approved.stamps);
    const entries = await Promise.all(items.map(async item => {
      const stamp = stamps.get(item.id);
      const eligibleFields = overwriteHandwritten ? stamp?.withHandwrittenFields : stamp?.eligibleFields;
      if (!eligibleFields?.length) return null;
      const current = await writingStamp(item, true);
      return current.identityHash === stamp.identityHash && current.fields.every((value, index) => value === stamp.fields[index])
        ? { item, stamp: current, eligibleFields, overwriteHandwritten } : null;
    }));
    return queueQuickWriting(state, entries.filter(Boolean), total);
  }

  async function undoQuickWriting(state, { batchId, itemId, includeFields }) {
    if (!writing() || typeof batchId !== "string" || !batchId ||
        (itemId !== undefined && (typeof itemId !== "string" || !itemId))) return failure("INVALID_REQUEST");
    const batch = state.batches.find(entry => entry.id === batchId && entry.kind === "writing");
    if (!itemId && (batch?.queued || batch?.running)) return failure("BUSY");
    const selected = itemId && state.itemById.get(itemId);
    const items = itemId ? [[state.items.indexOf(selected), selected]] : state.items.entries();
    const recentJobs = new Map(state.jobs.filter(job => job.batchId === batchId && job.status === "written")
      .map(job => [job.itemId, job]));
    let undone = 0;
    let details;
    const total = itemId ? 1 : batch?.applied;
    for (const [index, item] of items) {
      if (!item || state.itemById.get(item.id) !== item) continue;
      const fields = await quickUndoFields(item, state.generation, batchId);
      if (!fields.length) continue;
      const updated = writing().restore(item, fields, { quickWrite: true });
      replaceItem(state, item, updated, index);
      if (itemId && includeFields === true) {
        const { title, description, aiWriting, titleEdited, descriptionEdited } = updated;
        details = { fields, item: { title, description, aiWriting, titleEdited, descriptionEdited } };
      }
      const job = recentJobs.get(item.id);
      if (job) transition(state, job, "undone");
      else if (batch) {
        count(state, batchId, "written", -1);
        count(state, batchId, "undone", 1);
      }
      undone++;
    }
    return success({ undone, skipped: Math.max(0, (total ?? undone) - undone), ...details });
  }

  async function apply(state, job, projectId) {
    if (job.status !== "suggested") return failure("CONFLICT");
    const code = await invalidReason(state, job);
    if (code) return failure(code);
    const choices = await matchingChoices(state, job);
    const choice = choices.find(entry => entry.id === (projectId ?? job.targetId));
    if (!choice) return failure("STALE");
    move(state, job, state.itemById.get(job.itemId), choice);
    return success({ projectId: choice.id });
  }

  async function bulkApply(state, selections) {
    if (!Array.isArray(selections)) return failure("INVALID_REQUEST");
    let applied = 0;
    let conflicts = 0;
    let skipped = 0;
    const seen = new Set();
    for (const entry of selections) {
      if (typeof entry?.jobId !== "string" || !entry.jobId || seen.has(entry.jobId) ||
          (entry.projectId !== undefined && typeof entry.projectId !== "string")) {
        skipped++;
        continue;
      }
      seen.add(entry.jobId);
      const job = state.jobs.find(candidate => candidate.id === entry.jobId);
      if (job && (await apply(state, job, entry.projectId)).success) applied++;
      else conflicts++;
    }
    return success({ applied, skipped, conflicts });
  }

  async function action(state, message) {
    const job = state.jobs.find(entry => entry.id === message.jobId);
    if (message.type === "AI_CANCEL") {
      const batch = message.batchId && state.batches.find(entry => entry.id === message.batchId);
      if (batch?.open && !batch.cancelRequested) {
        batch.cancelRequested = true;
        batch.updatedAt = Date.now();
        state.write[BATCHES] = state.batches;
      }
      const selected = state.jobs.filter(entry => entry.status === "queued" &&
        (message.batchId ? entry.batchId === message.batchId : entry === job));
      for (const entry of selected) {
        transition(state, entry, "canceled");
        inFlight.get(entry.id)?.abort();
      }
      return success({ canceled: selected.length, ...(batch?.open ? { futureCanceled: true } : {}) });
    }
    if (!job) return failure("NOT_FOUND");
    if (message.type === "AI_APPLY") return apply(state, job, message.projectId);
    if (message.type === "AI_DISMISS") {
      if (job.status !== "suggested") return failure("CONFLICT");
      transition(state, job, "dismissed");
      return success();
    }
    if (message.type === "AI_UNDO") {
      if (!await canUndo(state, job)) return failure("CONFLICT");
      const item = updateItem(state, state.itemById.get(job.itemId), null);
      transition(state, job, "undone", { itemRevision: revision(item) });
      return success();
    }
    if (message.type === "AI_RETRY") {
      const quick = isQuickWrite(job);
      const latest = jobsForReview(state, job.itemId).find(entry => isQuickWrite(entry) === quick);
      if (!retryable.has(job.status) || latest !== job) return failure("CONFLICT");
      if (!ready(state.config)) return failure("NOT_READY");
      const item = state.itemById.get(job.itemId);
      if (!retryEligible(job, item, state.config) || manualRequests.has(job.itemId) ||
          state.jobs.some(entry => entry.itemId === job.itemId && (quick ? processing : pending).has(entry.status))) {
        return failure("CONFLICT");
      }
      if (quick) {
        const { batchId } = await queueQuickWriting(state, [{ item, eligibleFields: quickWritingFields(item, false) }], 1, "retry");
        return success({ batchId, jobId: state.jobs.at(-1).id });
      }
      const intent = state.config.autoWrite === true ? job.intent : undefined;
      const next = await marker(state, item, "retry", undefined, intent);
      const tab = tabRefs.get(job.itemId);
      if (tab?.jobId === job.id && await matchingItem(state, job)) tabRefs.set(job.itemId, { jobId: next.id, tab: tab.tab });
      state.jobs.push(next);
      state.write[JOBS] = state.jobs;
      return success({ jobId: next.id });
    }
    return failure("INVALID_REQUEST");
  }

  function retryEligible(job, item, config) {
    if (isQuickWrite(job)) return writing() && writingEligible(item, config) && quickWritingFields(item, false).length > 0;
    return job.intent === "write-only" ? config.autoWrite === true && writingEligible(item, config) : eligible(item, config);
  }

  function jobsForReview(state, itemId) {
    return state.jobs.filter(job => !itemId || job.itemId === itemId).reverse().sort(newest);
  }

  function reviewFlags(config, jobs, batches) {
    return {
      enabled: config?.enabled === true, ready: Boolean(ready(config)),
      ...(model().visionReady?.(config) && { visionReady: true }),
      hasHistory: jobs.some(job => !isQuickWrite(job) && !pending.has(job.status)) ||
        batches.some(batch => batch.kind !== "writing" && !batch.open && !batch.queued && !batch.running)
    };
  }

  async function reviewSummary() {
    const [stored, config] = await Promise.all([chrome.storage.local.get([JOBS, BATCHES]), getConfig()]);
    const batches = stored[BATCHES] || [];
    const jobs = stored[JOBS] || [];
    const latest = lastWritingBatch(batches);
    const summary = reviewFlags(config, jobs, batches);
    if (latest) {
      const { id, kind, total, applied, failed, skipped, canceled, queued, running, undone = 0 } = latest;
      const needsText = jobs.filter(job => job.batchId === id && needsWritingText(job)).length;
      summary.latestWritingBatch = { id, kind, total, applied, failed, skipped, canceled, queued, running, undone,
        done: total - queued - running, needsText };
    }
    return success(summary);
  }

  async function review(state, itemId) {
    const jobs = [];
    const associations = Object.create(null);
    const relevant = jobsForReview(state, itemId);
    const mostRecent = new Set();
    const mostRecentQuick = new Set();
    const busy = new Set(relevant.filter(job => pending.has(job.status)).map(job => job.itemId));
    const processingItems = new Set(relevant.filter(job => processing.has(job.status)).map(job => job.itemId));
    const undoableWritingBatches = new Set();
    const writingTextCounts = new Map();
    for (const job of relevant) {
      const item = state.itemById.get(job.itemId);
      if (!item) continue;
      const quick = isQuickWrite(job);
      const track = quick ? mostRecentQuick : mostRecent;
      const latest = !track.has(item.id);
      track.add(item.id);
      const status = ["sent", "answered"].includes(job.status) ? "running" : job.status;
      const choices = status === "suggested" ? await matchingChoices(state, job) : [];
      const targetId = status === "suggested" ? choices.find(choice => choice.id === job.targetId)?.id : job.targetId;
      const canApply = status === "suggested" && choices.length > 0 && matchesConfig(job, state.config);
      const canRetry = latest && retryable.has(status) && ready(state.config) && retryEligible(job, item, state.config) &&
        !(quick ? processingItems : busy).has(item.id) && !manualRequests.has(item.id);
      const current = pending.has(job.status) || suppressed.has(status) || status === "applied";
      if (!quick && latest && current && await matchingItem(state, job, status === "applied" ? job.targetId : null)) {
        associations[job.itemId] = { jobId: job.id, status, targetId, ...(suppressed.has(status) ? { suppressed: true } : {}) };
      }
      const canUndoWriting = quick && status === "written" && (await quickUndoFields(item, state.generation, job.batchId)).length > 0;
      if (canUndoWriting) undoableWritingBatches.add(job.batchId);
      if (quick && needsWritingText(job)) writingTextCounts.set(job.batchId, (writingTextCounts.get(job.batchId) || 0) + 1);
      jobs.push({
        id: job.id, itemId: job.itemId, batchId: job.batchId, status, source: job.source,
        title: item.title || "", targetId, alternativeIds: choices.filter(choice => choice.id !== targetId).map(choice => choice.id),
        evidence: job.evidence, evidenceText: job.evidenceText, appliedBy: job.appliedBy, reason: job.reason, code: job.code,
        ...(job.writingApplied ? { writingApplied: true } : {}),
        ...(quick ? { intent: job.intent, canUndoWriting } : {}),
        createdAt: job.createdAt, updatedAt: job.updatedAt,
        canApply, canDismiss: status === "suggested", canRetry, canUndo: Boolean(await canUndo(state, job)),
        canCancel: status === "queued"
      });
    }
    const completeWritingBatches = itemId ? [] : state.batches.filter(batch =>
      batch.kind === "writing" && !batch.queued && !batch.running && batch.applied > 0);
    const missing = new Set(completeWritingBatches.map(batch => batch.id).filter(id => !undoableWritingBatches.has(id)));
    for (const item of state.itemById.values()) {
      if (!missing.size) break;
      if (!item?.aiWriting) continue;
      for (const field of writingFields) {
        const id = writing()?.quickWriteReceipt(item, field)?.batchId;
        if (missing.has(id) && (await quickUndoFields(item, state.generation, id)).length) {
          missing.delete(id);
          undoableWritingBatches.add(id);
        }
      }
    }
    const batches = itemId ? [] : state.batches.slice().sort(recent).map(batch => ({
      ...batch, done: batch.total - batch.queued - batch.running,
      ...(batch.kind === "writing" && {
        canUndoWriting: !batch.queued && !batch.running && undoableWritingBatches.has(batch.id),
        needsText: writingTextCounts.get(batch.id) || 0,
        undone: batch.undone || 0
      })
    }));
    const latestId = itemId ? undefined : lastWritingBatch(state.batches)?.id;
    const latestWritingBatch = latestId && batches.find(batch => batch.id === latestId);
    return success({ ...reviewFlags(state.config, relevant, batches), jobs, batches, associations,
      ...(latestWritingBatch && { latestWritingBatch }) });
  }

  async function handle(message) {
    try {
      if (message.type === "AI_FILL_X_POST") return await fillXPost(message);
      if (["AI_WRITE_PREVIEW", "AI_WRITE_ADOPT", "AI_WRITE_RESTORE"].includes(message.type)) {
        if (!writing() || typeof message.itemId !== "string" || !message.itemId) return failure("INVALID_REQUEST");
        if (message.type === "AI_WRITE_PREVIEW") return await manualPreview(message);
        return await queueItemWrite(() => manualEdit(message));
      }
      if (message.type === "AI_PREVIEW_QUICK_WRITE") {
        return await queueItemWrite(async () => requestQuickWriting(await load({ selection: true }), message));
      }
      const reviewing = message.type === "AI_REVIEW_STATE";
      if (reviewing && message.summaryOnly === true && !message.itemId) return await reviewSummary();
      const result = await queueItemWrite(async () => {
        const selecting = message.type === "AI_ENQUEUE_SELECTED" || message.type === "AI_PREVIEW_ENQUEUE";
        const quickWriting = message.type === "AI_QUICK_WRITE" || message.type === "AI_ENQUEUE_QUICK_WRITE";
        const undoingWriting = message.type === "AI_UNDO_QUICK_WRITE";
        const itemId = reviewing ? message.itemId : undefined;
        const state = await load({ selection: selecting || quickWriting || undoingWriting, itemId });
        if (itemId && !state.jobs.some(job => job.itemId === itemId)) return review(state, itemId);
        await reconcile(state, itemId);
        prune(state);
        let result;
        if (reviewing) result = await review(state, itemId);
        else if (quickWriting) result = await requestQuickWriting(state, message);
        else if (undoingWriting) result = await undoQuickWriting(state, message);
        else if (selecting) {
          result = await enqueueSelected(state, message.itemIds, message.type === "AI_PREVIEW_ENQUEUE", message.approval);
        } else if (message.type === "AI_APPLY_BULK") result = await bulkApply(state, message.selections);
        else result = await action(state, message);
        await save(state);
        return result;
      });
      if (message.type !== "AI_REVIEW_STATE" && message.type !== "AI_PREVIEW_ENQUEUE") void wake();
      return result;
    } catch { return failure("STORAGE_UNAVAILABLE"); }
  }

  globalThis.LaterOnAIJobs = {
    approvalFor, stageNew, closeBatch, purgeItems, wake, configChanged: wake, handle,
    withModelSlot, enqueueRefreshed, hasPendingTab: id => tabRefs.has(id)
  };
  const observed = [JOBS, BATCHES, ITEMS, PROJECTS, GENERATION, CONFIG_REVISION];
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (observed.some(key => Object.hasOwn(changes, key))) void wake();
  });
  chrome.alarms?.onAlarm?.addListener(alarm => {
    if (alarm.name === ALARM) void wake();
  });
  void Promise.resolve().then(wake);
})();
