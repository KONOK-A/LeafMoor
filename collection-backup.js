// Merge versioned backups in the same writer queue as saves, deletes and edits.
(() => {
  const localStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const keys = {
    items: "leafMoorItems",
    projects: "leafMoorProjects",
    groups: "leafMoorProjectGroups",
    covers: "leafMoorCovers",
    order: "leafMoorOrder",
    positions: "leafMoorReadingPositions",
    generation: "leafMoorCollectionGeneration",
    jobs: "leafMoorAIJobs",
    batches: "leafMoorAIJobBatches"
  };
  const statuses = new Set(["unread", "reading", "done"]);
  const reservedProjectIds = new Set(["all", "unfiled", "archive"]);
  const unsafeIds = new Set(["__proto__", "constructor", "prototype"]);
  const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const validId = (id) => typeof id === "string" && !!id.trim() && !unsafeIds.has(id);
  const stringValue = (value) => typeof value === "string" ? value : "";
  const timestamp = (value) => Number.isFinite(value) && value > 0 ? value : 0;

  function isWebUrl(value) {
    if (typeof value !== "string") return false;
    try { return ["https:", "http:"].includes(new URL(value).protocol); }
    catch { return false; }
  }

  function isRasterData(value) {
    return typeof value === "string" &&
      /^data:image\/(?:jpeg|png|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value);
  }

  function safeImage(value) {
    return isWebUrl(value) || isRasterData(value) ? value : "";
  }

  function restoreTabs(tabs) {
    return (Array.isArray(tabs) ? tabs : [])
      .filter((tab) => isRecord(tab) && isWebUrl(tab.url))
      .map((tab) => ({ url: tab.url, title: stringValue(tab.title) || tab.url }));
  }

  function packSourceId(item) {
    return validId(item.packSourceId) ? item.packSourceId : item.id;
  }

  function packKey(item, tabs) {
    // 保留同一备份的身份，同时区分 ID 撞车但标签列表不同的包。
    return JSON.stringify([packSourceId(item), ...tabs.map((tab) => new URL(tab.url).href)]);
  }

  function countIds(records) {
    const counts = new Map();
    for (const record of records) {
      if (validId(record?.id)) counts.set(record.id, (counts.get(record.id) || 0) + 1);
    }
    return counts;
  }

  async function validBackup(value) {
    const type = value?.type;
    const legacy = typeof type === "string" && /^([a-z]+)-backup$/.exec(type);
    const supported = type === undefined || type === "leafmoor-backup" ||
      (legacy && await globalThis.LeafMoorStorage?.legacyNamespace(legacy[1]));
    return isRecord(value) && Array.isArray(value.items) &&
      supported &&
      (value.version === undefined || [1, 2, 3, 4, 5, 6].includes(value.version)) &&
      (value.projects === undefined || Array.isArray(value.projects)) &&
      (value.projectGroups === undefined || Array.isArray(value.projectGroups)) &&
      ["covers", "order", "positions", "videoSummaries"].every((key) => value[key] === undefined || isRecord(value[key]));
  }

  function restoreProjectGroups(incoming, current) {
    const counts = countIds(incoming);
    const byId = new Map(current.map(group => [group.id, group]));
    const byName = new Map(current.map(group => [projectGroupName(group.name).toLowerCase(), group]));
    const restored = [];
    const groupIds = new Map();
    for (const group of incoming) {
      const name = projectGroupName(group?.name);
      if (counts.get(group?.id) !== 1 || !name) continue;
      const key = name.toLowerCase();
      let target = byId.get(group.id) || byName.get(key);
      if (!target) {
        target = { id: group.id, name, collapsed: group.collapsed === true };
        restored.push(target);
        byName.set(key, target);
      }
      groupIds.set(group.id, target.id);
    }
    return { groups: [...current, ...restored], groupIds, addedGroups: restored.length };
  }

  function restoreProjects(incoming, current, groupIds) {
    const counts = countIds(incoming);
    const projects = new Map(current.map((project) => [project.id, project]));
    const restored = [];
    for (const project of incoming) {
      if (counts.get(project?.id) !== 1 || reservedProjectIds.has(project.id) ||
          projects.has(project.id) || !stringValue(project.name).trim()) continue;
      const next = {
        id: project.id,
        name: project.name,
        ...projectAIRules(project),
        note: stringValue(project.note),
        cover: safeImage(project.cover),
        createdAt: timestamp(project.createdAt),
        archived: project.archived === true,
        pinned: project.pinned === true
      };
      if (next.pinned && Number.isSafeInteger(project.pinFrom) && project.pinFrom >= 0) next.pinFrom = project.pinFrom;
      const groupId = groupIds.get(project.groupId);
      if (groupId) next.groupId = groupId;
      projects.set(next.id, next);
      restored.push({ source: project, project: next });
    }
    return { projects, restored };
  }

  function restoreItem(source, id, projectId, incomingCovers, covers, tabs) {
    const readStatus = statuses.has(source.status) ? source.status : (source.read === true ? "done" : "unread");
    const status = tabs ? "unread" : readStatus;
    const sourceId = tabs && packSourceId(source);
    let image = safeImage(source.image);
    const uploaded = source.image === `local://${source.id}` ? incomingCovers[source.id] : image;
    if (isRasterData(uploaded)) {
      covers[id] = uploaded;
      image = `local://${id}`;
    }
    // A restored bookmark can reuse an ID, but pending writes must recognize it as a new item.
    const aiWriting = tabs ? undefined : {
      ...globalThis.LeafMoorWriting?.portable(source), identityRevision: crypto.randomUUID()
    };
    const xPost = !tabs && isRecord(source.xPost)
      ? globalThis.LeafMoorX?.normalize({ ...source.xPost, source: "local" }, source.url) : null;
    const githubText = !tabs && globalThis.LeafMoorSites?.savedGitHubText(source);
    const originalMetadata = {};
    if (!tabs && isRecord(source.originalMetadata)) {
      for (const key of ["title", "description", "image", "favicon", "source"]) {
        const value = source.originalMetadata[key];
        if (typeof value !== "string") continue;
        originalMetadata[key] = key === "image" || key === "favicon" ? safeImage(value) : value;
      }
    }
    return {
      id,
      ...(aiWriting ? { aiWriting } : {}),
      ...(xPost ? { xPost } : {}),
      ...(githubText ? { githubText } : {}),
      ...(Object.keys(originalMetadata).length && { originalMetadata }),
      ...(source.aiExcluded === true ? { aiExcluded: true } : {}),
      ...(tabs ? { kind: "tabs", tabs } : {}),
      ...(sourceId && sourceId !== id ? { packSourceId: sourceId } : {}),
      url: tabs ? "" : source.url,
      title: stringValue(source.title) || (tabs ? tabs[0].title : source.url),
      description: globalThis.LeafMoorWriting?.description?.(source) ?? stringValue(source.description ?? source.summary),
      source: stringValue(source.source),
      favicon: safeImage(source.favicon),
      image,
      projectId,
      status,
      read: status === "done",
      savedAt: timestamp(source.savedAt),
      doneAt: status === "done" ? timestamp(source.doneAt) || null : null,
      titleEdited: source.titleEdited === true,
      descriptionEdited: source.descriptionEdited === true,
      imageEdited: source.imageEdited === true
    };
  }

  function matchesScope(item, scope, projects) {
    if (scope === "all") return !projects.get(item.projectId)?.archived;
    if (scope === "unfiled") return !item.projectId;
    if (scope === "archive") return projects.get(item.projectId)?.archived === true;
    return item.projectId === scope;
  }

  function restoreOrder(incoming, current, items, importedById, projects) {
    const order = { ...current };
    const localById = new Map(items.map((item) => [item.id, item]));
    for (const [scope, ids] of Object.entries(incoming)) {
      if (!Array.isArray(ids) || (!reservedProjectIds.has(scope) && !projects.has(scope))) continue;
      const added = new Set();
      for (const id of ids) {
        const item = importedById.get(id);
        if (item && matchesScope(item, scope, projects)) added.add(item.id);
      }
      if (!added.size) continue;
      // 保留本机已有顺序。原来没自定义过的条目仍按最新优先。
      const existing = new Set(
        (Array.isArray(current[scope]) ? current[scope] : []).filter((id) => {
          const item = localById.get(id);
          return item && matchesScope(item, scope, projects);
        })
      );
      const remaining = items.filter((item) => !existing.has(item.id) && matchesScope(item, scope, projects));
      remaining.sort((a, b) => timestamp(b.savedAt) - timestamp(a.savedAt));
      order[scope] = [...existing, ...remaining.map((item) => item.id), ...added];
    }
    return order;
  }

  async function restoreUndo(entry, source, generation, projects, operationFor, summary) {
    const undo = source.aiUndo;
    if (entry.kind === "tabs" || !isRecord(undo)) return;
    const writing = globalThis.LeafMoorWriting;
    if (!writing) return;
    const byOperation = new Map();
    function record(receipt, localReceipt) {
      const { operationId } = receipt;
      if (!byOperation.has(operationId)) {
        byOperation.set(operationId, { operation: operationFor(operationId), fields: [] });
      }
      const entry = byOperation.get(operationId);
      const { appliedAt, order } = writing.receiptTiming(receipt);
      const operation = entry.operation;
      operation.appliedAt = Math.max(operation.appliedAt, appliedAt ?? 0);
      operation.order = Math.max(operation.order, order ?? 0);
      operation.receipts.push(localReceipt);
      entry.appliedAt = Math.max(entry.appliedAt ?? 0, appliedAt ?? 0);
      return entry;
    }
    for (const field of ["title", "description"]) {
      const receipt = undo.fields?.[field];
      if (!validId(receipt?.operationId) || receipt.operationId.length > 128) continue;
      const id = operationFor(receipt.operationId).id;
      if (await writing.restorePortableReceipt(entry, generation, field, receipt, id)) {
        record(receipt, writing.quickWriteReceipt(entry, field)).fields.push(field);
      }
    }

    const move = undo.project;
    const target = projects.get(move?.targetId);
    const previous = projects.get(move?.previousId);
    if (target && !target.archived && move.targetId === entry.projectId && move.targetId !== move.previousId &&
        validId(move.operationId) && move.operationId.length <= 128 &&
        (move.previousId === null || (previous && !previous.archived))) {
      const timing = writing.receiptTiming(move);
      const localMove = {
        jobId: crypto.randomUUID(), batchId: operationFor(move.operationId).id, previousId: move.previousId,
        targetId: move.targetId, generation, appliedAt: timing.appliedAt ?? 0
      };
      entry.aiWriting.projectMove = localMove;
      record(move, localMove).move = localMove;
    }

    for (const [sourceId, { operation, fields, move, appliedAt }] of byOperation) {
      // The summary owns this operation's undo, including its text fields.
      if (!move && summary && Object.hasOwn(summary, "previous") && sourceId === summary.operationId) continue;
      operation.jobs.push({
        id: move?.jobId ?? crypto.randomUUID(), itemId: entry.id, batchId: operation.id, generation, source: "restore",
        status: move ? "applied" : "written", intent: move ? "organize" : "quick-write", updatedAt: appliedAt,
        ...(fields.length && { writingStatus: "written", writingApplied: true }),
        ...(move && { classificationStatus: "applied", targetId: move.targetId }),
        changedFields: [...fields, ...(move ? ["projectId"] : [])]
      });
    }
  }

  async function merge(backup, stored, commit) {
    const localItems = stored[keys.items] || [];
    const localProjects = stored[keys.projects] || [];
    const { groups, groupIds, addedGroups } = restoreProjectGroups(backup.projectGroups || [], stored[keys.groups] || []);
    const { projects, restored } = restoreProjects(backup.projects || [], localProjects, groupIds);
    const pages = localItems.filter((item) => item.kind !== "tabs");
    const urls = new Set(pages.map((item) => LeafMoorUrl.normalize(item.url)));
    const packs = new Set(localItems.filter((item) => item.kind === "tabs")
      .map((item) => packKey(item, restoreTabs(item.tabs))));
    const localOrder = stored[keys.order] || {};
    const incomingIds = countIds(backup.items);
    const covers = { ...(stored[keys.covers] || {}) };
    const positions = { ...(stored[keys.positions] || {}) };
    // 旧版可能残留已删条目的关联数据。新条目不能继承这些关联。
    const usedIds = new Set([
      ...localItems.map((item) => item.id), ...Object.keys(covers), ...Object.keys(positions)
    ]);
    for (const ids of [...Object.values(localOrder), ...localProjects.map((project) => project.coverPick)]) {
      if (Array.isArray(ids)) for (const id of ids) usedIds.add(id);
    }
    const importedById = new Map();
    const summaries = [];
    const restoredOperations = new Map();
    const generation = stored[keys.generation] ?? 0;
    function operationFor(sourceId) {
      if (!restoredOperations.has(sourceId)) {
        restoredOperations.set(sourceId, { id: crypto.randomUUID(), appliedAt: 0, order: 0, jobs: [], receipts: [] });
      }
      return restoredOperations.get(sourceId);
    }
    const summary = {
      added: 0, projects: restored.length, duplicates: 0, skipped: 0, remapped: 0,
      ...(backup.projectGroups && { groups: addedGroups })
    };

    for (const item of backup.items) {
      const tabs = item?.kind === "tabs" ? restoreTabs(item.tabs) : null;
      if (incomingIds.get(item?.id) !== 1 || (tabs ? !tabs.length : !isWebUrl(item.url))) {
        summary.skipped += 1;
        continue;
      }
      const seen = tabs ? packs : urls;
      const key = tabs ? packKey(item, tabs) : LeafMoorUrl.normalize(item.url);
      if (seen.has(key)) {
        summary.duplicates += 1;
        continue;
      }
      seen.add(key);
      const summaryId = !tabs && backup.version === 6 && item.videoSummaryId;
      if (summaryId && (typeof summaryId !== "string" || !isRecord(backup.videoSummaries) ||
          !Object.hasOwn(backup.videoSummaries, summaryId) ||
          !globalThis.LeafMoorDeep.validImport(backup.videoSummaries[summaryId], item))) {
        return { error: "invalid-backup" };
      }
      summary.added += 1;
      const collision = usedIds.has(item.id);
      if (collision) summary.remapped += 1;
      if (!commit) continue;

      let id = item.id;
      if (collision) {
        do { id = crypto.randomUUID(); }
        while (usedIds.has(id) || incomingIds.has(id));
      }
      usedIds.add(id);
      const projectId = projects.has(item.projectId) ? item.projectId : null;
      const entry = restoreItem(item, id, projectId, backup.covers || {}, covers, tabs);
      const record = summaryId ? backup.videoSummaries[summaryId] : null;
      if (backup.version === 6) await restoreUndo(entry, item, generation, projects, operationFor, record);
      if (record) summaries.push({ entry, record });
      importedById.set(item.id, entry);
      const y = backup.positions?.[item.id];
      if (!tabs && Number.isFinite(y) && y >= 0) positions[id] = y;
    }

    if (!commit) return { summary };
    if (!summary.added && !summary.projects) {
      return addedGroups ? { summary, write: { [keys.groups]: groups } } : { summary };
    }
    for (const { entry, record } of summaries) {
      const operationId = validId(record.operationId) && record.operationId.length <= 128
        ? operationFor(record.operationId).id : undefined;
      entry.videoSummaryId = await globalThis.LeafMoorDeep.importRecord(record, entry, generation, operationId);
      if (!entry.videoSummaryId) throw new Error("Invalid video summary");
    }
    for (const { source, project } of restored) {
      if (!Array.isArray(source.coverPick)) continue;
      const picks = source.coverPick.map((id) => importedById.get(id))
        .filter((item) => item?.projectId === project.id).map((item) => item.id);
      if (picks.length) project.coverPick = [...new Set(picks)].slice(0, 3);
    }
    const mergedProjects = [...localProjects, ...restored.map(({ project }) => project)];
    const restoredAt = Date.now();
    const orderedOperations = [...restoredOperations.values()].filter(operation => operation.receipts.length);
    const { appliedAt: exportedAt } = globalThis.LeafMoorWriting?.receiptTiming({ appliedAt: backup.exportedAt }) || {};
    // Older backups omitted timestamps. Place those receipts before dated operations in a stable order.
    const fallbackTime = orderedOperations.reduce((time, operation) =>
      Math.min(time, operation.appliedAt || time), Math.min(exportedAt ?? restoredAt, restoredAt));
    orderedOperations.sort((a, b) => (a.appliedAt || fallbackTime) - (b.appliedAt || fallbackTime) ||
      Number(Boolean(a.appliedAt)) - Number(Boolean(b.appliedAt)) || a.order - b.order);
    orderedOperations.forEach(({ receipts, jobs, appliedAt }, order) => {
      const time = Math.min(appliedAt || fallbackTime, restoredAt);
      for (const receipt of receipts) {
        receipt.appliedAt = Math.min(receipt.appliedAt || time, restoredAt);
        receipt.order = order;
      }
      for (const job of jobs) {
        job.updatedAt = Math.min(job.updatedAt || time, restoredAt);
        job.createdAt = job.updatedAt;
        job.restoredAt = restoredAt;
      }
    });
    const restoredJobs = orderedOperations.flatMap(operation => operation.jobs);
    const restoredBatches = orderedOperations.filter(operation => operation.jobs.length).map(({ id, jobs, appliedAt }) => {
      const time = Math.min(appliedAt || fallbackTime, restoredAt);
      return {
        id, kind: "writing", source: "restore", total: jobs.length, applied: jobs.length,
        queued: 0, running: 0, suggested: 0, failed: 0, skipped: 0, canceled: 0, undone: 0,
        createdAt: time, updatedAt: time, restoredAt
      };
    });
    const write = {
      [keys.items]: [...localItems, ...importedById.values()],
      ...(addedGroups && { [keys.groups]: groups }),
      ...(restored.length ? {
        [keys.projects]: [
          ...mergedProjects.filter((project) => project.pinned),
          ...mergedProjects.filter((project) => !project.pinned)
        ]
      } : {}),
      [keys.covers]: covers,
      [keys.order]: restoreOrder(backup.order || {}, localOrder, localItems, importedById, projects),
      [keys.positions]: positions,
      ...(restoredJobs.length && {
        [keys.jobs]: [...(stored[keys.jobs] || []), ...restoredJobs],
        [keys.batches]: [...restoredBatches, ...(stored[keys.batches] || [])]
          .sort((a, b) => timestamp(a.createdAt) - timestamp(b.createdAt))
      })
    };
    if (summaries.length) {
      await globalThis.LeafMoorDeep.stageImportedJobs?.(write, summaries.map(({ entry }) => entry), generation);
    }
    return { summary, write };
  }

  async function importFile(message, sender) {
    // 上传封面可能让备份超过扩展消息大小上限。设置页发送本地 blob URL，
    // 后台只允许读取设置页提交的、本扩展来源的文件。
    const settingsUrl = chrome.runtime.getURL("settings.html");
    const ownBlobPrefix = `blob:${chrome.runtime.getURL("")}`;
    if (sender?.id !== chrome.runtime.id || sender?.url?.split(/[?#]/, 1)[0] !== settingsUrl ||
        typeof message.file !== "string" || !message.file.startsWith(ownBlobPrefix)) {
      return { ok: false, error: "invalid-backup" };
    }
    let backup;
    try {
      const response = await fetch(message.file);
      if (response.ok) backup = await response.json();
    } catch { /* 播报统一的无效备份提示。 */ }
    if (!await validBackup(backup)) return { ok: false, error: "invalid-backup" };

    const commit = message.commit === true;
    const readAndMerge = async () => {
      const collectionKeys = [keys.items, keys.projects, keys.covers, keys.order, keys.positions];
      if (backup.projectGroups) collectionKeys.push(keys.groups);
      if (commit && backup.version === 6 && (backup.videoSummaries || backup.items.some(item => isRecord(item?.aiUndo)))) {
        collectionKeys.push(keys.generation, keys.jobs, keys.batches);
      }
      const stored = await localStore.get(collectionKeys);
      const { summary, write, error } = await merge(backup, stored, commit);
      if (error) return { ok: false, error };
      if (write) await localStore.set(write);
      return { ok: true, summary };
    };
    if (!commit) return readAndMerge();
    try {
      return await queueItemWrite(readAndMerge);
    } finally {
      if (backup.videoSummaries) void globalThis.LeafMoorDeep?.prune();
    }
  }

  globalThis.LeafMoorCollectionBackup = { importFile };
})();
