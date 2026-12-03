(() => {
  const t = (key, vars) => window.LeafMoorI18n.t(key, vars);
  const names = { title: "title", description: "summary" };
  const fields = Object.keys(names);
  const pendingCards = new WeakSet();
  const emptySummary = /^\s*(?:(?:暂无摘要|No summary)[.!。！]?)?\s*$/i;
  function display(field, value) {
    const text = String(value ?? "");
    if (field === "title") return text.replace(/[\r\n]/g, "");
    return emptySummary.test(text) ? "" : text.replace(/\r\n?/g, "\n");
  }
  const errors = {
    NO_WRITING_EVIDENCE: "aiManualWritingNoEvidence",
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

  function updateQuickActions(card, item, available) {
    const quick = card.querySelector(".ai-quick-write");
    if (!quick) return;
    quick.hidden = !available || !canQuickWrite(item, true);
    if (quick.hidden) return;
    const rewritten = fields.some(field => item.aiWriting?.[field]?.source === "ai");
    const label = t(rewritten ? "aiQuickRewrite" : "aiQuickWrite");
    if (quick.title !== label) {
      quick.title = label;
      quick.setAttribute("aria-label", label);
    }
  }

  function requestQuickWrite(item, generation, overwriteHandwritten) {
    return window.LeafMoorAIReview.send("AI_QUICK_WRITE", {
      itemId: item.id, expected: expectedItem(item, generation), ...(overwriteHandwritten && { overwriteHandwritten: true })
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
    // 鼠标点击已被 Tab 聚焦的按钮时，浏览器可能继续保留键盘焦点样式。
    if (event.detail > 0) control.blur();
    if (control.hidden || pendingCards.has(control)) return;
    pendingCards.add(control);
    control.setAttribute("aria-busy", "true");
    try {
      const overwrite = !canQuickWrite(item);
      if (overwrite) {
        if (!canQuickWrite(item, true)) return;
        await loadDialog?.();
        if (!await confirmOverwrite() || !control.isConnected) return;
      }
      await report("AI_QUICK_WRITE", await requestQuickWrite(item, generation, overwrite));
    } finally {
      pendingCards.delete(control);
      control.removeAttribute("aria-busy");
    }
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

  function renderEditor(mount, { inputs, isOpen, setSaving, coverChanged }, initialItem, fields, canDraft, generation, openWriting = false, report, visionReady = false) {
    let item = initialItem;
    let draft = null;
    let pending = false;
    const shown = new Map();
    const available = Object.keys(names).filter((field) => inputs[field]);
    const snapshot = xPostSnapshot(item);
    const xSupported = Boolean(snapshot || needsXPost(item));
    canDraft = canDraft && canWritePage(item);
    if (!canDraft && !xSupported && !available.some((field) => original(item, field) !== null)) return;
    const baselines = new Map(fields.map((field) => [field.name, field]));
    for (const field of fields) field.value = inputs[field.name].value;
    const dirty = (field) => inputs[field].value.trim() !== baselines.get(field).value.trim();

    const wrapper = node("section", "lod-writing");
    const toolbar = node("div", "lod-writing-toolbar");
    const comparison = node("div", "lod-writing-comparison");
    const consent = node("details", "lod-writing-consent");
    const drafts = node("div", "lod-writing-drafts");
    const status = node("p", "lod-writing-status");
    status.setAttribute("role", "status");
    comparison.hidden = true;
    comparison.id = "lod-writing-comparison";
    consent.hidden = !canDraft;
    consent.open = canDraft && openWriting;
    consent.id = "lod-writing-consent";
    drafts.hidden = true;

    const compare = button("compare", "aiWritingCompare", () => {
      comparison.hidden = !comparison.hidden;
      compare.setAttribute("aria-expanded", String(!comparison.hidden));
    });
    compare.setAttribute("aria-controls", comparison.id);
    compare.setAttribute("aria-expanded", "false");
    const ask = button("preview", "aiWritingDraft", generateDraft);
    ask.hidden = !canDraft;

    const excerptLabel = node("label", "lod-field lod-writing-excerpt");
    const excerptInput = node("textarea", "lod-textarea");
    excerptInput.rows = 2;
    excerptInput.maxLength = 6000;
    excerptInput.placeholder = t("aiWritingExcerptHint");
    excerptInput.autocomplete = "off";
    excerptLabel.append(node("span", "lod-field-label", t("aiWritingExcerpt")), excerptInput);

    const optionsLabel = node("summary", "", t("aiWritingExcerpt"));
    const visionLabel = node("label", "lod-field-check", t("aiForceVision"));
    const vision = node("input");
    vision.type = "checkbox";
    visionLabel.prepend(vision);
    visionLabel.hidden = !visionReady;
    const overwriteLabel = node("label", "lod-field-check lod-writing-overwrite");
    const overwriteInput = node("input", "ai-overwrite-handwritten");
    overwriteInput.type = "checkbox";
    overwriteLabel.append(overwriteInput, node("span", "", t("aiOverwriteHandwritten")));
    const overwrite = button("overwrite", "aiWritingApplyDirect", overwriteWriting);
    overwriteInput.addEventListener("change", updateRows);
    consent.append(optionsLabel, excerptLabel, visionLabel, overwriteLabel, overwrite);

    const undo = button("undo", "aiQuickUndo", undoWriting);
    const snapshotControls = xSupported ? renderXPost({
      item, snapshot, canDraft, generation, isOpen,
      setPending, useExcerpt(text) {
        if (pending || excerptInput.value) return;
        consent.open = true;
        excerptInput.value = text.slice(0, excerptInput.maxLength);
        updateSourceControls();
        excerptInput.focus();
      }
    }) : null;
    if (snapshotControls) wrapper.append(snapshotControls.section);
    toolbar.append(compare, ask);
    wrapper.append(toolbar, comparison, consent, status, drafts);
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
      history.append(node("dt", "", t("aiWritingCurrent")), live,
        node("dt", "", t(label)), node("dd", "", display(field, value) || t("aiWritingEmpty")));
      const control = button(action, actionLabel, () => saveField(action, field), field);
      const note = node("p", "lod-writing-note", t("aiWritingUnsaved"));
      box.append(node("h3", "", t(names[field])), history, control, note);
      panel.append(box);
      shown.set(control, { field, live, note, value, action });
    }

    function paint() {
      const active = document.activeElement?.dataset;
      const activeAction = active?.writingAction;
      const activeField = active?.writingField;
      comparison.replaceChildren();
      drafts.replaceChildren();
      shown.clear();
      const undoable = Boolean(window.LeafMoorWriting.quickWriteId(item));
      compare.hidden = !undoable && !available.some((field) => original(item, field) !== null);
      const hasManuscript = Boolean(report && hasHandwritten(item));
      optionsLabel.textContent = t(hasManuscript || visionReady ? "aiWritingOptions" : "aiWritingExcerpt");
      overwriteLabel.hidden = overwrite.hidden = !hasManuscript;
      const overwriteAvailable = !overwriteLabel.hidden && !excerptInput.value.trim();
      if (!overwriteAvailable) overwriteInput.checked = false;
      for (const field of available) {
        const value = original(item, field);
        if (value !== null) row(comparison, field,
          item.aiWriting[field].origin === "previous" ? "aiWritingPrevious" : "aiWritingOriginal",
          window.LeafMoorWriting.restoreValue(item, field), "restore", field === "title" ? "aiWritingRestoreTitle" : "aiWritingRestoreSummary");
        const proposed = draft?.values?.[field];
        if (typeof proposed === "string" && proposed.trim() && display(field, proposed).trim() !== baselines.get(field).value.trim()) row(drafts, field,
          "aiWritingProposed", proposed, "adopt", field === "title" ? "aiWritingAdoptTitle" : "aiWritingAdoptSummary");
      }
      if (undoable) comparison.append(undo);
      drafts.hidden = !drafts.childElementCount;
      updateRows();
      if (activeAction === "adopt" || activeAction === "restore") {
        const replacement = [...shown.keys()].find((control) =>
          !control.disabled && control.dataset.writingAction === activeAction && control.dataset.writingField === activeField);
        (replacement || (!compare.hidden ? compare : ask)).focus({ preventScroll: true });
      }
    }

    function updateRows() {
      overwriteInput.disabled = pending || Boolean(excerptInput.value.trim()) || available.some(dirty);
      if (overwriteInput.disabled && !pending) overwriteInput.checked = false;
      overwrite.disabled = overwriteInput.disabled || !overwriteInput.checked;
      undo.disabled = pending;
      for (const [control, { field, live, note, value, action }] of shown) {
        const editing = dirty(field);
        const current = inputs[field].value;
        live.textContent = current || t("aiWritingEmpty");
        note.hidden = !editing;
        control.disabled = pending || editing || (action === "restore" && current === display(field, value));
      }
    }

    for (const field of available) inputs[field].addEventListener("input", updateRows);
    paint();

    async function send(type, payload) {
      try { return await chrome.runtime.sendMessage({ type, itemId: item.id, ...payload }); }
      catch { return { code: "WORKER_DISCONNECTED" }; }
    }

    function explain(result) {
      return Object.hasOwn(errors, result?.code)
        ? t(errors[result.code])
        : window.LeafMoorAIReview.errorMessage(result?.code || result?.error);
    }

    function updateSourceControls() {
      excerptInput.readOnly = pending;
      vision.disabled = pending;
      snapshotControls?.setDisabled(pending, Boolean(excerptInput.value));
      updateRows();
    }
    excerptInput.addEventListener("input", updateSourceControls);

    function setPending(value, writing = false) {
      pending = value;
      drafts.setAttribute("aria-busy", String(value));
      ask.disabled = value;
      if (writing) setSaving(value);
      updateSourceControls();
    }

    async function generateDraft() {
      if (pending) return;
      draft = null;
      paint();
      setPending(true);
      status.textContent = t("aiWritingGenerating");
      const excerpt = excerptInput.value.trim();
      const result = await send("AI_WRITE_PREVIEW", {
        expected: expectedItem(item, generation), allowPublicFetch: !excerpt, ...(excerpt && { excerpt }),
        ...(vision.checked && { forceVision: true })
      });
      vision.checked = false;
      if (!isOpen()) return;
      setPending(false);
      snapshotControls?.setPost(result?.xPost);
      if (!result?.success || !result.token) {
        if (result?.code === "NO_WRITING_EVIDENCE") consent.open = true;
        status.textContent = result?.code === "STALE" ? t("aiWritingConflict")
          : xSupported && result?.code === "NO_WRITING_EVIDENCE" ? t("xPostDraftNeedsText") : explain(result);
        return;
      }
      draft = { token: result.token, values: { ...result.draft } };
      consent.open = false;
      paint();
      let resultKey = drafts.hidden ? "aiWritingNoChanges" : "aiWritingReady";
      if (!drafts.hidden && !draft.values.description) resultKey = xSupported ? "xPostTitleOnly" : "aiWritingTitleOnly";
      status.textContent = t(resultKey);
      ([...drafts.querySelectorAll("button")].find((control) => !control.disabled) || ask).focus();
    }

    async function overwriteWriting() {
      if (overwrite.disabled) return;
      if (coverChanged()) {
        status.textContent = t("aiWritingSaveEditsFirst");
        return;
      }
      overwriteInput.checked = false;
      setPending(true, true);
      const result = await requestQuickWrite(item, generation, true);
      if (isOpen()) {
        setPending(false, true);
        if (result?.queued && !coverChanged() && !available.some(dirty)) window.LeafMoorDialog.close();
        else status.textContent = window.LeafMoorAIReview.writingMessage("AI_QUICK_WRITE", result);
      }
      if (result?.queued) await report("AI_QUICK_WRITE", result);
    }

    async function undoWriting() {
      const batchId = window.LeafMoorWriting.quickWriteId(item);
      if (pending || !batchId) return;
      setPending(true, true);
      const result = await send("AI_UNDO_QUICK_WRITE", { batchId, includeFields: true });
      if (!isOpen()) return;
      setPending(false, true);
      if (result?.item) {
        for (const field of result.fields) takeSavedField(result.item, field);
        draft = null;
        paint();
        if (!undo.isConnected) compare.focus({ preventScroll: true });
      }
      status.textContent = window.LeafMoorAIReview.writingMessage("AI_UNDO_QUICK_WRITE", result);
    }

    function takeSavedField(saved, field) {
      const preserveInput = dirty(field);
      const editedFlag = field + "Edited";
      item = {
        ...item, [field]: saved[field], [editedFlag]: saved[editedFlag],
        aiWriting: { ...item.aiWriting, [field]: saved.aiWriting?.[field] }
      };
      const baseline = baselines.get(field);
      baseline.value = display(field, item[field]);
      if (!preserveInput) inputs[field].value = baseline.value;
    }

    async function saveField(action, field) {
      if (pending || dirty(field)) return;
      const adopting = action === "adopt";
      const approval = adopting ? { token: draft.token } : { expected: {
        ...expectedItem(item, generation),
        original: { [field]: original(item, field) }
      } };
      setPending(true, true);
      const result = await send(adopting ? "AI_WRITE_ADOPT" : "AI_WRITE_RESTORE", { fields: [field], ...approval });
      if (!isOpen()) return;
      setPending(false, true);
      if (!result?.success || !result.fields?.includes(field) || !result.item) {
        if (adopting && result?.code === "STALE") {
          draft = null;
          paint();
          ask.focus({ preventScroll: true });
        }
        status.textContent = !adopting && result?.code === "STALE" ? t("aiWritingConflict") : explain(result);
        return;
      }
      takeSavedField(result.item, field);
      if (adopting) delete draft.values[field];
      paint();
      status.textContent = t(adopting ? "aiWritingAdopted" : "aiWritingRestored");
    }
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
    canQuickWrite, updateQuickActions, runQuickAction, renderEditor,
    xPostPreview, matchesXPost, needsXPost, fillXPost
  };
})();
