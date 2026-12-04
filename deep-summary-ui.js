(() => {
  const mounts = new WeakMap();
  const activeStates = new Set(["queued", "sent", "applying"]);
  const copy = {
    start: ["深入总结", "Summarize in depth"],
    inspect: ["正在读取字幕…", "Reading captions…"],
    confirm: ["开始总结", "Start summary"],
    cancel: ["取消", "Cancel"],
    retry: ["重试剩余步骤", "Retry remaining steps"],
    undo: ["撤销深入总结", "Undo deep summary"],
    points: ["视频要点", "Video highlights"],
    overwrite: ["本次允许覆盖手写标题和摘要", "Allow overwriting handwritten titles and summaries this time"],
    full: ["根据可用字幕整理", "Based on available captions"],
    partial: ["仅有部分字幕，以下要点来自可读取的片段。", "These highlights cover the caption segments available."],
    sampled: ["字幕较长，以下要点来自全片抽样。", "The captions were sampled across the video."],
    queued: ["等待处理", "Waiting to run"],
    applying: ["正在保存要点…", "Saving highlights…"],
    written: ["视频要点已保存。", "Video highlights saved."],
    undone: ["已撤销深入总结。", "Deep summary undone."],
    interrupted: ["请求已中断，服务商可能已经计费。", "The request was interrupted and may have been billed."],
    canceled: ["已取消。发出的请求可能计费。", "Canceled. A sent request may still be billed."],
    noCaptions: ["没有读到可用字幕。可在原视频打开字幕或文字记录后重试。", "No captions were available. Open captions or the transcript in the video and try again."],
    noNotes: ["字幕中没有提取到可用要点。换一份字幕后可重新总结。", "No useful points could be extracted from these captions. Try another caption track before starting a new summary."],
    busy: ["另一条视频正在深入总结。", "Another video is being summarized."],
    limit: ["本次剩余请求额度不足。", "This run has insufficient requests remaining."],
    seekFailed: ["暂时无法跳转到该时间点。", "Could not jump to that timestamp."],
    saveFirst: ["请先保存编辑内容。", "Save your edits first."],
    editorCommit: ["深入总结会直接保存要点和可更新的文案。关闭编辑窗口不会取消已启动的总结。",
      "Deep summaries save highlights and eligible text immediately. Closing the editor does not cancel a running summary."],
    failed: ["深入总结失败。", "Could not complete the deep summary."]
  };

  const english = () => document.documentElement.lang.toLowerCase().startsWith("en");
  const t = key => copy[key]?.[english() ? 1 : 0] || "";
  const send = (type, payload) => window.LeafMoorAIReview.send(type, payload);

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  function button(label, action, callback) {
    const element = make("button", "lod-cover-btn is-plain", label);
    element.type = "button";
    element.dataset.deepAction = action;
    element.addEventListener("click", callback);
    return element;
  }

  function message(result, defaultKey = "failed") {
    const key = {
      NO_CAPTIONS: "noCaptions", NO_CAPTION_NOTES: "noNotes", BUSY: "busy", REQUEST_LIMIT: "limit", INTERRUPTED: "interrupted",
      SEEK_FAILED: "seekFailed", SEEK_UNAVAILABLE: "seekFailed"
    }[result?.code];
    return key ? t(key) : result?.code
      ? window.LeafMoorAIReview?.writingError(result.code) || t(defaultKey) : t(defaultKey);
  }

  function formatTime(seconds) {
    const duration = Math.floor(seconds);
    const end = String(duration % 60).padStart(2, "0");
    const minutes = Math.floor(duration / 60);
    if (minutes < 60) return minutes + ":" + end;
    return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") + ":" + end;
  }

  function unmount(host) {
    const state = mounts.get(host);
    if (!state) return;
    clearTimeout(state.timer);
    if (state.tips) state.tips.clear("video");
    mounts.delete(host);
    host.replaceChildren();
  }

  function mount(host, item, generation, { editor = false, canStart, onFieldsChanged } = {}) {
    const present = mounts.get(host);
    if (present?.itemId === item.id && present.generation === generation && present.url === item.url &&
        present.summaryId === item.videoSummaryId) return;
    unmount(host);
    if ((item.kind === "tabs" || !window.LeafMoorAIReview?.send) ||
        !(window.LeafMoorYouTube?.videoId(item.url) || window.LeafMoorBili?.videoId(item.url))) {
      host.hidden = true;
      return;
    }
    const state = { itemId: item.id, generation, url: item.url, summaryId: item.videoSummaryId };
    if (!editor && host.id === "detailVideoNotes") state.tips = window.LeafMoorContextHints;
    const target = { itemId: item.id, generation };
    mounts.set(host, state);
    const section = make("section", "lod-deep");
    const notesArea = make("div", "lod-deep-notes");
    const controls = make("div", "lod-deep-controls");
    const status = make("p", "lod-deep-status");
    status.setAttribute("role", "status");
    section.append(notesArea, controls, status);
    const tipHost = state.tips && make("div", "context-tip-slot video-context-tip");
    if (tipHost) {
      tipHost.hidden = true;
      section.append(tipHost);
    }
    host.hidden = true;
    host.replaceChildren(section);
    let details;
    let renderedRecord;
    let current;
    let busy = false;

    const mounted = () => mounts.get(host) === state;
    const report = text => { status.textContent = text; };

    function renderNotes(record, summaryId) {
      const signature = record ? summaryId || JSON.stringify(record) : "";
      if (signature === renderedRecord) return;
      renderedRecord = signature;
      const wasOpen = details?.open;
      notesArea.replaceChildren();
      if (!record) { details = null; return; }
      details = make("details", "lod-deep-toggle");
      details.open = Boolean(wasOpen);
      const summary = make("summary", "lod-deep-title", t("points"));
      const coverage = make("p", "lod-deep-coverage", t(record.coverage));
      const list = make("ul", "lod-deep-list");
      for (const point of record.highlights) {
        const row = make("li");
        const time = button(formatTime(point.start), "seek", async () => {
          time.disabled = true;
          const result = await send("AI_DEEP_SEEK", { ...target, sourceRef: point.sourceRef, summaryId });
          if (mounted()) {
            time.disabled = false;
            if (!result?.success) report(t("seekFailed"));
          }
        });
        time.classList.add("lod-deep-time");
        row.append(time, make("span", "", point.text));
        list.append(row);
      }
      details.append(summary, coverage, list);
      notesArea.append(details);
    }

    async function poll() {
      if (!mounted() || !host.isConnected) return;
      const result = await send("AI_DEEP_STATUS", target);
      if (!mounted()) return;
      const job = result?.job;
      if (!result?.success || !job || !activeStates.has(job.status)) {
        await load();
        return;
      }
      current = { ...current, job };
      paint();
    }

    function paint() {
      clearTimeout(state.timer);
      const job = current?.job;
      const inProgress = activeStates.has(job?.status);
      const focusedAction = controls.contains(document.activeElement) && document.activeElement.dataset.deepAction;
      controls.replaceChildren();
      renderNotes(current?.record, current?.summaryId);
      host.hidden = !current?.ready && !current?.record && !job;
      if (inProgress) {
        controls.append(button(t("cancel"), "cancel", () => control("AI_DEEP_CANCEL")));
        report(job.status === "queued" && !job.completed ? t("queued") : job.status === "applying" ? t("applying") :
          english() ? `Summarizing ${job.completed}/${job.total}` : `正在总结 ${job.completed}/${job.total}`);
        state.timer = setTimeout(poll, 1200);
      } else {
        if (current?.ready) controls.append(button(t("start"), "prepare", prepare));
        if (job?.canRetry && current?.ready) controls.append(button(t("retry"), "retry", retry));
        if (current?.canUndo) controls.append(button(t("undo"), "undo", undo));
        if (job?.status === "failed") report(message(job));
        else if (job?.status && copy[job.status]) report(t(job.status));
        else report("");
      }
      if (focusedAction) {
        const next = controls.querySelector('[data-deep-action="' + focusedAction + '"]') || controls.querySelector("button");
        next?.focus({ preventScroll: true });
      }
      if (state.tips && current?.captionsAvailable && current.ready && !current.record && !job) {
        state.tips.show("video", tipHost, () => controls.querySelector('[data-deep-action="prepare"]'));
      } else {
        state.tips?.clear("video");
      }
    }

    async function load() {
      const includeCaptionAvailability = state.tips && await state.tips.wants("video");
      if (!mounted()) return;
      const result = await send("AI_DEEP_GET", { ...target, ...(editor && { includeFields: true }),
        ...(includeCaptionAvailability && { includeCaptionAvailability: true }) });
      if (!mounted()) return;
      if (result?.success) {
        current = result;
        if (current.record || current.job) state.tips?.complete("video");
        if (editor && result.item && result.item.videoSummaryId !== state.summaryId) {
          state.summaryId = result.item.videoSummaryId;
          onFieldsChanged?.(result.item);
        }
        paint();
      } else if (current) {
        paint();
        report(message(result));
      }
    }

    function ask(requests, coverage, handwritten, action) {
      if (!mounted()) return;
      controls.replaceChildren();
      const confirmation = make("div", "lod-deep-confirm");
      const estimate = english() ? `Up to ${requests} model requests. Your provider may charge for them.`
        : `最多发送 ${requests} 次模型请求，服务商可能计费。`;
      confirmation.append(make("p", "lod-deep-coverage", estimate));
      if (coverage && coverage !== "full") confirmation.append(make("p", "lod-deep-coverage", t(coverage)));
      if (editor) confirmation.append(make("p", "lod-deep-coverage", t("editorCommit")));
      const check = make("input");
      check.type = "checkbox";
      if (handwritten) {
        const label = make("label", "lod-deep-check");
        label.append(check, document.createTextNode(t("overwrite")));
        confirmation.append(label);
      }
      confirmation.append(
        button(t("cancel"), "dismiss", paint),
        button(t("confirm"), "confirm", () => action(check.checked))
      );
      controls.append(confirmation);
      confirmation.querySelector("[data-deep-action=dismiss]").focus({ preventScroll: true });
    }

    async function prepare() {
      if (busy) return;
      if (editor && canStart && !canStart()) { report(t("saveFirst")); return; }
      window.LeafMoorContextHints?.complete("video");
      busy = true;
      report(t("inspect"));
      try {
        const result = await send("AI_DEEP_PREPARE", target);
        if (!mounted()) return;
        if (!result?.success) { report(message(result)); return; }
        report("");
        ask(result.requests, result.coverage, result.hasHandwritten, overwriteHandwritten =>
          runAction("AI_DEEP_START", { approval: result.approval, overwriteHandwritten }));
      } finally {
        busy = false;
      }
    }

    async function runAction(type, args) {
      if (busy) return;
      busy = true;
      try {
        const result = await send(type, { ...target, ...args });
        await load();
        if (mounted() && !result?.success) report(message(result));
      } finally {
        busy = false;
      }
    }

    function control(type) {
      if (!current?.job) return;
      return runAction(type, { jobId: current.job.id });
    }

    function retry() {
      const job = current?.job;
      if (job?.canRetry) ask(job.total - job.completed, null, false, () => control("AI_DEEP_RETRY"));
    }

    function undo() {
      return runAction("AI_DEEP_UNDO", { summaryId: current?.summaryId });
    }

    void load();
  }

  window.LeafMoorDeepUI = { mount, unmount };
})();
