(() => {
  "use strict";

  const KEY = "leafMoorRefreshBatch";
  const generationKey = "leafMoorCollectionGeneration";
  const copies = {
    title: ["刷新收藏信息", "Refresh bookmarks"],
    confirm: ["开始刷新", "Start refresh"],
    missing: ["仅补全缺失资料", "Only fill missing information"],
    rewrite: ["刷新后使用 AI 重新拟写", "Draft with AI after refresh"],
    background: ["必要时允许后台打开网页", "Allow opening pages in the background when needed"],
    overwrite: ["本次允许覆盖手写内容", "Allow replacing handwritten text this time"],
    free: ["原始资料会更新，手写、已采用的 AI 文案和自定义封面会保留。", "Original page information is updated. Handwritten and accepted AI text and custom covers are preserved."],
    progress: ["已处理 {done}/{total} 篇", "{done}/{total} processed"],
    selected: ["本次可刷新 {refreshable}/{selected} 篇。", "{refreshable} of {selected} selected pages can be refreshed."],
    budget: ["最多 {writing} 次模型请求，最多 {vision} 篇可能使用图片。", "Up to {writing} model requests. Up to {vision} pages may use images."],
    zero: ["本次不会请求模型。", "This refresh uses zero model requests."],
    finishing: ["正在准备拟写任务", "Preparing drafting jobs"],
    complete: ["更新 {updated} · 跳过 {skipped} · 失败 {failed}", "{updated} updated · {skipped} skipped · {failed} failed"],
    canceled: ["取消 {canceled}", "{canceled} canceled"],
    writing: ["已加入 AI 拟写 {writing} 篇，可在拟写记录查看。", "{writing} queued for AI drafting. Follow progress in drafting history."],
    writingError: ["资料已处理，AI 拟写未加入队列。", "Refresh finished. AI drafting could not be queued."],
    failures: ["查看失败原因", "Show failed pages"],
    unavailable: ["未读到有效资料，可打开原页后重试", "No usable information. Open the page and retry."],
    redirect: ["跳转后无法确认是同一网页，已保留原收藏", "Could not verify the redirected page. The bookmark was preserved."],
    paused: ["旧版暂停了后台开页，点「重试失败」即可继续", "The previous version paused background tabs. Retry failed pages to continue."],
    cancel: ["取消刷新", "Cancel refresh"],
    retry: ["重试失败", "Retry failed pages"],
    undo: ["撤销刷新", "Undo refresh"],
    undoDone: ["已撤销 {undone} 篇的更新。", "Updates undone on {undone} pages."],
    undoBlocked: ["这些资料后来又改过，或仍有 AI 拟写需要先撤销。", "The information changed again or AI edits need to be undone first."],
    history: ["刷新记录", "Refresh history"],
    hide: ["收起", "Hide"],
    busy: ["已有一批收藏正在刷新。", "A bookmark refresh is already running."],
    stale: ["收藏已变化，请重新选择要刷新的网页。", "The collection changed. Select the pages again."],
    configChanged: ["模型配置已变化，请重新确认刷新。", "The model configuration changed. Confirm the refresh again."],
    noPages: ["所选内容中没有可刷新的网页。", "The selection contains no pages to refresh."],
    error: ["刷新操作未完成，请重试。", "The refresh request could not be completed."]
  };

  function t(key, values = {}) {
    return copies[key][document.documentElement.lang.startsWith("en") ? 1 : 0]
      .replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
  }

  function errorMessage(result) {
    const key = { BUSY: "busy", STALE: "stale", CONFIG_CHANGED: "configChanged" }[result?.error];
    return t(key || "error");
  }

  async function send(type, fields = {}) {
    try {
      return await chrome.runtime.sendMessage({ type, ...fields });
    } catch {
      return null;
    }
  }

  function showNotice(message) {
    return globalThis.LeafMoorDialog?.alert({ title: t("title"), message });
  }

  async function open(ids, generation) {
    const dialog = globalThis.LeafMoorDialog;
    if (!dialog) return null;
    const preview = await send("REFRESH_PREVIEW", { ids, generation });
    if (!preview?.ok) { await showNotice(errorMessage(preview)); return null; }
    if (!preview.refreshable) { await showNotice(t("noPages")); return null; }
    const fields = ["onlyMissing", "background"].map(name => ({ name, type: "checkbox", label: t(name === "onlyMissing" ? "missing" : name) }));
    if (preview.writing) fields.splice(1, 0, { name: "rewrite", type: "checkbox", label: t("rewrite") },
      { name: "overwrite", type: "checkbox", label: t("overwrite") });
    const message = [t("selected", preview), t("free")].join("\n");
    const result = await dialog.confirm({
      title: t("title"), message: [message, t("zero")].join("\n"), confirmText: t("confirm"), fields,
      renderExtra(_, { inputs, setCopy }) {
        if (!inputs.rewrite || !inputs.overwrite) return;
        const overwriteField = inputs.overwrite.closest("label");
        const update = () => {
          inputs.overwrite.disabled = !inputs.rewrite.checked;
          overwriteField.style.display = inputs.rewrite.checked ? "" : "none";
          if (!inputs.rewrite.checked) inputs.overwrite.checked = false;
          setCopy({ title: t("title"), message: [message, inputs.rewrite.checked ? t("budget", preview) : t("zero")].join("\n") });
        };
        inputs.rewrite.addEventListener("change", update);
        update();
      }
    });
    if (!result?.ok) return null;
    const { onlyMissing, rewrite, overwrite, background } = result.values || {};
    const started = await send("REFRESH_START", {
      ids, generation: preview.generation, revision: preview.revision, onlyMissing: onlyMissing === true,
      rewrite: rewrite === true, overwriteHandwritten: overwrite === true, allowBackgroundTabs: background === true
    });
    if (!started?.ok) await showNotice(errorMessage(started));
    return started;
  }

  function button(key, onClick) {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "ai-history-link";
    element.textContent = t(key);
    element.addEventListener("click", onClick);
    return element;
  }

  function attach(container, getItems) {
    if (!container || container.dataset.refreshAttached === "true") return;
    container.dataset.refreshAttached = "true";
    container.classList.add("refresh-activity", "ai-writing-activity");
    container.hidden = true;
    const details = document.createElement("div");
    details.className = "ai-writing-notices";
    const line = document.createElement("p");
    line.className = "refresh-status";
    line.setAttribute("role", "status");
    const progress = document.createElement("progress");
    progress.className = "refresh-progress";
    progress.setAttribute("aria-label", t("title"));
    const actions = document.createElement("div");
    actions.className = "refresh-actions";
    let batch;
    let trace = "";
    let expanded = false;
    let busy = false;
    let serial = 0;
    let timer;
    let notice = "";

    const history = button("history", () => {
      expanded = !expanded;
      clearTimeout(timer);
      notice = "";
      paint();
    });
    const cancel = button("cancel", () => void control("REFRESH_CANCEL"));
    const retry = button("retry", () => void control("REFRESH_RETRY"));
    const undo = button("undo", () => void control("REFRESH_UNDO"));
    const failures = document.createElement("details");
    failures.className = "refresh-failures";
    const heading = document.createElement("summary");
    heading.textContent = t("failures");
    const list = document.createElement("ul");
    failures.append(heading, list);
    failures.addEventListener("toggle", () => {
      if (!failures.open) return;
      const names = new Map(getItems().map(item => [item.id, item.title || item.url]));
      list.replaceChildren();
      for (const { id, reason } of batch?.failures || []) {
        const row = document.createElement("li");
        const why = reason === "TAB_REDIRECTED" ? "redirect" : reason === "BACKGROUND_PAUSED" ? "paused" : "unavailable";
        row.textContent = [names.get(id), t(why)].filter(Boolean).join(" · ");
        list.append(row);
      }
    });
    details.append(line, progress);
    actions.append(cancel, retry, undo);
    container.append(history, details, actions, failures);

    function paint() {
      container.hidden = !batch;
      if (!batch) return;
      const done = batch.total - batch.queued;
      const running = batch.running;
      const reveal = running || expanded || Boolean(notice);
      const summary = [t("complete", batch)];
      if (batch.canceled) summary.push(t("canceled", batch));
      if (batch.writing) summary.push(t("writing", batch));
      if (batch.writingError) summary.push(t("writingError"));
      if (batch.reasons?.BACKGROUND_PAUSED) summary.push(t("paused"));
      failures.hidden = !reveal || running || !batch.failures?.length;
      if (failures.hidden) failures.open = false;
      line.textContent = notice || (running ? (batch.queued ? t("progress", { done, total: batch.total }) : t("finishing")) : summary.join(" · "));
      details.hidden = !reveal;
      actions.hidden = !reveal;
      progress.hidden = !running;
      progress.max = Math.max(1, batch.total);
      progress.value = done;
      history.hidden = running;
      history.textContent = t(expanded && !notice ? "hide" : "history");
      history.setAttribute("aria-expanded", String(reveal));
      cancel.hidden = !running;
      retry.hidden = running || !batch.failed;
      undo.hidden = running || !batch.canUndo;
      for (const control of [cancel, retry, undo]) control.disabled = busy;
    }

    function update(next) {
      const previous = batch;
      batch = next;
      if (!batch) {
        trace = "";
        expanded = false;
        notice = "";
        clearTimeout(timer);
      } else if (batch.running || batch.id !== trace) {
        trace = batch.id;
        expanded = false;
        notice = "";
        clearTimeout(timer);
      }
      if (previous?.running && batch && !batch.running) {
        expanded = true;
        if (!batch.failed && !batch.writingError) {
          timer = setTimeout(() => { expanded = false; paint(); }, 3600);
        }
      }
      paint();
    }

    async function sync() {
      const request = ++serial;
      const result = await send("REFRESH_STATUS");
      if (request === serial && result?.ok) update(result.batch);
    }

    async function control(type) {
      if (busy || !batch) return;
      busy = true;
      notice = "";
      clearTimeout(timer);
      paint();
      const result = await send(type, { batchId: batch.id });
      busy = false;
      if (result?.ok) {
        if (type === "REFRESH_UNDO") {
          notice = result.undone ? t("undoDone", result) : t("undoBlocked");
          timer = setTimeout(() => { notice = ""; paint(); }, 3600);
        }
        await sync();
      } else {
        notice = errorMessage(result);
      }
      paint();
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && (KEY in changes || generationKey in changes)) void sync();
    });
    void sync();
  }

  globalThis.LeafMoorRefreshUI = { open, attach };
})();
