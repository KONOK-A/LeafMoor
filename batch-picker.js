const pickerStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
// The tab list stays within this extension page and its background worker.
async function readFolderCovers(folders) {
  const stored = await pickerStore.get(["leafMoorProjects", "leafMoorItems"]);
  const missing = new Set(folders.map(({ id }) => id));
  const coverByProject = new Map();
  for (const project of stored.leafMoorProjects || []) {
    if (project.cover && missing.delete(project.id)) coverByProject.set(project.id, project.cover);
  }
  let uploaded;
  for (const item of stored.leafMoorItems || []) {
    const projectId = item.projectId || "";
    if (!missing.has(projectId) || typeof item.image !== "string" || !item.image) continue;
    let cover = item.image;
    if (cover.startsWith("local://")) {
      uploaded ??= (await pickerStore.get("leafMoorCovers")).leafMoorCovers || {};
      cover = uploaded[cover.slice(8)];
    }
    if (!cover) continue;
    coverByProject.set(projectId, cover);
    missing.delete(projectId);
    if (!missing.size) break;
  }
  return coverByProject;
}

(async () => {
  const batchId = window.location.hash.slice(1);
  const status = document.querySelector("#batch-status");
  const closeButton = document.querySelector("#batch-close");
  const close = () => window.close();
  const reloadPlan = () => window.location.reload();
  const send = (type, fields) => chrome.runtime.sendMessage({ type, batchId, ...fields });
  let picker;
  let projectRevision = 0;
  let listening = true;
  let refreshing = false;
  const projectKeys = ["leafMoorProjects", "leafMoorProjectGroups", "leafMoorRecentProjectIds"];
  const syncProjects = async () => {
    const revision = ++projectRevision;
    if (!picker || !listening) return;
    refreshing = true;
    const response = await send("GET_BATCH_PICKER", { projectsOnly: true }).catch(() => null);
    if (!listening || revision !== projectRevision) return;
    refreshing = false;
    if (!response?.ok) return;
    picker.updateProjects?.(response.payload);
    const covers = await readFolderCovers(response.payload.folders).catch(() => null);
    if (covers && listening && revision === projectRevision) picker.setFolderCovers(covers);
  };
  const onStorageChanged = (changes, area) => {
    if (area !== "local" || !projectKeys.some(key => changes[key])) return;
    if (!picker || refreshing || changes.leafMoorProjects) {
      void syncProjects();
      return;
    }
    // 分组和最近使用的变化不影响篇数或封面，直接更新目录，避免重新读取收藏库。
    const update = {};
    if (changes.leafMoorProjectGroups) {
      update.groups = (changes.leafMoorProjectGroups.newValue || []).map(({ id, name }) => ({ id, name }));
    }
    if (changes.leafMoorRecentProjectIds) update.recentProjectIds = changes.leafMoorRecentProjectIds.newValue || [];
    picker.updateProjects(update);
  };
  function stopListening() {
    listening = false;
    chrome.storage.onChanged?.removeListener?.(onStorageChanged);
  }
  chrome.storage.onChanged?.addListener(onStorageChanged);

  let response;
  try { response = await send("GET_BATCH_PICKER"); } catch {}
  if (!response?.ok) {
    stopListening();
    document.documentElement.lang = response?.language || "zh-CN";
    status.textContent = response?.error || (response?.language === "en" ? "Couldn’t load the pages to save. Try starting again." : "读不到待收藏的网页，重新发起一次吧。");
    closeButton.textContent = response?.language === "en" ? "Close" : "关闭";
    closeButton.hidden = false;
    closeButton.addEventListener("click", close);
    closeButton.focus();
    return;
  }

  const { payload } = response;
  document.documentElement.lang = payload.language;
  const dark = payload.theme === "dark" ||
    (payload.theme === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  status.hidden = true;
  const cancelBatch = async () => {
    try { await send("CANCEL_BATCH_SAVE"); } finally { close(); }
  };
  const en = payload.language === "en";
  const failure = en ? "Couldn’t save. Try again." : "收藏没成功，请重试。";
  let alternative;
  let writing;
  if (payload.ai) {
    const { only, maxRequests, duplicateSkips, autoMove, writing: drafts } = payload.ai;
    const dialog = document.querySelector("#ai-batch-confirm");
    const accept = document.querySelector("#ai-batch-accept");
    const cancel = document.querySelector("#ai-batch-cancel");
    const reload = document.querySelector("#ai-batch-reload");
    const error = document.querySelector("#ai-batch-error");
    const title = document.querySelector("#ai-batch-title");
    const details = document.querySelector("#ai-batch-details");
    const organizeLabel = drafts
      ? (en ? "Draft & sort each page with AI" : "AI 逐页拟写并归类")
      : (en ? "Sort each page with AI" : "AI 逐页整理");
    const writeLabel = en ? "Save to project & draft" : "存到项目并拟写";
    let usage = en
      ? `Sends up to ${maxRequests} request${maxRequests === 1 ? "" : "s"} to your AI model, skipping ${duplicateSkips} duplicate tab${duplicateSkips === 1 ? "" : "s"}.`
      : `最多发 ${maxRequests} 次模型请求，跳过 ${duplicateSkips} 个重复标签页。`;
    if (payload.ai.maxVision) usage += en
      ? ` Up to ${payload.ai.maxVision} pages may use images.`
      : `最多 ${payload.ai.maxVision} 篇会用到图片。`;
    let submit;
    let submitting = false;
    cancel.textContent = en ? "Cancel" : "取消";
    reload.textContent = en ? "Review updated plan" : "查看更新后的方案";
    reload.addEventListener("click", reloadPlan);
    const stop = () => {
      if (submitting) return;
      if (only) cancelBatch().catch(() => {});
      else dialog.close();
    };
    cancel.addEventListener("click", stop);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      stop();
    });
    accept.addEventListener("click", async () => {
      if (accept.disabled) return;
      submitting = true;
      accept.disabled = true;
      try {
        const result = await submit();
        if (result?.ok) close();
        else {
          error.textContent = result?.error || failure;
          if (result?.code === "AI_CONFIG_CHANGED") {
            accept.hidden = true;
            reload.hidden = false;
            reload.focus();
          }
          if (result?.code === "PROJECT_UNAVAILABLE") void syncProjects();
        }
      } catch {
        error.textContent = failure;
      } finally {
        submitting = false;
        accept.disabled = false;
      }
    });
    const open = (destination, action = () => send("CONFIRM_BATCH_SAVE", { mode: "ai" })) => {
      submit = action;
      if (destination) {
        title.textContent = en ? `Save to “${destination}” & draft` : `存到「${destination}」并拟写`;
        details.textContent = en
          ? `New pages stay in the project you picked, and AI drafts titles and summaries for eligible ones. ${usage}`
          : `新网页会留在你选的项目里，AI 负责为它们拟写标题和摘要。${usage}`;
        accept.textContent = en ? "Save & draft" : "收藏并拟写";
      } else if (maxRequests === 0) {
        submit = () => send("CONFIRM_BATCH_SAVE", { mode: "plain" });
        title.textContent = en ? "Save pages" : "收藏网页";
        details.textContent = en
          ? "With your current AI settings, none of these pages will be sent to AI. You can still save them to Inbox."
          : "按当前设置，这些网页都不会发给 AI，但仍可直接存进「等待整理」。";
        accept.textContent = en ? "Save anyway" : "直接收藏";
      } else {
        title.textContent = organizeLabel;
        const intro = en ? "New pages go to Inbox first." : "新网页会先放进「等待整理」。";
        const scope = drafts
          ? (en ? " AI drafts titles and summaries for eligible pages." : "AI 会为符合条件的网页拟写标题和摘要。")
          : "";
        const movement = autoMove
          ? (en ? " Clear matches move automatically; everything else is suggested." : "匹配明确的会自动归入项目，其余只给建议。")
          : (en ? " AI suggests projects for you to confirm." : "AI 只推荐项目，等你确认后再移入。");
        details.textContent = `${intro}${scope}${movement}${en ? " " : ""}${usage}`;
        accept.textContent = en ? "Save & organize" : "收藏并整理";
      }
      error.textContent = "";
      accept.hidden = false;
      reload.hidden = true;
      dialog.showModal();
    };
    if (only) {
      stopListening();
      open();
      return;
    }
    const isOpen = () => dialog.open;
    alternative = { label: organizeLabel, open: () => open(), isOpen };
    if (drafts) {
      writing = {
        label: writeLabel, open, isOpen,
        confirm: (projectId) => send("CONFIRM_BATCH_SAVE", { mode: "write", projectId })
      };
    }
  }
  picker = window.openFolderPicker({
    ...payload,
    pickerScope: "save",
    defaultGroupId: payload.folders.find(folder => folder.id === payload.selected)?.groupId,
    alternative,
    writing,
    reloadPlan,
    onCreateProject: async (name, groupId) => {
      const result = await send("CREATE_PROJECT", { name, ...(groupId !== undefined && { groupId }) });
      if (result?.error === "invalidGroup") {
        void syncProjects();
        return { ok: false, error: en
          ? "That group is gone. Pick another."
          : "这个分组已经不在了，换一个吧。" };
      }
      return result?.project || result;
    },
    onPick: async (projectId) => {
      const result = await send("CONFIRM_BATCH_SAVE", { projectId });
      if (result?.ok) close();
      if (result?.code === "PROJECT_UNAVAILABLE") void syncProjects();
      return result || {
        ok: false,
        error: failure
      };
    },
    onCancel: cancelBatch,
    onClose: stopListening
  });
  if (projectRevision) void syncProjects();
  else readFolderCovers(payload.folders).then((covers) => {
    if (listening && !projectRevision) picker.setFolderCovers(covers);
  }).catch(() => {});
})();
