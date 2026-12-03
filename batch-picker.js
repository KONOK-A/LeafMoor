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
  const dark = payload.theme === "dark" ||
    (payload.theme === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  status.hidden = true;
  const cancelBatch = async () => {
    try { await send("CANCEL_BATCH_SAVE"); } finally { close(); }
  };
  const en = payload.language === "en";
  const failure = en ? "Couldn’t confirm the save. Try again." : "没能确认收藏，请重试。";
  let alternative;
  let writing;
  if (payload.ai) {
    const { only, maxRequests, duplicateSkips, writing: drafts } = payload.ai;
    const dialog = document.querySelector("#ai-batch-confirm");
    const accept = document.querySelector("#ai-batch-accept");
    const cancel = document.querySelector("#ai-batch-cancel");
    const error = document.querySelector("#ai-batch-error");
    const title = document.querySelector("#ai-batch-title");
    const details = document.querySelector("#ai-batch-details");
    const organizeLabel = drafts
      ? (en ? "AI write and classify each page" : "AI 逐页撰写并分类")
      : (en ? "Organize each page with AI" : "AI 逐页整理");
    const writeLabel = en ? "Add to project and write" : "添加到项目并写作";
    let usage = en
      ? `This will send up to ${maxRequests} request${maxRequests === 1 ? "" : "s"} to your configured AI service. AI will skip ${duplicateSkips} duplicate tab${duplicateSkips === 1 ? "" : "s"}.`
      : `这次最多向你配置的 AI 服务发送 ${maxRequests} 次请求，跳过 ${duplicateSkips} 个重复标签页。`;
    if (payload.ai.maxVision) usage += en
      ? ` Up to ${payload.ai.maxVision} pages may use images.`
      : `最多 ${payload.ai.maxVision} 篇可能使用图片。`;
    let submit;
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
        const result = await submit();
        if (result?.ok) close();
        else error.textContent = result?.error || failure;
      } catch {
        error.textContent = failure;
      } finally {
        accept.disabled = false;
      }
    });
    const open = (destination, action = () => send("CONFIRM_BATCH_SAVE", { mode: "ai" })) => {
      submit = action;
      if (destination) {
        title.textContent = en ? `Add to “${destination}” and write` : `添加到「${destination}」并写作`;
        details.textContent = en
          ? `AI will draft titles and summaries for eligible new pages in the chosen project. ${usage}`
          : `新增网页将留在你选的项目，AI 会为符合条件的网页撰写标题和摘要。${usage}`;
        accept.textContent = en ? "Add and write" : "添加并写作";
      } else {
        title.textContent = organizeLabel;
        const intro = en ? "New pages go to Inbox first." : "新增网页会先存入等待整理。";
        const scope = drafts
          ? (en ? " AI will draft titles and summaries for eligible pages and suggest projects when appropriate." : "AI 会为符合条件的网页撰写标题和摘要，并在合适时推荐项目。")
          : "";
        details.textContent = `${intro}${scope}${en ? " " : ""}${usage}`;
        accept.textContent = en ? "Add and organize" : "添加并整理";
      }
      error.textContent = "";
      dialog.showModal();
    };
    if (only) {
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
  const picker = window.openFolderPicker({
    ...payload,
    alternative,
    writing,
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
