(function () {
  const t = (key, vars) => window.LeafMoorI18n.t(key, vars);
  const updateKeys = ["leafMoorAIRevision", "leafMoorAIJobs", "leafMoorAIJobBatches", "leafMoorDeepVideoJobs", "leafMoorDeepVideoJob"];
  const statuses = {
    queued: "aiQueued", running: "aiRunning", suggested: "aiSuggested", applied: "aiApplied",
    no_match: "aiNoMatch", failed: "aiFailed", interrupted: "aiInterrupted", stale: "aiStale",
    dismissed: "aiDismissed", canceled: "aiCanceled", undone: "aiUndone",
    written: "aiWritten", writing_skipped: "aiWritingSkipped"
  };
  const errors = {
    NOT_READY: "aiReviewNotReady", CONFIG_CHANGED: "aiReviewConfigChanged", AI_EXCLUDED: "aiReviewExcluded",
    STALE: "aiReviewConflict", CONFLICT: "aiReviewConflict", NOT_FOUND: "aiReviewConflict",
    TIMEOUT: "aiReviewTimeout", NETWORK_ERROR: "aiReviewNetwork", AUTH_ERROR: "aiReviewAuth",
    RATE_LIMIT: "aiReviewRateLimit", HTTP_ERROR: "aiReviewNetwork", INVALID_RESPONSE: "aiReviewInvalidResponse",
    STORAGE_UNAVAILABLE: "aiReviewStorage", NO_CANDIDATES: "aiReviewNoProjects", NO_WRITING_EVIDENCE: "aiWritingNoEvidence"
  };
  const actionMessages = {
    AI_APPLY: "aiApplied", AI_DISMISS: "aiDismissed", AI_RETRY: "aiQueued", AI_UNDO: "aiUndone",
    AI_CANCEL: "aiCancelResult", AI_APPLY_BULK: "aiBulkResult"
  };
  const writingStatuses = {
    applied: "aiWritten", failed: "aiQuickFailed", interrupted: "aiQuickInterrupted", stale: "aiWritingSkipped", undone: "aiQuickUndone"
  };
  const writingErrors = {
    NO_VISION_MATERIAL: "aiWritingNoVisionMaterial",
    NOT_READY: "aiWritingNotReady", CONFIG_CHANGED: "aiWritingConfigChanged", STALE: "aiQuickChanged",
    CONFLICT: "aiQuickChanged", NOT_FOUND: "aiQuickChanged", HTTP_ERROR: "aiWritingProviderError",
    NO_USABLE_DRAFT: "aiWritingNoDraft", WRITING_UNCHANGED: "aiWritingUnchanged", SUMMARY_NEEDS_TEXT: "aiQuickSummaryNeedsText",
    BUSY: "aiQuickBusy", AI_EXCLUDED: "aiQuickExcluded"
  };

  async function send(type, payload) {
    try { return await chrome.runtime.sendMessage({ type, ...payload }); }
    catch { return null; }
  }

  function errorMessage(code) {
    return t(Object.hasOwn(errors, code) ? errors[code] : "aiReviewFailed");
  }

  function actionMessage(type, result) {
    if (!result?.success) return errorMessage(result?.code);
    const key = type === "AI_CANCEL" && result.futureCanceled ? "aiCancelBatchResult" : actionMessages[type];
    return t(key, { skipped: 0, conflicts: 0, ...result });
  }

  function writingError(code) {
    return Object.hasOwn(writingErrors, code) ? t(writingErrors[code]) : errorMessage(code);
  }

  function writingMessage(type, result) {
    if (!result?.success) return writingError(result?.code || result?.error);
    if (type === "AI_UNDO_QUICK_WRITE") return [t("aiQuickUndoResult", result),
      result.skippedFields && t("aiActivitySkippedFields", { n: result.skippedFields })].filter(Boolean).join(" ");
    if (!result.queued && result.code) return t("aiQuickWritingSkippedReason", { reason: writingError(result.code) });
    if (!result.queued) return t("aiQuickWritingSkipped", result);
    const message = t("aiQuickWritingQueued");
    return result.skipped ? `${message} ${t("aiQuickWritingSkippedSome", result)}` : message;
  }

  function writingProgress(batch) {
    const parts = [t("aiQuickProgress", { applied: 0, failed: 0, skipped: 0, canceled: 0, ...batch })];
    if (batch.undone) parts.push(t("aiQuickUndonePages", batch));
    if (batch.needsText) parts.push(t("aiQuickPagesNeedText", batch));
    return parts.join(" · ");
  }

  function writingActivity(batch) {
    const { total, done, applied, failed, skipped, canceled, undone, needsText, suggested, writeCount, classifyCount } = batch;
    if (done < total) {
      if (classifyCount) return t(total === 1 ? "aiCardRunning" : "aiCardProgress", batch);
      return t(total === 1 ? "aiQuickWritingPage" : "aiQuickWritingPages", batch);
    }
    const counts = [];
    if (total === 1) {
      if (applied) counts.push(t(needsText ? "aiQuickSummaryNeedsText" : writeCount === 0 ? "aiApplied" : "aiWritingApplied"));
      else if (undone || failed || canceled || !suggested) counts.push(t(undone ? "aiQuickUndone" : failed ? "aiCardFailed" : canceled ? "aiCanceled" : "aiWritingSkipped"));
    } else {
      if (applied) counts.push(t(applied === 1 ? "aiQuickUpdatedPage" : "aiQuickUpdatedPages", batch));
      if (failed) counts.push(t("aiQuickFailedPages", batch));
      if (skipped) counts.push(t("aiQuickSkippedPages", batch));
      if (canceled) counts.push(t("aiQuickCanceledPages", batch));
      if (undone) counts.push(t("aiQuickUndonePages", batch));
    }
    if (suggested) counts.push(t("aiCardSuggestions", { n: suggested }));
    if (needsText && !(applied && total === 1)) counts.push(t(total === 1 ? "aiQuickOneNeedsText" : "aiQuickPagesNeedText", batch));
    return counts.join(" · ") || t("aiQuickWritingFinished");
  }

  const activeStatuses = new Set(["queued", "preparing", "running", "sent", "answered"]);
  const textNeeded = new Set(["NO_WRITING_EVIDENCE", "SUMMARY_NEEDS_TEXT"]);
  function itemFeedback(state) {
    if (!state || activeStatuses.has(state.status) || ["undone", "dismissed", "canceled"].includes(state.status)) return null;
    const wrote = ["written", "partial"].includes(state.writingStatus) || state.status === "written" ||
      state.changedFields?.some(field => field === "title" || field === "description");
    const routed = state.classificationStatus === "applied" || state.status === "applied";
    const code = state.writingCode || state.code;
    const messages = [];
    if (wrote) messages.push(t("aiCardUpdated"));
    if (routed) messages.push(t("aiApplied"));
    const missingText = state.writingStatus === "partial" || textNeeded.has(code);
    if (missingText) messages.push(t("aiQuickOneNeedsText"));
    const noMatch = state.classificationStatus === "no_match";
    const suggested = state.classificationStatus === "suggested";
    if (noMatch) messages.push(t("aiNoMatch"));
    if (suggested) messages.push(t("aiCardSuggestion"));
    const failed = ["failed", "interrupted"].includes(state.status) ||
      state.writingStatus === "failed" || state.classificationStatus === "failed";
    if (failed && !missingText) messages.push(code ? writingError(code) : t("aiCardFailed"));
    const attention = missingText || noMatch || suggested || failed && (wrote || routed);
    const changed = wrote || routed;
    return { changed, attention, failed, text: messages.join(" · ") };
  }

  function writingNotice(activity, progress, message, _entry, callbacks = {}) {
    let watchedBatchId = null;
    let latestBatchId;
    let activeBatchId;
    let batchProgress = "";
    let activeBatches = new Set();
    let singleCompletion;
    let itemStates;
    let draftAction;
    let dismissAfter;
    let timer;
    const watched = new Map();
    function updateVisibility() {
      activity.hidden = !progress.textContent && !message.textContent;
    }
    function clear() {
      clearTimeout(timer);
      message.textContent = "";
      draftAction?.remove();
      draftAction = null;
      dismissAfter = 0;
      updateVisibility();
    }
    function show(text, action) {
      clear();
      message.textContent = text;
      if (action?.run) {
        draftAction = element("button", "ai-writing-action", action.label);
        const button = draftAction;
        button.type = "button";
        button.addEventListener("click", async (event) => {
          event.stopPropagation();
          clearTimeout(timer);
          button.disabled = true;
          try {
            const result = await action.run();
            if (draftAction === button && action.undo && result) show(writingMessage("AI_UNDO_QUICK_WRITE", result));
            else if (draftAction === button) clear();
          } catch {
            if (draftAction === button) show(errorMessage("STORAGE_UNAVAILABLE"));
          }
        });
        activity.append(button);
      }
      updateVisibility();
      dismissAfter = action?.duration || (action ? 6000 : 3200);
      scheduleDismissal();
    }
    function scheduleDismissal() {
      clearTimeout(timer);
      if (dismissAfter && !activity.matches(":focus-within, :hover")) timer = setTimeout(clear, dismissAfter);
    }
    activity.addEventListener("focusin", () => clearTimeout(timer));
    activity.addEventListener("focusout", () => queueMicrotask(scheduleDismissal));
    activity.addEventListener("pointerenter", () => clearTimeout(timer));
    activity.addEventListener("pointerleave", scheduleDismissal);
    function reviewAction(itemId) {
      if (callbacks.openRecord) return { label: t("aiCardViewResult"), run: () => callbacks.openRecord(itemId) };
    }
    function undoAction(batchId, itemId, jobId) {
      if (callbacks.undo && (!callbacks.singleOnly || itemId)) {
        return { label: t("aiCardUndo"), undo: true, run: () => callbacks.undo(batchId, itemId, jobId) };
      }
      return reviewAction(itemId);
    }
    function update(batch) {
      const running = batch && batch.done < batch.total;
      batchProgress = running ? writingActivity(batch) : "";
      if (progress.textContent !== batchProgress) progress.textContent = batchProgress;
      latestBatchId = batch?.id;
      if (running) activeBatchId = batch.id;
      else if (batch && (batch.id === watchedBatchId || batch.id === activeBatchId)) {
        activeBatchId = null;
        if (watchedBatchId === batch.id) watchedBatchId = null;
        const context = watched.get(batch.id);
        watched.delete(batch.id);
        const itemId = batch.total === 1 ? context?.itemId || batch.itemId : undefined;
        const undo = batch.canUndoOperation || batch.canUndoWriting;
        const action = undo ? undoAction(batch.id, itemId, context?.jobId || batch.jobId) :
          (batch.failed || batch.suggested || batch.needsText) ? reviewAction(itemId) : undefined;
        show(writingActivity(batch), action);
        if (itemId) singleCompletion = { itemId, batchId: batch.id };
      }
      updateVisibility();
    }
    function updateItems(states, activeBatchIds = []) {
      if (!states) return;
      // 整窗收藏可能分批入队。等整批结束再提示，首次打开时不重放旧结果。
      const previousBatches = activeBatches;
      activeBatches = new Set(activeBatchIds);
      const rows = states instanceof Map ? [...states.values()] : states;
      const previous = itemStates;
      itemStates = new Map(rows.map(state => [state.itemId, state]));
      const other = rows.filter(state => (!latestBatchId || state.batchId !== latestBatchId) && activeStatuses.has(state.status)).length;
      const otherProgress = other ? t(other === 1 ? "aiCardActiveOne" : "aiCardActiveCount", { n: other }) : "";
      const text = [batchProgress, otherProgress].filter(Boolean).join(" · ");
      if (progress.textContent !== text) progress.textContent = text;
      updateVisibility();
      if (singleCompletion) {
        const state = itemStates.get(singleCompletion.itemId);
        if (state?.batchId === singleCompletion.batchId) {
          const activity = itemFeedback(state);
          if (activity?.text) {
            if (activity.attention && !draftAction) show(activity.text, reviewAction(state.itemId));
            else message.textContent = activity.text;
          }
        }
        singleCompletion = null;
      }
      // 已显示的批次由 update 负责。自动单篇、编辑器等非批次结果也应在当前位置可见。
      const completed = rows.filter(state => {
        if (activeStatuses.has(state.status) || state.batchId === latestBatchId && latestBatchId) return false;
        if (watched.has(state.id)) return true;
        if (watched.get(state.batchId)?.itemId === state.itemId) return true;
        if (state.batchId) return previousBatches.has(state.batchId) && !activeBatches.has(state.batchId);
        if (!previous) return false;
        const prior = previous.get(state.itemId);
        return prior?.id === state.id && activeStatuses.has(prior.status) ||
          prior?.id !== state.id && state.updatedAt >= Date.now() - 3200;
      });
      if (!completed.length) return;
      for (const state of completed) {
        watched.delete(state.id);
        watched.delete(state.batchId);
      }
      if (completed.length > 1) {
        show(t("aiCardResults"), reviewAction());
        return;
      }
      const state = completed[0];
      const activity = itemFeedback(state);
      if (activity?.text) show(activity.text, state.canUndoOperation || state.canUndoWriting
        ? undoAction(state.batchId, state.itemId, state.id) : reviewAction(state.itemId));
    }
    function report(type, result, context) {
      if (result?.queued) {
        if (result.batchId) watchedBatchId = result.batchId;
        const id = result.batchId || result.jobId;
        if (id && context) {
          if (watched.size >= 32) watched.delete(watched.keys().next().value);
          watched.set(id, context);
        }
        // 两个入口都会立即同步进度。避免“等待处理”和“正在处理”同时出现，
        // 也不要让晚到的回执清掉已经显示的完成操作。
        if (!result.skipped) {
          if (!result.batchId || latestBatchId !== result.batchId || activeBatchId === result.batchId) clear();
          return;
        }
      }
      show(writingMessage(type, result));
    }
    return { update, updateItems, show, report };
  }

  function writingActivityChanged(changes) {
    const batches = changes.leafMoorAIJobBatches;
    if (!batches) return false;
    const previous = (batches.oldValue || []).filter((batch) => batch.kind === "writing");
    const next = (batches.newValue || []).filter((batch) => batch.kind === "writing");
    return JSON.stringify(previous) !== JSON.stringify(next);
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(key, onClick, { primary = false, disabled = false, focusKey = key } = {}) {
    const control = element("button", primary ? "ai-button ai-primary" : "ai-button", t(key));
    control.type = "button";
    control.disabled = disabled;
    control.dataset.aiFocus = focusKey;
    control.addEventListener("click", onClick);
    return control;
  }

  function replaceContent(container, nodes, focusFallback) {
    const active = container.contains(document.activeElement) ? document.activeElement.dataset.aiFocus : "";
    const disclosures = new Map([...container.querySelectorAll("details[data-disclosure]")]
      .map(node => [node.dataset.disclosure, node.open]));
    container.replaceChildren(...nodes);
    for (const node of container.querySelectorAll("details[data-disclosure]")) {
      if (disclosures.has(node.dataset.disclosure)) node.open = disclosures.get(node.dataset.disclosure);
    }
    if (!active) return;
    const matching = [...container.querySelectorAll("[data-ai-focus]")].find(node =>
      node.dataset.aiFocus === active && !node.disabled && !node.closest("details:not([open]) > :not(summary)"));
    (matching || focusFallback)?.focus({ preventScroll: true });
  }

  function disclosure(label, id) {
    const details = element("details", "ai-details");
    details.dataset.disclosure = id;
    const summary = element("summary", "", label);
    summary.dataset.aiFocus = id;
    details.append(summary);
    return details;
  }

  function isRunning(job) {
    return ["queued", "running", "sent", "answered", "applying"].includes(job.status);
  }

  function needsText(job) {
    return ["NO_WRITING_EVIDENCE", "NO_USABLE_DRAFT", "SUMMARY_NEEDS_TEXT"].includes(job.writingCode || job.code);
  }

  function needsAttention(job) {
    if (isRunning(job) || job.superseded || job.status === "undone" || job.status === "canceled") return false;
    if (typeof job.needsAttention === "boolean") return job.needsAttention;
    const classification = job.classificationStatus || job.status;
    return !!(job.canApply || job.canRetry || classification === "suggested" || classification === "no_match" ||
      needsText(job) || job.writingStatus === "partial" || job.writingStatus === "failed" ||
      classification === "failed" || job.status === "interrupted");
  }

  function sourceLabels(materials) {
    if (!materials) return [];
    const labels = [];
    const source = { metadata: "aiSourceMeta", live: "aiSourceLive", snapshot: "aiSourceSaved",
      public: "aiSourcePublic", publicSnapshot: "aiSourcePublic", excerpt: "aiSourceExcerpt" }[materials.source];
    if (source) labels.push(t(source));
    if (materials.imageFallback) labels.push(t("aiSourceMissingImages"));
    if (materials.imageCount > 0) labels.push(t("aiSourceImages", { n: materials.imageCount }));
    const captions = { full: "aiSourceCaptions", partial: "aiSourcePartial", sampled: "aiSourceSampled" }[materials.captions];
    if (captions) labels.push(t(captions));
    return labels;
  }

  function outcomeLabels(job) {
    if (isRunning(job)) return [t(job.status === "queued" ? "aiQueued" : "aiRunning")];
    const labels = [];
    const write = { written: "aiWritingApplied", partial: "aiActivityPartial", skipped: "aiWritingSkipped",
      failed: "aiActivityTextFailed", undone: "aiActivityTextUndo" }[job.writingStatus];
    const sort = { kept: "aiActivityKept", suggested: "aiSuggested", applied: job.appliedBy === "rule" ? "aiAutoMoved" : "aiAcceptedMove",
      no_match: "aiNoMatch", manual: "aiActivityManual", stale: "aiActivityRouteStale", failed: "aiActivityRouteFailed",
      dismissed: "aiDismissed", undone: "aiActivityMovedUndo" }[job.classificationStatus];
    if (write) labels.push(t(write));
    if (sort) labels.push(t(sort));
    if (!labels.length) {
      let key = statuses[job.status] || "aiFailed";
      if (job.intent === "quick-write" && writingStatuses[job.status]) key = writingStatuses[job.status];
      else if (job.status === "applied" && job.appliedBy) key = job.appliedBy === "rule" ? "aiAutoMoved" : "aiAcceptedMove";
      if (job.writingApplied && job.status !== "written" && job.status !== "undone") labels.push(t("aiWritingApplied"));
      labels.push(t(key));
    }
    return labels;
  }

  function appendUndo(actions, job, onAction, disabled) {
    const undo = fields => onAction("AI_UNDO_QUICK_WRITE", {
      itemId: job.itemId, jobId: job.id, ...(job.batchId && { batchId: job.batchId }), ...(fields && { fields })
    });
    if (job.canUndoOperation || job.canUndoWriting) {
      actions.append(button("aiActivityUndo", () => undo(), { disabled, focusKey: job.id + "-undo-writing" }));
      if (job.undoFields?.length > 1) {
        const parts = disclosure(t("aiActivityUndoParts"), job.id + "-fields");
        const labels = { title: "aiActivityUndoTitle", description: "aiActivityUndoDescription", projectId: "aiActivityUndoProject" };
        for (const field of job.undoFields) {
          if (labels[field]) parts.append(button(labels[field], () => undo([field]), { disabled, focusKey: job.id + "-undo-" + field }));
        }
        actions.append(parts);
      }
    } else if (job.canUndo) {
      actions.append(button("aiUndo", () => onAction("AI_UNDO", { jobId: job.id }), { disabled, focusKey: job.id + "-aiUndo" }));
    }
  }

  function candidateProjects(job, projectFor) {
    return [...new Set([job.targetId, ...(job.alternativeIds || [])])].filter(Boolean).map(projectFor)
      .filter(project => project && !project.archived && project.aiEligible !== false);
  }

  function renderJob(job, { item, projectFor, groupNameFor = () => "", onAction, onProjectChange, selectedProjectId, compact = false,
    disabled = false, onEdit, onManualMove, writingReady = false }) {
    const row = element("article", "ai-job");
    row.dataset.aiJob = job.id;
    const heading = element("div", "ai-job-heading");
    if (!compact) heading.append(element("h3", "ai-job-title", item?.title || job.title || t("itemFallback")));
    heading.append(element("span", "ai-job-status", outcomeLabels(job).join(" · ")));
    row.append(heading);

    const sourceLabel = { saved: "aiSavedReceipt", automatic: "aiSourceAutomatic", retry: "aiSourceRetry", editor: "aiActivityEditor",
      refresh: "aiActivityRefresh" }[job.source] || "aiSourceSelected";
    if (!compact) {
      const metadata = element("p", "ai-meta", t(sourceLabel));
      if (item?.source) metadata.append(" · ", item.source);
      if (job.updatedAt > 0 && Number.isFinite(job.updatedAt)) {
        const date = new Date(job.updatedAt);
        const time = element("time", "", date.toLocaleString(document.documentElement.lang || undefined, {
          dateStyle: "medium", timeStyle: "short"
        }));
        time.dateTime = date.toISOString();
        metadata.append(" · ", time);
      }
      row.append(metadata);
    }
    const targets = job.canApply ? candidateProjects(job, projectFor) : [];
    const classification = job.classificationStatus || job.status;
    const target = job.targetId && projectFor(job.targetId);
    if (target && ["applied", "suggested"].includes(classification)) {
      const label = element("p", "ai-target", t(classification === "applied" ? "aiMovedTo" : "aiSuggestedProject", { name: target.name }));
      const groupName = groupNameFor(target);
      if (groupName) label.append(element("span", "ai-target-group", ` · ${groupName}`));
      row.append(label);
    }
    const quick = job.intent === "quick-write";
    const move = item?.aiWriting?.projectMove;
    if (move?.previousMissing && (move.jobId === job.id || (job.batchId && move.batchId === job.batchId))) {
      row.append(element("p", "ai-meta", t("aiPreviousProjectMissing")));
    }
    const missing = needsText(job);
    if (job.writingCode || missing || (quick && job.code && job.code !== "NO_MATCH")) {
      const reason = writingError(job.writingCode || job.code);
      const xHelp = missing && window.LeafMoorX?.id(item?.url) ? t("xPostHistoryNeedsText") : "";
      row.append(element("p", "ai-meta", [reason, xHelp].filter(Boolean).join(" ")));
    }
    if (job.code && job.code !== job.writingCode && job.code !== "NO_MATCH" &&
        (job.code === "NO_CANDIDATES" || (!quick && !missing && ["failed", "interrupted", "stale"].includes(job.status)))) {
      row.append(element("p", "ai-meta", errorMessage(job.code)));
    }

    const evidence = [];
    const sources = sourceLabels(job.materials);
    if (sources.length) evidence.push(element("p", "ai-meta", sources.join(" · ")));
    if (job.reason) evidence.push(element("p", "ai-reason", job.reason));
    if (job.evidence === "metadata" || job.evidence === "body") {
      const label = t(job.evidence === "body" ? "aiEvidenceBody" : "aiEvidenceMetadata");
      evidence.push(element("p", "ai-meta", job.evidenceText ? t("aiEvidenceMatch", { evidence: label, match: job.evidenceText }) : label));
    }
    if (evidence.length) {
      const details = disclosure(t("aiSourceInfo"), job.id + "-why");
      details.append(...evidence);
      row.append(details);
    }

    const actions = element("div", "ai-actions");
    const addAction = (label, type) => {
      actions.append(button(label, () => onAction(type, { jobId: job.id, itemId: job.itemId }), {
        disabled, focusKey: job.id + "-" + label
      }));
    };
    if (targets.length) {
      const select = element("select", "ai-alternative");
      select.setAttribute("aria-label", t("aiChooseProject"));
      select.dataset.aiFocus = `${job.id}-project`;
      select.disabled = disabled;
      const hasPrimary = targets.some(({ id }) => id === job.targetId);
      if (!hasPrimary) {
        const placeholder = element("option", "", t("aiChooseProject"));
        placeholder.value = "";
        placeholder.disabled = true;
        select.append(placeholder);
      }
      for (const project of targets) {
        const groupName = groupNameFor(project);
        const option = element("option", "", groupName ? `${project.name} · ${groupName}` : project.name);
        option.value = project.id;
        select.append(option);
      }
      select.value = targets.some(({ id }) => id === selectedProjectId) ? selectedProjectId : hasPrimary ? job.targetId : "";
      const apply = button("aiApply", () => onAction("AI_APPLY", { jobId: job.id, projectId: select.value }), {
        primary: true, disabled: disabled || !select.value, focusKey: `${job.id}-aiApply`
      });
      select.addEventListener("change", () => {
        apply.disabled = disabled || !select.value;
        onProjectChange?.(job.id, select.value);
      });
      if (targets.length > 1 || !hasPrimary) actions.append(select);
      actions.append(apply);
    }
    if (onManualMove && classification === "no_match") {
      actions.append(button("manualMove", onManualMove, { primary: true, disabled, focusKey: job.id + "-manual-move" }));
    }
    if (job.canDismiss) addAction("aiDismiss", "AI_DISMISS");
    if (job.canRetry && !missing) addAction("aiRetry", "AI_RETRY");
    if (job.canCancel) addAction("aiCancelJob", "AI_CANCEL");
    appendUndo(actions, job, onAction, disabled);
    if (item && onEdit && (missing || ["failed", "interrupted", "stale", "writing_skipped"].includes(job.status))) {
      const addText = missing && writingReady;
      actions.append(button(addText ? "aiQuickOpenEditor" : "aiQuickEdit", () => onEdit(item, addText), {
        disabled, focusKey: job.id + "-edit"
      }));
    }
    if (actions.childElementCount) row.append(actions);
    return row;
  }

  function renderVideo(job, item, open, act, disabled) {
    const row = element("article", "ai-job");
    row.dataset.aiJob = job.id;
    const heading = element("div", "ai-job-heading");
    heading.append(element("h3", "ai-job-title", item.title || t("itemFallback")),
      element("span", "ai-job-status", t(job.status === "written" ? "aiActivitySaved" :
        job.status === "undone" ? "aiQuickUndone" : isRunning(job) ? "aiRunning" : statuses[job.status] || "aiFailed")));
    row.append(heading, element("p", "ai-meta", [t("aiActivityVideo"), ...sourceLabels({ captions: job.coverage }),
      job.total ? job.completed + "/" + job.total : ""].filter(Boolean).join(" · ")));
    if (job.code === "NO_CAPTION_NOTES") row.append(element("p", "ai-meta", t("aiVideoEmptyNotes")));
    const actions = element("div", "ai-actions");
    actions.append(button(job.canRetry ? "aiActivityVideoRetry" : job.status === "written" ? "aiActivityVideoOpen" : "aiRecordRetryOpen", () => open(item),
      { disabled, focusKey: job.id + "-open" }));
    for (const [can, label, type] of [[job.canCancel, "aiCancelJob", "AI_DEEP_CANCEL"], [job.canUndo, "aiActivityUndo", "AI_DEEP_UNDO"]]) {
      if (can) actions.append(button(label, () => act(type, { itemId: job.itemId, generation: job.generation, jobId: job.id, summaryId: job.summaryId }),
        { disabled, focusKey: job.id + type }));
    }
    if (job.canUndo && job.undoFields?.length > 1) {
      const parts = disclosure(t("aiActivityUndoParts"), job.id + "-video-fields");
      const labels = { title: "aiActivityUndoTitle", description: "aiActivityUndoDescription", videoSummaryId: "aiActivityUndoVideo" };
      for (const field of job.undoFields) {
        if (labels[field]) parts.append(button(labels[field], () => act("AI_DEEP_UNDO", {
          itemId: job.itemId, generation: job.generation, summaryId: job.summaryId, fields: [field]
        }), { disabled, focusKey: job.id + "-undo-" + field }));
      }
      actions.append(parts);
    }
    row.append(actions);
    return row;
  }

  // 重试可能再次计费。在当前记录窗口之上确认，取消后保留筛选和滚动位置。
  function confirmRetry(job) {
    return new Promise(resolve => {
      const dialog = element("dialog", "ai-review-dialog ai-retry-confirm");
      dialog.setAttribute("aria-labelledby", "aiRetryHeading");
      const title = element("h3", "", t("aiActivityRetryTitle"));
      title.id = "aiRetryHeading";
      const note = element("p", "", t("aiActivityRetryCost"));
      if (job?.status === "interrupted" || job?.code === "TIMEOUT" || job?.code === "NETWORK_ERROR") {
        note.append(" " + t("aiActivityRetryWarning"));
      }
      const actions = element("div", "ai-actions");
      actions.append(button("cancel", () => dialog.close()), button("aiRetry", () => dialog.close("retry"), { primary: true }));
      dialog.append(title, note, actions);
      document.body.append(dialog);
      dialog.addEventListener("close", () => { dialog.remove(); resolve(dialog.returnValue === "retry"); }, { once: true });
      dialog.showModal();
    });
  }

  window.LeafMoorAIReview = {
    updateKeys, send, errorMessage, actionMessage, writingError, writingMessage, writingProgress, writingActivity, itemFeedback, writingActivityChanged, writingNotice,
    element, button, replaceContent, disclosure, candidateProjects, renderJob, renderVideo, isRunning, needsAttention, confirmRetry, sourceLabels
  };
})();
