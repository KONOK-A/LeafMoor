(() => {
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const JOBS = "leafMoorAIJobs";
  const BATCHES = "leafMoorAIJobBatches";
  const ITEMS = "leafMoorItems";
  const PROJECTS = "leafMoorProjects";
  const PROJECT_GROUPS = "leafMoorProjectGroups";
  const GENERATION = "leafMoorCollectionGeneration";
  const CONFIG_REVISION = "leafMoorAIRevision";
  const PREVIEWS = "leafMoorAIWritingPreviews";
  const QUICK_APPROVALS = "leafMoorAIQuickWriteApprovals";
  const ALARM = "leafMoorAIJobsRecovery";
  const HISTORY_LIMIT = 100;
  const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;
  const PARALLEL_LIMIT = 2;
  const PREVIEW_MS = 5 * 60 * 1000;
  const MAX_EXCERPT_CHARS = 6000;
  const quickWriteOptions = { manual: true, allowPublicFetch: true };
  const writingFields = ["title", "description"];
  const organizeModes = new Set(["smart", "write", "classify", "both"]);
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

  const model = () => globalThis.LeafMoorAIModel;
  const writing = () => globalThis.LeafMoorWriting;
  const evidenceItem = item => writing()?.evidence(item) ?? item;
  const success = (result = {}) => ({ success: true, ...result });
  const failure = code => ({ success: false, code });
  const revision = item => item.aiRevision ?? 0;
  const executionRevision = config => config.executionRevision ?? config.revision;
  const recent = (a, b) => b.updatedAt - a.updatedAt;
  const retentionTime = entry => Math.max(entry.updatedAt, entry.restoredAt || 0);
  const newest = (a, b) => b.createdAt - a.createdAt || recent(a, b);
  const isQuickWrite = job => job.intent === "quick-write";
  const writingOnly = job => job.plan ? !job.plan.classify : isQuickWrite(job) || job.intent === "write-only";
  const lastWritingBatch = batches => batches.findLast(batch => batch.kind === "writing");
  const needsWritingText = job => ["NO_WRITING_EVIDENCE", "SUMMARY_NEEDS_TEXT"].some(code =>
    job.writingCode === code || job.code === code);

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
    const stored = await localStore.get([JOBS, BATCHES]);
    const jobs = stored[JOBS] || [];
    const needCollection = selection || jobs.some(job => pump ? pending.has(job.status) : !itemId || job.itemId === itemId) ||
      (!pump && !itemId && stored[BATCHES]?.some(batch => batch.kind === "writing" && batch.applied > 0));
    if (needCollection) Object.assign(stored, await localStore.get([ITEMS, PROJECTS, GENERATION]));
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

  async function matchingItem(state, job, projectId = job.originalProjectId ?? null) {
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

  function recordQuickWrite(state, before, updated, job, fields) {
    return writing().recordAIWrite(before, updated, state.generation, job.batchId || job.id, fields);
  }

  function quickUndoFields(item, generation, batchId) {
    return writing()?.undoFields(item, generation, batchId) ?? [];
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
      ...(job.plan && { plan: job.plan }),
      ...(Object.hasOwn(job, "originalProjectId") && { originalProjectId: job.originalProjectId }),
      ...(job.writingStatus && { writingStatus: job.writingStatus }),
      ...(job.classificationStatus && { classificationStatus: job.classificationStatus }),
      ...(job.changedFields && { changedFields: job.changedFields }),
      ...(job.retryFields && { retryFields: job.retryFields }),
      ...(job.materials && { materials: job.materials }),
      ...(job.retryOf && { retryOf: job.retryOf }),
      ...(job.retriedWrite && { retriedWrite: true }),
      ...(job.retriedClassify && { retriedClassify: true }),
      ...(job.writingCode && { writingCode: job.writingCode }),
      ...(job.targetId && { targetId: job.targetId }),
      ...(job.restoredAt && { restoredAt: job.restoredAt }),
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
    const terminal = state.jobs.filter(job => !pending.has(job.status) && retentionTime(job) >= cutoff);
    const keepJobs = new Set(terminal.reverse().sort(recent).slice(0, HISTORY_LIMIT));
    const batchesWithAttention = new Set();
    for (const job of terminal) {
      if ((!isQuickWrite(job) && !job.plan) || !inScope.has(job.batchId)) continue;
      if (!hasRetryWork(job) && !needsWritingText(job) && job.code !== "NO_USABLE_DRAFT") continue;
      keepJobs.add(job);
      batchesWithAttention.add(job.batchId);
    }
    const jobs = state.jobs.filter(job => pending.has(job.status) || keepJobs.has(job));
    if (jobs.length !== state.jobs.length) state.jobs = state.write[JOBS] = jobs;
    const activeBatch = batch => batch.open || openBatches.has(batch.id);
    const keepBatches = new Set(state.batches.filter(batch => !activeBatch(batch) && retentionTime(batch) >= cutoff).reverse()
      .sort(recent).slice(0, HISTORY_LIMIT));
    const batches = state.batches.filter(batch => activeBatch(batch) || keepBatches.has(batch) || batchesWithAttention.has(batch.id));
    if (batches.length !== state.batches.length) state.batches = state.write[BATCHES] = batches;
  }

  async function save(state) {
    prune(state);
    if (Object.keys(state.write).length) await localStore.set(state.write);
  }

  async function marker(state, item, source, batchId, intent, stamp, plan, retryOf) {
    const now = Date.now();
    return {
      id: crypto.randomUUID(), itemId: item.id, batchId, source, status: "queued",
      generation: state.generation, ...(intent === "quick-write" && !plan?.classify ? {} : await itemStamp(state, item)),
      ...(plan && {
        originalProjectId: item.projectId || null, plan,
        ...(plan.writeFields.length ? { writingStatus: "pending", retryFields: plan.writeFields } : {}),
        ...(plan.classify && { classificationStatus: "pending" })
      }),
      ...(retryOf && { retryOf }),
      configRevision: executionRevision(state.config), profileId: state.config.activeId, createdAt: now, updatedAt: now,
      ...(intent && { intent }),
      ...((plan ? plan.writeFields.length > 0 : intent) && { writing: stamp || await writingStamp(item) })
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

  async function stageNew(write, entries, generation, { batchId, total, approval, policy } = {}) {
    try {
      const config = await getConfig();
      if (!ready(config) || (approval || batchId ? !matchesApproval(approval, config, generation) : config.autoOnSave === false)) return 0;
      const items = uniqueIndex(write[ITEMS] || []);
      const stored = await localStore.get(batchId ? [JOBS, BATCHES] : JOBS);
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
        if (!writingEligible(item, config)) continue;
        const classify = (policy ? policy.classify : config.autoClassify !== false) && intent !== "write-only" && !item.projectId;
        const writes = (policy ? policy.write : config.autoWrite === true) && !!writing();
        const writeFields = writes ? writingFields.filter(field => !writing().protects(item, field)) : [];
        if (!classify && !writes) continue;
        const writingIntent = writes ? (classify ? "organize" : "write-only") : undefined;
        const plan = { classify, writeFields, movePolicy: classify ? policy?.movePolicy || (config.autoApply ? "auto" : "suggest") : "keep",
          allowPublicFetch: writes, ...(policy && { explicit: true }) };
        if (batch?.cancelRequested) canceled++;
        else {
          const job = await marker(state, item, "automatic", batchId, writingIntent, undefined, plan);
          if (!hasWork(plan)) Object.assign(job, { status: "writing_skipped", writingStatus: "skipped", code: "CONFLICT" });
          additions.push({ job, tab });
        }
        seen.add(item.id);
      }
      if (additions.length) write[JOBS] = [...jobs, ...additions.map(({ job }) => job)];
      const queued = additions.filter(({ job }) => job.status === "queued").length;
      const appended = additions.length + canceled;
      if (batchId && appended) {
        const entry = batch || { ...createBatch(batchId, 0, 0), open: true, planned: total };
        entry.total += appended;
        entry.queued += queued;
        entry.skipped += additions.length - queued;
        entry.canceled += canceled;
        entry.updatedAt = Date.now();
        if (!batch) batches.push(entry);
        write[BATCHES] = batches;
        liveBatches.add(batchId);
      }
      for (const { job, tab } of additions) {
        if (job.status === "queued" && tab?.documentId && Number.isInteger(tab.tabId)) tabRefs.set(job.itemId, { jobId: job.id, tab });
      }
      return queued;
    } catch { return 0; }
  }

  async function closeBatch(batchId, generation) {
    if (!batchId) return;
    try {
      await queueItemWrite(async () => {
        const stored = await localStore.get([BATCHES, GENERATION]);
        if ((stored[GENERATION] ?? 0) !== generation) return;
        const batch = stored[BATCHES]?.find(entry => entry.id === batchId);
        if (!batch?.open) return;
        delete batch.open;
        batch.updatedAt = Date.now();
        await localStore.set({ [BATCHES]: stored[BATCHES] });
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
      for (const [token, preview] of previews) {
        if (preview.itemId === id) previews.delete(token);
      }
      manualRequests.get(id)?.controller.abort();
    }
    await savePreviews();
    const stored = await localStore.get([JOBS, BATCHES, QUICK_APPROVALS]);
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
      if (state.batches.some(batch => batch.id === job.batchId && batch.kind === "writing")) {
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

  // Placement and edits resolve their corresponding requests in the same collection commit.
  function resolveManualChanges(state, itemIds, patch) {
    const moved = Object.hasOwn(patch, "projectId");
    const edited = writingFields.filter(field => Object.hasOwn(patch, field));
    if (!moved && !edited.length) return;
    for (const job of state.jobs) {
      if (!itemIds.has(job.itemId) || processing.has(job.status)) continue;
      if (edited.length && (job.retryFields?.length || needsWritingText(job))) {
        const before = job.retryFields ?? writingFields;
        const fields = before.filter(field => !edited.includes(field));
        if (fields.length < before.length) {
          job.retryFields = fields;
          if (!fields.length) {
            if (needsWritingText(job) && (job.code === job.writingCode || !job.writingCode)) delete job.code;
            delete job.writingCode;
            job.writingStatus = job.writingApplied ? "written" : "skipped";
            job.retriedWrite = true;
          }
          state.write[JOBS] = state.jobs;
        }
      }
      if (moved && ["no_match", "suggested", "failed", "stale"].includes(classificationResult(job))) {
        const status = job.writingApplied ? "written" : writingResult(job) === "failed" ? "failed" : "dismissed";
        transition(state, job, status, { classificationStatus: "manual", ...(job.writingCode && { code: job.writingCode }) });
      }
    }
  }

  async function markManualChanges(write, itemIds, patch) {
    if (!Object.hasOwn(patch, "projectId") && !writingFields.some(field => Object.hasOwn(patch, field))) return;
    const stored = await localStore.get([JOBS, BATCHES]);
    const state = fromStorage({ [JOBS]: write[JOBS] ?? stored[JOBS], [BATCHES]: write[BATCHES] ?? stored[BATCHES] }, null);
    resolveManualChanges(state, itemIds, patch);
    Object.assign(write, state.write);
  }

  async function invalidReason(state, job) {
    const item = await matchingItem(state, job);
    if (!item) return "STALE";
    if (!state.config) return "STORAGE_UNAVAILABLE";
    if (!matchesConfig(job, state.config)) return "CONFIG_CHANGED";
    if (!(job.plan ? writingEligible(item, state.config) : eligible(item, state.config))) return "AI_EXCLUDED";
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
    if (!matchesConfig(job, state.config) || (!job.plan && !isQuickWrite(job) && state.config.autoWrite !== true)) return { code: "CONFIG_CHANGED" };
    if (!writingEligible(item, state.config)) return { code: "AI_EXCLUDED" };
    const route = !writingOnly(job) && Boolean(await matchingItem(state, job));
    const snapshot = writing().snapshot(item);
    const available = await availableFields(item, snapshot, job.writing);
    const fields = isQuickWrite(job) || job.plan?.explicit ? available.filter(field =>
      (job.writing.eligibleFields?.includes(field) ?? true) &&
        writing().quickWritable(item, field, job.writing.overwriteHandwritten === true)) :
      available.filter(field => !writing().protects(item, field));
    const selected = job.plan ? fields.filter(field => job.plan.writeFields.includes(field)) : fields;
    return { item, route, snapshot, fields: selected, write: selected.length > 0 };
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
      const item = state.itemById.get(job.itemId);
      if (["no_match", "suggested"].includes(job.classificationStatus ?? job.status) && item &&
          (item.projectId || null) !== (job.originalProjectId ?? null)) {
        transition(state, job, job.writingApplied ? "written" : "dismissed", { classificationStatus: "manual" });
        continue;
      }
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

  function move(state, job, item, choice) {
    const projectMove = { jobId: job.id, batchId: job.batchId, previousId: item.projectId || null,
      targetId: choice.id, generation: state.generation, appliedAt: Date.now() };
    const updated = replaceItem(state, item, { ...item, projectId: choice.id, aiRevision: revision(item) + 1,
      aiWriting: { ...item.aiWriting, projectMove } });
    transition(state, job, "applied", {
      targetId: choice.id, itemRevision: revision(updated),
      classificationStatus: "applied",
      changedFields: [...new Set([...(job.changedFields || []), "projectId"])],
      appliedBy: job.status === "answered" ? "rule" : "user",
      evidenceText: choice.id === job.targetId ? job.evidenceText : undefined
    });
  }

  function prepare(state, item) {
    const projects = state.projects.filter(project => state.projectById.get(project?.id) === project);
    return model().prepare(evidenceItem(item), projects);
  }

  async function addCandidateGroupNames(candidates, projectById) {
    if (!candidates.some(({ id }) => projectById.get(id)?.groupId)) return candidates;
    const stored = await localStore.get(PROJECT_GROUPS);
    const names = new Map((stored[PROJECT_GROUPS] || []).map(group => [group.id, group.name]));
    return candidates.map(candidate => {
      const groupName = names.get(projectById.get(candidate.id)?.groupId);
      return groupName ? { ...candidate, groupName } : candidate;
    });
  }

  function finishWriting(state, job, details = {}) {
    const status = job.writingApplied ? "written" : details.status || "writing_skipped";
    const code = job.writingApplied ? details.writtenCode : details.code || "NO_WRITING_EVIDENCE";
    transition(state, job, status, {
      ...(code && { code }),
      ...(job.writing && { writingStatus: job.writingStatus === "pending" || !job.writingStatus
        ? job.writingApplied ? "written" : "skipped" : job.writingStatus }),
      ...(details.classificationStatus && { classificationStatus: details.classificationStatus })
    });
  }

  async function settle(state, job) {
    const code = await invalidReason(state, job);
    if (code === "STORAGE_UNAVAILABLE") return;
    if (code) {
      finishWriting(state, job, { status: "stale", code, classificationStatus: "stale" });
      return;
    }
    if (!job.choices.length) {
      finishWriting(state, job, { status: "no_match", code: "NO_MATCH", classificationStatus: "no_match" });
      return;
    }
    const choices = await matchingChoices(state, job);
    if (!choices.length) {
      finishWriting(state, job, { status: "stale", code: "STALE", classificationStatus: "stale" });
      return;
    }
    const chosen = choices.find(choice => choice.id === job.targetId);
    const item = state.itemById.get(job.itemId);
    const alternatives = choices.filter(choice => choice.id !== item.projectId);
    if (chosen?.id === item.projectId || !alternatives.length) {
      finishWriting(state, job, { status: "no_match", code: "PROJECT_UNCHANGED", classificationStatus: "kept" });
      return;
    }
    const autoMove = job.plan ? job.plan.movePolicy === "auto" : job.source === "automatic" && state.config.autoApply === true;
    if (!item.projectId && chosen && job.clear && autoMove) {
      if ((await prepare(state, item)).evidenceId === chosen.id) {
        move(state, job, item, chosen);
        return;
      }
    }
    transition(state, job, "suggested", {
      targetId: chosen?.id, choices: alternatives,
      classificationStatus: "suggested", reason: !job.targetId || chosen ? job.reason : undefined,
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
    if (!globalThis.LeafMoorXSave.remember(updated, post)) return null;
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

  function materialsForReview(body, options) {
    return {
      source: options.bodySource === "provided" ? "excerpt" : options.bodySource || "metadata",
      imageCount: options.images?.length || 0,
      ...(options.captionText && { captions: body?.captions?.coverage || "partial" }),
      ...(body?.imageFallback && !options.images?.length && { imageFallback: true })
    };
  }

  function incompleteStatus(job, status) {
    return {
      ...(job.writingStatus === "pending" && { writingStatus: status === "failed" ? "failed" : "skipped" }),
      ...(job.classificationStatus === "pending" && { classificationStatus: status })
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
        transition(state, job, "stale", { code, ...incompleteStatus(job, "stale") });
        await save(state);
        return null;
      }
      const page = evidenceItem(item);
      const explicit = job.plan?.explicit === true;
      const options = isQuickWrite(job) || explicit ? {
        ...quickWriteOptions,
        ...(explicit && { allowPublicFetch: job.plan.allowPublicFetch }),
        fields
      } : undefined;
      const excerpt = allowedExcerpt(body, page, state.config, write, options?.allowPublicFetch);
      const materials = modelMaterials(body, page, state.config);
      addMissingPost(state, item, excerpt.xPost);
      if (job.plan?.forceVision && !materials.images?.length) {
        transition(state, job, "writing_skipped", {
          code: "NO_VISION_MATERIAL", writingCode: "NO_VISION_MATERIAL", ...incompleteStatus(job, "failed")
        });
        await save(state);
        return null;
      }
      const writingRequested = write && hasWritingEvidence(page, excerpt.text, options?.fields, materials);
      const { candidates, evidenceById, evidenceId } = route ? await prepare(state, item) : { candidates: [] };
      if (!candidates.length && !writingRequested) {
        if (writingOnly(job)) finishWriting(state, job, isQuickWrite(job) && !write ? { code: "CONFLICT" } : undefined);
        else if (!route) transition(state, job, "stale", { code: "STALE" });
        else transition(state, job, "no_match", {
          code: "NO_CANDIDATES",
          ...(job.writing && { writingStatus: "skipped" }),
          classificationStatus: "no_match"
        });
        await save(state);
        return null;
      }
      const { text, source } = writingRequested ? excerpt : allowedExcerpt(body, page, state.config, false);
      const evidence = text || materials.images || materials.captionText ? "body" : "metadata";
      const definitions = new Map(await Promise.all(candidates.map(async candidate =>
        [candidate.id, await definitionInput(candidate)])));
      const routingCandidates = await addCandidateGroupNames(candidates, state.projectById);
      const requestOptions = { bodySource: source, ...materials, ...(writingRequested && { write: true, ...options }) };
      transition(state, job, "sent", { evidence, materials: materialsForReview(body, requestOptions) });
      await save(state);
      // Persist the dispatch intent before invoking the provider. Only await it outside the collection writer.
      const outcome = Promise.resolve()
        .then(() => model().classify(state.config, page, routingCandidates, text, controller.signal, requestOptions))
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
        transition(state, job, "stale", { code, ...incompleteStatus(job, "stale") });
      } else if (!answer) {
        const errorCode = providerFailure(error);
        const status = ["CONFIG_CHANGED", "AI_EXCLUDED"].includes(errorCode) ? "stale" : "failed";
        transition(state, job, status, { code: errorCode, ...incompleteStatus(job, status) });
      } else if (job.writing && code === "STORAGE_UNAVAILABLE") {
        transition(state, job, "failed", { code, ...incompleteStatus(job, "failed") });
      } else {
        const fields = available?.filter(field => request.fields?.includes(field)) || [];
        if (request.writingRequested && answer.writing && fields?.length) {
          const quickWrite = isQuickWrite(job) || job.plan?.explicit === true;
          const overwriteHandwritten = quickWrite && job.writing.overwriteHandwritten === true;
          const updated = writing().apply(item, selectFields(answer.writing, fields), snapshot, { quickWrite, overwriteHandwritten });
          if (updated !== item) {
            await recordQuickWrite(state, item, updated, job, fields);
            replaceItem(state, item, updated);
            job.writingApplied = true;
            job.changedFields = fields.filter(field => item[field] !== updated[field]);
          }
        }
        if (job.writing) {
          const generated = request.writingRequested && answer.writing
            ? fields.filter(field => typeof answer.writing[field] === "string" && answer.writing[field].trim()) : [];
          job.retryFields = fields.filter(field => !generated.includes(field));
          job.writingStatus = job.writingApplied ? (job.retryFields.length ? "partial" : "written") : "skipped";
          if (job.retryFields.length) job.writingCode = !request.writingRequested ? "NO_WRITING_EVIDENCE"
            : answer.needsSummaryEvidence ? "SUMMARY_NEEDS_TEXT" : "NO_USABLE_DRAFT";
        }
        if (job.writing && (!request.route || !route)) {
          if (isQuickWrite(job)) {
            const generated = fields.filter(field => typeof answer.writing?.[field] === "string" && answer.writing[field].trim());
            const unchanged = generated.length && generated.every(field => answer.writing[field].trim() === snapshot[field]);
            const code = !fields.length ? "CONFLICT" : unchanged ? "WRITING_UNCHANGED" : "NO_USABLE_DRAFT";
            finishWriting(state, job, { code,
              writtenCode: answer.needsSummaryEvidence && fields.includes("description") ? "SUMMARY_NEEDS_TEXT" : undefined });
          } else if (!request.route) finishWriting(state, job, job.plan?.classify
            ? { status: "no_match", classificationStatus: "no_match", code: "NO_CANDIDATES" } : {});
          else finishWriting(state, job, { status: "stale", code: "STALE",
            classificationStatus: (item.projectId || null) !== (job.originalProjectId ?? null) ? "manual" : "stale" });
          await save(state);
          return;
        }
        const choiceIds = new Set([answer.choice, ...(answer.alternatives || [])]);
        const choices = [...choiceIds].filter(id => request.definitions.has(id))
          .map(id => ({ id, definitionHash: request.definitions.get(id) }));
        const targetId = request.definitions.has(answer.choice) ? answer.choice : undefined;
        const text = targetId && request.evidenceById && Object.hasOwn(request.evidenceById, targetId)
          ? request.evidenceById[targetId] : undefined;
        const updated = state.itemById.get(job.itemId);
        const answered = transition(state, job, "answered", {
          ...(updated !== item && await itemStamp(state, updated)),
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
    const capture = globalThis.LeafMoorAIBody;
    let body;
    if (write || (globalThis.LeafMoorMaterials && hasProjects && !writingOnly(job))) {
      const quick = isQuickWrite(job) || job.plan?.explicit === true;
      const tab = ref?.jobId === job.id ? ref.tab : job.source === "selected" ? undefined : null;
      body = await writingExcerpt(item, tab, config, controller.signal, {
        ...(quick && quickWriteOptions),
        ...(job.plan?.explicit && { allowPublicFetch: job.plan.allowPublicFetch }),
        ...(job.plan?.forceVision && { forceVision: true }),
        generation, metadata: tab?.metadata, classificationOnly: !write
      });
    } else if (!writingOnly(job) && hasProjects && model().bodyAllowed(evidenceItem(item), config)) {
      try {
        const post = item.xPost && globalThis.LeafMoorX.normalize(item.xPost, item.url);
        if (post) {
          body = { text: globalThis.LeafMoorX.text(post), source: "snapshot" };
        } else if (globalThis.LeafMoorSites?.savedGitHubText(item)) {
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
    const collect = globalThis.LeafMoorMaterials?.collect ?? globalThis.LeafMoorAIBody?.forWriting;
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
    if (job.status !== "applied" && job.classificationStatus !== "applied") return false;
    const item = state.itemById.get(job.itemId);
    const receipt = item?.aiWriting?.projectMove;
    if (receipt) return receipt.jobId === job.id && validProjectReceipt(state, item, receipt);
    return !job.classificationStatus && state.projectById.get(job.targetId) && await matchingItem(state, job, job.targetId);
  }

  function validProjectReceipt(state, item, receipt) {
    return receipt && receipt.generation === state.generation && item.projectId === receipt.targetId &&
      !receipt.previousMissing && (!receipt.previousId || (state.projectById.get(receipt.previousId) &&
      !state.projectById.get(receipt.previousId).archived));
  }

  function restoreProject(item, previousId) {
    const { projectMove, ...provenance } = item.aiWriting || {};
    return { ...item, projectId: previousId || null, aiRevision: revision(item) + 1, aiWriting: provenance };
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
    for (const [token, preview] of previews) {
      if (preview.expiresAt <= Date.now()) previews.delete(token);
    }
    while (previews.size > HISTORY_LIMIT) previews.delete(previews.keys().next().value);
  }

  async function loadPreviews() {
    if (previewsLoaded) return;
    previewsLoaded = true;
    try {
      const stored = await chrome.storage.session?.get(PREVIEWS);
      for (const preview of stored?.[PREVIEWS] || []) {
        if (preview.expiresAt > Date.now() && typeof preview.token === "string") previews.set(preview.token, preview);
      }
    } catch { /* Keep previews available in the current worker. */ }
  }

  async function savePreviews() {
    try {
      if (previews.size) await chrome.storage.session?.set({ [PREVIEWS]: [...previews.values()] });
      else await chrome.storage.session?.remove(PREVIEWS);
    } catch { /* Keep previews available in the current worker. */ }
  }

  async function reservePreview(itemId, expected, overwriteHandwritten, requestedFields, scoped) {
    const state = await load({ selection: true });
    const item = state.itemById.get(itemId);
    if (!item || !matchesViewedFields(state, item, writing().snapshot(item), writingFields, expected)) return failure("STALE");
    if (!state.config) return failure("STORAGE_UNAVAILABLE");
    if (!ready(state.config)) return failure("NOT_READY");
    if (!writingEligible(item, state.config)) return failure("AI_EXCLUDED");
    const fields = requestedFields.filter(field => overwriteHandwritten || !writing().handwritten(item, field));
    if (!fields.length) return failure("HANDWRITTEN_PROTECTED");
    if (manualRequests.has(itemId) || manualRequests.size + inFlight.size >= PARALLEL_LIMIT ||
        state.jobs.some(job => job.itemId === itemId && processing.has(job.status))) return failure("BUSY");
    const active = {
      itemId, generation: state.generation, stamp: await writingStamp(item), controller: new AbortController(),
      configRevision: executionRevision(state.config), profileId: state.config.activeId, fields, scoped
    };
    manualRequests.set(itemId, active);
    return success({ active, item, config: state.config });
  }

  async function startPreview(active, body, excerpt, allowPublicFetch, forceVision) {
    const state = await load({ selection: true });
    const { code, item } = await manualWork(state, active);
    if (code) return failure(code);
    if (active.controller.signal.aborted || (await availableFields(item, writing().snapshot(item), active.stamp)).length !== writingFields.length) {
      return failure("STALE");
    }
    const page = evidenceItem(item);
    const source = excerpt ? { text: excerpt, source: "provided" } : allowedExcerpt(body, page, state.config, true, allowPublicFetch);
    const materials = modelMaterials(body, page, state.config);
    if (excerpt) delete materials.captionText;
    if (forceVision && !materials.images?.length) return failure("NO_VISION_MATERIAL");
    const added = addMissingPost(state, item, source.xPost);
    if (added) await save(state);
    const xPost = added || item.xPost;
    const selectedFields = active.scoped ? active.fields : undefined;
    if (!hasWritingEvidence(page, source.text, selectedFields, materials)) {
      return { ...failure("NO_WRITING_EVIDENCE"), ...(xPost && { xPost }) };
    }
    const outcome = Promise.resolve()
      .then(() => model().classify(state.config, page, [], source.text, active.controller.signal, {
        write: true, manual: true, bodySource: source.source, allowPublicFetch, providedExcerpt: Boolean(excerpt), reportSource: true,
        ...(selectedFields && { fields: selectedFields }), ...materials
      }))
      .then(answer => ({ answer }), error => ({ error }));
    return success({ outcome, xPost, materials: materialsForReview(body, {
      ...materials, bodySource: source.text ? source.source : "metadata"
    }) });
  }

  async function keepPreview(active, answer, error, materials) {
    const state = await load({ selection: true });
    const { code, item } = await manualWork(state, active);
    if (code) return failure(code);
    if (!answer) return failure(providerFailure(error));
    const snapshot = writing().snapshot(item);
    const fields = (await availableFields(item, snapshot, active.stamp)).filter(field => active.fields.includes(field));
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
    const expiresAt = Date.now() + PREVIEW_MS;
    // 只有生成成功才登记新稿。已填入编辑框的旧稿仍可在有效期内保存。
    await loadPreviews();
    previews.set(token, { itemId, generation, stamp, configRevision, profileId, token, draft, expiresAt, materials });
    prunePreviews();
    await savePreviews();
    return success({ draft, original, token, source, expiresAt, materials });
  }

  async function manualPreview(message) {
    const { itemId, expected, allowPublicFetch, excerpt, forceVision = false, overwriteHandwritten = true,
      fields = writingFields } = message;
    if (typeof forceVision !== "boolean" || typeof overwriteHandwritten !== "boolean") return failure("INVALID_REQUEST");
    if (!Array.isArray(fields) || fields.some(field => !writingFields.includes(field))) return failure("INVALID_REQUEST");
    if ((Object.hasOwn(message, "allowPublicFetch") && typeof allowPublicFetch !== "boolean") ||
        (Object.hasOwn(message, "excerpt") && (typeof excerpt !== "string" || excerpt.length > MAX_EXCERPT_CHARS))) {
      return failure("INVALID_REQUEST");
    }
    const scoped = Object.hasOwn(message, "fields") || Object.hasOwn(message, "overwriteHandwritten");
    const reservation = await queueItemWrite(() => reservePreview(itemId, expected, overwriteHandwritten, [...new Set(fields)], scoped));
    if (!reservation.success) return reservation;
    const { active, item, config } = reservation;
    try {
      const provided = excerpt?.trim();
      const body = provided && !forceVision ? null : await writingExcerpt(item, undefined, config, active.controller.signal,
        { manual: true, allowPublicFetch, generation: active.generation, forceVision });
      return await withModelSlot(active.controller.signal, async () => {
        const request = await queueItemWrite(() => startPreview(active, body, provided, allowPublicFetch, forceVision));
        if (!request.success) return request;
        const { answer, error } = await request.outcome;
        const result = await queueItemWrite(() => keepPreview(active, answer, error, request.materials));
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
    const stored = await localStore.get([ITEMS, GENERATION]);
    const state = fromStorage(stored, await getConfig());
    const item = state.itemById.get(itemId);
    if (!item || !matchesViewedFields(state, item, writing().snapshot(item), [], expected)) return failure("STALE");
    if (!state.config) return failure("STORAGE_UNAVAILABLE");
    if (!writingEligible(item, state.config) || !globalThis.LeafMoorX.id(item.url)) return failure("AI_EXCLUDED");
    const xPost = globalThis.LeafMoorX.normalize(item.xPost, item.url);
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
      const post = await globalThis.LeafMoorAIBody.fillXPost(target.item, target.state.config);
      if (!post) return failure("X_POST_UNAVAILABLE");
      return await queueItemWrite(async () => {
        const current = await postTarget(itemId, expected);
        if (!current.item) return current;
        if (post.source === "public" && model().blocked({ url: "https://publish.x.com/" }, current.state.config)) {
          return failure("AI_EXCLUDED");
        }
        const xPost = addMissingPost(current.state, current.item, post);
        if (!xPost) return failure("X_POST_UNAVAILABLE");
        await localStore.set(current.state.write);
        return success({ xPost, added: true });
      });
    } finally {
      fillingPosts.delete(itemId);
    }
  }

  async function manualEdit(message) {
    if (message.type === "AI_WRITE_ADOPT" && Object.hasOwn(message, "edits")) return saveEditor(message);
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
      preview = previews.get(message.token);
      if (!preview || preview.itemId !== message.itemId) return failure("STALE");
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
      else previews.delete(preview.token);
      await savePreviews();
    }
    return success({ fields, item: updated });
  }

  async function saveEditor({ itemId, expected, edits, fields }) {
    const { patch = {}, restore = {}, tokens = {}, cover, expectedImage } = edits || {};
    if (!edits || !Array.isArray(fields) || !patch || !restore || !tokens ||
        [patch, restore, tokens].some(value => typeof value !== "object" || Array.isArray(value))) {
      return failure("INVALID_REQUEST");
    }
    const restored = Object.keys(restore);
    const edited = Object.keys(patch);
    const selected = [...fields, ...restored, ...edited];
    if (new Set(selected).size !== selected.length || selected.some(field => !writingFields.includes(field)) ||
        fields.some(field => typeof tokens[field] !== "string") ||
        restored.some(field => typeof restore[field] !== "string") ||
        edited.some(field => typeof patch[field] !== "string" ||
          patch[field].length > (field === "title" ? 200 : 500) ||
          (field === "title" && !patch[field].trim())) ||
        (cover !== undefined && (typeof cover !== "string" || (cover && !/^data:image\//i.test(cover)) ||
          typeof expectedImage !== "string"))) return failure("INVALID_REQUEST");
    if (!selected.length && cover === undefined) return failure("CONFLICT");

    const state = await load({ selection: true });
    const item = state.itemById.get(itemId);
    if (!item || item.kind === "tabs") return failure("STALE");
    const before = writing().snapshot(item);
    if (!matchesViewedFields(state, item, before, selected, expected) ||
        restored.some(field => restore[field] !== writing().restoreValue(item, field))) return failure("CONFLICT");

    const usedPreviews = new Map();
    const draft = {};
    if (fields.length) {
      await loadPreviews();
      prunePreviews();
      for (const field of fields) {
        const token = tokens[field];
        const preview = previews.get(token);
        if (!preview || preview.itemId !== itemId || !preview.draft[field]) return failure("STALE");
        const known = usedPreviews.get(token);
        if (!known) {
          const { code } = await manualWork(state, preview);
          if (code) return failure(code);
          usedPreviews.set(token, { preview, available: await availableFields(item, before, preview.stamp), adopted: [] });
        }
        const entry = usedPreviews.get(token);
        if (!entry.available.includes(field)) return failure("CONFLICT");
        entry.adopted.push(field);
        draft[field] = preview.draft[field];
      }
    }

    let covers;
    if (cover !== undefined) {
      const coverKey = "leafMoorCovers";
      covers = { ...(await localStore.get(coverKey))[coverKey] };
      const image = typeof item.image === "string" ? item.image : "";
      const currentCover = image.startsWith("local://") ? covers[image.slice(8)] || "" : image;
      if (currentCover !== expectedImage) return failure("CONFLICT");
      if (cover) covers[itemId] = cover;
      else delete covers[itemId];
      state.write[coverKey] = covers;
    }

    let updated = writing().apply(item, draft, before, { manual: true });
    if (fields.some(field => updated[field] !== draft[field])) return failure("CONFLICT");
    if (restored.length) updated = writing().restore(updated, restored);
    if (edited.length) {
      const manualBefore = updated;
      const manualPatch = {};
      for (const field of edited) {
        manualPatch[field] = patch[field].trim() || "暂无摘要";
        manualPatch[field + "Edited"] = true;
      }
      updated = { ...updated, ...manualPatch, aiRevision: revision(item) + 1 };
      writing().recordManualEdits(manualBefore, updated, manualPatch);
    }
    if (covers) updated = { ...updated, image: cover ? `local://${itemId}` : "", imageEdited: true };
    if (updated === item) return failure("CONFLICT");

    let batchId;
    if (fields.length) {
      batchId = crypto.randomUUID();
      await recordQuickWrite(state, item, updated, { batchId }, fields);
      const now = Date.now();
      const sources = [...usedPreviews.values()].map(entry => entry.preview.materials);
      const materials = sources.every(source => JSON.stringify(source) === JSON.stringify(sources[0])) ? sources[0] : undefined;
      state.batches.push({ ...createBatch(batchId, 1, 0), kind: "writing", skipped: 0, applied: 1, undone: 0 });
      state.jobs.push({
        id: crypto.randomUUID(), batchId, itemId, generation: state.generation, source: "editor",
        intent: "quick-write", status: "written", writingStatus: "written", changedFields: fields,
        createdAt: now, updatedAt: now,
        ...(materials && { materials })
      });
      state.write[JOBS] = state.jobs;
      state.write[BATCHES] = state.batches;
    }
    if (edited.length) resolveManualChanges(state, new Set([itemId]), patch);
    replaceItem(state, item, updated);
    await save(state);
    for (const [token, { preview, adopted }] of usedPreviews) {
      for (const field of adopted) delete preview.draft[field];
      if (!Object.values(preview.draft).some(Boolean)) previews.delete(token);
    }
    if (usedPreviews.size) await savePreviews();
    return success({ fields: selected, item: updated, ...(batchId && { batchId }) });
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

  function manualPlan(item, mode, fields, config, forceVision, retry) {
    const writing = mode !== "classify";
    const classify = mode === "classify" || mode === "both" || (mode === "smart" && (!item.projectId || !!retry?.plan?.classify));
    const previous = retry?.plan;
    return {
      mode, explicit: true,
      classify: retry ? classify && (!previous || previous.classify) &&
        !["applied", "suggested", "kept", "manual", "undone", "dismissed"].includes(retry.classificationStatus) : classify,
      writeFields: writing ? fields : [],
      movePolicy: item.projectId || !config.autoApply || (retry && previous?.movePolicy !== "auto") ? "suggest" : "auto",
      allowPublicFetch: writing && (!retry || previous?.allowPublicFetch === true || isQuickWrite(retry)),
      ...(forceVision && { forceVision: true })
    };
  }

  function plannedRequest(state, item, mode, overwrite, forceVision, retry, hasProjects, scopes) {
    const fields = (writing() ? quickWritingFields(item, overwrite) : []).filter(field => !retry || (retry.retryFields ??
      (retry.writingApplied ? [] : retry.plan?.writeFields ?? (retry.intent ? writingFields : []))).includes(field));
    const plan = manualPlan(item, mode, fields, state.config, forceVision, retry);
    if (retry && (item.projectId || null) !== (retry.originalProjectId ?? null)) plan.classify = false;
    if (scopes?.classify === false || retry?.retriedClassify) plan.classify = false;
    if (scopes?.write === false || retry?.retriedWrite) plan.writeFields = [];
    if (!hasProjects) plan.classify = false;
    return plan;
  }

  function hasWork(plan) {
    return plan.classify || plan.writeFields.length > 0;
  }

  function retryBatchJobs(state, batchId) {
    const byItem = new Map();
    for (const job of jobsForReview(state)) {
      if (!byItem.has(job.itemId)) byItem.set(job.itemId, job);
    }
    return [...byItem.values()].filter(job => job.batchId === batchId && canBatchRetry(job));
  }

  function canBatchRetry(job) {
    return hasRetryWork(job) && (["failed", "interrupted", "stale"].includes(job.status) ||
      ["failed", "stale"].includes(job.classificationStatus) || job.retryFields?.length > 0);
  }

  function hasRetryWork(job) {
    if (!job.plan) return retryable.has(job.status);
    const route = !job.retriedClassify && ["failed", "stale", "no_match"].includes(classificationResult(job));
    const write = !job.retriedWrite && job.retryFields?.length > 0 &&
      ["partial", "failed", "skipped"].includes(writingResult(job));
    return route || write;
  }

  async function previewOrganize(state, ids, items, mode, retryBatchId, retryJobs) {
    const hasProjects = state.projects.some(project => model().projectDefinition(project));
    const stamped = [];
    let protectedCount = 0;
    for (const item of items) {
      const retry = retryJobs?.get(item.id);
      const plan = plannedRequest(state, item, mode, false, !!retry?.plan?.forceVision, retry, hasProjects);
      const withHandwritten = retry ? plan : plannedRequest(state, item, mode, true, false, null, hasProjects);
      protectedCount += withHandwritten.writeFields.length - plan.writeFields.length;
      if (!hasWork(plan) && !hasWork(withHandwritten)) continue;
      stamped.push({ id: item.id, plan, withHandwritten, retryOf: retry?.id,
        ...await itemStamp(state, item), projectId: item.projectId || null, ...await writingStamp(item, true) });
    }
    const countPlan = (field, approval) => {
      const entries = stamped.filter(stamp => hasWork(stamp[field]));
      return { eligible: entries.length, eligibleIds: entries.map(stamp => stamp.id), approval: entries.length ? approval : null,
        writeCount: entries.filter(stamp => stamp[field].writeFields.length).length,
        classifyCount: entries.filter(stamp => stamp[field].classify).length,
        protectedCount: field === "plan" ? protectedCount : 0,
        maxRequests: entries.length, ...visionBudget(state.config, entries.length) };
    };
    const ordinaryPlan = countPlan("plan", crypto.randomUUID());
    const overridePlan = protectedCount ? countPlan("withHandwritten", crypto.randomUUID()) : null;
    if (stamped.length) {
      const stored = (await getQuickApprovals()).slice(-9);
      stored.push({ token: ordinaryPlan.approval, withHandwrittenToken: overridePlan?.approval ?? null, expiresAt: Date.now() + PREVIEW_MS,
        ...approvalForConfig(state.config, state.generation), mode, retryBatchId, ids, stamps: stamped });
      await localStore.set({ [QUICK_APPROVALS]: stored });
    }
    return success({ total: ids.length, ...ordinaryPlan, ...(overridePlan && { withHandwritten: overridePlan }) });
  }

  async function getQuickApprovals() {
    const stored = await localStore.get(QUICK_APPROVALS);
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
      await localStore.set({ [QUICK_APPROVALS]: stored });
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
    const batch = { ...createBatch(batchId, total, queued), kind: "writing", source, undone: 0 };
    if (entries[0].plan) Object.assign(batch, {
      mode: entries[0].plan.mode,
      writeCount: entries.filter(entry => entry.plan?.writeFields.length).length,
      classifyCount: entries.filter(entry => entry.plan?.classify).length
    });
    state.batches.push(batch);
    const jobs = await Promise.all(entries.map(async ({ item, stamp, eligibleFields, overwriteHandwritten, plan, retryOf }) => {
      const intent = plan?.classify ? plan.writeFields.length ? "organize" : "classify" : "quick-write";
      const fields = plan?.writeFields ?? eligibleFields;
      const writing = fields?.length ? {
        ...(stamp || await writingStamp(item, true)), eligibleFields: fields,
        ...(overwriteHandwritten && { overwriteHandwritten })
      } : undefined;
      return marker(state, item, source, batchId, intent, writing, plan, retryOf);
    }));
    state.jobs = state.jobs.concat(jobs);
    const rerouted = new Set(jobs.filter(job => job.plan?.classify).map(job => job.itemId));
    for (const job of state.jobs) {
      if (job.status === "suggested" && rerouted.has(job.itemId)) {
        transition(state, job, job.writingApplied ? "written" : "dismissed", { classificationStatus: "dismissed" });
      }
    }
    for (const { retryOf, plan } of entries) {
      const previous = retryOf && state.jobs.find(job => job.id === retryOf);
      if (!previous) continue;
      if (plan.classify) previous.retriedClassify = true;
      if (plan.writeFields.length) previous.retriedWrite = true;
    }
    state.write[JOBS] = state.jobs;
    state.write[BATCHES] = state.batches;
    return success({ batchId, total, queued, skipped, ...(total === 1 && entries[0]?.plan && { jobId: jobs[0].id }) });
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
      if (queued.queued) Object.assign(state.batches.find(batch => batch.id === batchId), {
        accepted: queued.queued, refreshBatchId: batchId
      });
      const receipt = { ok: true, queued: queued.queued, skipped: queued.skipped, batchId: queued.batchId };
      if (globalThis.LeafMoorRefresh && !await globalThis.LeafMoorRefresh.recordEnqueue(state.write, batchId, generation, receipt)) {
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
    const mode = message.mode;
    const retryBatchId = message.retryBatchId;
    const forceVision = message.forceVision ?? false;
    if ((mode !== undefined && !organizeModes.has(mode)) || typeof forceVision !== "boolean" ||
        (forceVision && (!single || mode === undefined)) ||
        (retryBatchId !== undefined && (single || mode !== "smart" || typeof retryBatchId !== "string" || !retryBatchId))) {
      return failure("INVALID_REQUEST");
    }
    const overwriteHandwritten = !preview && Object.hasOwn(message, "overwriteHandwritten") ? message.overwriteHandwritten : false;
    if (typeof overwriteHandwritten !== "boolean") return failure("INVALID_REQUEST");
    if (retryBatchId && overwriteHandwritten) return failure("INVALID_REQUEST");
    const retryJobs = retryBatchId && new Map(retryBatchJobs(state, retryBatchId).map(job => [job.itemId, job]));
    const requested = single ? [message.itemId] : message.itemIds ?? (retryJobs ? [...retryJobs.keys()] : undefined);
    if (!Array.isArray(requested) || requested.some(id => typeof id !== "string" || !id)) return failure("INVALID_REQUEST");
    const ids = [...new Set(requested)];
    const busy = new Set(state.jobs.filter(job => processing.has(job.status)).map(job => job.itemId));
    const items = ready(state.config) ? ids.map(id => state.itemById.get(id))
      .filter(item => writingEligible(item, state.config) && !busy.has(item.id) && !manualRequests.has(item.id) &&
        (!retryJobs || retryJobs.has(item.id))) : [];
    const total = ids.length;
    if (!state.config) return failure("STORAGE_UNAVAILABLE");
    if (preview) return mode ? previewOrganize(state, ids, items, mode, retryBatchId, retryJobs) : previewQuickWriting(state, ids, items);
    if (!ready(state.config)) return failure("NOT_READY");
    if (single) {
      const item = state.itemById.get(message.itemId);
      if (!item || !matchesViewedFields(state, item, writing().snapshot(item), writingFields, message.expected)) return failure("STALE");
      if (mode && message.expected?.projectId !== (item.projectId || null)) return failure("STALE");
      const eligibleFields = items.length ? quickWritingFields(item, overwriteHandwritten) : [];
      const plan = mode && items.length ? plannedRequest(state, item, mode, overwriteHandwritten, forceVision, null,
        state.projects.some(project => model().projectDefinition(project))) : undefined;
      if (!(plan ? hasWork(plan) : eligibleFields.length)) {
        let code = "CONFLICT";
        if (!writingEligible(item, state.config)) code = "AI_EXCLUDED";
        else if (busy.has(item.id) || manualRequests.has(item.id)) code = "BUSY";
        else if (mode === "classify" || (plan && !eligibleFields.length && !item.projectId && mode !== "write")) code = "NO_CANDIDATES";
        return success({ total, queued: 0, skipped: total, code });
      }
      return queueQuickWriting(state, [{ item, eligibleFields, overwriteHandwritten, plan }], total);
    }
    if (typeof message.approval !== "string" || !message.approval) return failure("STALE");
    const approvals = await getQuickApprovals();
    const tokenKey = overwriteHandwritten ? "withHandwrittenToken" : "token";
    const approved = approvals.find(entry => entry[tokenKey] === message.approval);
    if (!approved || approved.mode !== mode || approved.retryBatchId !== retryBatchId) return failure("STALE");
    if (!matchesApproval(approved, state.config, state.generation)) return failure("CONFIG_CHANGED");
    const requestedIds = new Set(approved.ids);
    if (ids.some(id => !requestedIds.has(id)) || (mode && ids.length !== requestedIds.size)) return failure("STALE");
    state.write[QUICK_APPROVALS] = approvals.filter(entry => entry !== approved);
    const stamps = uniqueIndex(approved.stamps);
    const entries = await Promise.all(items.map(async item => {
      const stamp = stamps.get(item.id);
      const plan = mode ? stamp?.[overwriteHandwritten ? "withHandwritten" : "plan"] : undefined;
      const eligibleFields = mode ? plan?.writeFields : overwriteHandwritten ? stamp?.withHandwrittenFields : stamp?.eligibleFields;
      if (!(mode ? plan && hasWork(plan) : eligibleFields?.length)) return null;
      if (mode && (stamp.projectId !== (item.projectId || null) || stamp.itemRevision !== revision(item) ||
          stamp.inputHash !== await itemHash(state, item) || (retryJobs && retryJobs.get(item.id)?.id !== stamp.retryOf))) return null;
      const current = await writingStamp(item, true);
      return current.identityHash === stamp.identityHash && current.fields.every((value, index) => value === stamp.fields[index])
        ? { item, stamp: current, eligibleFields, overwriteHandwritten, plan, retryOf: stamp.retryOf } : null;
    }));
    return queueQuickWriting(state, entries.filter(Boolean), total, retryBatchId ? "retry" : "selected");
  }

  async function undoQuickWriting(state, { batchId, jobId, itemId, includeFields, fields: requestedFields }) {
    if (!writing() || (!batchId && !jobId) || [batchId, jobId, itemId].some(value =>
      value !== undefined && (typeof value !== "string" || !value)) ||
      (requestedFields !== undefined && (!Array.isArray(requestedFields) ||
        requestedFields.some(field => !writingFields.includes(field) && field !== "projectId")))) return failure("INVALID_REQUEST");
    const targetJob = jobId ? state.jobs.find(job => job.id === jobId) : undefined;
    const receiptOnly = jobId && itemId && batchId && jobId === receiptJobId(itemId, batchId);
    if (jobId && !receiptOnly && (!targetJob || (itemId && targetJob.itemId !== itemId) ||
        (batchId && targetJob.batchId !== batchId))) {
      return failure("NOT_FOUND");
    }
    const targetId = itemId ?? targetJob?.itemId;
    const operation = batchId ?? targetJob?.batchId ?? jobId;
    const batch = state.batches.find(entry => entry.id === operation);
    if ((targetJob && processing.has(targetJob.status)) || (!targetId && (batch?.queued || batch?.running || batch?.open))) {
      return failure("BUSY");
    }
    const selected = targetId && state.itemById.get(targetId);
    const items = targetId ? [[state.items.indexOf(selected), selected]] : state.items.entries();
    const recentJobs = new Map(state.jobs.filter(job => job.batchId === operation && !processing.has(job.status))
      .map(job => [job.itemId, job]));
    let undone = 0;
    let details;
    let skippedFields = 0;
    const total = targetId ? 1 : batch?.applied;
    for (const [index, item] of items) {
      if (!item || state.itemById.get(item.id) !== item) continue;
      const job = targetJob || recentJobs.get(item.id);
      const valid = await quickUndoFields(item, state.generation, operation);
      const fields = valid.filter(field => !requestedFields || requestedFields.includes(field));
      const expectedFields = job?.changedFields?.filter(field => writingFields.includes(field) &&
        (!requestedFields || requestedFields.includes(field))) || [];
      skippedFields += expectedFields.filter(field => !fields.includes(field)).length;
      const receipt = item.aiWriting?.projectMove;
      const related = receipt && (receipt.batchId || receipt.jobId) === operation && (!targetJob || jobId === receipt.jobId);
      const revertProject = (!requestedFields || requestedFields.includes("projectId")) &&
        Boolean(related && validProjectReceipt(state, item, receipt) || (!receipt && job && await canUndo(state, job)));
      if (related && !revertProject && (!requestedFields || requestedFields.includes("projectId"))) skippedFields++;
      if (!fields.length && !revertProject) continue;
      let updated = writing().restore(item, fields, { quickWrite: true });
      if (revertProject) updated = restoreProject(updated, receipt?.previousId);
      replaceItem(state, item, updated, index);
      if (targetId && includeFields === true) {
        const { title, description, aiWriting, titleEdited, descriptionEdited } = updated;
        details = { fields: revertProject ? [...fields, "projectId"] : fields,
          item: { title, description, aiWriting, titleEdited, descriptionEdited, ...(revertProject && { projectId: updated.projectId }) } };
      }
      if (job) {
        const remaining = valid.some(field => !fields.includes(field)) || (!revertProject && await canUndo(state, job));
        const status = remaining || job.status === "suggested" ? job.status : "undone";
        transition(state, job, status, {
          ...(fields.length && !valid.some(field => !fields.includes(field)) && { writingStatus: "undone" }),
          ...(revertProject && { classificationStatus: "undone" }),
          ...(job.status === "suggested" && { choices: job.choices, reason: job.reason, evidenceText: job.evidenceText })
        });
      }
      else if (batch) {
        count(state, batchId, "written", -1);
        count(state, batchId, "undone", 1);
      }
      undone++;
    }
    return success({ undone, skipped: Math.max(0, (total ?? undone) - undone), ...(skippedFields && { skippedFields }), ...details });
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
        transition(state, entry, "canceled", {
          ...(entry.writingStatus === "pending" && { writingStatus: "skipped" }),
          classificationStatus: undefined
        });
        inFlight.get(entry.id)?.abort();
      }
      return success({ canceled: selected.length, ...(batch?.open ? { futureCanceled: true } : {}) });
    }
    if (!job) return failure("NOT_FOUND");
    if (message.type === "AI_APPLY") return apply(state, job, message.projectId);
    if (message.type === "AI_DISMISS") {
      if (job.status !== "suggested") return failure("CONFLICT");
      transition(state, job, job.writingApplied ? "written" : "dismissed", { classificationStatus: "dismissed" });
      return success();
    }
    if (message.type === "AI_UNDO") {
      if (!await canUndo(state, job)) return failure("CONFLICT");
      const before = state.itemById.get(job.itemId);
      const item = replaceItem(state, before, restoreProject(before, before.aiWriting?.projectMove?.previousId));
      transition(state, job, "undone", { itemRevision: revision(item), classificationStatus: "undone" });
      return success();
    }
    if (message.type === "AI_RETRY") {
      const quick = isQuickWrite(job);
      const history = jobsForReview(state, job.itemId);
      const latest = history.find(entry => isQuickWrite(entry) === quick);
      const newer = history.slice(0, history.indexOf(job));
      const scopes = job.plan ? {
        write: !newer.some(writingResult), classify: !newer.some(classificationResult)
      } : undefined;
      if (!hasRetryWork(job) || (!scopes && latest !== job) || (message.itemId && message.itemId !== job.itemId)) {
        return failure("CONFLICT");
      }
      if (!ready(state.config)) return failure("NOT_READY");
      const item = state.itemById.get(job.itemId);
      if (!retryEligible(job, item, state.config, scopes) || manualRequests.has(job.itemId) ||
          state.jobs.some(entry => entry.itemId === job.itemId && (job.plan || quick ? processing : pending).has(entry.status))) {
        return failure("CONFLICT");
      }
      if (job.plan) {
        const mode = job.plan.mode || (job.plan.classify ? job.plan.writeFields.length ? "both" : "classify" : "write");
        const plan = plannedRequest(state, item, mode, false, !!job.plan.forceVision, job,
          state.projects.some(project => model().projectDefinition(project)), scopes);
        if (!hasWork(plan)) return failure("CONFLICT");
        const { batchId, jobId } = await queueQuickWriting(state, [{ item, plan, retryOf: job.id }], 1, "retry");
        const tab = tabRefs.get(job.itemId);
        if (tab?.jobId === job.id && await matchingItem(state, job)) tabRefs.set(job.itemId, { jobId, tab: tab.tab });
        return success({ batchId, jobId });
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

  function retryEligible(job, item, config, scopes) {
    if (job.plan) {
      if (!writingEligible(item, config)) return false;
      const routing = scopes?.classify !== false && !job.retriedClassify && job.plan.classify &&
        (item.projectId || null) === (job.originalProjectId ?? null) &&
        !["suggested", "applied", "undone", "manual", "kept", "dismissed"].includes(job.classificationStatus);
      const write = scopes?.write !== false && !job.retriedWrite && writing() &&
        job.retryFields?.some(field => writing().quickWritable(item, field, false));
      return routing || Boolean(write);
    }
    if (isQuickWrite(job)) return writing() && writingEligible(item, config) && quickWritingFields(item, false).length > 0;
    return job.intent === "write-only" ? config.autoWrite === true && writingEligible(item, config) : eligible(item, config);
  }

  function jobsForReview(state, itemId) {
    return state.jobs.filter(job => !itemId || job.itemId === itemId).reverse().sort(newest);
  }

  function reviewFlags(config, jobs, batches) {
    const activeBatchIds = batches.filter(batch => batch.open || batch.queued || batch.running).map(batch => batch.id);
    return {
      ...(activeBatchIds.length && { activeBatchIds }),
      enabled: config?.enabled === true, ready: Boolean(ready(config)), autoApply: config?.autoApply === true,
      ...(model().visionReady?.(config) && { visionReady: true }),
      hasHistory: jobs.some(job => !processing.has(job.status)) || batches.some(batch => !batch.open && !batch.queued && !batch.running)
    };
  }

  const activeViewStatus = status => processing.has(status) || status === "running";

  function writingResult(job) {
    if (job.writingStatus) {
      if (job.writingStatus === "pending" && !activeViewStatus(job.status)) return retryable.has(job.status) ? "failed" : "skipped";
      return job.writingStatus;
    }
    if (job.writingApplied || job.status === "written") return "written";
    if (isQuickWrite(job) || job.intent === "write-only") {
      if (activeViewStatus(job.status)) return "pending";
      return retryable.has(job.status) ? "failed" : job.status === "undone" ? "undone" : "skipped";
    }
  }

  function classificationResult(job) {
    if (job.classificationStatus && job.classificationStatus !== "pending") return job.classificationStatus;
    if (writingOnly(job)) return undefined;
    if (activeViewStatus(job.status)) return "pending";
    if (["suggested", "applied", "no_match", "stale", "dismissed", "undone"].includes(job.status)) return job.status;
    if (retryable.has(job.status)) return "failed";
  }

  function itemStates(jobs, config, detailed = false) {
    const latest = new Map();
    const latestRouting = new Map();
    // Prefer active work for the card. Once it ends, show the most recent operation.
    for (const job of jobs.slice().reverse().sort(newest)) {
      if (classificationResult(job) && !latestRouting.has(job.itemId)) latestRouting.set(job.itemId, job);
      const previous = latest.get(job.itemId);
      if (!previous || (activeViewStatus(job.status) && !activeViewStatus(previous.status))) latest.set(job.itemId, job);
    }
    return [...latest.values()].map(job => {
      const route = latestRouting.get(job.itemId);
      const classificationStatus = classificationResult(route || job);
      return {
        itemId: job.itemId, id: job.id, batchId: job.batchId,
        status: ["sent", "answered"].includes(job.status) ? "running" : job.status,
        writingStatus: writingResult(job), classificationStatus,
        ...(route && route !== job && { classificationJobId: route.id }),
        updatedAt: job.updatedAt, changedFields: job.changedFields, code: job.code, writingCode: job.writingCode,
        intent: job.intent, mode: job.mode ?? job.plan?.mode,
        canUndoOperation: detailed ? job.canUndoOperation : Boolean(
          (writingResult(job) !== "undone" && (job.writingApplied || job.changedFields?.some(field => writingFields.includes(field)))) ||
          classificationResult(job) === "applied"
        ),
        canRetry: detailed ? job.canRetry : Boolean(ready(config) && hasRetryWork(job))
      };
    });
  }

  async function reviewSummary() {
    const [stored, config] = await Promise.all([localStore.get([JOBS, BATCHES]), getConfig()]);
    const batches = stored[BATCHES] || [];
    const jobs = stored[JOBS] || [];
    const latest = lastWritingBatch(batches);
    const summary = reviewFlags(config, jobs, batches);
    summary.itemStates = itemStates(jobs, config);
    if (!summary.hasHistory && await globalThis.LeafMoorDeep?.hasHistory?.()) summary.hasHistory = true;
    if (latest) {
      const { id, kind, total, applied, failed, skipped, canceled, queued, running, undone = 0 } = latest;
      const entries = jobs.filter(job => job.batchId === id);
      const needsText = entries.filter(needsWritingText).length;
      const single = total === 1 && entries[0];
      summary.latestWritingBatch = { id, kind, total, applied, failed, skipped, canceled, queued, running, undone,
        done: total - queued - running, needsText,
        ...(single && { itemId: single.itemId, jobId: single.id }),
        ...(latest.mode && { mode: latest.mode, writeCount: latest.writeCount, classifyCount: latest.classifyCount }),
        ...(latest.source && { source: latest.source, suggested: latest.suggested,
          canUndoOperation: !queued && !running && jobs.some(job => job.batchId === id &&
            (job.writingApplied || job.status === "applied") && job.status !== "undone") }) };
    }
    return success(summary);
  }

  const receiptJobId = (itemId, operationId) => "receipt:" + JSON.stringify([itemId, operationId]);

  async function recoverableJobs(state, rows, itemId) {
    const represented = new Set(rows.map(job => receiptJobId(job.itemId, job.batchId || job.id)));
    const entries = itemId ? [state.itemById.get(itemId)] : state.itemById.values();
    const recovered = [];
    for (const item of entries) {
      if (!item?.aiWriting) continue;
      const operations = new Map();
      const remember = (id, appliedAt) => {
        if (id) operations.set(id, Math.max(operations.get(id) || 0, appliedAt || 0));
      };
      for (const field of writingFields) {
        const receipt = writing()?.quickWriteReceipt(item, field);
        if (receipt) remember(receipt.batchId, receipt.appliedAt);
      }
      const project = item.aiWriting.projectMove;
      if (project) remember(project.batchId || project.jobId, project.appliedAt);
      for (const [batchId, time] of operations) {
        const id = receiptJobId(item.id, batchId);
        if (represented.has(id)) continue;
        const undoFields = await quickUndoFields(item, state.generation, batchId);
        const canUndoWriting = undoFields.length > 0;
        const canUndo = (project?.batchId || project?.jobId) === batchId && validProjectReceipt(state, item, project);
        if (canUndo) undoFields.push("projectId");
        if (!undoFields.length) continue;
        recovered.push({
          id, itemId: item.id, batchId, source: "saved", receiptOnly: true, title: item.title || "",
          status: canUndo ? "applied" : "written", createdAt: time, updatedAt: time,
          ...(canUndoWriting && { writingStatus: "written" }),
          ...(canUndo && { classificationStatus: "applied", targetId: project.targetId }),
          canUndoWriting, canUndo: Boolean(canUndo), undoFields, canUndoOperation: true, needsAttention: false
        });
      }
    }
    return recovered;
  }

  async function review(state, itemId) {
    const jobs = [];
    const associations = Object.create(null);
    const relevant = jobsForReview(state, itemId);
    const mostRecent = new Set();
    const mostRecentQuick = new Set();
    const newestWriting = new Set();
    const newestRouting = new Set();
    const newestOperation = new Set();
    const busy = new Set(relevant.filter(job => pending.has(job.status)).map(job => job.itemId));
    const processingItems = new Set(relevant.filter(job => processing.has(job.status)).map(job => job.itemId));
    const undoableWritingBatches = new Set();
    const undoableOperationBatches = new Set();
    const writingTextCounts = new Map();
    const retryableBatches = new Set();
    for (const job of relevant) {
      const item = state.itemById.get(job.itemId);
      if (!item) continue;
      const quick = isQuickWrite(job);
      const track = quick ? mostRecentQuick : mostRecent;
      const latest = !track.has(item.id);
      track.add(item.id);
      const status = ["sent", "answered"].includes(job.status) ? "running" : job.status;
      const writingStatus = writingResult(job);
      const classificationStatus = classificationResult(job);
      const currentOperation = !newestOperation.has(job.itemId);
      newestOperation.add(job.itemId);
      const currentWriting = writingStatus && !newestWriting.has(job.itemId);
      const currentRouting = classificationStatus && !newestRouting.has(job.itemId);
      if (writingStatus) newestWriting.add(job.itemId);
      if (classificationStatus) newestRouting.add(job.itemId);
      const choices = status === "suggested" ? await matchingChoices(state, job) : [];
      const targetId = status === "suggested" ? choices.find(choice => choice.id === job.targetId)?.id : job.targetId;
      const canApply = Boolean(currentRouting && status === "suggested" && choices.length > 0 && matchesConfig(job, state.config));
      const superseded = Boolean((writingStatus || classificationStatus || !latest) && !currentWriting && !currentRouting);
      const scopes = job.plan ? { write: Boolean(currentWriting), classify: Boolean(currentRouting) } : undefined;
      const canRetry = !superseded && hasRetryWork(job) && ready(state.config) && retryEligible(job, item, state.config, scopes) &&
        !(job.plan || quick ? processingItems : busy).has(item.id) && !manualRequests.has(item.id);
      const current = pending.has(job.status) || suppressed.has(status) || status === "applied";
      if (!quick && latest && current && await matchingItem(state, job, status === "applied" ? job.targetId : null)) {
        associations[job.itemId] = { jobId: job.id, status, targetId, ...(suppressed.has(status) ? { suppressed: true } : {}) };
      }
      const undoFields = !processing.has(job.status)
        ? await quickUndoFields(item, state.generation, job.batchId || job.id) : [];
      const canUndoWriting = undoFields.length > 0;
      const canUndoProject = Boolean(await canUndo(state, job));
      if (canUndoProject) undoFields.push("projectId");
      if (canUndoWriting) undoableWritingBatches.add(job.batchId);
      if (undoFields.length) undoableOperationBatches.add(job.batchId);
      if (canRetry && canBatchRetry(job) && currentOperation) {
        retryableBatches.add(job.batchId);
      }
      if (writingStatus && needsWritingText(job)) writingTextCounts.set(job.batchId, (writingTextCounts.get(job.batchId) || 0) + 1);
      jobs.push({
        id: job.id, itemId: job.itemId, batchId: job.batchId, status, source: job.source,
        title: item.title || "", targetId, alternativeIds: choices.filter(choice => choice.id !== targetId).map(choice => choice.id),
        evidence: job.evidence, evidenceText: job.evidenceText, appliedBy: job.appliedBy, reason: job.reason, code: job.code,
        writingCode: job.writingCode,
        ...(job.writingApplied ? { writingApplied: true } : {}),
        intent: job.intent, mode: job.plan?.mode, materials: job.materials,
        writingStatus, classificationStatus, changedFields: job.changedFields,
        canUndoWriting, canUndoOperation: undoFields.length > 0, undoFields,
        superseded, needsAttention: !superseded && (canApply || canRetry ||
          (currentRouting && ["no_match", "failed"].includes(classificationStatus)) ||
          (currentWriting && !job.retriedWrite && needsWritingText(job))),
        createdAt: job.createdAt, updatedAt: job.updatedAt,
        canApply, canDismiss: status === "suggested", canRetry, canUndo: canUndoProject,
        canCancel: status === "queued"
      });
    }
    const recovered = await recoverableJobs(state, jobs, itemId);
    const recoveredCounts = new Map();
    for (const row of recovered) {
      undoableOperationBatches.add(row.batchId);
      if (row.canUndoWriting) undoableWritingBatches.add(row.batchId);
      const group = recoveredCounts.get(row.batchId) || { total: 0, time: 0 };
      group.total++;
      group.time = Math.max(group.time, row.updatedAt);
      recoveredCounts.set(row.batchId, group);
    }
    jobs.push(...recovered);
    jobs.sort(newest);
    const batches = itemId ? [] : state.batches.slice().sort(recent).map(batch => ({
      ...batch, done: batch.total - batch.queued - batch.running,
      canRetry: !batch.queued && !batch.running && retryableBatches.has(batch.id),
      canUndoOperation: !batch.queued && !batch.running && undoableOperationBatches.has(batch.id),
      ...(batch.kind === "writing" && {
        canUndoWriting: !batch.queued && !batch.running && undoableWritingBatches.has(batch.id),
        needsText: writingTextCounts.get(batch.id) || 0,
        undone: batch.undone || 0
      })
    }));
    if (!itemId) {
      const represented = new Set(batches.map(batch => batch.id));
      for (const [id, { total, time }] of recoveredCounts) {
        if (represented.has(id)) continue;
        batches.push({ id, kind: "writing", source: "saved", receiptOnly: true, total, done: total, applied: total,
          queued: 0, running: 0, suggested: 0, failed: 0, canceled: 0, skipped: 0, undone: 0,
          canUndoOperation: true, canUndoWriting: undoableWritingBatches.has(id), updatedAt: time, createdAt: time });
      }
      batches.sort(recent);
    }
    const latestId = itemId ? undefined : lastWritingBatch(state.batches)?.id;
    const latestWritingBatch = latestId && batches.find(batch => batch.id === latestId);
    if (latestWritingBatch?.total === 1) {
      const single = jobs.find(job => job.batchId === latestId);
      if (single) Object.assign(latestWritingBatch, { itemId: single.itemId, jobId: single.id });
    }
    return success({ ...reviewFlags(state.config, relevant, batches), jobs, batches, associations,
      itemStates: itemStates(jobs, state.config, true),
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
      let reviewState;
      let result = await queueItemWrite(async () => {
        const selecting = message.type === "AI_ENQUEUE_SELECTED" || message.type === "AI_PREVIEW_ENQUEUE";
        const quickWriting = message.type === "AI_QUICK_WRITE" || message.type === "AI_ENQUEUE_QUICK_WRITE";
        const undoingWriting = message.type === "AI_UNDO_QUICK_WRITE";
        const itemId = reviewing ? message.itemId : undefined;
        const state = await load({ selection: reviewing || selecting || quickWriting || undoingWriting, itemId });
        if (itemId && !state.jobs.some(job => job.itemId === itemId)) {
          reviewState = state;
          return;
        }
        await reconcile(state, itemId);
        prune(state);
        let result;
        if (reviewing) reviewState = state;
        else if (quickWriting) result = await requestQuickWriting(state, message);
        else if (undoingWriting) result = await undoQuickWriting(state, message);
        else if (selecting) {
          result = await enqueueSelected(state, message.itemIds, message.type === "AI_PREVIEW_ENQUEUE", message.approval);
        } else if (message.type === "AI_APPLY_BULK") result = await bulkApply(state, message.selections);
        else result = await action(state, message);
        await save(state);
        return result;
      });
      if (reviewState) {
        // Recovering expired undo entries can read and verify many receipts. Use the committed snapshot off the write queue.
        result = await review(reviewState, message.itemId);
        const deepJobs = await globalThis.LeafMoorDeep?.reviewJobs?.(message.itemId);
        if (deepJobs?.length) {
          result.hasHistory = true;
          result.deepJobs = deepJobs;
          const videoOperations = new Set(deepJobs.filter(job => job.canUndo).map(job => receiptJobId(job.itemId, job.id)));
          if (videoOperations.size) {
            result.jobs = result.jobs.filter(job => !job.receiptOnly || !videoOperations.has(job.id));
            const visibleBatches = new Set(result.jobs.map(job => job.batchId));
            result.batches = result.batches.filter(batch => !batch.receiptOnly || visibleBatches.has(batch.id));
            result.itemStates = itemStates(result.jobs, result, true);
          }
        }
      }
      if (message.type !== "AI_REVIEW_STATE" && message.type !== "AI_PREVIEW_ENQUEUE") void wake();
      return result;
    } catch { return failure("STORAGE_UNAVAILABLE"); }
  }

  globalThis.LeafMoorAIJobs = {
    approvalFor, stageNew, closeBatch, purgeItems, markManualChanges, wake, configChanged: wake, handle,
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
