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
  async function defaultCreateProject(name) {
    let response = null;
    try { response = await chrome.runtime.sendMessage({ type: "CREATE_PROJECT", name }); }
    catch { /* 上下文失效时安静失败 */ }
    return response?.project || null;
  }

  function safeRuntimeUrl(path) {
    try { return chrome.runtime.getURL(path); }
    catch { return ""; }
  }

  function openFolderPicker(options) {
    const data = options || {};
    const isPopover = !!data.anchor;
    const quickMove = isPopover && data.quickMove === true;
    const language = data.language === "en" || (!data.language && document.documentElement.lang === "en") ? "en" : "zh-CN";
    const copy = language === "en" ? {
      projects: "Choose a project", newProject: "New project name", cancel: "Cancel", moveTitle: "Move this save to which project?",
      saveTitle: "Add to which project?", saveSingleTitle: "Add this page to which project?",
      singleSaved: "This page is already added — confirming will move it to the selected project", singleNew: "Choose a project to add this page",
      singleWriting: "AI will draft a title and summary with one request at most. Your provider may charge for it.",
      saveAndDraft: (name) => `Add to “${name}” and draft`,
      createAndDraft: (name) => `Create “${name}” and draft`, reload: "Review updated plan",
      batchSaved: (total, saved) => `${total} tabs, including ${saved} already added — confirming will move them to the selected project`,
      batchNew: (total) => `${total} tabs — choose a project to start adding them`, pages: (n) => `View the ${n} pages to be added`,
      newMove: "Type a new project name and press Enter to move", newSave: "Type a new project name and press Enter to add", inbox: "Inbox",
      processing: "Working…", createMove: (name) => `Create “${name}” and move`, createSave: (name) => `Create “${name}” and add`,
      moveTo: (name) => `Move to “${name}”`, saveTo: (name) => `Add to “${name}”`, createFailed: "Couldn’t create the project. Try again.",
      justSaveTo: (name) => `Just add to “${name}”`, justCreateSave: (name) => `Create “${name}” and just add`,
      failed: "Something went wrong. Try again."
    } : {
      projects: "选择项目", newProject: "新建项目名称", cancel: "取消", moveTitle: "把这篇放到哪个项目？",
      saveTitle: "添加到哪个项目？", saveSingleTitle: "把这个网页添加到哪个项目？",
      singleSaved: "这个网页已经添加过——确认后会一并移进你选的项目", singleNew: "选好项目后就会添加这个网页",
      singleWriting: "AI 会为网页拟写标题和摘要，最多发送 1 次请求，服务商可能计费。",
      saveAndDraft: (name) => `添加到「${name}」并拟写`,
      createAndDraft: (name) => `新建「${name}」并拟写`, reload: "查看更新后的方案",
      batchSaved: (total, saved) => `共 ${total} 个标签页，其中 ${saved} 个已经添加过——确认后会一并移进你选的项目`,
      batchNew: (total) => `共 ${total} 个标签页，选好项目后就会开始添加`, pages: (n) => `查看将要添加的 ${n} 个网页`,
      newMove: "输入新项目名，回车直接移入", newSave: "输入新项目名，回车直接添加进去", inbox: "等待整理",
      processing: "正在处理…", createMove: (name) => `新建「${name}」并移入`, createSave: (name) => `新建「${name}」并添加`,
      moveTo: (name) => `移动到「${name}」`, saveTo: (name) => `添加到「${name}」`, createFailed: "新建项目失败，请重试。",
      justSaveTo: (name) => `仅添加到「${name}」`, justCreateSave: (name) => `新建「${name}」并仅添加`,
      failed: "操作失败，请重试。"
    };

    closeActivePicker?.();
    const previousFocus = data.anchor || document.activeElement;
    const immediate = document.activeElement?.matches(":focus-visible");

    // 主题：跟着设置走；设置为「跟随系统」时看系统偏好。
    const themeSetting = data.theme || "light";
    const prefersDark = !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const dark = themeSetting === "dark" || (themeSetting !== "light" && prefersDark);

    let folders = Array.isArray(data.folders) ? data.folders.slice() : [];
    const pages = Array.isArray(data.pages) ? data.pages : [];
    const savedCount = Number(data.savedCount) || 0;
    let selected = typeof data.selected === "string" ? data.selected : "";
    let busy = false;
    let closed = false;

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
      : `<div class="lon-brand">${brandIcon ? `<img class="lon-logo" src="${brandIcon}" width="34" height="34" alt="" />` : ""}LeafMoor</div>`;

    const root = document.createElement("div");
    root.className = "lon-root" + (isPopover ? " lon-popover" : "");
    if (dark) root.setAttribute("data-dark", "1");
    root.innerHTML = `
      <div class="lon-backdrop"></div>
      <div class="lon-panel" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="leafmoor-picker-title">
        <header>
          ${brandHtml}
          <h2 class="lon-title" id="leafmoor-picker-title"></h2>
          <p class="lon-summary" aria-live="polite"></p>
        </header>
        <details class="lon-pages">
          <summary><span class="lon-chev">▸</span><span class="lon-pages-label"></span></summary>
          <ul class="lon-page-list"></ul>
        </details>
        <div class="lon-box">
          <div class="lon-folders" role="radiogroup" aria-label="${copy.projects}">
            <div class="lon-folder-list"></div>
          </div>
          <input class="lon-new-input" maxlength="28" placeholder="" aria-label="${copy.newProject}" />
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
    const summaryEl = $(".lon-summary");
    const pageDetails = $(".lon-pages");
    const pagesLabel = $(".lon-pages-label");
    const pageList = $(".lon-page-list");
    const folderList = $(".lon-folder-list");
    const newInput = $(".lon-new-input");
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

    // 标题 / 摘要 / 页面清单：浮层（改卡片项目）和整屏弹窗（收藏网页）文案不同。
    if (isPopover) {
      $(".lon-title").textContent = data.titleText || copy.moveTitle;
      summaryEl.textContent = "";
      pageDetails.hidden = true;
    } else {
      const single = pages.length <= 1;
      // 整屏弹窗的默认标题；单篇收藏时再换成更具体的那句。
      $(".lon-title").textContent = copy.saveTitle;
      if (single) {
        $(".lon-title").textContent = copy.saveSingleTitle;
        summaryEl.textContent = savedCount > 0 ? copy.singleSaved : data.writeSingle ? copy.singleWriting : copy.singleNew;
        pageDetails.hidden = pages.length === 0;
        pageDetails.open = pages.length === 1;
      } else {
        summaryEl.textContent = savedCount > 0 ? copy.batchSaved(pages.length, savedCount) : copy.batchNew(pages.length);
      }
    }
    pagesLabel.textContent = pages.length === 1
      ? (language === "en" ? "Page to add" : "要添加的网页")
      : copy.pages(pages.length);
    pages.forEach((page, index) => {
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

    // 侧栏只选已有项目。长列表复用输入框搜索，搜索词不能进入新建项目流程。
    if (quickMove) {
      root.classList.add("lon-quick-move");
      confirmBtn.hidden = true;
      newInput.type = "search";
      newInput.removeAttribute("maxlength");
      newInput.placeholder = language === "en" ? "Search projects" : "搜索项目";
      newInput.setAttribute("aria-label", newInput.placeholder);
      newInput.hidden = folders.length <= 6;
      $(".lon-box").prepend(newInput);
      if (folders.length === 1) {
        summaryEl.textContent = language === "en" ? "Create your first project in the library." : "还没有项目，可到收藏库新建。";
      }
    } else {
      newInput.placeholder = isPopover ? copy.newMove : copy.newSave;
    }

    // 输入框里写下的新项目名（空 = 用上面选中的那个项目）。
    const pendingNewName = () => quickMove ? "" : newInput.value.trim();
    const selectedName = () => {
      if (!selected) return copy.inbox;
      return folders.find((folder) => folder.id === selected)?.name || copy.inbox;
    };
    const applyLabel = () => {
      const name = pendingNewName();
      const add = data.writeSingle ? copy.saveAndDraft : data.writing ? copy.justSaveTo : copy.saveTo;
      const create = data.writeSingle ? copy.createAndDraft : data.writing ? copy.justCreateSave : copy.createSave;
      if (busy) confirmBtn.textContent = copy.processing;
      else if (name) confirmBtn.textContent = isPopover ? copy.createMove(name) : create(name);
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
      img.addEventListener("error", () => icon.replaceChildren(makePlaceholder(folder.name)));
      icon.replaceChildren(img);
    }

    function setFolderCovers(coverByProject) {
      if (closed) return;
      folders.forEach((folder, index) => {
        if (!coverByProject.has(folder.id)) return;
        const updated = { ...folder, cover: coverByProject.get(folder.id) };
        folders[index] = updated;
        renderFolderIcon(folderList.children[index].querySelector(".lon-folder-icon"), updated);
      });
    }

    const applySelection = () => {
      const visible = [...folderList.children].filter(button => !button.hidden);
      const tabStop = visible.find(button => button.dataset.project === selected) || visible[0];
      [...folderList.children].forEach((button, index) => {
        const checked = folders[index].id === selected;
        button.classList.toggle("is-selected", checked);
        button.setAttribute("aria-checked", String(checked));
        button.tabIndex = button === tabStop ? 0 : -1;
      });
      applyLabel();
    };

    const selectFolder = (id) => {
      if (busy || closed) return;
      if (!quickMove) newInput.value = "";
      selected = id;
      applySelection();
    };

    const renderFolders = () => {
      folderList.replaceChildren();
      folders.forEach((folder) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "lon-folder";
        button.dataset.project = folder.id;
        button.setAttribute("role", "radio");

        const icon = document.createElement("span");
        icon.className = "lon-folder-icon";
        renderFolderIcon(icon, folder);
        const name = document.createElement("span");
        name.className = "lon-folder-name";
        name.textContent = folder.name;
        const count = document.createElement("strong");
        count.className = "lon-folder-count";
        count.textContent = String(folder.count || 0);
        const tick = document.createElement("span");
        tick.className = "lon-folder-tick";
        tick.textContent = "✓";
        button.append(icon, name, count, tick);

        button.addEventListener("click", () => {
          selectFolder(folder.id);
          if (quickMove) void submitSelection();
        });
        if (!quickMove) button.addEventListener("dblclick", () => {
          selectFolder(folder.id);
          submitSelection();
        });
        folderList.append(button);
      });
      applySelection();
    };

    const positionPanel = () => {
      if (!data.anchor.isConnected) { close(); return; }
      const rect = data.anchor.getBoundingClientRect();
      const pw = panel.offsetWidth || 360;
      const ph = panel.offsetHeight || 360;
      // 优先放在按钮下方；放不下就翻到上方。水平方向贴着按钮左缘并夹在视口内。
      let top = rect.bottom + 8;
      if (top + ph > window.innerHeight - 8) top = rect.top - ph - 8;
      if (top < 8) top = 8;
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

    // 输入框里写了新项目名 → 先建项目，再应用进去。
    const resolveProjectId = async () => {
      const name = pendingNewName();
      if (!name) return { ok: true, projectId: selected || null };
      const create = data.onCreateProject || defaultCreateProject;
      let project = null;
      try { project = await create(name); } catch { /* 调用方失效时留在浮层里显示失败 */ }
      if (closed) return { ok: false };
      if (!project || !project.id) return { ok: false, error: copy.createFailed };
      if (!folders.some((folder) => folder.id === project.id)) {
        folders = [...folders, { id: project.id, name: project.name, count: 0 }];
      }
      newInput.value = "";
      selected = project.id;
      renderFolders();
      return { ok: true, projectId: project.id };
    };

    const submitSelection = async () => {
      if (busy || closed || !reloadBtn.hidden) return;
      busy = true;
      const submitter = shadow.activeElement;
      if (submitter === confirmBtn) panel.focus({ preventScroll: true });
      confirmBtn.disabled = true;
      applyLabel();
      const target = await resolveProjectId();
      if (closed) return;
      if (!target.ok) {
        busy = false;
        confirmBtn.disabled = false;
        applyLabel();
        summaryEl.textContent = target.error;
        if (shadow.activeElement === panel && submitter === confirmBtn) confirmBtn.focus({ preventScroll: true });
        if (isPopover) queuePosition();
        return;
      }
      // onPick 返回 { ok:false, error } 表示这次没成功（比如这一批已经被处理过），
      // 留在浮层里说明原因，让用户再操作一次；其余情况（成功 / 没返回值）直接关掉。
      let result;
      try {
        result = data.onPick ? await data.onPick(target.projectId, selectedName()) : null;
      } catch (error) {
        result = { ok: false, error: (error && error.message) || copy.failed };
      }
      if (closed) return;
      if (result && result.ok === false) {
        busy = false;
        confirmBtn.disabled = false;
        applyLabel();
        if (result.error) summaryEl.textContent = result.error;
        if (result.code === "AI_CONFIG_CHANGED" && data.reloadPlan) {
          confirmBtn.hidden = true;
          reloadBtn.hidden = false;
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
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
        return;
      }
      const target = event.composedPath()[0];
      const active = panel.contains(target) ? target : shadow.activeElement;
      if (event.key === "Tab") {
        const controls = [...panel.querySelectorAll("button, input, summary")]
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
      const searching = quickMove && active === newInput;
      if ((radio && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) ||
          (searching && ["ArrowUp", "ArrowDown", "Enter"].includes(event.key))) {
        event.preventDefault();
        const choices = [...folderList.children].filter(button => !button.hidden);
        if (busy || !choices.length) return;
        const index = choices.indexOf(active);
        const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
        const next = searching ? (step < 0 ? choices.length - 1 : 0)
          : event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
          : (index + step + choices.length) % choices.length;
        selectFolder(choices[next].dataset.project);
        choices[next].focus();
        if (event.key === "Enter" && choices.length === 1) submitSelection();
      } else if (event.key === "Enter" && (active === newInput || active === panel || radio)) {
        event.preventDefault();
        submitSelection();
      }
    }

    newInput.addEventListener("input", () => {
      if (busy) return;
      if (!quickMove) { applyLabel(); return; }
      const query = newInput.value.trim().toLowerCase();
      const choices = [...folderList.children];
      choices.forEach((button, index) => { button.hidden = !folders[index].name.toLowerCase().includes(query); });
      summaryEl.textContent = choices.some(button => !button.hidden) ? ""
        : language === "en" ? "No matching projects" : "没有匹配的项目";
      applySelection();
    });
    confirmBtn.addEventListener("click", submitSelection);
    reloadBtn.addEventListener("click", () => data.reloadPlan?.());
    cancelBtn.addEventListener("click", cancel);
    alternative.addEventListener("click", () => {
      if (!busy && !closed) data.alternative?.open();
    });
    writing.addEventListener("click", () => {
      if (busy || closed || !data.writing) return;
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
      panel.focus({ preventScroll: true });
      if (quickMove) folderList.querySelector(".is-selected")?.scrollIntoView?.({ block: "nearest" });
    }

    return { close, setFolderCovers };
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
      .lon-panel ::selection { background: var(--lon-soft-accent); color: var(--lon-focus); }

      .lon-brand { display: flex; align-items: center; gap: 9px; color: var(--lon-ink); font-size: 15px; font-weight: 720; letter-spacing: -.25px; }
      .lon-logo {
        display: block; width: 34px; height: 34px; border-radius: 23%;
        box-shadow: 0 3px 9px -4px rgb(43 34 24 / 22%);
      }
      .lon-title { margin: 12px 0 0; font-size: 20px; font-weight: 740; letter-spacing: -.35px; line-height: 1.35; color: var(--lon-ink); }
      .lon-summary { margin: 7px 0 0; color: var(--lon-muted); font-size: 13px; line-height: 1.65; }
      .lon-summary:empty { display: none; }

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

      .lon-box { display: flex; flex-direction: column; gap: 9px; min-height: 0; }
      .lon-folders {
        max-height: min(218px, 42dvh); overflow: auto; overscroll-behavior-y: contain;
        padding: 3px; margin: -3px;
      }
      .lon-folder-list { display: flex; flex-direction: column; gap: 4px; }
      .lon-folder {
        display: flex; align-items: center; gap: 11px; width: 100%;
        border: 1px solid transparent; border-radius: 10px; padding: 8px 10px;
        background: transparent; color: var(--lon-ink);
        font-family: inherit; font-size: 13.5px; text-align: left; cursor: pointer;
        transition: background-color var(--motion-fast, 120ms);
      }
      .lon-folder:hover { background: var(--lon-soft); }
      .lon-folder:active { background: var(--lon-soft-hover); }
      .lon-folder.is-selected {
        background: var(--lon-selected);
        color: var(--lon-on-selected);
        border-color: var(--lon-line);
        box-shadow: var(--selected-shadow, inset 3px 0 var(--lon-accent));
      }
      .lon-folder-icon { display: block; flex: none; width: 30px; height: 30px; border-radius: 7px; overflow: hidden; }
      .lon-folder-thumb { width: 100%; height: 100%; object-fit: cover; display: block; }
      .lon-folder-ph {
        width: 100%; height: 100%; display: grid; place-items: center;
        background: var(--lon-soft); color: var(--lon-ink); font-size: 13px; font-weight: 660;
      }
      .lon-folder-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; font-weight: 650; }
      .lon-folder-count { flex: none; color: var(--lon-subtle); font-size: 11.5px; font-weight: 650; font-variant-numeric: tabular-nums; }
      .lon-folder.is-selected .lon-folder-count { color: var(--lon-muted); }
      .lon-folder-tick { flex: none; width: 14px; color: inherit; font-size: 13px; font-weight: 800; opacity: 0; }
      .lon-folder.is-selected .lon-folder-tick { color: var(--lon-focus); opacity: 1; }

      .lon-new-input {
        width: 100%; border: 1px solid var(--lon-line); border-radius: 10px; padding: 10px 12px;
        background: var(--lon-soft); color: var(--lon-ink);
        font-family: inherit; font-size: 13px; outline: none;
      }
      .lon-new-input::placeholder { color: var(--lon-subtle); }
      .lon-new-input:focus { outline: 2px solid var(--lon-focus); outline-offset: -2px; background: var(--lon-field); }
      .lon-panel :is(button, summary):focus-visible { outline: 2px solid var(--lon-focus); outline-offset: 1px; }

      .lon-hint { margin: 0; color: var(--lon-subtle); font-size: 11.5px; text-align: center; }
      .lon-foot, .lon-ai-options { display: flex; gap: 10px; }
      .lon-foot { padding-top: 14px; border-top: 1px solid var(--lon-line); }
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
      /* 浮层没有品牌标识那一行了，标题的上边距是当初用来跟它拉开距离的，一起收掉，
         否则顶部会白留 12px。 */
      .lon-root.lon-popover .lon-title { margin-top: 0; }
      .lon-root.lon-quick-move .lon-panel { padding: 16px; gap: 12px; }
      .lon-quick-move [hidden] { display: none !important; }
      .lon-quick-move .lon-folders { max-height: min(360px, 60dvh); }
      .lon-quick-move .lon-foot { padding-top: 0; border: 0; }
      .lon-quick-move .lon-foot button { min-height: 32px; padding: 6px; }
      @media (prefers-reduced-motion: no-preference) {
        .lon-root:not(.is-immediate) .lon-panel {
          transition: opacity 150ms cubic-bezier(.23,1,.32,1), transform 150ms cubic-bezier(.23,1,.32,1);
        }
        @starting-style {
          .lon-root:not(.is-immediate) .lon-panel { opacity: .75; transform: scale(.985); }
        }
      }

      @media (max-width: 460px) {
        .lon-root { padding: 12px; }
        .lon-panel { gap: 12px; padding: 18px 16px 14px; border-radius: 14px; }
        .lon-title { font-size: 18px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .lon-folder, .lon-foot button, .lon-ai-options button { transition: none; }
      }
    `;
  }

  window.openFolderPicker = openFolderPicker;
})();
