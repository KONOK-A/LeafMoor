(() => {
  const JOBS = "laterOnAIJobs";
  const BATCHES = "laterOnAIJobBatches";
  const ITEMS = "laterOnItems";
  const PROJECTS = "laterOnProjects";
  const GENERATION = "laterOnCollectionGeneration";
  const CONFIG_REVISION = "laterOnAIRevision";
  const ALARM = "laterOnAIJobsRecovery";
  const HISTORY_LIMIT = 100;
  const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;
  const PARALLEL_LIMIT = 2;
  const pending = new Set(["queued", "sent", "answered", "suggested"]);
  const retryable = new Set(["failed", "interrupted", "stale", "no_match"]);
  const suppressed = new Set(["dismissed", "canceled", "undone"]);
  const providerCodes = new Set([
    "ABORTED", "TIMEOUT", "NETWORK_ERROR", "AUTH_ERROR", "RATE_LIMIT", "HTTP_ERROR", "INVALID_RESPONSE", "STORAGE_UNAVAILABLE"
  ]);
  const bucket = {
    queued: "queued", sent: "running", answered: "running", suggested: "suggested", applied: "applied",
    failed: "failed", interrupted: "failed", no_match: "skipped", stale: "skipped",
    undone: "skipped", dismissed: "skipped", canceled: "canceled"
  };
  const inFlight = new Map();
  const tabRefs = new Map();
  const liveBatches = new Set();
  let pumping;
  let wakeAgain = false;

  const model = () => globalThis.LaterOnAIModel;
  const success = (result = {}) => ({ success: true, ...result });
  const failure = code => ({ success: false, code });
  const revision = item => item.aiRevision ?? 0;
  const executionRevision = config => config.executionRevision ?? config.revision;
  const recent = (a, b) => b.updatedAt - a.updatedAt;
  const newest = (a, b) => b.createdAt - a.createdAt || recent(a, b);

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
    return hash([item.url, item.title, item.description ?? item.summary, item.source, item.kind, item.savedAt]);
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
    const needCollection = selection || jobs.some(job => pump ? pending.has(job.status) : !itemId || job.itemId === itemId);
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
    batch[bucket[status]] += delta;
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
      createdAt, updatedAt: Date.now(), status, ...(job.evidence ? { evidence: job.evidence } : {}), ...details
    };
    state.jobs[state.jobs.indexOf(job)] = next;
    state.write[JOBS] = state.jobs;
    return next;
  }

  function prune(state) {
    const cutoff = Date.now() - HISTORY_MS;
    const keepJobs = new Set(state.jobs.filter(job => !pending.has(job.status) && job.updatedAt >= cutoff).reverse()
      .sort(recent).slice(0, HISTORY_LIMIT));
    const jobs = state.jobs.filter(job => pending.has(job.status) || keepJobs.has(job));
    if (jobs.length !== state.jobs.length) state.jobs = state.write[JOBS] = jobs;
    const openBatches = new Set(jobs.filter(job => pending.has(job.status)).map(job => job.batchId));
    const activeBatch = batch => batch.open || openBatches.has(batch.id);
    const keepBatches = new Set(state.batches.filter(batch => !activeBatch(batch) && batch.updatedAt >= cutoff).reverse()
      .sort(recent).slice(0, HISTORY_LIMIT));
    const batches = state.batches.filter(batch => activeBatch(batch) || keepBatches.has(batch));
    if (batches.length !== state.batches.length) state.batches = state.write[BATCHES] = batches;
  }

  async function save(state) {
    prune(state);
    if (Object.keys(state.write).length) await chrome.storage.local.set(state.write);
  }

  async function marker(state, item, source, batchId) {
    const now = Date.now();
    return {
      id: crypto.randomUUID(), itemId: item.id, batchId, source, status: "queued",
      generation: state.generation, ...await itemStamp(state, item),
      configRevision: executionRevision(state.config), profileId: state.config.activeId, createdAt: now, updatedAt: now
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
      if (!ready(config) || (batchId && !matchesApproval(approval, config, generation))) return 0;
      const items = uniqueIndex(write[ITEMS] || []);
      const stored = await chrome.storage.local.get(batchId ? [JOBS, BATCHES] : JOBS);
      const jobs = write[JOBS] || stored[JOBS] || [];
      const batches = write[BATCHES] || stored[BATCHES] || [];
      const batch = batchId && batches.find(entry => entry.id === batchId);
      const seen = new Set(jobs.filter(job => pending.has(job.status)).map(job => job.itemId));
      const additions = [];
      const state = { generation, config, itemHashes: new Map() };
      let canceled = 0;
      for (const { item, tab } of entries) {
        if (!item || !items.get(item.id) || seen.has(item.id) || !eligible(item, config)) continue;
        if (batch?.cancelRequested) canceled++;
        else additions.push({ job: await marker(state, item, "automatic", batchId), tab });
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
      write[JOBS] = [];
      write[BATCHES] = [];
      tabRefs.clear();
      liveBatches.clear();
      return;
    }
    const ids = new Set(itemIds);
    if (!ids.size) return;
    for (const id of ids) tabRefs.delete(id);
    const stored = await chrome.storage.local.get([JOBS, BATCHES]);
    const state = fromStorage(stored, null);
    const kept = state.jobs.filter(job => !ids.has(job.itemId));
    if (kept.length === state.jobs.length) return;
    for (const job of state.jobs) {
      if (!ids.has(job.itemId)) continue;
      inFlight.get(job.id)?.abort();
      if (!job.batchId) continue;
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
      const code = await invalidReason(state, job);
      if (code === "STORAGE_UNAVAILABLE") continue;
      const choices = job.status === "suggested" ? await matchingChoices(state, job) : [];
      if (code || (job.status === "suggested" && !choices.length)) {
        transition(state, job, "stale", { code: code || "STALE" });
        inFlight.get(job.id)?.abort();
      }
    }
  }

  function updateItem(state, item, projectId) {
    const updated = { ...item, projectId, aiRevision: revision(item) + 1 };
    state.items[state.items.indexOf(item)] = updated;
    state.itemById.set(item.id, updated);
    state.write[ITEMS] = state.items;
    return updated;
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
    return model().prepare(item, projects);
  }

  async function settle(state, job) {
    const code = await invalidReason(state, job);
    if (code === "STORAGE_UNAVAILABLE") return;
    if (code) {
      transition(state, job, "stale", { code });
      return;
    }
    if (!job.choices.length) {
      transition(state, job, "no_match", { code: "NO_MATCH" });
      return;
    }
    const choices = await matchingChoices(state, job);
    if (!choices.length) {
      transition(state, job, "stale", { code: "STALE" });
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

  async function dispatch(jobId, body, controller) {
    return queueItemWrite(async () => {
      const state = await load();
      const job = state.jobs.find(entry => entry.id === jobId && entry.status === "queued");
      if (!job) return null;
      const code = await invalidReason(state, job);
      if (code === "STORAGE_UNAVAILABLE") return null;
      if (code) {
        transition(state, job, "stale", { code });
        await save(state);
        return null;
      }
      const item = state.itemById.get(job.itemId);
      const allowedBody = body && model().bodyAllowed(item, state.config) ? body : "";
      const { candidates, evidenceById, evidenceId } = await prepare(state, item);
      if (!candidates.length) {
        transition(state, job, "no_match", { code: "NO_CANDIDATES" });
        await save(state);
        return null;
      }
      const evidence = allowedBody ? "body" : "metadata";
      const definitions = new Map(await Promise.all(candidates.map(async candidate =>
        [candidate.id, await definitionInput(candidate)])));
      transition(state, job, "sent", { evidence });
      await save(state);
      // Persist the dispatch intent before invoking the provider. Only await it outside the collection writer.
      const outcome = Promise.resolve()
        .then(() => model().classify(state.config, item, candidates, allowedBody, controller.signal))
        .then(answer => ({ answer }), error => ({ error }));
      return { definitions, evidenceById, evidenceId, outcome };
    });
  }

  async function finish(jobId, request) {
    const { answer, error } = await request.outcome;
    await queueItemWrite(async () => {
      const state = await load();
      const job = state.jobs.find(entry => entry.id === jobId && entry.status === "sent");
      if (!job) return;
      const code = await invalidReason(state, job);
      if (code && code !== "STORAGE_UNAVAILABLE") {
        transition(state, job, "stale", { code });
      } else if (!answer) {
        const providerCode = providerCodes.has(error?.message) ? error.message : "NETWORK_ERROR";
        const rejected = ["CONFIG_CHANGED", "AI_EXCLUDED"].includes(error?.message);
        transition(state, job, rejected ? "stale" : "failed", { code: rejected ? error.message : providerCode });
      } else {
        const choiceIds = new Set([answer.choice, ...(answer.alternatives || [])]);
        const choices = [...choiceIds].filter(id => request.definitions.has(id))
          .map(id => ({ id, definitionHash: request.definitions.get(id) }));
        const targetId = request.definitions.has(answer.choice) ? answer.choice : undefined;
        const text = targetId && request.evidenceById && Object.hasOwn(request.evidenceById, targetId)
          ? request.evidenceById[targetId] : undefined;
        transition(state, job, "answered", {
          targetId, choices, clear: answer.clear === true && targetId === request.evidenceId,
          reason: typeof answer.reason === "string" ? answer.reason.slice(0, 240) : undefined,
          evidenceText: typeof text === "string" ? text.slice(0, 120) : undefined
        });
      }
      await save(state);
    });
  }

  async function run(job, item, config, controller, hasProjects) {
    const ref = tabRefs.get(job.itemId);
    let body = "";
    if (hasProjects && model().bodyAllowed(item, config)) {
      try {
        const capture = globalThis.LaterOnAIBody;
        const tab = ref?.jobId === job.id ? ref.tab
          : job.source === "selected" ? await capture?.findOpen?.(item, controller.signal) : null;
        if (tab && !controller.signal.aborted) {
          tabRefs.set(item.id, { jobId: job.id, tab });
          body = await capture?.extract(item, tab, controller.signal) || "";
        }
      }
      catch { /* Current metadata is enough to continue. */ }
    }
    const request = await dispatch(job.id, body, controller);
    if (request) await finish(job.id, request);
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
      const state = await load({ pump: true });
      await reconcile(state);
      for (const job of state.jobs) {
        if (job.status === "answered") await settle(state, job);
      }
      const starts = [];
      if (state.config) {
        for (const job of state.jobs) {
          if (job.status !== "queued" || inFlight.has(job.id)) continue;
          if (inFlight.size + starts.length >= PARALLEL_LIMIT) break;
          const code = await invalidReason(state, job);
          if (code) transition(state, job, "stale", { code });
          else starts.push({ job, item: state.itemById.get(job.itemId), config: state.config, controller: new AbortController() });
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
      const hasQueue = state.jobs.some(job => ["queued", "sent", "answered"].includes(job.status));
      const hasProjects = starts.length > 0 && state.projects.some(project => model().projectDefinition(project));
      return { starts, hasQueue, hasHistory: state.jobs.length > 0 || state.batches.length > 0, hasProjects };
    });
    for (const { job, item, config, controller } of starts) {
      void run(job, item, config, controller, hasProjects).then(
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

  function selection(state, itemIds) {
    if (!Array.isArray(itemIds) || itemIds.some(id => typeof id !== "string")) return null;
    const ids = [...new Set(itemIds)];
    const busy = new Set(state.jobs.filter(job => pending.has(job.status)).map(job => job.itemId));
    const items = ready(state.config) ? ids.map(id => state.itemById.get(id))
      .filter(item => eligible(item, state.config) && !busy.has(item.id)) : [];
    return { items, total: ids.length };
  }

  async function enqueueSelected(state, itemIds, preview, approval) {
    const requested = selection(state, itemIds);
    if (!requested) return failure("INVALID_REQUEST");
    const { items, total } = requested;
    if (preview) {
      const approval = approvalForConfig(state.config, state.generation);
      if (approval) approval.items = await Promise.all(items.map(async item => ({ id: item.id, ...await itemStamp(state, item) })));
      return success({ eligibleIds: items.map(item => item.id), eligible: items.length, total, approval });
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
      if (!retryable.has(job.status) || jobsForReview(state, job.itemId)[0] !== job) return failure("CONFLICT");
      if (!ready(state.config)) return failure("NOT_READY");
      const item = state.itemById.get(job.itemId);
      if (!eligible(item, state.config) || state.jobs.some(entry => entry.itemId === job.itemId && pending.has(entry.status))) {
        return failure("CONFLICT");
      }
      const next = await marker(state, item, "retry");
      const tab = tabRefs.get(job.itemId);
      if (tab?.jobId === job.id && await matchingItem(state, job)) tabRefs.set(job.itemId, { jobId: next.id, tab: tab.tab });
      state.jobs.push(next);
      state.write[JOBS] = state.jobs;
      return success({ jobId: next.id });
    }
    return failure("INVALID_REQUEST");
  }

  function jobsForReview(state, itemId) {
    return state.jobs.filter(job => !itemId || job.itemId === itemId).reverse().sort(newest);
  }

  function reviewFlags(config, jobs, batches) {
    return {
      enabled: config?.enabled === true, ready: Boolean(ready(config)),
      hasHistory: jobs.some(job => !pending.has(job.status)) || batches.some(batch => !batch.open && !batch.queued && !batch.running)
    };
  }

  async function reviewSummary() {
    const [stored, config] = await Promise.all([chrome.storage.local.get([JOBS, BATCHES]), getConfig()]);
    return success(reviewFlags(config, stored[JOBS] || [], stored[BATCHES] || []));
  }

  async function review(state, itemId) {
    const jobs = [];
    const associations = Object.create(null);
    const relevant = jobsForReview(state, itemId);
    const mostRecent = new Set();
    const busy = new Set(relevant.filter(job => pending.has(job.status)).map(job => job.itemId));
    for (const job of relevant) {
      const item = state.itemById.get(job.itemId);
      if (!item) continue;
      const latest = !mostRecent.has(item.id);
      mostRecent.add(item.id);
      const status = ["sent", "answered"].includes(job.status) ? "running" : job.status;
      const choices = status === "suggested" ? await matchingChoices(state, job) : [];
      const targetId = status === "suggested" ? choices.find(choice => choice.id === job.targetId)?.id : job.targetId;
      const canApply = status === "suggested" && choices.length > 0 && matchesConfig(job, state.config);
      const canRetry = latest && retryable.has(status) && ready(state.config) && eligible(item, state.config) && !busy.has(item.id);
      const current = pending.has(job.status) || suppressed.has(status) || status === "applied";
      if (latest && current && await matchingItem(state, job, status === "applied" ? job.targetId : null)) {
        associations[job.itemId] = { jobId: job.id, status, targetId, ...(suppressed.has(status) ? { suppressed: true } : {}) };
      }
      jobs.push({
        id: job.id, itemId: job.itemId, batchId: job.batchId, status, source: job.source,
        title: item.title || "", targetId, alternativeIds: choices.filter(choice => choice.id !== targetId).map(choice => choice.id),
        evidence: job.evidence, evidenceText: job.evidenceText, appliedBy: job.appliedBy, reason: job.reason, code: job.code,
        createdAt: job.createdAt, updatedAt: job.updatedAt,
        canApply, canDismiss: status === "suggested", canRetry, canUndo: Boolean(await canUndo(state, job)),
        canCancel: status === "queued"
      });
    }
    const batches = itemId ? [] : state.batches.slice().sort(recent).map(batch => ({
      ...batch, done: batch.total - batch.queued - batch.running
    }));
    return success({ ...reviewFlags(state.config, relevant, batches), jobs, batches, associations });
  }

  async function handle(message) {
    try {
      const reviewing = message.type === "AI_REVIEW_STATE";
      if (reviewing && message.summaryOnly === true && !message.itemId) return await reviewSummary();
      const result = await queueItemWrite(async () => {
        const selecting = message.type === "AI_ENQUEUE_SELECTED" || message.type === "AI_PREVIEW_ENQUEUE";
        const itemId = reviewing ? message.itemId : undefined;
        const state = await load({ selection: selecting, itemId });
        if (itemId && !state.jobs.some(job => job.itemId === itemId)) return review(state, itemId);
        await reconcile(state, itemId);
        prune(state);
        let result;
        if (reviewing) result = await review(state, itemId);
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

  globalThis.LaterOnAIJobs = { approvalFor, stageNew, closeBatch, purgeItems, wake, configChanged: wake, handle };
  const observed = [JOBS, BATCHES, ITEMS, PROJECTS, GENERATION, CONFIG_REVISION];
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && observed.some(key => Object.hasOwn(changes, key))) void wake();
  });
  chrome.alarms?.onAlarm?.addListener(alarm => {
    if (alarm.name === ALARM) void wake();
  });
  void Promise.resolve().then(wake);
})();
