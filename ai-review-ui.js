(function () {
  const t = (key, vars) => window.LaterOnI18n.t(key, vars);
  const updateKeys = ["laterOnAIRevision", "laterOnAIJobs", "laterOnAIJobBatches"];
  const statuses = {
    queued: "aiQueued", running: "aiRunning", suggested: "aiSuggested", applied: "aiApplied",
    no_match: "aiNoMatch", failed: "aiFailed", interrupted: "aiInterrupted", stale: "aiStale",
    dismissed: "aiDismissed", canceled: "aiCanceled", undone: "aiUndone"
  };
  const errors = {
    NOT_READY: "aiReviewNotReady", CONFIG_CHANGED: "aiReviewConfigChanged", AI_EXCLUDED: "aiReviewExcluded",
    STALE: "aiReviewConflict", CONFLICT: "aiReviewConflict", NOT_FOUND: "aiReviewConflict",
    TIMEOUT: "aiReviewTimeout", NETWORK_ERROR: "aiReviewNetwork", AUTH_ERROR: "aiReviewAuth",
    RATE_LIMIT: "aiReviewRateLimit", HTTP_ERROR: "aiReviewNetwork", INVALID_RESPONSE: "aiReviewInvalidResponse",
    STORAGE_UNAVAILABLE: "aiReviewStorage", NO_CANDIDATES: "aiReviewNoProjects"
  };
  const actionMessages = {
    AI_APPLY: "aiApplied", AI_DISMISS: "aiDismissed", AI_RETRY: "aiQueued", AI_UNDO: "aiUndone",
    AI_CANCEL: "aiCancelResult", AI_APPLY_BULK: "aiBulkResult"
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

  function renderJob(job, { item, projectFor, onAction, onProjectChange, selectedProjectId, compact = false, disabled = false }) {
    const row = element("article", "ai-job");
    row.dataset.aiJob = job.id;
    const heading = element("div", "ai-job-heading");
    if (!compact) heading.append(element("h3", "ai-job-title", item?.title || job.title || t("itemFallback")));
    let statusKey = Object.hasOwn(statuses, job.status) ? statuses[job.status] : "aiFailed";
    if (job.status === "applied" && job.appliedBy) statusKey = job.appliedBy === "rule" ? "aiAutoMoved" : "aiAcceptedMove";
    heading.append(element("span", "ai-job-status", t(statusKey)));
    row.append(heading);

    const sourceLabel = job.source === "automatic" ? "aiSourceAutomatic" : job.source === "retry" ? "aiSourceRetry" : "aiSourceSelected";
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
    if (job.code && (job.code === "NO_CANDIDATES" || ["failed", "interrupted", "stale"].includes(job.status))) {
      row.append(element("p", "ai-meta", errorMessage(job.code)));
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
    if (job.canDismiss) addAction("aiDismiss", "AI_DISMISS");
    if (job.canRetry) addAction("aiRetry", "AI_RETRY");
    if (job.canUndo) addAction("aiUndo", "AI_UNDO");
    if (job.canCancel) addAction("aiCancelJob", "AI_CANCEL");
    if (actions.childElementCount) row.append(actions);
    return row;
  }

  window.LaterOnAIReview = { updateKeys, send, errorMessage, actionMessage, element, button, replaceContent, candidateProjects, renderJob };
})();
