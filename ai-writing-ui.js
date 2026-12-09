(() => {
  const t = (key, vars) => window.LeafMoorI18n.t(key, vars);
  const names = { title: "title", description: "summary" };
  const fields = Object.keys(names);
  const pendingCards = new WeakSet();
  const quickContexts = new WeakMap();
  const expiringFeedback = new Set();
  let feedbackTimer;
  let closeActions;
  const emptySummary = /^\s*(?:(?:暂无摘要|No summary)[.!。！]?)?\s*$/i;
  function display(field, value) {
    const text = String(value ?? "");
    if (field === "title") return text.replace(/[\r\n]/g, "");
    return emptySummary.test(text) ? "" : text.replace(/\r\n?/g, "\n");
  }
  const errors = {
    NO_WRITING_EVIDENCE: "aiManualWritingNoEvidence",
    NO_VISION_MATERIAL: "aiWritingNoVisionMaterial",
    HANDWRITTEN_PROTECTED: "aiWritingHandwrittenProtected",
    NO_USABLE_DRAFT: "aiWritingNoDraft",
    WRITING_UNCHANGED: "aiWritingUnchanged",
    HTTP_ERROR: "aiWritingProviderError",
    WORKER_DISCONNECTED: "aiWritingDisconnected",
    NOT_READY: "aiWritingNotReady",
    CONFIG_CHANGED: "aiWritingConfigChanged",
    CONFLICT: "aiWritingConflict",
    NOT_FOUND: "aiWritingConflict",
    STALE: "aiWritingStale",
    BUSY: "aiWritingBusy"
  };
  function expectedItem(item, generation) {
    const { url, savedAt, source, kind } = item;
    return { url, savedAt, source, kind, generation, ...window.LeafMoorWriting.snapshot(item) };
  }

  function canWritePage(item) {
    return item.kind !== "tabs" && !item.aiExcluded && !item.incognito;
  }

  function xPostSnapshot(item) {
    return item.kind !== "tabs" && item.xPost ? window.LeafMoorX?.normalize(item.xPost, item.url) : null;
  }

  function xPostPreview(item) {
    if (!emptySummary.test(item.description ?? "") || window.LeafMoorWriting?.protects(item, "description")) return "";
    return xPostSnapshot(item)?.text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "") || "";
  }

  function matchesXPost(item, query) {
    const post = xPostSnapshot(item);
    return Boolean(post && [post.text, post.author, post.quote?.text, post.quote?.author]
      .some((text) => text?.toLowerCase().includes(query)));
  }

  function needsXPost(item) {
    return canWritePage(item) && Boolean(window.LeafMoorX?.id(item.url) && !xPostSnapshot(item));
  }

  async function fillXPost(item, generation) {
    try {
      return await chrome.runtime.sendMessage({
        type: "AI_FILL_X_POST", itemId: item.id, expected: expectedItem(item, generation)
      });
    } catch {
      return { success: false, code: "STORAGE_UNAVAILABLE" };
    }
  }

  function canQuickWrite(item, overwriteHandwritten = false) {
    return canWritePage(item) && fields.some((field) => window.LeafMoorWriting.quickWritable(item, field, overwriteHandwritten));
  }

  function hasHandwritten(item) {
    return fields.some(field => window.LeafMoorWriting.handwritten(item, field));
  }

  function planSingle(item, mode, overwrite, canClassify) {
    const classify = canClassify && (mode === "classify" || mode === "both" || mode === "smart" && !item.projectId);
    const writeFields = mode === "classify" ? [] : fields.filter(field => window.LeafMoorWriting.quickWritable(item, field, overwrite));
    return { classify, writeFields };
  }

  function quickLabel(item, canClassify) {
    const { classify, writeFields } = planSingle(item, "smart", false, canClassify);
    if (classify && writeFields.length === 2) return t("aiQuickOrganize");
    if (classify && !writeFields.length) return t("aiQuickClassify");
    if (writeFields.length === 1) {
      const title = writeFields[0] === "title";
      return t(title
        ? (classify ? "aiQuickTitleAndClassify" : "aiQuickTitle")
        : (classify ? "aiQuickSummaryAndClassify" : "aiQuickSummary"));
    }
    if (!writeFields.length) return t("aiQuickAskOverwrite");
    return t(fields.some(field => item.aiWriting?.[field]?.source === "ai") ? "aiQuickRewrite" : "aiQuickWrite");
  }

  function quickPhase(state) {
    if (!state) return "";
    if (state.status === "queued") return "queued";
    if (["preparing", "sent", "answered", "running"].includes(state.status)) return "running";
    const feedback = window.LeafMoorAIReview.itemFeedback(state);
    if (feedback?.attention) return "review";
    if (feedback?.failed || state.canRetry && feedback) return "failed";
    if (feedback?.changed) return "success";
    return "";
  }

  function expireQuickFeedback() {
    clearTimeout(feedbackTimer);
    feedbackTimer = undefined;
    let next = Infinity;
    const now = Date.now();
    for (const control of expiringFeedback) {
      const context = quickContexts.get(control);
      const until = context?.feedbackUntil || 0;
      if (!control.isConnected || until <= now) {
        expiringFeedback.delete(control);
        if (context && control.isConnected) paintQuickControl(control, context);
      } else {
        next = Math.min(next, until);
      }
    }
    if (Number.isFinite(next)) feedbackTimer = setTimeout(expireQuickFeedback, next - now + 10);
  }

  function feedbackLabel(phase, state, retry) {
    if (phase === "queued") return t("aiCardQueued");
    if (phase === "running") return t("aiCardRunning");
    if (phase === "success") return t("aiCardUpdated");
    if (phase === "failed") return t(retry ? "aiCardRetry" : "aiCardFailed");
    if (phase === "review" && state?.classificationStatus === "no_match") return t("aiNoMatch");
    if (phase === "review" && state?.classificationStatus === "suggested") return t("aiCardSuggestion");
    return phase === "review" ? t("aiCardPartial") : "";
  }

  const statusPaths = {
    queued: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
    running: "M12 3a9 9 0 1 1-9 9",
    success: "m4.5 12 5 5 10-10",
    review: "M4 5h16v12H9l-5 4zM8 9h8m-8 4h5",
    failed: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 8v4.5m0 3.5v.1",
    retry: "M4 10a8 8 0 1 1 1 6M4 4.5V10h5.5"
  };

  function createFeedback(control) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "ai-status-icon");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.append(path);
    const chip = node("span", "ai-card-feedback");
    chip.setAttribute("aria-hidden", "true");
    control.append(svg, chip);
    return { path, chip };
  }

  function paintQuickControl(control, context) {
    const { item, available, state, callbacks, submitting } = context;
    const canClassify = callbacks.canClassify === true;
    const canOperate = available && canWritePage(item) && (canClassify || canQuickWrite(item, true));
    let phase = submitting ? "queued" : quickPhase(state);
    if (phase === "success" && !(context.feedbackUntil > Date.now())) phase = "";
    const busy = phase === "queued" || phase === "running";
    const openable = (phase === "review" || phase === "failed") && callbacks.openRecord;
    const retry = phase === "failed" && state.canRetry && available && callbacks.retry;
    const label = feedbackLabel(phase, state, retry);
    const feedback = phase === "failed" || phase === "review" ? window.LeafMoorAIReview.itemFeedback(state) : null;
    const description = feedback?.text?.includes(label) ? feedback.text : [label, feedback?.text].filter(Boolean).join(" · ");
    control.hidden = !busy && !canOperate && !openable && phase !== "success";
    if (control.hidden) phase = "";
    if (phase && control.dataset.aiPhase !== phase) control.dataset.aiPhase = phase;
    else if (!phase && control.dataset.aiPhase) delete control.dataset.aiPhase;
    if (busy) {
      if (control.getAttribute("aria-busy") !== "true") control.setAttribute("aria-busy", "true");
      if (control.getAttribute("aria-disabled") !== "true") control.setAttribute("aria-disabled", "true");
    } else {
      control.removeAttribute("aria-busy");
      control.removeAttribute("aria-disabled");
    }
    if (!control.hidden) {
      const title = phase && phase !== "success" ? description : quickLabel(item, canClassify);
      if (control.title !== title) control.title = title;
      if (control.getAttribute("aria-label") !== title) control.setAttribute("aria-label", title);
    }
    // 图标和短文案共用按钮。完整原因留给悬停说明和读屏名称。
    if (phase && !context.feedback) context.feedback = createFeedback(control);
    if (context.feedback) {
      const { chip, path } = context.feedback;
      const icon = statusPaths[retry ? "retry" : phase];
      const caption = phase === "review" ? t("aiCardReviewShort") : label;
      if (icon && path.getAttribute("d") !== icon) path.setAttribute("d", icon);
      chip.hidden = !phase;
      if (chip.textContent !== caption) chip.textContent = caption;
    }
  }

  function updateQuickActions(card, item, available, state = null, callbacks = {}) {
    const control = card.querySelector(".ai-quick-write");
    if (!control) return;
    const previous = quickContexts.get(control);
    const context = previous?.item.id === item.id ? previous : { feedback: previous?.feedback };
    const changed = state?.id !== context.state?.id || state?.status !== context.state?.status ||
      state?.updatedAt !== context.state?.updatedAt;
    Object.assign(context, { item, available, callbacks, state });
    if (changed && quickPhase(state) === "success") {
      const now = Date.now();
      context.feedbackUntil = Math.min(state.updatedAt || now, now) + 3000;
    } else if (quickPhase(state) !== "success") {
      context.feedbackUntil = 0;
    }
    quickContexts.set(control, context);
    paintQuickControl(control, context);
    if (changed && context.feedbackUntil > Date.now()) {
      expiringFeedback.add(control);
      if (!feedbackTimer) expireQuickFeedback();
    }
  }

  function requestQuickWrite(item, generation, overwriteHandwritten, mode) {
    return window.LeafMoorAIReview.send("AI_QUICK_WRITE", {
      itemId: item.id, expected: expectedItem(item, generation), mode,
      ...(overwriteHandwritten && { overwriteHandwritten: true })
    });
  }

  async function confirmOverwrite() {
    const result = await window.LeafMoorDialog.confirm({
      title: t("aiQuickWrite"), confirmText: t("aiBulkWriteConfirm"),
      fields: [{ name: "overwriteHandwritten", type: "checkbox", label: t("aiOverwriteHandwritten") }],
      renderExtra(_, { inputs, setSaving }) {
        const option = inputs.overwriteHandwritten;
        option.classList.add("ai-overwrite-handwritten");
        setSaving(true);
        option.addEventListener("change", () => setSaving(!option.checked));
      }
    });
    return result?.ok && result.values.overwriteHandwritten === true;
  }

  async function runQuickAction(event, item, generation, report, loadDialog) {
    const control = event.target.closest(".ai-quick-write");
    if (!control || control.hidden || pendingCards.has(control)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.detail > 0) control.blur();
    const context = quickContexts.get(control);
    const phase = quickPhase(context?.state);
    if (control.getAttribute("aria-busy") === "true") return;
    if (phase === "review" || phase === "failed") {
      const { state, callbacks } = context;
      if (phase === "failed" && state.canRetry && context.available && callbacks.retry) {
        pendingCards.add(control);
        context.submitting = true;
        paintQuickControl(control, context);
        try { await callbacks.retry(state.id, item.id); }
        finally {
          pendingCards.delete(control);
          context.submitting = false;
          if (quickContexts.get(control) === context) paintQuickControl(control, context);
        }
        return;
      }
      if (callbacks.openRecord) { callbacks.openRecord(item.id); return; }
    }
    await submitQuickAction(control, item, generation, report, loadDialog, "smart");
  }

  async function submitQuickAction(control, item, generation, report, loadDialog, mode, overwrite = false, canClassify = undefined) {
    if (pendingCards.has(control) || control.getAttribute("aria-busy") === "true") return;
    const context = quickContexts.get(control);
    const canRoute = canClassify ?? (context?.callbacks?.canClassify === true);
    const planned = planSingle(item, mode, overwrite, canRoute);
    pendingCards.add(control);
    try {
      if (!planned.classify && !planned.writeFields.length) {
        if (mode === "classify" || !canQuickWrite(item, true)) return;
        try { await loadDialog?.(); }
        catch { await report("AI_QUICK_WRITE", { success: false, code: "STORAGE_UNAVAILABLE" }); return; }
        if (!window.LeafMoorDialog || !await confirmOverwrite() || !control.isConnected) return;
        overwrite = true;
      }
      if (context) {
        context.submitting = true;
        paintQuickControl(control, context);
      } else {
        control.setAttribute("aria-busy", "true");
      }
      const result = await requestQuickWrite(item, generation, overwrite, mode);
      await report("AI_QUICK_WRITE", result, { itemId: item.id, jobId: result?.jobId, classify: planned.classify });
    } finally {
      pendingCards.delete(control);
      if (context && quickContexts.get(control) === context) {
        context.submitting = false;
        paintQuickControl(control, context);
      } else if (!context) {
        control.removeAttribute("aria-busy");
      }
    }
  }

  function openActions(item, anchor, generation, report, callbacks = {}, ready = false, loadDialog) {
    closeActions?.();
    const menu = node("div", "ai-quick-menu");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", t("aiCardActions"));
    const control = anchor.closest(".card, .item, #readingSpot")?.querySelector(".ai-quick-write") || anchor;
    const bounds = anchor.getBoundingClientRect();
    const abort = new AbortController();
    const close = (restoreFocus = false) => {
      menu.remove();
      abort.abort();
      closeActions = null;
      if (restoreFocus && anchor.isConnected && !anchor.hidden) anchor.focus({ preventScroll: true });
    };
    closeActions = close;
    const add = (key, action) => {
      const choice = node("button", "ai-quick-menu-button", t(key));
      choice.type = "button";
      choice.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        close(event.detail === 0);
        try { await action(); }
        catch { await report("AI_QUICK_WRITE", { success: false, code: "STORAGE_UNAVAILABLE" }); }
      });
      menu.append(choice);
      return choice;
    };
    const canClassify = callbacks.canClassify === true;
    if (ready && canWritePage(item)) {
      const overwrite = document.createElement("input");
      overwrite.type = "checkbox";
      const commands = [];
      for (const [mode, key] of [["write", "aiCardWriteOnly"], ["classify", "aiCardClassifyOnly"], ["both", "aiCardWriteAndClassify"]]) {
        if ((mode === "write" || mode === "both") && !canQuickWrite(item, true)) continue;
        if (mode !== "write" && !canClassify) continue;
        const choice = add(key, () => submitQuickAction(control, item, generation, report, loadDialog, mode,
          mode !== "classify" && overwrite.checked, canClassify));
        choice.disabled = control.getAttribute("aria-busy") === "true" || pendingCards.has(control);
        commands.push([mode, choice]);
      }
      if (hasHandwritten(item) && commands.some(([mode]) => mode !== "classify")) {
        const option = node("label", "ai-quick-menu-option");
        option.append(overwrite, t("aiOverwriteHandwritten"));
        menu.append(option);
        const update = () => {
          for (const [mode, choice] of commands) {
            const plan = planSingle(item, mode, overwrite.checked, canClassify);
            choice.disabled = control.getAttribute("aria-busy") === "true" || pendingCards.has(control) ||
              mode !== "classify" && !plan.writeFields.length;
          }
        };
        overwrite.addEventListener("change", update);
        update();
      }
    } else if (callbacks.openSettings) {
      add("aiCardOpenSettings", callbacks.openSettings);
    }
    if (callbacks.openRecord) add("aiCardOpenRecord", () => callbacks.openRecord(item.id));
    if (!menu.childElementCount) { close(); return; }
    document.body.append(menu);
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const left = Math.min(Math.max(bounds.right - menu.offsetWidth, 8), Math.max(8, width - menu.offsetWidth - 8));
    const opensBelow = bounds.bottom + menu.offsetHeight + 6 <= height - 8;
    const top = opensBelow ? bounds.bottom + 6 : Math.max(8, bounds.top - menu.offsetHeight - 6);
    const originX = Math.max(0, Math.min(menu.offsetWidth, (bounds.left + bounds.right) / 2 - left));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.transformOrigin = `${originX}px ${opensBelow ? "top" : "bottom"}`;
    const options = { signal: abort.signal };
    document.addEventListener("pointerdown", (event) => {
      if (!menu.contains(event.target)) close();
    }, { ...options, capture: true });
    menu.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }, options);
    menu.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !menu.contains(event.relatedTarget)) close();
    }, options);
    window.addEventListener("resize", () => close(), options);
    window.addEventListener("scroll", (event) => {
      if (menu.contains(event.target)) return;
      const next = anchor.getBoundingClientRect();
      if (!anchor.isConnected || next.top !== bounds.top || next.left !== bounds.left) close();
    }, { ...options, capture: true });
    menu.querySelector("button:not(:disabled), input")?.focus({ preventScroll: true });
  }

    function node(tag, className, text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text;
    return element;
  }

  function button(action, label, onClick, field) {
    const control = node("button", "lod-cover-btn is-plain", t(label));
    control.type = "button";
    control.dataset.writingAction = action;
    if (field) control.dataset.writingField = field;
    control.addEventListener("click", onClick);
    return control;
  }

  function original(item, field) {
    if (typeof item?.aiWriting?.[field]?.original !== "string") return null;
    return window.LeafMoorWriting.original(item, field);
  }

  function renderEditor(mount, { inputs, isOpen, setSaving, coverChanged }, initialItem, fieldDefinitions, canDraft, generation, {
    openWriting = false, ready, visionReady = false
  } = {}) {
    let item = initialItem;
    let draft = null;
    let pending = false;
    const rows = new Map();
    const staged = new Map();
    const available = fields.filter(field => inputs[field]);
    const snapshot = xPostSnapshot(item);
    const xSupported = Boolean(snapshot || needsXPost(item));
    canDraft = canDraft && canWritePage(item);
    if (!canDraft && !xSupported && !available.some(field => original(item, field) !== null)) return null;
    const baselines = new Map(fieldDefinitions.map(field => [field.name, field]));
    for (const field of fieldDefinitions) field.value = inputs[field.name].value;
    const valueOf = field => inputs[field].value.trim();
    const dirty = field => valueOf(field) !== baselines.get(field).value.trim();
    const locallyEdited = field => dirty(field) && staged.get(field)?.value !== valueOf(field);
    const canReplace = (field, action) => !locallyEdited(field) || overwrite.checked ||
      (action === "adopt" && draft?.replaceLocal?.[field] === valueOf(field));
    const localHandwriting = field => locallyEdited(field) || window.LeafMoorWriting.handwritten(item, field);

    const wrapper = node("section", "lod-writing");
    const toolbar = node("div", "lod-writing-toolbar");
    const comparison = node("div", "lod-writing-comparison");
    const options = node("details", "lod-writing-consent");
    const drafts = node("div", "lod-writing-drafts");
    const status = node("p", "lod-writing-status");
    status.setAttribute("role", "status");
    comparison.hidden = true;
    comparison.id = "lod-writing-comparison";
    options.hidden = !canDraft || ready === false;
    options.open = canDraft && ready !== false && openWriting;
    options.id = "lod-writing-consent";
    drafts.hidden = true;

    const compare = button("compare", "aiWritingCompare", () => {
      comparison.hidden = !comparison.hidden;
      compare.setAttribute("aria-expanded", String(!comparison.hidden));
    });
    compare.setAttribute("aria-controls", comparison.id);
    compare.setAttribute("aria-expanded", "false");
    const ask = button("preview", "aiWritingDraft", generateDraft);
    ask.hidden = !canDraft || ready === false;
    const settings = node("a", "lod-cover-btn is-plain", t("aiWritingOpenSettings"));
    settings.href = "ai-settings.html";
    settings.target = "_blank";
    settings.rel = "noopener";
    settings.hidden = !canDraft || ready !== false;

    const excerptLabel = node("label", "lod-field lod-writing-excerpt");
    const excerptInput = node("textarea", "lod-textarea");
    excerptInput.rows = 2;
    excerptInput.maxLength = 6000;
    excerptInput.placeholder = t("aiWritingExcerptHint");
    excerptInput.autocomplete = "off";
    excerptLabel.append(node("span", "lod-field-label", t("aiWritingExcerpt")), excerptInput);

    const optionsLabel = node("summary", "", t("aiWritingOptions"));
    const visionLabel = node("label", "lod-field-check", t("aiForceVision"));
    const vision = node("input");
    vision.type = "checkbox";
    visionLabel.prepend(vision);
    visionLabel.hidden = !visionReady;
    const overwriteLabel = node("label", "lod-field-check lod-writing-overwrite");
    const overwrite = node("input", "ai-overwrite-handwritten");
    overwrite.type = "checkbox";
    overwriteLabel.append(overwrite, node("span", "", t("aiOverwriteHandwritten")));
    options.append(optionsLabel, excerptLabel, visionLabel, overwriteLabel);

    const undo = button("undo", "aiQuickUndo", undoWriting);
    const undoNote = node("p", "lod-writing-note", t("aiWritingUndoImmediate"));
    const snapshotControls = xSupported ? renderXPost({
      item, snapshot, canDraft: canDraft && ready !== false, generation, isOpen,
      setPending, useExcerpt(text) {
        if (pending || excerptInput.value) return;
        options.open = true;
        excerptInput.value = text.slice(0, excerptInput.maxLength);
        updateControls();
        excerptInput.focus();
      }
    }) : null;
    if (snapshotControls) wrapper.append(snapshotControls.section);
    toolbar.append(ask, compare, settings);
    wrapper.append(toolbar, comparison, options, status, drafts);
    if (window.LeafMoorDeepUI) {
      const video = node("div", "lod-video-summary");
      wrapper.append(video);
      window.LeafMoorDeepUI.mount(video, item, generation, {
        editor: true, canStart: () => !pending && !available.some(dirty) && !coverChanged(),
        onFieldsChanged(saved) {
          if (!isOpen() || saved.id !== item.id) return;
          for (const field of available) takeSavedField(saved, field);
          item = { ...item, videoSummaryId: saved.videoSummaryId, originalMetadata: saved.originalMetadata };
          draft = null;
          paint();
        }
      });
    }
    mount.append(wrapper);

    function row(panel, field, label, value, action, actionLabel) {
      const box = node("div", "lod-writing-field");
      const history = node("dl", "lod-writing-values");
      const live = node("dd");
      const candidate = node("dd", "", display(field, value) || t("aiWritingEmpty"));
      history.append(node("dt", "", t("aiWritingCurrent")), live, node("dt", "", t(label)), candidate);
      const control = button(action, actionLabel, () => stage(control), field);
      const note = node("p", "lod-writing-note", t("aiWritingUnsaved"));
      const actions = node("div", "lod-writing-toolbar");
      actions.append(control);
      const copy = action === "adopt" ? button("copy", "aiWritingCopyDraft", () => copyDraft(candidate), field) : null;
      if (copy) {
        copy.hidden = draft.expiresAt > Date.now();
        actions.append(copy);
      }
      box.append(node("h3", "", t(names[field])), history, actions, note);
      panel.append(box);
      rows.set(control, { field, live, note, copy, value: display(field, value), original: value, action });
    }

    const adoptAll = button("adopt-all", "aiWritingAdoptAll", () => {
      const hadFocus = document.activeElement === adoptAll;
      for (const [control, row] of rows) {
        if (row.action === "adopt" && !control.disabled) stage(control);
      }
      if (hadFocus) mount.closest(".lod-panel")?.querySelector(".lod-ok")?.focus({ preventScroll: true });
    });
    function paint() {
      comparison.replaceChildren();
      drafts.replaceChildren();
      rows.clear();
      const undoable = Boolean(window.LeafMoorWriting.quickWriteId(item));
      ask.textContent = t(draft ? "aiWritingRegenerate" : "aiWritingDraft");
      compare.hidden = !undoable && !available.some(field => original(item, field) !== null);
      for (const field of available) {
        if (original(item, field) !== null) row(comparison, field,
          item.aiWriting[field].origin === "previous" ? "aiWritingPrevious" : "aiWritingOriginal",
          window.LeafMoorWriting.restoreValue(item, field), "restore", field === "title" ? "aiWritingRestoreTitle" : "aiWritingRestoreSummary");
        const proposed = draft?.values?.[field];
        if (typeof proposed === "string" && proposed.trim() && display(field, proposed).trim() !== baselines.get(field).value.trim()) {
          row(drafts, field, "aiWritingProposed", proposed, "adopt", field === "title" ? "aiWritingAdoptTitle" : "aiWritingAdoptSummary");
        }
      }
      if (undoable) comparison.append(undoNote, undo);
      drafts.hidden = !drafts.childElementCount;
      if (!drafts.hidden) {
        if (drafts.childElementCount > 1) drafts.prepend(adoptAll);
        const materials = window.LeafMoorAIReview.sourceLabels?.(draft.materials) || [];
        if (materials.length) drafts.append(node("p", "lod-writing-note", materials.join(" · ")));
      }
      updateControls();
    }

    function updateControls() {
      overwriteLabel.hidden = !available.some(localHandwriting);
      if (overwriteLabel.hidden) overwrite.checked = false;
      overwrite.disabled = pending;
      ask.disabled = pending;
      undo.disabled = pending;
      excerptInput.readOnly = pending;
      vision.disabled = pending;
      snapshotControls?.setDisabled(pending, Boolean(excerptInput.value));
      for (const [control, { field, live, note, copy, value, action }] of rows) {
        const protectedEdit = !canReplace(field, action);
        const expired = action === "adopt" && draft.expiresAt <= Date.now();
        const alreadyStaged = valueOf(field) === value.trim() &&
          (action === "restore" || staged.get(field)?.token === draft.token);
        if (copy) copy.hidden = !expired;
        live.textContent = inputs[field].value || t("aiWritingEmpty");
        note.hidden = !protectedEdit;
        control.disabled = pending || protectedEdit || alreadyStaged || expired;
      }
      adoptAll.disabled = ![...rows].some(([control, row]) => row.action === "adopt" && !control.disabled);
    }

    for (const field of available) inputs[field].addEventListener("input", updateControls);
    overwrite.addEventListener("change", updateControls);
    excerptInput.addEventListener("input", updateControls);
    paint();

    async function send(type, payload) {
      try { return await chrome.runtime.sendMessage({ type, itemId: item.id, ...payload }); }
      catch { return { code: "WORKER_DISCONNECTED" }; }
    }

    function explain(result) {
      return Object.hasOwn(errors, result?.code) ? t(errors[result.code]) :
        window.LeafMoorAIReview.errorMessage(result?.code || result?.error);
    }

    function setPending(value, writing = false) {
      pending = value;
      drafts.setAttribute("aria-busy", String(value));
      if (writing) setSaving(value);
      updateControls();
    }

    async function generateDraft() {
      if (pending) return;
      if (!overwrite.checked && available.every(field => localHandwriting(field))) {
        options.open = true;
        status.textContent = t("aiWritingHandwrittenProtected");
        return;
      }
      const hadFocus = document.activeElement === ask;
      const excerpt = excerptInput.value.trim();
      const forceVision = vision.checked;
      const overwriteThisDraft = overwrite.checked;
      const replaceLocal = overwriteThisDraft ? Object.fromEntries(available.map(field => [field, valueOf(field)])) : {};
      setPending(true);
      status.textContent = t("aiWritingGenerating");
      const result = await send("AI_WRITE_PREVIEW", {
        expected: expectedItem(item, generation), allowPublicFetch: !excerpt, ...(excerpt && { excerpt }),
        fields: available.filter(field => overwriteThisDraft || !localHandwriting(field)),
        overwriteHandwritten: overwriteThisDraft, forceVision
      });
      vision.checked = false;
      overwrite.checked = false;
      if (!isOpen()) return;
      setPending(false);
      snapshotControls?.setPost(result?.xPost);
      if (hadFocus && (document.activeElement === ask || document.activeElement === document.body)) ask.focus({ preventScroll: true });
      if (!result?.success || !result.token) {
        if (result?.code === "NO_WRITING_EVIDENCE" || result?.code === "NO_VISION_MATERIAL") options.open = true;
        if (result?.code === "NOT_READY") settings.hidden = false;
        const message = result?.code === "STALE" ? t("aiWritingConflict") :
          xSupported && result?.code === "NO_WRITING_EVIDENCE" ? t("xPostDraftNeedsText") : explain(result);
        status.textContent = draft ? `${message} ${t("aiWritingPreviousDraftKept")}` : message;
        return;
      }
      draft = { token: result.token, values: result.draft, expiresAt: result.expiresAt, materials: result.materials, replaceLocal };
      options.open = false;
      paint();
      let resultKey = drafts.hidden ? "aiWritingNoChanges" : "aiWritingReady";
      if (!drafts.hidden && !draft.values.description && !window.LeafMoorWriting.handwritten(item, "description")) {
        resultKey = xSupported ? "xPostTitleOnly" : "aiWritingTitleOnly";
      }
      status.textContent = t(resultKey);
    }

    async function undoWriting() {
      const batchId = window.LeafMoorWriting.quickWriteId(item);
      if (pending || !batchId) return;
      setPending(true, true);
      const result = await send("AI_UNDO_QUICK_WRITE", { batchId, fields: available, includeFields: true });
      if (!isOpen()) return;
      setPending(false, true);
      if (result?.item) {
        for (const field of available) {
          if (result.fields?.includes(field)) takeSavedField(result.item, field);
        }
        draft = null;
        paint();
        if (!undo.isConnected) {
          const fallback = !compare.hidden ? compare : !ask.hidden ? ask : settings;
          fallback.focus({ preventScroll: true });
        }
      }
      status.textContent = window.LeafMoorAIReview.writingMessage("AI_UNDO_QUICK_WRITE", result);
    }

    async function copyDraft(candidate) {
      try {
        await navigator.clipboard.writeText(candidate.textContent);
        status.textContent = t("aiWritingCopiedDraft");
      } catch {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(candidate);
        selection?.removeAllRanges();
        selection?.addRange(range);
        status.textContent = t("aiWritingCopySelection");
      }
    }

    function takeSavedField(saved, field) {
      const preserveInput = locallyEdited(field);
      const editedFlag = field + "Edited";
      item = {
        ...item, [field]: saved[field], [editedFlag]: saved[editedFlag],
        aiWriting: { ...item.aiWriting, [field]: saved.aiWriting?.[field] }
      };
      staged.delete(field);
      const baseline = baselines.get(field);
      baseline.value = display(field, item[field]);
      if (!preserveInput) inputs[field].value = baseline.value;
    }

    function stage(control) {
      if (control.disabled || pending) return;
      const hadFocus = document.activeElement === control;
      const { field, value, original, action } = rows.get(control);
      if (action === "adopt" && draft.expiresAt <= Date.now()) {
        updateControls();
        status.textContent = t("aiWritingStale");
        return;
      }
      inputs[field].value = value;
      staged.set(field, { value: value.trim(), original, action, ...(action === "adopt" && { token: draft.token }) });
      updateControls();
      status.textContent = t("aiWritingStaged");
      if (hadFocus) inputs[field].focus({ preventScroll: true });
    }

    function save(values, originalCover) {
      const current = available.map(field => ({ field, value: String(values[field] ?? "").trim() }))
        .filter(({ field, value }) => value !== baselines.get(field).value.trim());
      if (!current.some(({ field }) => staged.has(field))) return null;
      return saveChoices(values, originalCover, current);
    }

    async function saveChoices(values, originalCover, current) {
      const tokens = {};
      const restore = {};
      const patch = {};
      for (const { field, value } of current) {
        const entry = staged.get(field);
        if (entry?.value === value && entry.action === "adopt") tokens[field] = entry.token;
        else if (entry?.value === value && entry.action === "restore") restore[field] = entry.original;
        else if (field !== "title" || value) patch[field] = value;
      }
      const cover = typeof values.cover === "string" && values.cover !== originalCover ? values.cover : undefined;
      const result = await send("AI_WRITE_ADOPT", {
        expected: expectedItem(item, generation), fields: Object.keys(tokens),
        edits: { tokens, restore, patch, ...(cover !== undefined && { cover, expectedImage: originalCover }) }
      });
      if (isOpen() && !result?.success) {
        if (result?.code === "STALE" && Object.keys(tokens).length && draft && Object.values(tokens).includes(draft.token)) {
          draft.expiresAt = 0;
          updateControls();
        }
        status.textContent = result?.code === "STALE" && !Object.keys(tokens).length ? t("aiWritingConflict") : explain(result);
      }
      return result;
    }

    return { save };
  }

  function renderXPost({ item, snapshot, canDraft, generation, isOpen, setPending, useExcerpt }) {
    let post = snapshot;
    const section = node("div", "lod-x-post");
    const details = node("details");
    const summary = node("summary", "", t("xPostView"));
    const content = node("div", "lod-x-post-content");
    const status = node("p", "lod-x-post-status");
    status.setAttribute("role", "status");
    const useText = button("use-x-post", "xPostUseExcerpt", () => useExcerpt(window.LeafMoorX.text(post)));
    const fill = button("fill-x-post", "xPostFill", async () => {
      if (fill.disabled || fill.hidden) return;
      const hadFocus = document.activeElement === fill;
      setPending(true);
      status.textContent = t("xPostFilling");
      const result = await fillXPost(item, generation);
      if (!isOpen()) return;
      setPending(false);
      if (!result?.success || !setPost(result.xPost)) {
        const code = result?.code;
        status.textContent = code === "AI_EXCLUDED" ? t("aiReviewExcluded")
          : code === "STALE" ? t("aiWritingConflict")
          : code === "BUSY" ? t("xPostBusy")
          : code === "X_POST_UNAVAILABLE" ? t("xPostUnavailable") : t("aiReviewStorage");
        return;
      }
      details.open = true;
      if (hadFocus && (document.activeElement === fill || document.activeElement === document.body)) {
        summary.focus({ preventScroll: true });
      }
      status.textContent = t(result.added ? "xPostFilled" : "xPostAlreadySaved");
    });
    fill.title = t("xPostFillHelp");
    details.append(summary, content);
    section.append(details, fill, status);
    paint();

    function setPost(candidate) {
      const next = window.LeafMoorX.normalize(candidate, item.url);
      if (!next) return false;
      if (!post) {
        post = next;
        paint();
      }
      return true;
    }

    function paint() {
      details.hidden = !post;
      fill.hidden = Boolean(post);
      if (!post) return;
      if (post.text) content.append(node("p", "lod-x-post-body", post.text));
      if (post.author || post.publishedAt) {
        const meta = node("p", "lod-writing-note", post.author);
        if (post.publishedAt) {
          const time = node("time", "", post.publishedAt);
          time.dateTime = post.publishedAt;
          const timestamp = Date.parse(post.publishedAt);
          if (Number.isFinite(timestamp)) {
            const withTime = post.publishedAt.includes("T");
            time.textContent = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
              dateStyle: "medium", ...(withTime ? { timeStyle: "short" } : { timeZone: "UTC" })
            }).format(timestamp);
          }
          if (post.author) meta.append(" · ");
          meta.append(time);
        }
        content.prepend(meta);
      }
      if (post.quote?.text) {
        const quote = node("blockquote", "lod-x-post-quote");
        quote.append(node("p", "lod-writing-note",
          post.quote.author ? t("xPostQuoteBy", { author: post.quote.author }) : t("xPostQuote")),
        node("p", "lod-x-post-body", post.quote.text));
        content.append(quote);
      }
      if (canDraft) content.append(useText);
    }

    return {
      section,
      setPost,
      setDisabled(pending, hasExcerpt) {
        fill.disabled = pending;
        useText.disabled = pending || hasExcerpt;
        useText.title = hasExcerpt ? t("xPostKeepExcerpt") : "";
      }
    };
  }

  window.LeafMoorWritingUI = {
    canQuickWrite, updateQuickActions, runQuickAction, openActions, renderEditor,
    xPostPreview, matchesXPost, needsXPost, fillXPost
  };
})();
