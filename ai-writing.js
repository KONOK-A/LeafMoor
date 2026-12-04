// Shared by the collection writer and both views. Original text is captured once per field.
(() => {
  const fields = ["title", "description"];
  const limit = { title: 200, description: 500 };
  const emptySummary = /^\s*(?:(?:暂无摘要|No summary)[.!。！]?)?\s*$/i;
  const stringValue = value => typeof value === "string" ? value : "";

  function storedDescription(item) {
    const current = item?.description;
    const legacy = item?.summary;
    const state = item?.aiWriting?.description;
    if (current === undefined && typeof legacy === "string" && (!state || state.source === "page")) return legacy;
    if (protects(item, "description")) return stringValue(current);
    if (item?.kind !== "tabs" && (typeof current !== "string" || emptySummary.test(current)) &&
        typeof legacy === "string" && !emptySummary.test(legacy)) return legacy;
    return stringValue(current ?? legacy);
  }

  function pageDescription(item, value) {
    const site = globalThis.LeafMoorSites?.match(item?.url);
    return site ? site.adapter.cleanDescription(value, item.url) : globalThis.LeafMoorPageContent?.cleanDescription(value) ?? value;
  }

  function description(item) {
    const value = storedDescription(item);
    const state = item?.aiWriting?.description;
    const restoredPage = state?.source === "restored" && state.origin === "page" && !item.descriptionEdited;
    if (protects(item, "description") && !restoredPage) return value;
    return pageDescription(item, value);
  }

  function text(item, field) {
    return field === "description" ? description(item) : stringValue(item?.[field]);
  }
  const fieldRevision = (item, field) => item.aiWriting?.[field]?.revision || 0;
  const identityRevision = item => item.aiWriting?.identityRevision || 0;

  function original(item, field) {
    return item?.aiWriting?.[field]?.original ?? text(item, field);
  }

  function restoreValue(item, field) {
    const value = item.aiWriting?.[field]?.origin === "page"
      ? item.originalMetadata?.[field] ?? original(item, field) : original(item, field);
    return field === "description" && item.aiWriting?.[field]?.origin === "page"
      ? pageDescription(item, value) : value;
  }

  function protects(item, field) {
    const state = item?.aiWriting?.[field];
    return Boolean(state && state.source !== "page") || item?.[field + "Edited"] === true;
  }

  function handwritten(item, field) {
    if (!item || item.kind === "tabs" || !fields.includes(field)) return false;
    const state = item.aiWriting?.[field];
    if (state?.source === "manual") return true;
    if (state?.source === "restored") return state.origin === "previous" && text(item, field) === state.original;
    return (!state || state.source === "page") && item[field + "Edited"] === true;
  }

  function quickWritable(item, field, overwriteHandwritten = false) {
    return Boolean(item && item.kind !== "tabs" && fields.includes(field) &&
      (!protects(item, field) || canRewriteAI(item, field) || (overwriteHandwritten === true && handwritten(item, field))));
  }

  function canRewriteAI(item, field) {
    return item.aiWriting?.[field]?.source === "ai" && item[field + "Edited"] !== true;
  }

  function quickWritePrevious(item, field) {
    const source = item?.aiWriting?.[field]?.source;
    if (item && item.kind !== "tabs" && canRewriteAI(item, field)) {
      return { value: text(item, field), source, edited: false };
    }
    if (!handwritten(item, field)) return undefined;
    return {
      value: text(item, field),
      source: source === "restored" ? "restored" : "manual",
      edited: item[field + "Edited"] === true
    };
  }

  function sourceText(item, field) {
    const previous = quickWriteReceipt(item, field)?.previous;
    return item.originalMetadata?.[field] ?? (previous?.source === "ai" ? undefined : previous?.value) ??
      item.aiWriting?.[field]?.evidence ?? original(item, field);
  }

  function evidence(item) {
    const summary = description(item);
    let result = summary === item.description ? item : { ...item, description: summary };
    for (const field of fields) {
      if (item.aiWriting?.[field]?.source !== "ai" && (!item.originalMetadata?.[field] || handwritten(item, field))) continue;
      if (result === item) result = { ...item };
      // 旧拟写记录的原文也可能带平台尾注。只清理模型输入，保留撤销凭据。
      const source = sourceText(item, field);
      result[field] = field === "description" ? pageDescription(item, source) : source;
    }
    return result;
  }

  function snapshot(item) {
    const identity = identityRevision(item);
    return {
      title: text(item, "title"), description: text(item, "description"), projectId: item.projectId || null,
      titleRevision: fieldRevision(item, "title"), descriptionRevision: fieldRevision(item, "description"),
      ...(identity ? { identityRevision: identity } : {})
    };
  }

  function recordChange(before, result, field, source) {
    const old = before.aiWriting?.[field];
    const firstText = original(before, field);
    const evidence = source === "ai" && old?.source === "ai" ? sourceText(before, field) : firstText;
    result.aiWriting = { ...result.aiWriting, [field]: {
      original: firstText,
      origin: old?.origin || (before[field + "Edited"] ? "previous" : "page"),
      source, revision: fieldRevision(before, field) + 1,
      ...(evidence !== firstText && { evidence })
    } };
    result[field + "Edited"] = source === "manual";
  }

  function recordManualEdits(before, updated, patch = {}) {
    if (before.kind === "tabs") return;
    const replaced = ["url", "source", "kind", "savedAt"].some(field => before[field] !== updated[field]);
    if (replaced) updated.aiWriting = { ...updated.aiWriting, identityRevision: crypto.randomUUID() };
    if (replaced || Object.hasOwn(patch, "projectId")) clearProjectMove(updated);
    for (const field of fields) {
      const flag = field + "Edited";
      const edited = updated[flag] === true;
      const flagChanged = (before[flag] === true) !== edited;
      const fieldChanged = before[field] !== updated[field];
      const next = field === "description" && fieldChanged
        ? stringValue(updated.description)
        : text(updated, field);
      const explicitlyEdited = Object.hasOwn(patch, field) && patch[flag] === true;
      const clearedFlagOnly = flagChanged && !edited && !fieldChanged &&
        (field !== "description" || before.summary === updated.summary);
      const state = updated.aiWriting?.[field];
      if (explicitlyEdited || (!clearedFlagOnly && text(before, field) !== next)) {
        recordChange(before, updated, field, "manual");
      } else if (flagChanged || ((replaced || edited) && state?.quickWrite)) {
        const { quickWrite, ...provenance } = state ?? { source: "page" };
        if (flagChanged) provenance.revision = fieldRevision(before, field) + 1;
        updated.aiWriting = { ...updated.aiWriting, [field]: provenance };
      }
    }
  }

  function clearProjectMove(item) {
    if (!item.aiWriting?.projectMove) return;
    const { projectMove, ...provenance } = item.aiWriting;
    item.aiWriting = provenance;
  }

  function apply(item, draft, expected, { manual = false, quickWrite = false, overwriteHandwritten = false } = {}) {
    if (item.kind === "tabs" || !expected || (expected.identityRevision || 0) !== identityRevision(item)) return item;
    let result = item;
    for (const field of fields) {
      const value = draft?.[field];
      const writable = quickWrite ? quickWritable(item, field, overwriteHandwritten) : !protects(item, field);
      if (typeof value !== "string" || !value.trim() || [...value].length > limit[field] ||
          (!manual && !writable) || expected[field] !== text(item, field) ||
          expected[field + "Revision"] !== fieldRevision(item, field) || value.trim() === expected[field]) continue;
      if (result === item) result = { ...item };
      result[field] = value.trim();
      recordChange(item, result, field, "ai");
    }
    if (manual && result !== item) result.aiRevision = (item.aiRevision || 0) + 1;
    return result;
  }

  function restore(item, selectedFields, { quickWrite = false } = {}) {
    let result = item;
    for (const field of fields) {
      const state = item.aiWriting?.[field];
      if (item.kind === "tabs" || !selectedFields.includes(field) || !state ||
          state.source === "restored" || state.source === "page") continue;
      if (result === item) result = { ...item };
      const previous = quickWrite ? quickWriteReceipt(item, field)?.previous : undefined;
      result[field] = previous?.value ?? restoreValue(item, field);
      if (quickWrite && (!previous || previous.source === "page")) {
        result.aiWriting = { ...result.aiWriting, [field]: { source: "page", revision: fieldRevision(item, field) + 1 } };
        result[field + "Edited"] = previous?.edited === true;
      } else {
        recordChange(item, result, field, previous?.source ?? "restored");
        if (previous) result[field + "Edited"] = previous.edited;
      }
    }
    // Quick writing only changes presentation. Its field revisions do not invalidate classification.
    if (!quickWrite && result !== item) result.aiRevision = (item.aiRevision || 0) + 1;
    return result;
  }

  function quickWriteReceipt(item, field) {
    const state = item?.aiWriting?.[field];
    return state?.source === "ai" && item[field + "Edited"] !== true ? state.quickWrite : undefined;
  }

  function quickWriteId(item) {
    if (item?.kind === "tabs") return undefined;
    return fields.map(field => quickWriteReceipt(item, field)).filter(Boolean)
      .sort((a, b) => b.appliedAt - a.appliedAt || (b.order ?? 0) - (a.order ?? 0))[0]?.batchId;
  }

  // Keep the fingerprint format stable so older local receipts remain usable.
  async function undoFingerprint(item, generation, current, field, previous) {
    const identity = [item.url, item.source, item.kind, item.savedAt];
    if (item.aiWriting?.identityRevision) identity.push(item.aiWriting.identityRevision);
    const input = [generation, item.id, ...identity, current[field], current[field + "Revision"], original(item, field)];
    if (previous !== undefined) input.push([previous?.value, previous?.source, previous?.edited]);
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
  }

  async function setReceipt(item, generation, current, field, batchId, appliedAt, previous) {
    item.aiWriting[field].quickWrite = {
      batchId, appliedAt, previous,
      fingerprint: await undoFingerprint(item, generation, current, field, previous)
    };
  }

  async function recordAIWrite(before, updated, generation, operationId, selectedFields) {
    const current = snapshot(updated);
    const latest = Math.max(...fields.map(field => quickWriteReceipt(before, field)?.appliedAt ?? 0));
    const appliedAt = Math.max(Date.now(), latest + 1);
    const changed = selectedFields.filter(field => fields.includes(field) &&
      before.aiWriting?.[field] !== updated.aiWriting?.[field] &&
      updated.aiWriting?.[field]?.source === "ai" && updated[field + "Edited"] !== true);
    await Promise.all(changed.map(field => {
      const source = before.aiWriting?.[field]?.source;
      const previous = quickWritePrevious(before, field) || {
        value: field === "description" ? storedDescription(before) : text(before, field),
        source: source === "restored" ? "restored" : "page",
        edited: before[field + "Edited"] === true
      };
      return setReceipt(updated, generation, current, field, operationId, appliedAt, previous);
    }));
    return changed;
  }

  async function undoFields(item, generation, operationId) {
    if (!item?.aiWriting || item.kind === "tabs" || !operationId) return [];
    const candidates = fields.filter(field => quickWriteReceipt(item, field)?.batchId === operationId);
    if (!candidates.length) return [];
    const current = snapshot(item);
    const valid = await Promise.all(candidates.map(field =>
      matchesUndoReceipt(item, generation, current, field, quickWriteReceipt(item, field))));
    return candidates.filter((field, index) => valid[index]);
  }

  async function matchesUndoReceipt(item, generation, current, field, receipt) {
    return receipt.fingerprint === await undoFingerprint(item, generation, current, field, receipt.previous);
  }

  function validPortableReceipt(value) {
    return typeof value?.operationId === "string" && value.operationId.length > 0 && value.operationId.length <= 128 &&
      typeof value.previous?.value === "string" && ["page", "manual", "ai", "restored"].includes(value.previous.source) &&
      typeof value.previous.edited === "boolean";
  }

  function receiptTiming(receipt) {
    const { appliedAt, order } = receipt || {};
    return {
      ...(Number.isSafeInteger(appliedAt) && appliedAt > 0 && appliedAt <= 8640000000000000 && { appliedAt }),
      ...(Number.isSafeInteger(order) && order >= 0 && { order })
    };
  }

  async function portableUndo(item, generation) {
    const result = {};
    for (const field of fields) {
      const receipt = quickWriteReceipt(item, field);
      if (!receipt || !await matchesUndoReceipt(item, generation, snapshot(item), field, receipt)) continue;
      const record = {
        operationId: receipt.batchId, ...receiptTiming(receipt),
        previous: receipt.previous || { value: restoreValue(item, field), source: "page", edited: false }
      };
      if (validPortableReceipt(record)) result[field] = record;
    }
    return result;
  }

  async function restorePortableReceipt(item, generation, field, record, operationId) {
    if (item.kind === "tabs" || !fields.includes(field) || !validPortableReceipt(record) ||
        item.aiWriting?.[field]?.source !== "ai" || item[field + "Edited"] === true) return false;
    const { value, source, edited } = record.previous;
    const { appliedAt } = receiptTiming(record);
    await setReceipt(item, generation, snapshot(item), field, operationId, appliedAt ?? 0, { value, source, edited });
    return true;
  }

  function portable(item) {
    if (!item?.aiWriting || item.kind === "tabs") return undefined;
    const result = {};
    for (const field of fields) {
      const state = item.aiWriting[field];
      if (!state || typeof state.original !== "string" || !["page", "previous"].includes(state.origin) ||
          !["ai", "restored", "manual"].includes(state.source)) continue;
      result[field] = { original: state.original, origin: state.origin, source: state.source };
    }
    return Object.keys(result).length ? result : undefined;
  }

  globalThis.LeafMoorWriting = {
    description, original, restoreValue, protects, evidence, snapshot, apply, restore, recordManualEdits, portable,
    handwritten, quickWritable, quickWritePrevious, quickWriteReceipt, quickWriteId, clearProjectMove,
    recordAIWrite, undoFields, portableUndo, restorePortableReceipt, receiptTiming
  };
})();
