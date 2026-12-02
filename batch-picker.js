// The tab list stays within this extension page and its background worker.
async function readFolderCovers(folders) {
  const stored = await chrome.storage.local.get(["laterOnProjects", "laterOnItems"]);
  const missing = new Set(folders.map(({ id }) => id));
  const coverByProject = new Map();
  for (const project of stored.laterOnProjects || []) {
    if (project.cover && missing.delete(project.id)) coverByProject.set(project.id, project.cover);
  }
  let uploaded;
  for (const item of stored.laterOnItems || []) {
    const projectId = item.projectId || "";
    if (!missing.has(projectId) || typeof item.image !== "string" || !item.image) continue;
    let cover = item.image;
    if (cover.startsWith("local://")) {
      uploaded ??= (await chrome.storage.local.get("laterOnCovers")).laterOnCovers || {};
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
  const send = (type, fields) => chrome.runtime.sendMessage({ type, batchId, ...fields });

  let response;
  try { response = await send("GET_BATCH_PICKER"); } catch {}
  if (!response?.ok) {
    document.documentElement.lang = response?.language || "zh-CN";
    status.textContent = response?.error || "无法读取待收藏的网页，请重新发起收藏。";
    closeButton.textContent = response?.language === "en" ? "Close" : "关闭";
    closeButton.hidden = false;
    closeButton.addEventListener("click", close);
    closeButton.focus();
    return;
  }

  const { payload } = response;
  document.documentElement.lang = payload.language;
  document.documentElement.dataset.theme = payload.theme;
  status.hidden = true;
  const cancelBatch = async () => {
    try { await send("CANCEL_BATCH_SAVE"); } finally { close(); }
  };
  const en = payload.language === "en";
  const failure = en ? "Couldn’t confirm the save. Try again." : "没能确认收藏，请重试。";
  let alternative;
  if (payload.ai) {
    const { only, maxRequests, duplicateSkips } = payload.ai;
    const dialog = document.querySelector("#ai-batch-confirm");
    const accept = document.querySelector("#ai-batch-accept");
    const cancel = document.querySelector("#ai-batch-cancel");
    const error = document.querySelector("#ai-batch-error");
    const label = en ? "Organize each page with AI" : "AI 逐页整理";
    document.querySelector("#ai-batch-title").textContent = label;
    document.querySelector("#ai-batch-details").textContent = en
      ? `New pages go to Inbox first. This will send up to ${maxRequests} request${maxRequests === 1 ? "" : "s"} to your configured AI service. AI will skip ${duplicateSkips} duplicate tab${duplicateSkips === 1 ? "" : "s"}.`
      : `新增网页会先存入等待整理。这次最多向你配置的 AI 服务发送 ${maxRequests} 次请求，跳过 ${duplicateSkips} 个重复标签页的 AI 整理。`;
    accept.textContent = en ? "Add and organize" : "添加并整理";
    cancel.textContent = en ? "Cancel" : "取消";
    const stop = () => {
      if (accept.disabled) return;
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
      accept.disabled = true;
      try {
        const result = await send("CONFIRM_BATCH_SAVE", { mode: "ai" });
        if (result?.ok) close();
        else error.textContent = result?.error || failure;
      } catch {
        error.textContent = failure;
      } finally {
        accept.disabled = false;
      }
    });
    const open = () => {
      error.textContent = "";
      dialog.showModal();
    };
    if (only) {
      open();
      return;
    }
    alternative = { label, open, isOpen: () => dialog.open };
  }
  const picker = window.openFolderPicker({
    ...payload,
    alternative,
    onCreateProject: async (name) => (await send("CREATE_PROJECT", { name }))?.project,
    onPick: async (projectId) => {
      const result = await send("CONFIRM_BATCH_SAVE", { projectId });
      if (result?.ok) close();
      return result || {
        ok: false,
        error: failure
      };
    },
    onCancel: cancelBatch
  });
  readFolderCovers(payload.folders).then(picker.setFolderCovers).catch(() => {});
})();
