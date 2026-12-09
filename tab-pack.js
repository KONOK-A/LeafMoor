// The confirmation page only displays the snapshot belonging to this popup.
(async () => {
  const en = {
    heading: "Save window as tab pack", name: "Pack name", project: "Project",
    closeTabs: "Close packed tabs after saving", save: "Save tab pack",
    warning: "Closing tabs can discard unsaved form input. Pinned tabs stay open.",
    saveClose: "Save & close tabs", cancel: "Cancel", done: "Close", inbox: "Inbox",
    expired: "This preview expired — open the tab pack menu again.",
    unavailable: "Couldn’t save the tab pack. Try again.",
    projectUnavailable: "That project is gone. Pick another.",
    chooseProject: "Choose a project",
    dateProject: date => `Date project · ${date}`,
    tabs: n => `${n} ${n === 1 ? "tab" : "tabs"} in this pack`,
    saved: (title, n) => `Saved “${title}” (${n} ${n === 1 ? "tab" : "tabs"}).`,
    closed: n => `${n} closed.`, closeFailed: n => `Couldn’t close ${n}.`
  };
  const zh = {
    heading: "打包本窗口标签页", name: "标签包名称", project: "所属项目",
    closeTabs: "保存后关闭这些标签页", save: "保存标签包",
    warning: "关闭标签页会丢掉未提交的表单内容，固定标签页会保留。",
    saveClose: "保存并关闭标签页", cancel: "取消", done: "关闭", inbox: "等待整理",
    expired: "这次预览已失效，重新从右键菜单打包吧。",
    unavailable: "标签包保存失败，请重试。",
    projectUnavailable: "刚才选的项目已经不在了，换一个吧。",
    chooseProject: "选择项目",
    dateProject: date => `按日期归档 · ${date}`,
    tabs: n => `将打包 ${n} 个标签页`, saved: (title, n) => `已保存「${title}」（共 ${n} 个标签页）。`,
    closed: n => `已关闭 ${n} 个。`, closeFailed: n => `有 ${n} 个没能关闭。`
  };
  const token = location.hash.slice(1);
  const send = (type, fields = {}) => chrome.runtime.sendMessage({ type, token, ...fields });
  const form = document.querySelector("#pack-form");
  const status = document.querySelector("#status");
  const done = document.querySelector("#done");
  const cancel = document.querySelector("#cancel");
  const save = document.querySelector("#save");
  const closeTabs = document.querySelector("#close-tabs");
  const title = document.querySelector("#pack-title");
  const project = document.querySelector("#project");
  const projectHint = document.querySelector("#project-hint");
  const projectName = document.querySelector("#pack-project-name");
  const projectGroup = document.querySelector("#pack-project-group");

  const preview = await send("GET_TAB_PACK").catch(() => null);
  const strings = preview?.language === "en" ? en : zh;
  document.documentElement.lang = strings === en ? "en" : "zh-CN";
  document.title = strings.heading + " · LeafMoor";
  for (const node of document.querySelectorAll("[data-pack-text]")) {
    node.textContent = strings[node.dataset.packText];
  }

  function finish(message) {
    form.hidden = true;
    status.hidden = false;
    status.textContent = message;
    done.hidden = false;
    done.focus();
  }
  done.addEventListener("click", () => window.close());
  if (!preview?.ok || !preview.tabs?.length) {
    finish(preview?.error || strings.expired);
    return;
  }

  document.querySelector("#tab-count").textContent = strings.tabs(preview.tabs.length);
  const list = document.querySelector("#tab-list");
  for (const tab of preview.tabs) {
    const li = document.createElement("li");
    li.textContent = tab.title || tab.url;
    if (tab.title && tab.title !== tab.url) {
      const address = document.createElement("small");
      address.textContent = tab.url;
      li.append(address);
    }
    list.append(li);
  }
  title.placeholder = preview.suggestedTitle;
  const dateProject = { id: "all", name: strings.dateProject(preview.dateName) };
  const inbox = { id: "", name: strings.inbox, count: preview.inboxCount };
  let folders = preview.projects || [];
  let groups = preview.groups || [];
  let recentProjectIds = preview.recentProjectIds || [];
  let selectedId = dateProject.id;
  let picker;
  let busy = false;

  const choices = () => [dateProject, inbox, ...folders];
  const selectedProject = () => choices().find(folder => folder.id === selectedId);

  function showProject() {
    const selected = selectedProject();
    const group = groups.find(entry => entry.id === selected?.groupId);
    projectName.textContent = selected?.name || strings.chooseProject;
    projectGroup.textContent = group?.name || "";
    projectGroup.hidden = !group;
    project.title = group ? `${group.name} / ${selected.name}` : projectName.textContent;
    projectHint.hidden = Boolean(selected);
    if (selected) project.removeAttribute("aria-describedby");
    else project.setAttribute("aria-describedby", projectHint.id);
    save.disabled = busy || !selected;
  }

  project.addEventListener("click", () => {
    if (busy || picker) return;
    picker = window.openFolderPicker({
      anchor: project,
      titleText: strings.chooseProject,
      theme: document.documentElement.dataset.theme || preview.theme || "light",
      language: document.documentElement.lang,
      pickerScope: "pack",
      quickMove: true,
      selected: selectedId,
      folders: choices(),
      groups,
      recentProjectIds,
      onPick(projectId) {
        const id = projectId ?? inbox.id;
        if (!choices().some(folder => folder.id === id)) return { ok: false, error: strings.projectUnavailable };
        selectedId = id;
        showProject();
        status.hidden = true;
      },
      onClose() {
        picker = null;
        project.setAttribute("aria-expanded", "false");
      }
    });
    project.setAttribute("aria-expanded", "true");
  });

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local" || form.hidden) return;
    const projectsChange = changes.leafMoorProjects;
    const groupsChange = changes.leafMoorProjectGroups;
    const recentChange = changes.leafMoorRecentProjectIds;
    if (!projectsChange && !groupsChange && !recentChange) return;
    if (projectsChange) {
      const counts = new Map(folders.map(folder => [folder.id, folder.count]));
      folders = (projectsChange.newValue || []).filter(entry => !entry.archived)
        .map(({ id, name, groupId, pinned }) => ({ id, name, groupId, pinned, count: counts.get(id) }));
    }
    if (groupsChange) groups = groupsChange.newValue || [];
    if (recentChange) recentProjectIds = recentChange.newValue || [];
    showProject();
    picker?.updateProjects({ folders: choices(), groups, recentProjectIds });
  });
  showProject();

  closeTabs.addEventListener("change", () => {
    document.querySelector("#close-hint").hidden = !closeTabs.checked;
    save.textContent = closeTabs.checked ? strings.saveClose : strings.save;
  });
  function setBusy(value) {
    busy = value;
    for (const control of form.elements) control.disabled = value;
    save.disabled = busy || !selectedProject();
    if (value) save.setAttribute("aria-busy", "true");
    else save.removeAttribute("aria-busy");
  }
  cancel.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    await send("CANCEL_TAB_PACK").catch(() => {});
    window.close();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || picker) return;
    if (!done.hidden) done.click();
    else if (!busy) cancel.click();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !selectedProject()) return;
    picker?.close();
    setBusy(true);
    const result = await send("CONFIRM_TAB_PACK", {
      title: title.value.trim(), projectId: selectedId === dateProject.id ? null : selectedId, closeTabs: closeTabs.checked
    }).catch(() => null);
    if (result?.ok) {
      const parts = [strings.saved(result.title, result.count)];
      if (closeTabs.checked) parts.push(strings.closed(result.closed));
      if (result.closeFailed) parts.push(strings.closeFailed(result.closeFailed));
      finish(parts.join(" "));
    } else if (result?.expired) {
      finish(result.error);
    } else {
      setBusy(false);
      status.textContent = result?.error || strings.unavailable;
      status.hidden = false;
      status.focus();
    }
  });
  status.hidden = true;
  form.hidden = false;
  title.focus();
})();
