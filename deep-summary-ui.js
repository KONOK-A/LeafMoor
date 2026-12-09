(() => {
  const mounts = new WeakMap();
  const activeStates = new Set(["queued", "sent", "applying"]);
  const copy = {
    start: ["深入总结", "Summarize video"],
    inspect: ["正在读取字幕…", "Reading captions…"],
    confirm: ["开始总结", "Start"],
    cancel: ["取消", "Cancel"],
    retry: ["继续未完成步骤", "Resume remaining steps"],
    undo: ["撤销视频要点", "Undo highlights"],
    points: ["视频要点", "Video highlights"],
    overwrite: ["这次允许覆盖手写标题和摘要", "Allow overwriting my title & summary this time"],
    full: ["整理自完整字幕", "Based on full captions"],
    partial: ["只读到了部分字幕，要点仅覆盖这部分片段。", "Only part of the captions was available."],
    sampled: ["视频较长，要点按全片抽样整理。", "Long video — highlights sampled across the transcript."],
    queued: ["排队中…", "Queued…"],
    applying: ["正在保存要点…", "Saving highlights…"],
    written: ["视频要点已存好。", "Highlights saved."],
    undone: ["已撤销视频要点。", "Highlights undone."],
    interrupted: ["总结中断了，已发出的请求可能计费。", "Interrupted — sent requests may still be billed."],
    canceled: ["已取消，之前发出的请求可能计费。", "Canceled. Requests already sent may still be billed."],
    noCaptions: ["没读到可用字幕。打开原视频开启字幕或文稿后再试。", "No captions found. Open the video with captions or transcript enabled, then retry."],
    noNotes: ["这段字幕里没提炼出有效要点，换条字幕轨道再试吧。", "Couldn’t pull clear highlights from these captions. Try another track."],
    busy: ["另一条视频正在总结中。", "Another video is already being summarized."],
    limit: ["这次剩余请求次数不够了。", "Not enough requests left in this run."],
    seekFailed: ["暂时没法跳到这个时间点。", "Couldn’t jump to that timestamp."],
    saveFirst: ["请先保存编辑框里的改动。", "Save your edits first."],
    editorCommit: ["总结完会自动保存要点和可更新的文案；关掉编辑窗口也不会中断。",
      "Saves highlights and eligible text automatically when done. Closing the editor won’t stop it."],
    failed: ["总结没成功，请重试。", "Couldn’t finish summarizing."]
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
      const estimate = english() ? `Up to ${requests} model requests (provider charges may apply).`
        : `最多发 ${requests} 次模型请求，服务商可能计费。`;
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
