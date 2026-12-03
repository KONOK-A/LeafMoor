// The confirmation page only displays the snapshot belonging to this popup.
(async () => {
  const en = {
    heading: "Save window as a tab pack", name: "Pack name", project: "Project",
    closeTabs: "Close the packed tabs after saving", save: "Save tab pack",
    warning: "Closing tabs can discard unsaved input. Pinned tabs stay open.",
    saveClose: "Save and close tabs", cancel: "Cancel", done: "Close", inbox: "Unfiled",
    expired: "This preview has expired. Open the tab pack menu again.",
    unavailable: "Couldn’t save the tab pack. Please try again.",
    dateProject: date => `Date project · ${date}`,
    tabs: n => `${n} ${n === 1 ? "tab" : "tabs"} in this pack`,
    saved: (title, n) => `Saved “${title}” with ${n} ${n === 1 ? "tab" : "tabs"}.`,
    closed: n => `${n} closed.`, closeFailed: n => `Couldn’t close ${n}.`
  };
  const zh = {
    heading: "打包本窗口标签页", name: "标签包名称", project: "所属项目",
    closeTabs: "保存后关闭已打包的标签页", save: "保存标签包",
    warning: "关闭标签页可能丢失未保存的输入。固定的标签页会保留。",
    saveClose: "保存并关闭标签页", cancel: "取消", done: "关闭", inbox: "等待整理",
    expired: "这次预览已失效，请重新从右键菜单打包。",
    unavailable: "标签包保存失败，请重试。",
    dateProject: date => `按日期归档 · ${date}`,
    tabs: n => `将打包 ${n} 个标签页`, saved: (title, n) => `已保存「${title}」，共 ${n} 个标签页。`,
    closed: n => `已关闭 ${n} 个。`, closeFailed: n => `其中 ${n} 个关闭失败。`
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
  const dateProject = new Option(strings.dateProject(preview.dateName), "all");
  project.add(dateProject);
  project.add(new Option(strings.inbox, ""));
  for (const { id, name } of preview.projects) project.add(new Option(name, id));
  closeTabs.addEventListener("change", () => {
    document.querySelector("#close-hint").hidden = !closeTabs.checked;
    save.textContent = closeTabs.checked ? strings.saveClose : strings.save;
  });
  let busy = false;
  function setBusy(value) {
    busy = value;
    for (const control of form.elements) control.disabled = value;
  }
  cancel.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    await send("CANCEL_TAB_PACK").catch(() => {});
    window.close();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (!done.hidden) done.click();
    else if (!busy) cancel.click();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const result = await send("CONFIRM_TAB_PACK", {
      title: title.value.trim(), projectId: dateProject.selected ? null : project.value, closeTabs: closeTabs.checked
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
