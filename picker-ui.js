// 收藏库（全屏页）和独立的收藏确认窗口共用的「选项目」面板。
//
// openFolderPicker(options) 两种用法共用同一套外观与交互：
//   • 整屏弹窗（收藏网页时选「收藏到哪个项目」）：不传 anchor，背后有灰色遮罩、面板居中。
//   • 贴着按钮的浮层（单篇或批量移动）：传 anchor = 触发它的项目控件，
//     没有遮罩、面板定位在按钮旁边，点外面或按 Esc 关闭。
//
// 之所以抽成共享模块：用户希望卡片上点出来的「窗口」和收藏确认时那个是同一个，
// 只是出现的位置从「屏幕中央」变成了「按钮旁边」。两种用法走的就是同一份代码。
//
// 约定：本文件不依赖任何外部变量/函数（包括 chrome.* 也不在顶层调用），
// 由扩展页用 <script> 直接加载。
(function () {
  "use strict";

  let closeActivePicker;

  // 新建项目：默认走后台的 CREATE_PROJECT；
  // 调用方也可以自己传 onCreateProject 覆盖（比如扩展页想顺带刷新本地列表）。
  async function defaultCreateProject(name, groupId) {
    let response = null;
    try { response = await chrome.runtime.sendMessage({ type: "CREATE_PROJECT", name, ...(groupId && { groupId }) }); }
    catch { /* 上下文失效时安静失败 */ }
    return response;
  }

  function safeRuntimeUrl(path) {
    try { return chrome.runtime.getURL(path); }
    catch { return ""; }
  }

  function openFolderPicker(options) {
    const data = options || {};
    const isPopover = !!data.anchor;
    const quickMove = isPopover && data.quickMove === true;
    const scope = data.pickerScope || (isPopover ? "move" : "save");
    const navigate = scope === "navigate";
    const canCreate = !navigate && scope !== "pack" && (!quickMove || typeof data.onCreateProject === "function");
    const language = data.language === "en" || (!data.language && document.documentElement.lang === "en") ? "en" : "zh-CN";
    const copy = language === "en" ? {
      projects: "Choose a project", newProject: "New project name", cancel: "Cancel", close: "Close", moveTitle: "Move to project",
      saveTitle: "Save to project", singleSaved: "Already saved. Confirm to move it to this project.",
      singleWriting: "AI will draft a title and summary (up to 1 request; provider charges may apply).",
      saveAndDraft: (name) => `Save to “${name}” & draft`,
      createAndDraft: "Create & draft", reload: "Review updated plan",
      batchSaved: (total, saved) => `${total} tabs (${saved} already saved) — all will move to this project.`,
      pages: (n) => `See ${n} pages`,
      processing: "Working…", createMove: "Create & move", createSave: "Create & save",
      moveTo: (name) => `Move to “${name}”`, saveTo: (name) => `Save to “${name}”`, createFailed: "Couldn’t create project. Try again.",
      justSaveTo: (name) => `Save to “${name}” only`, justCreateSave: "Create & save only",
      failed: "Something went wrong. Try again.", ungrouped: "Ungrouped", recent: "Recent",
      clearSearch: "Clear search", search: "Find projects or groups", noMatches: "No matching projects", create: "New project",
      name: "Project name", createNamed: name => `Create “${name}”`, group: "Group", back: "Back to projects", noProject: "Choose a project",
      missing: "That project isn’t available anymore. Pick another.",
      missingGroup: "That group isn’t available anymore. Pick another.",
      duplicate: "A project with this name is in another group — pick it from the list.",
      openGroup: name => `Switch to ${name}`
    } : {
      projects: "选择项目", newProject: "新项目名称", cancel: "取消", close: "关闭", moveTitle: "移到项目",
      saveTitle: "存到项目", singleSaved: "这篇已经收藏过，确认后会移到你选的项目。",
      singleWriting: "AI 会为这篇拟写标题和摘要（最多 1 次请求，服务商可能计费）。",
      saveAndDraft: (name) => `存到「${name}」并拟写`,
      createAndDraft: "新建并拟写", reload: "查看更新后的方案",
      batchSaved: (total, saved) => `共 ${total} 个标签页，其中 ${saved} 个已收藏，确认后会一起移过去。`,
      pages: (n) => `看看这 ${n} 个网页`,
      processing: "处理中…", createMove: "新建并移入", createSave: "新建并收藏",
      moveTo: (name) => `移到「${name}」`, saveTo: (name) => `存到「${name}」`, createFailed: "新建项目失败，请重试。",
      justSaveTo: (name) => `只存到「${name}」`, justCreateSave: "只新建并收藏",
      failed: "操作失败，请重试。", ungrouped: "未分组", recent: "最近用过",
      clearSearch: "清空搜索", search: "搜索项目或分组", noMatches: "没找到匹配的项目", create: "新建项目",
      name: "项目名称", createNamed: name => `新建「${name}」`, group: "所属分组", back: "返回列表", noProject: "选择项目",
      missing: "刚才选的项目已经不在了，换一个吧。",
      missingGroup: "这个分组已经不在了，换一个吧。",
      duplicate: "已有同名项目在别的分组里，直接从列表里选就行。",
      openGroup: name => `切到「${name}」`
    };

    closeActivePicker?.();
    const previousFocus = data.anchor || document.activeElement;
    const immediate = document.activeElement?.matches(":focus-visible");

    // 主题：跟着设置走；设置为「跟随系统」时看系统偏好。
    const themeSetting = data.theme || "light";
    const prefersDark = !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const dark = themeSetting === "dark" || (themeSetting !== "light" && prefersDark);

    const availableFolders = entries => Array.isArray(entries) ? entries.filter(folder => folder && !folder.archived) : [];
    let folders = availableFolders(data.folders);
    let groups = Array.isArray(data.groups) ? data.groups : [];
    let recent = Array.isArray(data.recentProjectIds) ? data.recentProjectIds : [];
    const pages = Array.isArray(data.pages) ? data.pages : [];
    const savedCount = Number(data.savedCount) || 0;
    let selected = typeof data.selected === "string" ? data.selected : "";
    let creating = false;
    let destinationGroup = "";
    const covers = new Map();
    const rowsById = new Map();
    let busy = false;
    let closed = false;

    // 侧栏和全屏都能移动收藏，各自保留展开习惯。地址参数不影响同一入口。
    const foldKey = `leafMoorPickerFolded:${window.location.pathname}:${scope}`;
    const folded = new Set([...groups.map(group => group.id), ""]);
    try {
      const saved = JSON.parse(localStorage.getItem(foldKey) || "null");
      if (Array.isArray(saved)) {
        folded.clear();
        for (const id of saved) if (typeof id === "string") folded.add(id);
      }
    } catch { /* 存储不可用时本次打开仍可折叠分组 */ }
    const groupFor = folder => groups.find(group => group.id === folder?.groupId)?.id || "";
    const selectedFolder = () => folders.find(folder => folder.id === selected);
    const ordinaryProject = id => Boolean(id) && (scope !== "pack" || id !== "all");
    if (ordinaryProject(selected) && selectedFolder()) folded.delete(groupFor(selectedFolder()));
    else if (data.defaultGroupId !== undefined) folded.delete(data.defaultGroupId || "");
    let browsedGroup;
    let previousScroll = 0;
    const groupArt = safeRuntimeUrl("group-mark.svg");
    const groupIcon = groupArt && (groupArt + (dark ? "#night" : ""));
    const inboxIcon = safeRuntimeUrl("inbox-mark.svg");

    const host = document.createElement("div");
    host.id = "leafmoor-folder-picker";
    // 双保险：内联 !important 能压过页面自己的样式表，保证浮层不被页面搞变形。
    host.style.setProperty("all", "initial", "important");

    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = buildStyle();
    shadow.appendChild(style);

    // 品牌标识（图标 + LeafMoor）只在「整屏弹窗」里出现——这是快捷键收藏时打开的扩展窗口，
    // 用户需要它说明这是谁弹的窗。贴按钮的浮层（收藏库卡片上点「所属项目」）不出这一行：
    // 人已经在收藏库里了，顶部再写一遍品牌纯属重复，还把项目列表往下挤了一截。
    const brandIcon = safeRuntimeUrl("icon128.png");
    const brandHtml = isPopover
      ? ""
      : `<div class="lon-brand">${brandIcon ? `<img class="lon-logo" src="${brandIcon}" width="34" height="34" alt="" />` : ""}<span>LeafMoor</span></div>`;

    const root = document.createElement("div");
    root.className = "lon-root" + (isPopover ? " lon-popover" : "");
    if (dark) root.setAttribute("data-dark", "1");
    root.innerHTML = `
      <div class="lon-backdrop"></div>
      <div class="lon-panel" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="leafmoor-picker-title">
        <header>
          <div class="lon-heading">
            <button type="button" class="lon-create-back" aria-label="${copy.back}" title="${copy.back}" hidden>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 10H4m5-5-5 5 5 5"/></svg>
            </button>
            ${brandHtml}
            <h2 class="lon-title" id="leafmoor-picker-title"></h2>
            <button type="button" class="lon-close" aria-label="${copy.close}" title="${copy.close}" hidden>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>
            </button>
          </div>
          <p class="lon-source" hidden></p>
          <p class="lon-summary" aria-live="polite"></p>
        </header>
        <details class="lon-pages">
          <summary><span class="lon-chev">▸</span><span class="lon-pages-label"></span></summary>
          <ul class="lon-page-list"></ul>
        </details>
        <div class="lon-box">
          <div class="lon-search" hidden>
            <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"></circle><path d="m13 13 4 4"></path></svg>
            <input type="search" placeholder="${copy.search}" aria-label="${copy.search}" autocomplete="off" />
            <button type="button" class="lon-clear-search" aria-label="${copy.clearSearch}" title="${copy.clearSearch}" hidden>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>
            </button>
          </div>
          <div class="lon-choices" role="radiogroup" aria-label="${copy.projects}">
            <div class="lon-fixed-projects"></div>
            <div class="lon-folders">
              <div class="lon-recent" hidden></div>
              <div class="lon-folder-list"></div>
              <div class="lon-empty" hidden>
                ${groupIcon ? `<img src="${groupIcon}" alt="" width="34" height="34" />` : ""}
                <p role="status">${copy.noMatches}</p>
              </div>
            </div>
          </div>
          <div class="lon-create-slot" hidden>
            <button type="button" class="lon-create-toggle" hidden><span aria-hidden="true">+</span><span class="lon-create-label"></span></button>
          </div>
          <div class="lon-create">
            <label><span>${copy.name}</span><input class="lon-new-input" maxlength="28" placeholder="" autocomplete="off" /></label>
            <label class="lon-create-group" hidden><span>${copy.group}</span><select></select></label>
          </div>
        </div>
        <div class="lon-ai-options" hidden>
          <button type="button" class="lon-writing"></button>
        </div>
        <footer class="lon-foot">
          <button type="button" class="lon-ghost">${copy.cancel}</button>
          <button type="button" class="lon-ghost lon-alternative" hidden></button>
          <button type="button" class="lon-primary"></button>
          <button type="button" class="lon-reload" hidden>${copy.reload}</button>
        </footer>
      </div>
    `;
    shadow.appendChild(root);
    document.documentElement.appendChild(host);

    const $ = (selector) => root.querySelector(selector);
    const panel = $(".lon-panel");
    const footer = $(".lon-foot");
    const closeBtn = $(".lon-close");
    const summaryEl = $(".lon-summary");
    const pageDetails = $(".lon-pages");
    const pagesLabel = $(".lon-pages-label");
    const pageList = $(".lon-page-list");
    const folderList = $(".lon-folder-list");
    const fixedProjects = $(".lon-fixed-projects");
    const choices = $(".lon-choices");
    const folderScroll = $(".lon-folders");
    const searchWrap = $(".lon-search");
    const searchInput = $(".lon-search input");
    const clearSearch = $(".lon-clear-search");
    const recentList = $(".lon-recent");
    const empty = $(".lon-empty");
    const newInput = $(".lon-new-input");
    const newGroup = $(".lon-create-group select");
    const createPanel = $(".lon-create");
    const createSlot = $(".lon-create-slot");
    const toggleCreate = $(".lon-create-toggle");
    const cancelCreate = $(".lon-create-back");
    const confirmBtn = $(".lon-primary");
    const reloadBtn = $(".lon-reload");
    const cancelBtn = $(".lon-foot .lon-ghost");
    const alternative = $(".lon-alternative");
    const writing = $(".lon-writing");
    if (data.alternative) {
      alternative.hidden = false;
      alternative.textContent = data.alternative.label;
    }
    if (data.writing) {
      const options = $(".lon-ai-options");
      if (data.alternative) options.append(alternative);
      options.hidden = false;
      writing.textContent = data.writing.label;
    }

    const setOverflowTitle = (element, value) => {
      if (!element) return;
      const text = value == null ? "" : String(value);
      if (element.dataset.overflowTitle !== text) {
        element.dataset.overflowTitle = text;
        if (element.hasAttribute("title")) element.removeAttribute("title");
      }
    };
    panel.addEventListener("pointerover", (event) => {
      const el = event.target?.closest?.("[data-overflow-title]");
      if (!el) return;
      const text = el.dataset.overflowTitle || "";
      const clipped = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
      if (clipped && text) {
        if (el.title !== text) el.title = text;
      } else if (el.hasAttribute("title")) {
        el.removeAttribute("title");
      }
    });

    // 标题 / 摘要 / 页面清单：浮层（改卡片项目）和整屏弹窗（收藏网页）文案不同。
    const pickerTitle = data.titleText || (isPopover ? copy.moveTitle : copy.saveTitle);
    pageDetails.hidden = isPopover || pages.length <= 1;
    if (!isPopover) {
      if (pages.length === 1) {
        const source = $(".lon-source");
        source.textContent = pages[0].title || pages[0].url;
        setOverflowTitle(source, source.textContent);
        source.hidden = !source.textContent;
      }
      if (savedCount) summaryEl.textContent = pages.length > 1 ? copy.batchSaved(pages.length, savedCount) : copy.singleSaved;
      else if (data.writeSingle) summaryEl.textContent = copy.singleWriting;
    }
    pagesLabel.textContent = copy.pages(pages.length);
    if (!pageDetails.hidden) pages.forEach((page, index) => {
      const li = document.createElement("li");
      const no = document.createElement("span");
      no.className = "lon-page-no";
      no.textContent = String(index + 1);
      const title = document.createElement("span");
      title.className = "lon-page-title";
      title.textContent = page.title || page.url;
      title.title = page.url || "";
      li.append(no, title);
      pageList.append(li);
    });

    const filterText = () => searchInput.value.trim().toLocaleLowerCase();
    if (quickMove) {
      root.classList.add("lon-quick-move");
      closeBtn.hidden = false;
      if (!navigate && !canCreate && scope !== "pack" && folders.length === 1) {
        summaryEl.textContent = language === "en" ? "Create your first project in the library." : "还没有项目，可到收藏库新建。";
      }
    }
    newInput.placeholder = copy.newProject;

    const pendingNewName = () => creating ? newInput.value.trim() : "";
    const selectedName = () => selectedFolder()?.name || "";
    const hasChoice = () => Boolean(pendingNewName()) || (!creating && Boolean(selectedFolder()) &&
      (!filterText() || visibleProjectRows().some(button => button.dataset.project === selected)));
    const applyLabel = () => {
      const add = data.writeSingle ? copy.saveAndDraft : data.writing ? copy.justSaveTo : copy.saveTo;
      const create = data.writeSingle ? copy.createAndDraft : data.writing ? copy.justCreateSave : copy.createSave;
      const valid = hasChoice();
      confirmBtn.disabled = busy || !valid;
      confirmBtn.hidden = !reloadBtn.hidden || (quickMove && !creating);
      footer.hidden = quickMove && !creating && reloadBtn.hidden;
      writing.disabled = !valid;
      if (busy) confirmBtn.textContent = copy.processing;
      else if (creating) confirmBtn.textContent = isPopover ? copy.createMove : create;
      else if (!valid) confirmBtn.textContent = copy.noProject;
      else confirmBtn.textContent = isPopover ? copy.moveTo(selectedName()) : add(selectedName());
    };

    // 没有封面时的占位缩略图：用项目名首字做一个色块，视觉上仍是「图板缩略图」而不是文件夹。
    function makePlaceholder(name) {
      const span = document.createElement("span");
      span.className = "lon-folder-ph";
      span.textContent = (name || "·").trim().slice(0, 1);
      return span;
    }

    // HTTPS 页面不能加载 HTTP 封面，尤其是 127.0.0.1 这类地址不会被浏览器自动升级。
    // 先在创建 img 之前过滤掉不安全来源，避免触发 Mixed Content 请求和控制台告警。
    function isSafeCoverSource(value) {
      const source = String(value || "").trim();
      if (!source) return false;
      try {
        const parsed = new URL(source, document.baseURI);
        if (["https:", "data:", "blob:", "chrome-extension:", "moz-extension:"].includes(parsed.protocol)) {
          return true;
        }
        return parsed.protocol === "http:" && window.location.protocol !== "https:";
      } catch {
        return false;
      }
    }

    function renderFolderIcon(icon, folder) {
      if (folder.id === "" && inboxIcon) {
        const mark = document.createElement("img");
        mark.className = "lon-special-icon";
        mark.alt = "";
        mark.src = inboxIcon;
        icon.replaceChildren(mark);
        return;
      }
      if (scope === "pack" && folder.id === "all") {
        icon.innerHTML = '<svg class="lon-calendar" viewBox="0 0 24 24" aria-hidden="true"><path fill="#f0c58e" d="M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path fill="#fff6e5" d="M5 9h14v10H5Z"/><path fill="#cf572f" d="M3 7V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1Z"/><path stroke="#8e5735" stroke-width="1.6" stroke-linecap="round" d="M7.5 3v3m9-3v3"/><path fill="#ad5635" d="M7.5 11h2v2h-2zm3.5 0h2v2h-2zm3.5 0h2v2h-2zm-7 4h2v2h-2zm3.5 0h2v2h-2z"/></svg>';
        return;
      }
      if (!isSafeCoverSource(folder.cover)) {
        icon.replaceChildren(makePlaceholder(folder.name));
        return;
      }
      const img = document.createElement("img");
      img.className = "lon-folder-thumb";
      img.referrerPolicy = "no-referrer";
      img.src = folder.cover;
      img.alt = "";
      img.loading = "lazy";
      img.addEventListener("error", () => {
        if (img.parentNode === icon) icon.replaceChildren(makePlaceholder(folder.name));
      });
      icon.replaceChildren(img);
    }

    function setFolderCovers(coverByProject) {
      if (closed) return;
      for (const [id, cover] of coverByProject) covers.set(id, cover);
      const byId = new Map(folders.map(folder => [folder.id, folder]));
      // 搜索时暂时移出列表的项目也可能收到迟到的封面。
      for (const row of [...rowsById.values(), ...recentList.querySelectorAll(".lon-recent-item")]) {
        const id = row.dataset.project ?? row.dataset.recent;
        if (coverByProject.has(id)) renderFolderIcon(row.querySelector(".lon-folder-icon"), folderWithCover(byId.get(id)));
      }
    }

    const folderWithCover = folder => folder.cover || !covers.has(folder.id) ? folder : { ...folder, cover: covers.get(folder.id) };
    const projectRows = () => [...choices.querySelectorAll(".lon-folder")];
    const visibleProjectRows = () => projectRows().filter(row => !row.closest("[hidden]"));

    const applySelection = () => {
      const visible = visibleProjectRows();
      const tabStop = visible.find(button => button.dataset.project === selected) || visible[0];
      for (const button of projectRows()) {
        const checked = button.dataset.project === selected;
        button.classList.toggle("is-selected", checked);
        button.setAttribute("aria-checked", String(checked));
        button.tabIndex = button === tabStop ? 0 : -1;
      }
      for (const button of recentList.querySelectorAll(".lon-recent-item")) {
        button.setAttribute("aria-pressed", String(button.dataset.recent === selected));
      }
      applyLabel();
    };

    const selectFolder = (id) => {
      if (busy || closed || !folders.some(folder => folder.id === id)) return;
      selected = id;
      browsedGroup = groupFor(selectedFolder());
      if (summaryEl.dataset.error) {
        delete summaryEl.dataset.error;
        summaryEl.textContent = initialSummary;
      }
      applySelection();
    };

    const initialSummary = summaryEl.textContent;
    const changeNotice = message => {
      summaryEl.dataset.error = message ? "1" : "";
      summaryEl.textContent = message || initialSummary;
    };

    function projectRow(folder, recentChoice = false) {
      if (!recentChoice && rowsById.has(folder.id)) return rowsById.get(folder.id);
      const button = document.createElement("button");
      button.type = "button";
      if (recentChoice) {
        button.className = "lon-recent-item";
        button.dataset.recent = folder.id;
      } else {
        button.className = "lon-folder";
        button.dataset.project = folder.id;
        rowsById.set(folder.id, button);
        button.setAttribute("role", "radio");
      }
      const icon = document.createElement("span");
      icon.className = "lon-folder-icon";
      renderFolderIcon(icon, folderWithCover(folder));
      const name = document.createElement("span");
      name.className = "lon-folder-name";
      name.textContent = folder.name;
      setOverflowTitle(name, folder.name);
      const tick = document.createElement("span");
      tick.className = "lon-folder-tick";
      tick.textContent = "✓";
      tick.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "lon-folder-label";
      label.append(name);
      button.append(icon, label);

      if (recentChoice) {
        const groupName = groups.find(group => group.id === folder.groupId)?.name;
        if (groupName || groups.length) {
          const detail = document.createElement("small");
          detail.className = "lon-folder-context";
          detail.textContent = groupName || copy.ungrouped;
          setOverflowTitle(detail, detail.textContent);
          label.append(detail);
        }
      } else if (folder.count !== undefined) {
        const count = document.createElement("strong");
        count.className = "lon-folder-count";
        count.textContent = String(folder.count || 0);
        button.append(count);
      }
      if (!recentChoice) button.append(tick);

      button.addEventListener("click", () => {
        if (busy || closed) return;
        selectFolder(folder.id);
        if (quickMove) void submitSelection();
      });
      if (!quickMove) button.addEventListener("dblclick", () => {
        selectFolder(folder.id);
        void submitSelection();
      });
      return button;
    }

    function renderRecent(foldersById, query) {
      recentList.replaceChildren();
      recentList.hidden = true;
      if (navigate || query) return;
      const used = [...new Set(recent)].flatMap(id => {
        const folder = id && (scope !== "pack" || id !== "all") && foldersById.get(id);
        return folder ? [folder] : [];
      }).slice(0, 3);
      if (!used.length) return;
      recentList.hidden = false;
      recentList.style.setProperty("--recent-count", used.length);
      const label = document.createElement("p");
      label.className = "lon-recent-label";
      label.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.4"/><path d="M10 5.7V10l3 2"/></svg>';
      label.append(copy.recent);
      recentList.append(label, ...used.map(folder => projectRow(folder, true)));
    }

    function projectGroup(group, projects, query) {
      const section = document.createElement("section");
      section.className = "lon-project-group";
      const ariaGroup = group.id ? "custom-" + group.id : "ungrouped";
      const children = document.createElement("div");
      children.className = "lon-group-projects";
      children.id = `lon-project-group-${ariaGroup}`;
      children.setAttribute("role", "group");
      children.setAttribute("aria-label", group.name);
      children.append(...projects.map(folder => projectRow(folder)));
      const heading = document.createElement("div");
      heading.className = "lon-group-heading";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "lon-group-toggle";
      toggle.dataset.group = group.id;
      toggle.setAttribute("aria-controls", children.id);
      const chevron = document.createElement("span");
      chevron.className = "lon-group-chevron";
      chevron.setAttribute("aria-hidden", "true");
      const title = document.createElement("strong");
      title.className = "lon-group-name";
      title.textContent = group.name;
      setOverflowTitle(title, group.name);
      const count = document.createElement("span");
      count.className = "lon-group-count";
      count.textContent = String(projects.length);
      toggle.append(chevron);
      if (groupIcon) {
        const icon = document.createElement("img");
        icon.className = "lon-group-icon";
        icon.alt = "";
        icon.src = groupIcon;
        if (!group.id) icon.classList.add("is-muted");
        toggle.append(icon);
      }
      toggle.append(title, count);
      heading.append(toggle);
      if (navigate && typeof data.onPickGroup === "function" && !query) {
        const jump = document.createElement("button");
        jump.type = "button";
        jump.className = "lon-group-jump";
        jump.dataset.group = group.id;
        const target = data.groupJumpTarget?.(group.id, projects[0]);
        jump.title = copy.openGroup(target?.name || group.name);
        jump.setAttribute("aria-label", jump.title);
        jump.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h11m-4-4 4 4-4 4"/></svg>';
        if (target) {
          const hint = document.createElement("span");
          hint.textContent = target.name;
          jump.prepend(hint);
        }
        jump.addEventListener("click", () => void submitSelection(() => data.onPickGroup(group.id || null)));
        heading.append(jump);
      }
      section.append(heading, children);
      const applyFold = () => {
        children.hidden = !query && folded.has(group.id);
        toggle.setAttribute("aria-expanded", String(!children.hidden));
      };
      toggle.addEventListener("click", () => {
        if (busy || query) return;
        if (folded.has(group.id)) {
          folded.delete(group.id);
          browsedGroup = group.id;
        } else folded.add(group.id);
        try { localStorage.setItem(foldKey, JSON.stringify([...folded])); } catch { /* 只记住本次选择 */ }
        applyFold();
        applySelection();
        if (!children.hidden) {
          const bottom = children.firstElementChild.getBoundingClientRect().bottom;
          folderScroll.scrollTop += Math.max(0, bottom - folderScroll.getBoundingClientRect().bottom);
        }
        if (isPopover) queuePosition();
      });
      // 搜索期间匹配项保持展开，原折叠状态在清空时恢复。
      if (query) toggle.disabled = true;
      applyFold();
      return section;
    }

    const renderFolders = () => {
      const query = filterText();
      // 列表缩短时保持搜索框和确认按钮的位置。小列表仍可随匹配项展开。
      if (!query) choices.style.height = "";
      else if (!choices.style.height && choices.offsetHeight >= 140) choices.style.height = choices.offsetHeight + "px";
      const matches = text => text.toLocaleLowerCase().includes(query);
      const foldersById = new Map(folders.map(folder => [folder.id, folder]));
      folderList.replaceChildren();
      fixedProjects.replaceChildren();
      const specials = scope === "pack" ? ["all", ""] : [""];
      for (const id of specials) {
        const folder = foldersById.get(id);
        if (folder && matches(folder.name)) fixedProjects.append(projectRow(folder));
      }
      renderRecent(foldersById, query);

      const byGroup = new Map(groups.map(group => [group.id, []]));
      byGroup.set("", []);
      for (const folder of folders) {
        if (specials.includes(folder.id)) continue;
        byGroup.get(byGroup.has(folder.groupId) ? folder.groupId : "").push(folder);
      }
      for (const group of [...groups, { id: "", name: copy.ungrouped }]) {
        const projects = byGroup.get(group.id).filter(folder => matches(folder.name) || (groups.length && matches(group.name)));
        if (!projects.length) continue;
        projects.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
        if (groups.length) folderList.append(projectGroup(group, projects, query));
        else folderList.append(...projects.map(folder => projectRow(folder)));
      }
      searchWrap.hidden = creating || (!query && !navigate && !groups.length && folders.length <= 6);
      clearSearch.hidden = !searchInput.value;
      choices.hidden = creating;
      empty.hidden = !query || Boolean(fixedProjects.childElementCount || folderList.childElementCount);
      folderScroll.hidden = !folderList.childElementCount && recentList.hidden && empty.hidden;
      $(".lon-title").textContent = creating ? copy.create : pickerTitle;
      cancelCreate.hidden = !creating;
      createSlot.hidden = toggleCreate.hidden = creating || !canCreate;
      // 搜索落空时把同一个入口放到提示下方，保留底部空间，避免搜索框随弹窗移动。
      const createParent = empty.hidden ? createSlot : empty;
      if (toggleCreate.parentElement !== createParent) createParent.append(toggleCreate);
      const suggestion = suggestedName();
      const createLabel = suggestion ? copy.createNamed(suggestion) : copy.create;
      const createLabelEl = $(".lon-create-label");
      createLabelEl.textContent = createLabel;
      setOverflowTitle(createLabelEl, createLabel);
      createPanel.hidden = !creating || !canCreate;
      applySelection();
    };

    let placement;
    const positionPanel = () => {
      if (!data.anchor.isConnected) { close(); return; }
      const rect = data.anchor.getBoundingClientRect();
      const pw = panel.offsetWidth || 360;
      // 展开分组或过滤列表时保持搜索框位置。仅在锚点或可用空间变化时重新选边。
      const anchor = [rect.top, rect.bottom, window.innerHeight, pw].join("/");
      if (placement?.anchor !== anchor) {
        panel.style.maxHeight = "";
        const height = panel.offsetHeight || 360;
        const below = window.innerHeight - rect.bottom - 16;
        const above = rect.top - 16;
        // 两侧都放不下时允许覆盖锚点，给标签包等小窗口留出完整的分组列表。
        const down = below >= height || (above < height && below >= above);
        const desired = down ? rect.bottom + 8 : rect.top - height - 8;
        const room = Math.min(window.innerHeight - 16, Math.max(height, 360));
        placement = { anchor, top: Math.max(8, Math.min(desired, window.innerHeight - room - 8)) };
        panel.style.maxHeight = `${Math.min(560, window.innerHeight - placement.top - 8)}px`;
      }
      const top = placement.top;
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - pw - 8));
      panel.style.top = `${top}px`;
      panel.style.left = `${left}px`;
      panel.style.transformOrigin = `${Math.max(0, Math.min(pw, (rect.left + rect.right) / 2 - left))}px ${top >= rect.bottom ? "top" : "bottom"}`;
    };

    let positionFrame = 0;
    const queuePosition = () => {
      if (positionFrame) return;
      positionFrame = window.requestAnimationFrame(() => {
        positionFrame = 0;
        positionPanel();
      });
    };

    const close = () => {
      if (closed) return;
      closed = true;
      closeActivePicker = null;
      window.removeEventListener("keydown", onKeydown, true);
      window.removeEventListener("scroll", queuePosition, true);
      window.removeEventListener("resize", queuePosition);
      if (positionFrame) window.cancelAnimationFrame(positionFrame);
      const focusIsInside = document.activeElement === host;
      host.remove();
      data.onClose?.();
      if (focusIsInside && previousFocus?.isConnected && !previousFocus.closest("[hidden], [inert]")) {
        previousFocus.focus({ preventScroll: true });
      }
    };

    function renderCreateGroups() {
      newGroup.replaceChildren(new Option(copy.ungrouped, ""));
      for (const group of groups) newGroup.add(new Option(group.name, group.id));
      if (destinationGroup && !groups.some(group => group.id === destinationGroup)) {
        const missing = new Option(copy.missingGroup, destinationGroup);
        missing.disabled = true;
        newGroup.add(missing);
      }
      newGroup.value = destinationGroup;
      newGroup.parentElement.hidden = !groups.length && !destinationGroup;
    }

    function suggestedName() {
      const name = searchInput.value.trim();
      return !empty.hidden && name.length <= newInput.maxLength ? name : "";
    }

    function setCreating(value) {
      if (busy || !canCreate) return;
      creating = value;
      if (value) {
        previousScroll = folderScroll.scrollTop;
        const preferred = browsedGroup ?? (ordinaryProject(selected) && selectedFolder() ? groupFor(selectedFolder()) : data.defaultGroupId);
        destinationGroup = groups.some(group => group.id === preferred) ? preferred : "";
        renderCreateGroups();
      }
      newInput.value = value ? suggestedName() : "";
      changeNotice("");
      renderFolders();
      if (!value) folderScroll.scrollTop = previousScroll;
      const backTarget = filterText() ? searchInput : toggleCreate;
      (value ? newInput : backTarget).focus({ preventScroll: true });
      if (isPopover) queuePosition();
    }

    function updateProjects(next = {}) {
      if (closed) return;
      const active = shadow.activeElement;
      const previousGroup = groupFor(selectedFolder());
      const top = folderScroll.scrollTop;
      if (next.folders !== undefined) {
        rowsById.clear();
        folders = availableFolders(next.folders);
      }
      if (Array.isArray(next.groups)) groups = next.groups;
      if (Array.isArray(next.recentProjectIds)) recent = next.recentProjectIds;
      const currentGroup = groupFor(selectedFolder());
      if (currentGroup !== previousGroup) {
        folded.delete(currentGroup);
        browsedGroup = undefined;
      }
      if (selected && !selectedFolder() && !creating) changeNotice(copy.missing);
      if (summaryEl.textContent === copy.missing && selectedFolder()) changeNotice("");
      if (creating) renderCreateGroups();
      renderFolders();
      folderScroll.scrollTop = top;
      // 即便复用了按钮，移出 DOM 再插回也会丢掉焦点。
      if (active && shadow.activeElement !== active) {
        const routes = [
          [".lon-folder", "project"], [".lon-recent-item", "recent"], [".lon-group-toggle", "group"], [".lon-group-jump", "group"]
        ];
        const [selector, key] = routes.find(([selector]) => active.matches(selector)) || [];
        const replacement = selector && [...choices.querySelectorAll(selector)].find(element =>
          element.dataset[key] === active.dataset[key] && !element.closest("[hidden]") && !element.disabled);
        (replacement || (!searchWrap.hidden ? searchInput : panel)).focus({ preventScroll: true });
      }
      if (isPopover) queuePosition();
    }

    // 新建和应用归属共用一次确认。
    const resolveProjectId = async () => {
      const name = pendingNewName();
      if (!name) return hasChoice() ? { ok: true, projectId: selected || null } : { ok: false, error: copy.missing };
      const groupId = destinationGroup || null;
      if (groupId && !groups.some(group => group.id === groupId)) return { ok: false, error: copy.missingGroup };
      const create = data.onCreateProject || defaultCreateProject;
      let response = null;
      try { response = await create(name, groupId); } catch { /* 调用方失效时留在浮层里显示失败 */ }
      if (closed) return { ok: false };
      if (response?.ok === false) return { ok: false, error: response.error || copy.createFailed };
      const project = response?.project || response;
      if (!project || !project.id) return { ok: false, error: copy.createFailed };
      if (project.archived) return { ok: false, error: copy.missing };
      if ((project.groupId || null) !== groupId) return { ok: false, error: copy.duplicate };
      if (!folders.some((folder) => folder.id === project.id)) {
        folders = [...folders, { ...project, count: 0 }];
      }
      creating = false;
      newInput.value = "";
      searchInput.value = "";
      selected = project.id;
      browsedGroup = groupFor(project);
      folded.delete(browsedGroup);
      renderFolders();
      return { ok: true, projectId: project.id };
    };

    const submitSelection = async (pickGroup) => {
      if (busy || closed || !reloadBtn.hidden) return;
      busy = true;
      const submitter = shadow.activeElement;
      if (submitter === confirmBtn) panel.focus({ preventScroll: true });
      applyLabel();
      const target = pickGroup ? { ok: true } : await resolveProjectId();
      if (closed) return;
      if (!target.ok) {
        busy = false;
        confirmBtn.disabled = false;
        applyLabel();
        changeNotice(target.error);
        if (shadow.activeElement === panel && submitter === confirmBtn) confirmBtn.focus({ preventScroll: true });
        if (isPopover) queuePosition();
        return;
      }
      // onPick 返回 { ok:false, error } 表示这次没成功（比如这一批已经被处理过），
      // 留在浮层里说明原因，让用户再操作一次；其余情况（成功 / 没返回值）直接关掉。
      let result;
      try {
        result = pickGroup ? await pickGroup() : await data.onPick?.(target.projectId, selectedName());
      } catch (error) {
        result = { ok: false, error: (error && error.message) || copy.failed };
      }
      if (closed) return;
      if (result && result.ok === false) {
        busy = false;
        confirmBtn.disabled = false;
        applyLabel();
        if (result.error) changeNotice(result.error);
        if (result.code === "AI_CONFIG_CHANGED" && data.reloadPlan) {
          confirmBtn.hidden = true;
          reloadBtn.hidden = false;
          footer.hidden = false;
          reloadBtn.focus({ preventScroll: true });
        } else if (shadow.activeElement === panel && submitter === confirmBtn) {
          confirmBtn.focus({ preventScroll: true });
        }
        if (isPopover) queuePosition();
        return;
      }
      close();
    };

    const cancel = async () => {
      if (busy || closed) return;
      busy = true;
      if (data.onCancel) { try { await data.onCancel(); } catch { /* 取消失败也不拦着关掉 */ } }
      close();
    };

    const confirmationOpen = () => data.alternative?.isOpen?.() || data.writing?.isOpen?.();

    function onKeydown(event) {
      if (closed || confirmationOpen() || event.defaultPrevented) return;
      // Shadow root 内的键盘操作不触发收藏库背后的快捷键。
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      const target = event.composedPath()[0];
      const active = panel.contains(target) ? target : shadow.activeElement;
      if (event.key === "Escape") {
        event.preventDefault();
        if (creating) setCreating(false);
        else if ((active === searchInput || active === clearSearch) && searchInput.value) resetSearch();
        else cancel();
        return;
      }
      if (event.key === "Tab") {
        const controls = [...panel.querySelectorAll("button, input, select, summary")]
          .filter((control) => control.getAttribute("tabindex") !== "-1" && !control.disabled && !control.closest("[hidden]"));
        const index = controls.indexOf(shadow.activeElement);
        const next = event.shiftKey
          ? (index <= 0 ? controls.length - 1 : index - 1)
          : (index === controls.length - 1 ? 0 : index + 1);
        event.preventDefault();
        controls[next]?.focus();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const radio = active?.matches(".lon-folder");
      const searching = active === searchInput;
      if ((radio && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) ||
          (searching && ["ArrowUp", "ArrowDown", "Enter"].includes(event.key))) {
        event.preventDefault();
        const choices = visibleProjectRows();
        if (busy || !choices.length) return;
        const index = choices.indexOf(active);
        const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
        const next = searching ? (step < 0 ? choices.length - 1 : 0)
          : event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
          : (index + step + choices.length) % choices.length;
        selectFolder(choices[next].dataset.project);
        choices[next].focus();
        if (event.key === "Enter" && quickMove && choices.length === 1) void submitSelection();
      } else if (event.key === "Enter" && (active === newInput || active === panel || radio)) {
        event.preventDefault();
        void submitSelection();
      }
    }

    function updateSearch() {
      if (busy) return;
      renderFolders();
      folderScroll.scrollTop = 0;
      if (isPopover) queuePosition();
    }
    function resetSearch() {
      if (busy) return;
      searchInput.value = "";
      updateSearch();
      searchInput.focus({ preventScroll: true });
    }
    clearSearch.addEventListener("click", resetSearch);
    searchInput.addEventListener("input", updateSearch);
    newInput.addEventListener("input", applyLabel);
    newGroup.addEventListener("change", () => {
      destinationGroup = newGroup.value;
      changeNotice("");
    });
    toggleCreate.addEventListener("click", () => setCreating(true));
    cancelCreate.addEventListener("click", () => setCreating(false));
    confirmBtn.addEventListener("click", () => void submitSelection());
    reloadBtn.addEventListener("click", () => data.reloadPlan?.());
    cancelBtn.addEventListener("click", cancel);
    closeBtn.addEventListener("click", cancel);
    alternative.addEventListener("click", () => {
      if (!busy && !closed) data.alternative?.open();
    });
    writing.addEventListener("click", () => {
      if (busy || closed || !data.writing || !hasChoice()) return;
      data.writing.open(pendingNewName() || selectedName(), async () => {
        const target = await resolveProjectId();
        return target.ok ? data.writing.confirm(target.projectId) : target;
      });
    });
    $(".lon-backdrop").addEventListener("click", cancel);

    if (isPopover) {
      window.addEventListener("scroll", queuePosition, true);
      window.addEventListener("resize", queuePosition);
    }
    window.addEventListener("keydown", onKeydown, true);

    renderFolders();
    root.classList.toggle("is-immediate", Boolean(immediate));
    closeActivePicker = close;
    if (isPopover) positionPanel();
    if (!closed) {
      // 桌面快速切换可直接打字。触屏保持键盘收起，收藏确认保留回车提交。
      const typeAhead = quickMove && !searchWrap.hidden && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
      (typeAhead ? searchInput : panel).focus({ preventScroll: true });
      revealSelection();
    }

    return { close, setFolderCovers, updateProjects };

    function revealSelection() {
      if (recentList.querySelector('[aria-pressed="true"]')) return;
      const button = folderList.querySelector(".lon-folder.is-selected");
      if (!button || button.closest("[hidden]")) return;
      const scroll = folderScroll.getBoundingClientRect();
      const row = button.getBoundingClientRect();
      if (row.top < scroll.top) folderScroll.scrollTop += row.top - scroll.top;
      else if (row.bottom > scroll.bottom) folderScroll.scrollTop += row.bottom - scroll.bottom;
    }
  }

  function buildStyle() {
    return `
      :host { all: initial; }
      .lon-root, .lon-root *, .lon-root *::before, .lon-root *::after { box-sizing: border-box; }
      .lon-root {
        position: fixed; inset: 0; z-index: 2147483600;
        display: flex; align-items: center; justify-content: center;
        padding: 24px; overflow: auto;
        font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 14px; font-weight: 400; line-height: 1.5;
        letter-spacing: normal; word-spacing: normal; text-align: left;
        text-transform: none; text-indent: 0; white-space: normal; direction: ltr;
        color: var(--lon-ink); -webkit-font-smoothing: antialiased;
        color-scheme: light;
        --lon-card: var(--card, #fff);
        --lon-ink: var(--ink, #292723);
        --lon-muted: var(--muted, #67645d);
        --lon-subtle: var(--subtle, #726d64);
        --lon-line: var(--line, #e6e3dc);
        --lon-field: var(--field, #fff);
        --lon-soft: var(--field-soft, #f5f4f0);
        --lon-soft-hover: var(--btn-soft-hover, #eae7df);
        --lon-focus: var(--accent-ink, #a63816);
        --lon-accent: var(--accent, #ec5c30);
        --lon-soft-accent: var(--accent-soft, #fff0e9);
        --lon-primary: var(--primary, #c04621);
        --lon-on-primary: var(--on-primary, #fff);
        --lon-primary-hover: var(--primary-hover, #a43717);
        --lon-selected: var(--selected-paper, #fff);
        --lon-on-selected: var(--selected-ink, #272520);
        --lon-panel-shadow: var(--shadow-pill, 0 22px 52px -15px rgb(43 34 24 / 34%));
      }
      .lon-root[data-dark="1"] {
        color-scheme: dark;
        --lon-card: var(--card, #262622);
        --lon-ink: var(--ink, #f6f4ef);
        --lon-muted: var(--muted, #bfbdb5);
        --lon-subtle: var(--subtle, #b2afa5);
        --lon-line: var(--line, #3a3934);
        --lon-field: var(--field, #2c2c27);
        --lon-soft: var(--field-soft, #32312d);
        --lon-soft-hover: var(--btn-soft-hover, #414039);
        --lon-focus: var(--accent-ink, #ff9c73);
        --lon-accent: var(--accent, #ff7849);
        --lon-soft-accent: var(--accent-soft, #42291e);
        --lon-primary: var(--primary, #f47a4c);
        --lon-on-primary: var(--on-primary, #26150f);
        --lon-primary-hover: var(--primary-hover, #ff9367);
        --lon-selected: var(--selected-paper, #3c3932);
        --lon-on-selected: var(--selected-ink, #fff9ed);
        --lon-panel-shadow: var(--shadow-pill, 0 22px 52px -15px rgb(0 0 0 / 65%));
      }
      .lon-backdrop {
        position: absolute; inset: 0;
        background: rgb(37 30 24 / 42%);
      }
      .lon-root[data-dark="1"] .lon-backdrop { background: rgb(0 0 0 / 56%); }
      .lon-panel {
        position: relative; display: flex; flex-direction: column; gap: 15px;
        width: min(432px, 100%); max-height: min(648px, calc(100vh - 48px));
        padding: 24px 24px 21px;
        border: 1px solid var(--lon-line); border-radius: 20px;
        background: var(--lon-card); box-shadow: var(--lon-panel-shadow);
        overflow-y: auto; overscroll-behavior-y: contain; outline: none;
      }
      .lon-panel > * { flex-shrink: 0; }
      .lon-root [hidden] { display: none !important; }
      .lon-panel ::selection { background: var(--lon-soft-accent); color: var(--lon-focus); }

      .lon-brand { display: contents; }
      .lon-brand span { order: 1; color: var(--lon-muted); font-size: 13px; font-weight: 650; letter-spacing: -.2px; }
      .lon-create-back:not([hidden]) + .lon-brand img { display: none; }
      .lon-logo {
        display: block; width: 30px; height: 30px; border-radius: 23%;
        box-shadow: 0 3px 9px -4px rgb(43 34 24 / 22%);
      }
      .lon-title { flex: 1; min-width: 0; margin: 0; font-size: 20px; font-weight: 740; letter-spacing: -.35px; line-height: 1.35; color: var(--lon-ink); }
      .lon-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .lon-close {
        flex: none; width: 30px; height: 30px; display: grid; place-items: center; margin: -3px -3px 0 0; padding: 0;
        border: 0; border-radius: 7px; background: transparent; color: var(--lon-muted); cursor: pointer;
      }
      .lon-close:hover { background: var(--lon-soft); color: var(--lon-ink); }
      :is(.lon-close, .lon-group-jump, .lon-create-back) svg {
        flex: none;
        width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round;
      }
      .lon-source { margin: 9px 0 0; color: var(--lon-muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .lon-summary { margin: 7px 0 0; color: var(--lon-muted); font-size: 13px; line-height: 1.65; }
      .lon-summary:empty { display: none; }
      .lon-summary[data-error="1"] { color: var(--lon-focus); }

      .lon-pages { border: 1px solid var(--lon-line); border-radius: 10px; background: var(--lon-soft); padding: 11px 13px; }
      .lon-pages[hidden] { display: none; }
      .lon-pages > summary { display: flex; align-items: center; gap: 7px; cursor: pointer; color: var(--lon-muted); font-size: 12.5px; font-weight: 650; list-style: none; }
      .lon-pages > summary::-webkit-details-marker { display: none; }
      .lon-chev { color: var(--lon-subtle); font-size: 10px; }
      .lon-pages[open] .lon-chev { transform: rotate(90deg); }
      .lon-page-list { display: flex; flex-direction: column; gap: 5px; margin: 10px 0 2px; padding: 0 2px 0 0; list-style: none; max-height: 112px; overflow: auto; }
      .lon-page-list li { display: flex; align-items: baseline; gap: 8px; font-size: 12px; line-height: 1.5; }
      .lon-page-no { flex: none; min-width: 15px; color: var(--lon-subtle); font-size: 10.5px; font-weight: 650; font-variant-numeric: tabular-nums; text-align: right; }
      .lon-page-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--lon-ink); opacity: .82; }

      .lon-panel > .lon-box { display: flex; flex: 0 1 auto; flex-direction: column; gap: 9px; min-height: 0; }
      .lon-box > * { flex-shrink: 0; }
      .lon-search {
        min-height: 36px; display: flex; align-items: center; gap: 9px;
        padding: 0 10px; border: 1px solid var(--lon-line); border-radius: 9px; background: var(--lon-soft);
      }
      .lon-search:focus-within, .lon-new-input:focus {
        border-color: var(--lon-focus); background: var(--lon-field);
        box-shadow: 0 0 0 3px var(--lon-soft-accent);
      }
      .lon-search svg { flex: none; width: 15px; height: 15px; fill: none; stroke: var(--lon-muted); stroke-width: 1.6; stroke-linecap: round; }
      .lon-search input {
        width: 100%; min-width: 0; padding: 7px 0; border: 0; outline: none; background: transparent;
        color: var(--lon-ink); font: inherit; font-size: 13px;
      }
      .lon-search input::-webkit-search-cancel-button { display: none; }
      .lon-clear-search {
        display: grid; place-items: center; flex: none; width: 28px; height: 28px; margin-right: -6px;
        border: 0; border-radius: 6px; background: transparent; cursor: pointer;
      }
      .lon-clear-search:hover { background: var(--lon-soft-hover); }
      .lon-search input::placeholder { color: var(--lon-subtle); }
      .lon-box > .lon-choices { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
      .lon-fixed-projects { flex: none; margin-bottom: 4px; }
      .lon-fixed-projects:empty { display: none; }
      .lon-folders {
        flex: 1 1 auto; min-height: 44px; max-height: min(274px, 42dvh); overflow: auto; overscroll-behavior-y: contain;
        padding: 3px; margin: -3px;
      }
      .lon-folder-list { display: flex; flex-direction: column; gap: 4px; }
      .lon-folder, .lon-recent-item {
        display: flex; align-items: center; gap: 11px; width: 100%;
        border: 1px solid transparent; border-radius: 10px; padding: 8px 10px;
        background: transparent; color: var(--lon-ink);
        font-family: inherit; font-size: 13.5px; text-align: left; cursor: pointer;
        transition: background-color var(--motion-fast, 120ms);
      }
      :is(.lon-folder, .lon-recent-item):hover { background: var(--lon-soft); }
      :is(.lon-folder, .lon-recent-item):active { background: var(--lon-soft-hover); }
      .lon-folder.is-selected {
        background: var(--lon-selected);
        color: var(--lon-on-selected);
        border-color: var(--lon-line);
        box-shadow: var(--selected-shadow, inset 3px 0 var(--lon-accent));
      }
      .lon-folder-icon { display: block; flex: none; width: 30px; height: 30px; border-radius: 7px; overflow: hidden; }
      .lon-folder-thumb { width: 100%; height: 100%; object-fit: cover; display: block; }
      .lon-special-icon, .lon-calendar { width: 100%; height: 100%; display: block; }
      .lon-folder-ph {
        width: 100%; height: 100%; display: grid; place-items: center;
        background: var(--lon-soft); color: var(--lon-ink); font-size: 13px; font-weight: 660;
      }
      .lon-folder-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; font-weight: 650; }
      .lon-folder-label { display: flex; flex: 1; min-width: 0; align-items: baseline; gap: 8px; }
      .lon-folder-context { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--lon-muted); font-size: 11px; }
      .lon-folder-count { flex: none; color: var(--lon-subtle); font-size: 11.5px; font-weight: 650; font-variant-numeric: tabular-nums; }
      .lon-folder.is-selected .lon-folder-count { color: var(--lon-muted); }
      .lon-folder-tick { flex: none; width: 14px; color: inherit; font-size: 13px; font-weight: 800; opacity: 0; }
      .lon-folder.is-selected .lon-folder-tick { color: var(--lon-focus); opacity: 1; }
      .lon-recent {
        display: grid; grid-template-columns: repeat(var(--recent-count), minmax(0, 1fr)); gap: 6px;
        padding: 9px 0 12px; margin-bottom: 5px; border-bottom: 1px solid var(--lon-line);
        container-type: inline-size;
      }
      .lon-recent-label {
        grid-column: 1 / -1; display: flex; align-items: center; gap: 5px; margin: 0 0 1px 2px;
        color: var(--lon-muted); font-size: 11.5px; font-weight: 620;
      }
      .lon-recent-label svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.55; stroke-linecap: round; }
      .lon-recent-item { min-width: 0; min-height: 36px; gap: 7px; padding: 7px 8px; border-color: var(--lon-line); border-radius: 9px; }
      .lon-recent-item[aria-pressed="true"] {
        color: var(--lon-focus); background: var(--lon-soft-accent);
        border-color: color-mix(in srgb, var(--lon-focus) 38%, var(--lon-line));
      }
      .lon-recent-item .lon-folder-icon { width: 22px; height: 22px; border-radius: 5px; }
      .lon-recent-item .lon-folder-label { flex-direction: column; align-items: stretch; gap: 2px; line-height: 1.35; }
      .lon-recent-item .lon-folder-name { flex: none; font-size: 13px; }
      @container (max-width: 350px) {
        .lon-recent-item .lon-folder-icon { display: none; }
      }
      .lon-group-heading { display: flex; align-items: stretch; gap: 2px; }
      .lon-group-toggle, .lon-group-jump, .lon-create-toggle, .lon-create-back {
        display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 5px 8px;
        border: 0; border-radius: 7px; background: transparent; color: var(--lon-muted); font: inherit; cursor: pointer;
      }
      .lon-group-toggle { flex: 1; min-width: 0; text-align: left; }
      .lon-group-jump { flex: none; max-width: 41%; justify-content: center; min-width: 32px; gap: 4px; font-size: 12px; }
      .lon-group-jump span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .lon-group-heading:has([aria-expanded="true"]) .lon-group-jump span { display: none; }
      :is(.lon-group-toggle, .lon-group-jump, .lon-create-toggle, .lon-create-back):hover:not(:disabled) {
        background: var(--lon-soft); color: var(--lon-ink);
      }
      .lon-group-toggle:disabled { color: var(--lon-muted); cursor: default; opacity: 1; }
      .lon-group-icon { display: block; width: 19px; height: 19px; }
      .lon-group-icon.is-muted { filter: grayscale(1); opacity: .75; }
      .lon-group-chevron {
        flex: none; width: 6px; height: 6px; margin-inline: 1px 2px; border: solid currentColor;
        border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg);
      }
      .lon-group-toggle[aria-expanded="true"] .lon-group-chevron { transform: rotate(45deg); }
      .lon-group-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--lon-ink); }
      .lon-group-count {
        flex: none; margin-left: auto; padding-inline: 5px; border-radius: 5px;
        color: var(--lon-muted); font-variant-numeric: tabular-nums; font-size: 11px; background: var(--lon-soft);
      }
      .lon-group-heading:has(.lon-group-jump) .lon-group-count { margin-left: 0; }
      .lon-group-projects { margin-left: 11px; border-left: 1px solid var(--lon-line); padding-left: 7px; }
      .lon-group-projects .lon-folder { gap: 8px; min-height: 36px; padding: 5px 8px; }
      .lon-group-projects .lon-folder-icon { width: 24px; height: 24px; border-radius: 6px; }
      .lon-empty {
        display: flex; flex-direction: column; align-items: center; justify-content: safe center;
        min-height: 100%; padding: 12px 0; gap: 9px; color: var(--lon-muted); font-size: 13px;
      }
      .lon-empty p { margin: 0; }
      .lon-empty .lon-create-toggle { background: var(--lon-soft-accent); padding-inline: 12px; }
      .lon-empty .lon-create-toggle:hover { color: var(--lon-focus); background: var(--lon-soft-hover); }
      @media (max-height: 480px) { .lon-empty img { display: none; } }

      .lon-create-slot { min-height: 32px; }
      .lon-create-toggle { max-width: 100%; color: var(--lon-focus); font-size: 13px; font-weight: 650; }
      .lon-create-toggle span:first-child { font-size: 18px; line-height: 1; }
      .lon-create-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .lon-create { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); }
      .lon-create label { display: grid; gap: 6px; min-width: 0; color: var(--lon-ink); font-size: 13px; }
      .lon-create label span { font-weight: 650; }
      .lon-create-group select {
        min-width: 0; min-height: 38px; padding: 7px 10px; border: 1px solid var(--lon-line); border-radius: 10px;
        background: var(--lon-field); color: var(--lon-ink); font: inherit;
      }
      .lon-heading .lon-create-back { margin-left: -5px; color: var(--lon-ink); }

      .lon-new-input {
        width: 100%; border: 1px solid var(--lon-line); border-radius: 10px; padding: 10px 12px;
        background: var(--lon-soft); color: var(--lon-ink);
        font-family: inherit; font-size: 13px; outline: none;
      }
      .lon-new-input::placeholder { color: var(--lon-subtle); }
      .lon-panel :is(button, summary, select):focus-visible { outline: 2px solid var(--lon-focus); outline-offset: 1px; }

      .lon-hint { margin: 0; color: var(--lon-subtle); font-size: 11.5px; text-align: center; }
      .lon-foot, .lon-ai-options { display: flex; gap: 10px; }
      .lon-foot {
        position: sticky; bottom: 0; z-index: 1; padding-top: 14px;
        border-top: 1px solid var(--lon-line); background: var(--lon-card);
      }
      .lon-ai-options[hidden] { display: none; }
      .lon-foot button, .lon-ai-options button {
        border-radius: 10px; padding: 10px; font-family: inherit; font-size: 13.5px; cursor: pointer;
        min-width: 0; min-height: 42px; overflow-wrap: anywhere;
        transition: background-color var(--motion-fast, 120ms);
      }
      .lon-ghost, .lon-writing { flex: 1; border: 1px solid var(--lon-line); background: transparent; color: var(--lon-ink); font-weight: 650; }
      .lon-ghost:hover, .lon-writing:hover { background: var(--lon-soft); }
      .lon-reload, .lon-primary {
        flex: 1.7; border: 0; background: var(--lon-primary);
        color: var(--lon-on-primary); font-weight: 700;
      }
      :is(.lon-primary, .lon-reload):is(:hover, :active):not(:disabled) { background: var(--lon-primary-hover); }
      .lon-primary:disabled { opacity: .62; cursor: default; box-shadow: none; }

      .lon-folders::-webkit-scrollbar, .lon-page-list::-webkit-scrollbar { width: 8px; }
      .lon-folders::-webkit-scrollbar-thumb, .lon-page-list::-webkit-scrollbar-thumb { border-radius: 99px; background: var(--lon-line); }
      .lon-folders::-webkit-scrollbar-track, .lon-page-list::-webkit-scrollbar-track { background: transparent; }

      /* ── 浮层（贴着卡片按钮）：没有灰色遮罩、定位在按钮旁边 ── */
      .lon-root.lon-popover {
        display: block; padding: 0; pointer-events: none;
      }
      .lon-root.lon-popover .lon-backdrop {
        background: transparent; pointer-events: auto;
      }
      .lon-root.lon-popover .lon-panel {
        position: absolute; pointer-events: auto;
        width: min(360px, calc(100vw - 16px));
        border-radius: 15px;
        max-height: min(560px, calc(100vh - 16px));
      }
      .lon-root.lon-popover .lon-title { margin-top: 0; }
      .lon-root.lon-quick-move .lon-panel { padding: 16px; gap: 12px; }
      .lon-quick-move .lon-folders { max-height: min(360px, 60dvh); }
      .lon-quick-move .lon-foot { padding-top: 0; border: 0; }
      .lon-quick-move .lon-foot button { min-height: 32px; padding: 6px; }
      @media (prefers-reduced-motion: no-preference) {
        .lon-group-chevron { transition: transform var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(.23,1,.32,1)); }
        .lon-root:not(.is-immediate, .lon-popover) .lon-backdrop {
          transition: opacity var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(.23,1,.32,1));
        }
        .lon-root:not(.is-immediate) .lon-panel {
          transition: opacity var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(.23,1,.32,1)),
            transform var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(.23,1,.32,1));
        }
        @starting-style {
          .lon-root:not(.is-immediate, .lon-popover) .lon-backdrop { opacity: 0; }
          .lon-root:not(.is-immediate) .lon-panel { opacity: 0; transform: scale(.96); }
        }
        .lon-foot button, .lon-ai-options button {
          transition: background-color var(--motion-fast, 150ms) var(--ease-out, cubic-bezier(.23,1,.32,1)),
            scale 120ms var(--ease-out, cubic-bezier(.23,1,.32,1));
        }
        :is(.lon-foot button, .lon-ai-options button):active:not(:disabled) { scale: .97; }
      }

      @media (max-width: 460px) {
        .lon-root { padding: 12px; }
        .lon-panel { gap: 12px; padding: 18px 16px 14px; border-radius: 14px; }
        .lon-title { font-size: 18px; }
      }
      @media (max-height: 540px) {
        .lon-panel { gap: 9px; padding-block: 13px 11px; scrollbar-width: thin; }
        .lon-logo { width: 25px; height: 25px; }
        .lon-title { font-size: 17px; }
        .lon-summary { font-size: 12px; line-height: 1.45; }
        .lon-box { gap: 6px; }
        .lon-fixed-projects .lon-folder { padding-block: 5px; }
        .lon-folders { min-height: 36px; }
        .lon-foot { padding-top: 8px; }
        .lon-foot button, .lon-ai-options button { min-height: 36px; padding: 7px; font-size: 12px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .lon-folder, .lon-recent-item, .lon-foot button, .lon-ai-options button { transition: none; }
      }
    `;
  }

  window.openFolderPicker = openFolderPicker;
})();
