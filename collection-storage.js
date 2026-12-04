const collectionStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
const POSITIONS_KEY = "leafMoorReadingPositions";
const ACTIVE_PROJECT_KEY = "leafMoorActiveProject";
const PROJECT_GROUPS_KEY = "leafMoorProjectGroups";
const RECENT_PROJECT_IDS_KEY = "leafMoorRecentProjectIds";
let itemWriteQueue = Promise.resolve();

// Serialize each read-modify-write, leaving metadata extraction and UI feedback outside the queue.
function queueItemWrite(task) {
  const pending = itemWriteQueue.then(task);
  itemWriteQueue = pending.catch(() => {});
  return pending;
}

async function resolveProject(projectId) {
  if (!projectId) return { id: null, name: "等待整理" };
  const projects = (await collectionStore.get(PROJECTS_KEY))[PROJECTS_KEY] || [];
  const matched = projects.find((project) => project.id === projectId && !project.archived);
  return matched ? { id: matched.id, name: matched.name } : { id: null, name: "等待整理" };
}

// 收藏确认与标签包使用同一份项目目录。只把显示需要的字段交给选择器。
async function readProjectDirectory(tabs = []) {
  const stored = await collectionStore.get([
    PROJECTS_KEY, PROJECT_GROUPS_KEY, RECENT_PROJECT_IDS_KEY, STORAGE_KEY, SETTINGS_KEY
  ]);
  const settings = stored[SETTINGS_KEY] || {};
  const items = stored[STORAGE_KEY] || [];
  const projects = (stored[PROJECTS_KEY] || []).filter(project => !project.archived);
  const groups = (stored[PROJECT_GROUPS_KEY] || []).map(({ id, name }) => ({ id, name }));
  const groupIds = new Set(groups.map(group => group.id));
  const unmatched = new Set(tabs.map(tab => normalizeUrl(tab.url)));
  const savedUrls = new Set();
  const counts = new Map();
  for (const item of items) {
    const projectId = item.projectId || "";
    counts.set(projectId, (counts.get(projectId) || 0) + 1);
    if (unmatched.size && item.kind !== "tabs") {
      const url = normalizeUrl(item.url);
      if (unmatched.delete(url)) savedUrls.add(url);
    }
  }
  const folders = [
    { id: "", name: settings.language === "en" ? "Inbox" : "等待整理", count: counts.get("") || 0 },
    ...projects.map(({ id, name, groupId, pinned }) => ({
      id, name, count: counts.get(id) || 0,
      ...(groupIds.has(groupId) && { groupId }),
      ...(pinned && { pinned: true })
    }))
  ];
  const recentProjectIds = getRecentProjectIds(projects, stored[RECENT_PROJECT_IDS_KEY]);
  return { settings, items, savedUrls, destinations: { folders, groups, recentProjectIds } };
}

function getRecentProjectIds(projects, storedIds, usedProjectId) {
  const available = new Set(projects.filter(project => !project.archived).map(project => project.id));
  const recent = Array.isArray(storedIds) ? storedIds : [];
  return [...new Set([usedProjectId, ...recent])]
    .filter(id => typeof id === "string" && id && available.has(id))
    .slice(0, 3);
}

function rememberProjectUse(write, projects, storedIds, projectId) {
  const recent = getRecentProjectIds(projects, storedIds, projectId);
  if (recent.length || Array.isArray(storedIds)) {
    if (!Array.isArray(storedIds) || recent.length !== storedIds.length ||
        recent.some((id, index) => id !== storedIds[index])) {
      write[RECENT_PROJECT_IDS_KEY] = recent;
    }
  }
}

async function deleteCollectionEntries(items, shouldDelete, { projectId, write = {} } = {}) {
  const deletedIds = new Set();
  const nextItems = items.filter(item => {
    if (!shouldDelete(item)) return true;
    deletedIds.add(item.id);
    return false;
  }).map(item => {
    const move = item.aiWriting?.projectMove;
    if (!move || projectId === undefined || move.previousId !== projectId || move.previousMissing) return item;
    return { ...item, aiWriting: { ...item.aiWriting, projectMove: { ...move, previousMissing: true } } };
  });
  if (!deletedIds.size && projectId === undefined) return 0;
  // Legacy imports could reuse an ID. Retain associated data if a surviving item still references it.
  for (const item of nextItems) deletedIds.delete(item.id);
  const stored = await collectionStore.get([COVERS_KEY, ORDER_KEY, POSITIONS_KEY, CURRENT_ITEM_KEY]);
  const covers = { ...stored[COVERS_KEY] };
  const positions = { ...stored[POSITIONS_KEY] };
  for (const id of deletedIds) {
    delete covers[id];
    delete positions[id];
  }
  const orders = Object.fromEntries(Object.entries(stored[ORDER_KEY] || {})
    .filter(([scope]) => scope !== projectId)
    .map(([scope, ids]) => [scope, Array.isArray(ids) ? ids.filter(id => !deletedIds.has(id)) : ids]));
  if (deletedIds.size) {
    await globalThis.LeafMoorAIJobs?.purgeItems(write, deletedIds);
    await globalThis.LeafMoorRefresh?.purgeItems(write, deletedIds);
    await globalThis.LeafMoorDeep?.purgeStatus(write, deletedIds, items.some(item => deletedIds.has(item.id) && item.videoSummaryId));
  }
  await collectionStore.set({
    [STORAGE_KEY]: nextItems,
    [COVERS_KEY]: covers,
    [ORDER_KEY]: orders,
    [POSITIONS_KEY]: positions,
    ...(deletedIds.has(stored[CURRENT_ITEM_KEY]) ? { [CURRENT_ITEM_KEY]: null } : {}),
    ...write
  });
  if (deletedIds.size) {
    await globalThis.LeafMoorMaterials?.invalidate([...deletedIds]).catch(() => {});
    void globalThis.LeafMoorDeep?.prune();
  }
  return items.length - nextItems.length;
}

function mutateItems({ operation, ids, patch = {}, cover, expectedMove }) {
  if (!["delete", "update"].includes(operation) || !Array.isArray(ids) || ids.some(id => typeof id !== "string")) {
    return Promise.reject(new Error("Invalid item mutation"));
  }
  const targets = new Set(ids);
  const changeCover = cover !== undefined;
  if (changeCover && (operation !== "update" || targets.size !== 1 || typeof cover !== "string" || (cover && !/^data:image\//i.test(cover)))) {
    return Promise.reject(new Error("Invalid cover mutation"));
  }
  return queueItemWrite(async () => {
    const keys = [STORAGE_KEY];
    if (changeCover) keys.push(COVERS_KEY);
    if (expectedMove) keys.push(COLLECTION_GENERATION_KEY);
    if (patch.projectId) keys.push(PROJECTS_KEY, RECENT_PROJECT_IDS_KEY);
    const stored = await collectionStore.get(keys);
    const original = stored[STORAGE_KEY] || [];
    // 选择器打开期间其他窗口可能先完成移动。排到本次写入时再核对整批归属。
    const stale = { ok: false, error: "moveSelectionChanged" };
    if (expectedMove && ((stored[COLLECTION_GENERATION_KEY] ?? 0) !== expectedMove.generation ||
        !Array.isArray(expectedMove.projects) || expectedMove.projects.length !== ids.length)) return stale;
    const previous = expectedMove && new Map(ids.map((id, i) => [id, expectedMove.projects[i]]));
    const matches = new Set();
    for (const item of original) {
      if (!targets.has(item.id)) continue;
      if (matches.has(item.id)) throw new Error("The collection uses the same ID for multiple pages");
      if (previous && previous.get(item.id) !== (item.projectId || null)) return stale;
      matches.add(item.id);
    }
    if (previous && matches.size !== targets.size) return stale;
    const affected = matches.size;
    if (!affected) return { ok: true, affected: 0 };
    if (operation === "delete") {
      await deleteCollectionEntries(original, item => targets.has(item.id));
      return { ok: true, affected };
    }
    if (patch.projectId && !(stored[PROJECTS_KEY] || []).some(project => project.id === patch.projectId && !project.archived)) {
      throw new Error("Project is no longer available");
    }
    const next = { ...patch };
    delete next.id;
    delete next.aiRevision;
    delete next.aiExcluded;
    delete next.aiWriting;
    delete next.aiUndo;
    delete next.xPost;
    delete next.githubText;
    delete next.originalMetadata;
    delete next.originalMetadataRevision;
    delete next.videoSummaryId;
    const changedUrls = new Set();
    const now = Date.now();
    const write = {
      [STORAGE_KEY]: original.map(item => {
        if (!targets.has(item.id)) return item;
        const updated = { ...item, ...next };
        if (updated.kind !== item.kind || updated.url !== item.url) {
          delete updated.githubText;
          delete updated.originalMetadata;
          delete updated.originalMetadataRevision;
          delete updated.videoSummaryId;
          changedUrls.add(item.id);
        }
        if (item.xPost && (updated.kind === "tabs" || updated.url !== item.url)) {
          const id = globalThis.LeafMoorX?.id(item.url);
          if (updated.kind === "tabs" || !id || id !== globalThis.LeafMoorX.id(updated.url)
            || new URL(item.url).hostname !== new URL(updated.url).hostname) delete updated.xPost;
        }
        globalThis.LeafMoorWriting?.recordManualEdits(item, updated, next);
        // Explicitly choosing Inbox again is a new decision even when projectId is already null.
        if (item.kind !== "tabs" && (Object.hasOwn(next, "projectId") ||
            ["title", "description", "url", "source"].some(key => Object.hasOwn(next, key) && next[key] !== item[key]))) {
          updated.aiRevision = (item.aiRevision || 0) + 1;
        }
        if (item.kind === "tabs") {
          updated.status = "unread";
          updated.read = false;
          updated.doneAt = null;
        } else if (next.status) {
          updated.read = next.status === "done";
          updated.doneAt = updated.read ? ((item.status === "done" || (!item.status && item.read)) && Number(item.doneAt) || now) : null;
        }
        if (changeCover) {
          updated.image = cover ? `local://${item.id}` : "";
          updated.imageEdited = true;
        }
        return updated;
      })
    };
    if (changeCover) {
      const covers = { ...stored[COVERS_KEY] };
      const [id] = targets;
      if (cover) covers[id] = cover;
      else delete covers[id];
      write[COVERS_KEY] = covers;
    }
    if (next.projectId) {
      rememberProjectUse(write, stored[PROJECTS_KEY] || [], stored[RECENT_PROJECT_IDS_KEY], next.projectId);
    }
    await globalThis.LeafMoorAIJobs?.markManualChanges?.(write, matches, next);
    if (changedUrls.size) {
      await globalThis.LeafMoorRefresh?.purgeItems(write, changedUrls);
      await globalThis.LeafMoorDeep?.purgeStatus(write, changedUrls, true);
    }
    await collectionStore.set(write);
    if (changedUrls.size) {
      await globalThis.LeafMoorMaterials?.invalidate([...changedUrls]).catch(() => {});
      void globalThis.LeafMoorDeep?.prune();
    }
    return { ok: true, affected, ...(next.status === "done" ? { doneAt: now } : {}) };
  });
}

function deleteProject(id) {
  return queueItemWrite(async () => {
    const stored = await collectionStore.get([PROJECTS_KEY, STORAGE_KEY, ACTIVE_PROJECT_KEY, RECENT_PROJECT_IDS_KEY]);
    const projects = stored[PROJECTS_KEY] || [];
    if (!projects.some(project => project.id === id)) throw new Error("Project is no longer available");
    const items = stored[STORAGE_KEY] || [];
    const write = { [PROJECTS_KEY]: projects.filter(project => project.id !== id) };
    rememberProjectUse(write, write[PROJECTS_KEY], stored[RECENT_PROJECT_IDS_KEY]);
    if (stored[ACTIVE_PROJECT_KEY] === id) write[ACTIVE_PROJECT_KEY] = "all";
    const affected = await deleteCollectionEntries(items, item => item.projectId === id, { projectId: id, write });
    return { ok: true, affected };
  });
}

async function createProject(name, groupId = null) {
  const clean = String(name || "").replace(/\s+/g, " ").trim().slice(0, 28);
  if (!clean) return { ok: false, error: (await usesEnglish()) ? "Project name can’t be empty" : "项目名称不能为空" };
  return queueItemWrite(async () => {
    const keys = groupId == null ? [PROJECTS_KEY] : [PROJECTS_KEY, PROJECT_GROUPS_KEY];
    const stored = await collectionStore.get(keys);
    if (groupId != null && (typeof groupId !== "string" ||
        !(stored[PROJECT_GROUPS_KEY] || []).some(group => group.id === groupId))) {
      return { ok: false, error: "invalidGroup" };
    }
    const projects = stored[PROJECTS_KEY] || [];
    const existing = projects.find(project => project.name === clean);
    if (existing) return { ok: true, project: existing, existed: true };
    const project = { id: crypto.randomUUID(), name: clean, createdAt: Date.now(), ...(groupId && { groupId }) };
    await collectionStore.set({ [PROJECTS_KEY]: [...projects, project] });
    return { ok: true, project, existed: false };
  });
}

// The same limits apply to project edits and older backups containing optional AI rules.
function projectAIRules(source) {
  const rules = {};
  if (typeof source.aiEligible === "boolean") rules.aiEligible = source.aiEligible;
  if (Array.isArray(source.aiKeywords)) {
    const words = new Map();
    for (const raw of source.aiKeywords) {
      if (typeof raw !== "string") continue;
      const phrase = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
      if (!phrase || [...phrase].length > 64) continue;
      const key = phrase.toLowerCase();
      if (!words.has(key)) words.set(key, phrase);
      if (words.size === 20) break;
    }
    rules.aiKeywords = [...words.values()];
  }
  return rules;
}

function updateProject(id, patch) {
  return queueItemWrite(async () => {
    const keys = patch.archived === true ? [PROJECTS_KEY, RECENT_PROJECT_IDS_KEY] : [PROJECTS_KEY];
    const stored = await collectionStore.get(keys);
    const projects = stored[PROJECTS_KEY] || [];
    const target = projects.find(project => project.id === id);
    if (!target) throw new Error("Project is no longer available");
    if (patch.name && projects.some(project => project.id !== id && project.name === patch.name)) {
      return { ok: false, error: "duplicateProject" };
    }
    const next = { ...target, ...projectAIRules(patch) };
    for (const key of ["name", "archived", "note", "cover", "coverPick"]) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
    }
    if (Array.isArray(next.coverPick) && !next.coverPick.length) delete next.coverPick;
    const write = { [PROJECTS_KEY]: projects.map(project => project.id === id ? next : project) };
    if (next.archived) rememberProjectUse(write, write[PROJECTS_KEY], stored[RECENT_PROJECT_IDS_KEY]);
    await collectionStore.set(write);
    return { ok: true };
  });
}

function reorderProjects(ids) {
  return queueItemWrite(async () => {
    const projects = (await collectionStore.get(PROJECTS_KEY))[PROJECTS_KEY] || [];
    const rank = new Map(ids.map((id, index) => [id, index]));
    const moved = projects.filter(project => rank.has(project.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
    // Keep unlisted concurrent additions at their current positions.
    let index = 0;
    const next = projects.map(project => rank.has(project.id) ? moved[index++] : project);
    await collectionStore.set({ [PROJECTS_KEY]: next });
    return { ok: true };
  });
}

function projectGroupName(value) {
  if (typeof value !== "string") return "";
  return [...value.trim().replace(/\s+/g, " ")].slice(0, 28).join("").trimEnd();
}

function withProjectGroup(project, groupId) {
  if ((project.groupId || null) === groupId) return project;
  const next = { ...project };
  if (groupId) next.groupId = groupId;
  else delete next.groupId;
  return next;
}

function mutateProjectGroup({ operation, id, name, projectId, groupId, collapsed, beforeId,
  addIds = [], removeIds = [], originalName, previousGroups }) {
  return queueItemWrite(async () => {
    const keys = ["collapse", "collapseAll", "reorder"].includes(operation) ? [PROJECT_GROUPS_KEY] : [PROJECT_GROUPS_KEY, PROJECTS_KEY];
    const stored = await collectionStore.get(keys);
    const groups = stored[PROJECT_GROUPS_KEY] || [];
    const projects = stored[PROJECTS_KEY] || [];
    const ok = { ok: true };
    const invalid = { ok: false, error: "invalidGroup" };
    const group = groups.find(entry => entry.id === id);
    const write = (nextGroups, nextProjects) => collectionStore.set({
      ...(nextGroups && { [PROJECT_GROUPS_KEY]: nextGroups }),
      ...(nextProjects && { [PROJECTS_KEY]: nextProjects })
    });

    if (operation === "create" || operation === "rename") {
      // 编辑期间其他窗口可能改过名称或成员归属，只更新仍匹配的操作。
      if (originalName !== undefined && originalName !== group?.name) return invalid;
      const clean = projectGroupName(name);
      if (!clean || (operation === "rename" && !group) ||
          !Array.isArray(addIds) || !Array.isArray(removeIds) ||
          (operation === "create" && removeIds.length)) return invalid;
      if (groups.some(entry => entry !== group && entry.name.toLowerCase() === clean.toLowerCase())) {
        return { ok: false, error: "duplicateGroup" };
      }
      const add = new Set(addIds);
      if (operation === "create" && projectId !== undefined) add.add(projectId);
      const remove = new Set(removeIds);
      const byId = new Map(projects.map(project => [project.id, project]));
      const expected = previousGroups && new Map(previousGroups);
      for (const projectId of add) {
        const project = byId.get(projectId);
        if (!project || project.archived || remove.has(projectId) ||
            (expected && expected.get(projectId) !== (project.groupId || null))) return invalid;
      }
      for (const projectId of remove) {
        const project = byId.get(projectId);
        if (!project || project.archived || project.groupId !== group.id) return invalid;
      }
      const next = operation === "create" ? { id: crypto.randomUUID(), name: clean, collapsed: false }
        : { ...group, name: clean, collapsed: add.size ? false : group.collapsed };
      const nextGroups = operation === "create" ? [...groups, next] : groups.map(entry => entry === group ? next : entry);
      const nextProjects = add.size || remove.size ? projects.map(project => {
        if (add.has(project.id)) return withProjectGroup(project, next.id);
        if (remove.has(project.id)) return withProjectGroup(project, null);
        return project;
      }) : null;
      await write(nextGroups, nextProjects);
      return { ok: true, group: next };
    }

    if (operation === "move") {
      const project = projects.find(entry => entry.id === projectId && !entry.archived);
      const target = groups.find(entry => entry.id === groupId);
      if (!project || (groupId !== null && !target)) return invalid;
      const inLane = entry => !entry.archived && (entry.groupId || null) === groupId &&
        Boolean(entry.pinned) === Boolean(project.pinned);
      if (beforeId !== undefined && beforeId !== null &&
          !projects.some(entry => entry.id === beforeId && inLane(entry))) return invalid;
      const moved = withProjectGroup(project, groupId);
      const next = projects.map(entry => entry === project ? moved : entry);
      if (beforeId !== undefined && beforeId !== projectId) {
        next.splice(next.indexOf(moved), 1);
        const at = beforeId === null ? next.findLastIndex(inLane) : next.findIndex(entry => entry.id === beforeId);
        // Without a peer in the target lane, keep the global position used by the overview.
        next.splice(at < 0 ? projects.indexOf(project) : at + Number(beforeId === null), 0, moved);
      }
      const expanded = target?.collapsed ? groups.map(entry => entry === target ? { ...entry, collapsed: false } : entry) : null;
      if (expanded || next.some((entry, index) => entry !== projects[index])) await write(expanded, next);
      return ok;
    }

    if (operation === "collapseAll" && typeof collapsed === "boolean") {
      await collectionStore.set({
        [PROJECT_GROUPS_KEY]: groups.map(entry => ({ ...entry, collapsed })),
        leafMoorUngroupedCollapsed: collapsed
      });
      return ok;
    }
    if (!group) return invalid;
    if (operation === "collapse" && typeof collapsed === "boolean") {
      if (group.collapsed !== collapsed) {
        await write(groups.map(entry => entry === group ? { ...entry, collapsed } : entry));
      }
      return ok;
    }
    if (operation === "delete") {
      await write(groups.filter(entry => entry !== group),
        projects.map(project => project.groupId === id ? withProjectGroup(project, null) : project));
      return ok;
    }
    if (operation === "reorder") {
      if (beforeId === id) return ok;
      const next = groups.filter(entry => entry !== group);
      const at = beforeId === null ? next.length : next.findIndex(entry => entry.id === beforeId);
      if (at === -1) return invalid;
      next.splice(at, 0, group);
      if (next.some((entry, index) => entry !== groups[index])) await write(next);
      return ok;
    }
    return invalid;
  });
}

function toggleProjectPin(id) {
  return queueItemWrite(async () => {
    const projects = (await collectionStore.get(PROJECTS_KEY))[PROJECTS_KEY] || [];
    const project = projects.find(entry => entry.id === id);
    if (!project) throw new Error("Project is no longer available");
    const next = projects.filter(entry => entry.id !== id);
    const moved = { ...project };
    const plainCount = next.filter(entry => !entry.pinned).length;
    const pins = next.length - plainCount;
    if (project.pinned) {
      const back = Number.isInteger(project.pinFrom) ? Math.max(0, Math.min(project.pinFrom, plainCount)) : 0;
      delete moved.pinned;
      delete moved.pinFrom;
      next.splice(pins + back, 0, moved);
    } else {
      moved.pinned = true;
      moved.pinFrom = projects.filter(entry => !entry.pinned).findIndex(entry => entry.id === id);
      next.splice(pins, 0, moved);
    }
    await collectionStore.set({ [PROJECTS_KEY]: next });
    return { ok: true, pinned: Boolean(moved.pinned) };
  });
}

function updateItemOrder(scope, ids) {
  return queueItemWrite(async () => {
    const keys = [STORAGE_KEY, ORDER_KEY, SETTINGS_KEY];
    const projectScope = !["all", "unfiled", "archive"].includes(scope);
    if (projectScope || scope === "archive") keys.push(PROJECTS_KEY);
    const stored = await collectionStore.get(keys);
    const projects = stored[PROJECTS_KEY] || [];
    if (projectScope && !projects.some(project => project.id === scope)) throw new Error("Project is no longer available");
    const archived = scope === "archive" ? new Set(projects.filter(project => project.archived).map(project => project.id)) : null;
    const known = new Set((stored[STORAGE_KEY] || []).filter(item => {
      if (archived) return archived.has(item.projectId);
      if (scope === "all") return true;
      return scope === "unfiled" ? !item.projectId : item.projectId === scope;
    }).map(item => item.id));
    const order = [...new Set(ids)].filter(id => known.has(id));
    const settings = stored[SETTINGS_KEY] || {};
    await collectionStore.set({
      [ORDER_KEY]: { ...stored[ORDER_KEY], [scope]: order },
      ...(settings.defaultSort !== "custom" ? { [SETTINGS_KEY]: { ...settings, defaultSort: "custom" } } : {})
    });
    return { ok: true, order };
  });
}

function updateCollectionSettings(patch) {
  return queueItemWrite(async () => {
    const settings = (await collectionStore.get(SETTINGS_KEY))[SETTINGS_KEY] || {};
    const next = {
      ...patch,
      ...(Object.hasOwn(patch, "askFolderOnSingle") ? { askFolderOnSingleOptIn: true } : {})
    };
    if (Object.keys(next).some(key => next[key] !== settings[key])) {
      await collectionStore.set({ [SETTINGS_KEY]: { ...settings, ...next } });
    }
    return { ok: true };
  });
}

function migrateCollectionItems(withDates) {
  return queueItemWrite(async () => {
    const stored = await collectionStore.get(STORAGE_KEY);
    const now = Date.now();
    const moved = Object.create(null);
    let changed = false;
    const items = (stored[STORAGE_KEY] || []).map(item => {
      const migrateCover = item?.id && typeof item.image === "string" && item.image.startsWith("data:");
      const migrateDate = withDates && isDoneItem(item) && !Number(item.doneAt);
      if (!migrateCover && !migrateDate) return item;
      changed = true;
      const next = { ...item };
      if (migrateCover) {
        moved[item.id] = item.image;
        next.image = `local://${item.id}`;
      }
      if (migrateDate) next.doneAt = now;
      return next;
    });
    if (!changed) return { ok: true };
    const write = { [STORAGE_KEY]: items };
    if (Object.keys(moved).length) {
      const covers = (await collectionStore.get(COVERS_KEY))[COVERS_KEY] || {};
      write[COVERS_KEY] = { ...covers, ...moved };
    }
    await collectionStore.set(write);
    return { ok: true };
  });
}

const CLEAN_MIN_DAYS = 30;
const CLEAN_MAX_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

function isDoneItem(item) {
  return !!item && item.kind !== "tabs" && (item.status ? item.status === "done" : item.read === true);
}

function purgeExpiredItems() {
  return queueItemWrite(async () => {
    const settings = (await collectionStore.get(SETTINGS_KEY))[SETTINGS_KEY];
    if (settings?.autoCleanEnabled !== true) return 0;
    const stored = await collectionStore.get(STORAGE_KEY);
    const items = stored[STORAGE_KEY] || [];
    const configured = Number(settings.autoCleanDays);
    const days = Number.isFinite(configured) ? Math.min(CLEAN_MAX_DAYS, Math.max(CLEAN_MIN_DAYS, Math.round(configured))) : CLEAN_MIN_DAYS;
    const cutoff = Date.now() - days * DAY_MS;
    // Protect older read entries that don't have a completion timestamp yet.
    return deleteCollectionEntries(items, item =>
      isDoneItem(item) && Number(item.doneAt) > 0 && Number(item.doneAt) < cutoff
    );
  });
}

function clearCollection() {
  return queueItemWrite(async () => {
    const write = {
      [STORAGE_KEY]: [],
      [COVERS_KEY]: {},
      [ORDER_KEY]: {},
      [POSITIONS_KEY]: {},
      [CURRENT_ITEM_KEY]: null,
      [COLLECTION_GENERATION_KEY]: crypto.randomUUID(),
      [DIAG_KEY]: {},
      leafMoorLocateDiag: null
    };
    await globalThis.LeafMoorAIJobs?.purgeItems(write, null);
    await globalThis.LeafMoorRefresh?.purgeItems(write, null);
    await globalThis.LeafMoorDeep?.purgeStatus(write, null);
    await collectionStore.set(write);
    await globalThis.LeafMoorMaterials?.clear().catch(() => {});
    void globalThis.LeafMoorDeep?.prune();
    await invalidatePendingSaves();
    return { ok: true };
  });
}
