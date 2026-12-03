(function () {
  const t = (key, vars) => window.LeafMoorI18n.t(key, vars);
  const updateKeys = ["leafMoorAIRevision", "leafMoorAIJobs", "leafMoorAIJobBatches"];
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
    if (type === "AI_UNDO_QUICK_WRITE") return t("aiQuickUndoResult", result);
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
    const { total, done, applied, failed, skipped, canceled, undone, needsText } = batch;
    if (done < total) return t(total === 1 ? "aiQuickWritingPage" : "aiQuickWritingPages", batch);
    const counts = [];
    if (total === 1) {
      if (applied && needsText) return t("aiQuickSummaryNeedsText");
      counts.push(t(applied ? "aiWritingApplied" : undone ? "aiQuickUndone" : failed ? "aiQuickFailed" : canceled ? "aiCanceled" : "aiWritingSkipped"));
    } else {
      if (applied) counts.push(t(applied === 1 ? "aiQuickUpdatedPage" : "aiQuickUpdatedPages", batch));
      if (failed) counts.push(t("aiQuickFailedPages", batch));
      if (skipped) counts.push(t("aiQuickSkippedPages", batch));
      if (canceled) counts.push(t("aiQuickCanceledPages", batch));
      if (undone) counts.push(t("aiQuickUndonePages", batch));
    }
    if (needsText) counts.push(t(total === 1 ? "aiQuickOneNeedsText" : "aiQuickPagesNeedText", batch));
    return counts.join(" · ") || t("aiQuickWritingFinished");
  }

  function writingNotice(activity, progress, message, entry) {
    let watchedBatchId = null;
    let timer;
    function show(text) {
      clearTimeout(timer);
      message.textContent = text;
      activity.hidden = !text && !progress.textContent;
      timer = setTimeout(() => {
        message.textContent = "";
        activity.hidden = !progress.textContent;
      }, 3200);
    }
    function update(batch) {
      const running = batch && batch.done < batch.total;
      const text = running ? writingActivity(batch) : "";
      if (progress.textContent !== text) progress.textContent = text;
      entry.hidden = !batch;
      if (running) watchedBatchId = batch.id;
      else if (batch?.id === watchedBatchId) {
        watchedBatchId = null;
        show(writingActivity(batch));
      }
      activity.hidden = !progress.textContent && !message.textContent;
    }
    function report(type, result) {
      if (result?.queued) watchedBatchId = result.batchId;
      show(writingMessage(type, result));
    }
    return { update, show, report };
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
    for (const node of container.querySelectorAll("details")) {
      const replacement = nodes.find((entry) => entry.dataset.aiJob === node.closest("[data-ai-job]")?.dataset.aiJob)
        ?.querySelector("details");
      if (replacement) replacement.open = node.open;
    }
    container.replaceChildren(...nodes);
    if (!active) return;
    const matching = [...container.querySelectorAll("[data-ai-focus]")].find((node) => node.dataset.aiFocus === active && !node.disabled);
    (matching || focusFallback)?.focus({ preventScroll: true });
  }

  function candidateProjects(job, projectFor) {
    return [...new Set([job.targetId, ...(job.alternativeIds || [])])].filter(Boolean).map(projectFor)
      .filter((project) => project && !project.archived && project.aiEligible !== false);
  }

  function renderJob(job, { item, projectFor, onAction, onProjectChange, selectedProjectId, compact = false, disabled = false, onEdit, onManualMove, writingReady = false }) {
    const row = element("article", "ai-job");
    row.dataset.aiJob = job.id;
    const heading = element("div", "ai-job-heading");
    if (!compact) heading.append(element("h3", "ai-job-title", item?.title || job.title || t("itemFallback")));
    let statusKey = Object.hasOwn(statuses, job.status) ? statuses[job.status] : "aiFailed";
    const quick = job.intent === "quick-write";
    if (quick && Object.hasOwn(writingStatuses, job.status)) statusKey = writingStatuses[job.status];
    else if (job.status === "applied" && job.appliedBy) statusKey = job.appliedBy === "rule" ? "aiAutoMoved" : "aiAcceptedMove";
    heading.append(element("span", "ai-job-status", t(statusKey)));
    row.append(heading);

    const sourceLabel = quick ? "aiQuickSource" : job.source === "automatic" ? "aiSourceAutomatic" : job.source === "retry" ? "aiSourceRetry" : "aiSourceSelected";
    if (!compact) {
      const metadata = element("p", "ai-meta", t(sourceLabel));
      if (item?.source) metadata.append(" · ", item.source);
      if (job.updatedAt > 0 && Number.isFinite(job.updatedAt)) {
        const date = new Date(job.updatedAt);
        const time = element("time", "", new Intl.DateTimeFormat(document.documentElement.lang, {
          dateStyle: "medium", timeStyle: "short"
        }).format(date));
        time.dateTime = date.toISOString();
        metadata.append(" · ", time);
      }
      row.append(metadata);
    }

    const targets = job.canApply ? candidateProjects(job, projectFor) : [];
    const target = job.targetId && projectFor(job.targetId);
    if (target) {
      const label = job.status === "applied" ? "aiMovedTo" : "aiSuggestedProject";
      row.append(element("p", "ai-target", t(label, { name: target.name })));
    }
    const needsText = ["NO_WRITING_EVIDENCE", "NO_USABLE_DRAFT", "SUMMARY_NEEDS_TEXT"].includes(job.code);
    if (quick && job.code) {
      const message = writingError(job.code);
      const xHelp = (job.code === "NO_WRITING_EVIDENCE" || job.code === "SUMMARY_NEEDS_TEXT") &&
        window.LeafMoorX?.id(item?.url) ? t("xPostHistoryNeedsText") : "";
      row.append(element("p", "ai-meta", [message, xHelp].filter(Boolean).join(" ")));
    } else if (job.code && (job.code === "NO_CANDIDATES" || ["failed", "interrupted", "stale"].includes(job.status))) {
      row.append(element("p", "ai-meta", errorMessage(job.code)));
    }
    if (!quick && job.status === "writing_skipped" && job.code === "NO_WRITING_EVIDENCE") {
      row.append(element("p", "ai-meta", t("aiWritingNoEvidence")));
    }
    if (job.writingApplied && job.status !== "written" && !(quick && job.status === "undone")) {
      row.append(element("p", "ai-meta", t("aiWritingApplied")));
    }

    const details = [];
    if (compact) details.push(element("p", "ai-meta", t(sourceLabel)));
    if (job.reason) details.push(element("p", "ai-reason", job.reason));
    if (job.evidence === "metadata" || job.evidence === "body") {
      const evidence = t(job.evidence === "body" ? "aiEvidenceBody" : "aiEvidenceMetadata");
      const note = job.evidenceText ? t("aiEvidenceMatch", { evidence, match: job.evidenceText }) : evidence;
      details.push(element("p", "ai-meta", note));
    }
    if (compact && details.length > 1) {
      const disclosure = element("details", "ai-details");
      const summary = element("summary", "", t("aiWhy"));
      summary.dataset.aiFocus = `${job.id}-why`;
      disclosure.append(summary, ...details);
      row.append(disclosure);
    } else if (!compact) row.append(...details);

    const actions = element("div", "ai-actions");
    const addAction = (label, type) => {
      actions.append(button(label, () => onAction(type, { jobId: job.id }), {
        disabled, focusKey: `${job.id}-${label}`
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
        const option = element("option", "", project.name);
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
    if (onManualMove && job.status === "no_match") {
      actions.append(button("manualMove", onManualMove, {
        primary: true, disabled, focusKey: `${job.id}-manual-move`
      }));
    }
    if (job.canDismiss) addAction("aiDismiss", "AI_DISMISS");
    if (job.canRetry) addAction("aiRetry", "AI_RETRY");
    if (job.canUndo) addAction("aiUndo", "AI_UNDO");
    if (job.canCancel) addAction("aiCancelJob", "AI_CANCEL");
    if (quick && job.canUndoWriting) actions.append(button("aiQuickUndo", () => onAction("AI_UNDO_QUICK_WRITE", {
      itemId: job.itemId, batchId: job.batchId
    }), { disabled, focusKey: `${job.id}-undo-writing` }));
    if (quick && item && onEdit && (needsText || ["failed", "interrupted", "stale", "writing_skipped"].includes(job.status))) {
      const addText = needsText && writingReady;
      actions.append(button(addText ? "aiQuickOpenEditor" : "aiQuickEdit", () => onEdit(item, addText), {
        disabled, focusKey: `${job.id}-edit`
      }));
    }
    if (actions.childElementCount) row.append(actions);
    return row;
  }

  window.LeafMoorAIReview = {
    updateKeys, send, errorMessage, actionMessage, writingError, writingMessage, writingProgress, writingActivity, writingActivityChanged, writingNotice,
    element, button, replaceContent, candidateProjects, renderJob
  };
})();
