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
  status.hidden = true;
  const picker = window.openFolderPicker({
    ...payload,
    onCreateProject: async (name) => (await send("CREATE_PROJECT", { name }))?.project,
    onPick: async (projectId) => {
      const result = await send("CONFIRM_BATCH_SAVE", { projectId });
      if (result?.ok) close();
      return result || {
        ok: false,
        error: payload.language === "en" ? "Couldn’t confirm the save. Try again." : "没能确认收藏，请重试。"
      };
    },
    onCancel: async () => {
      try { await send("CANCEL_BATCH_SAVE"); } finally { close(); }
    }
  });
  readFolderCovers(payload.folders).then(picker.setFolderCovers).catch(() => {});
})();
