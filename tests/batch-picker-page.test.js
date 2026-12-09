const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const batchId = "29d87831-1577-4e8c-9abe-a90cb5518b7c";
const uploadedProjectCover = "data:image/png;base64,AA==";
const uploadedPageCover = "data:image/png;base64,AB==";

async function openPicker(payload, prefersDark = false, confirmResult = { ok: true }, projectRefresh) {
  const dom = new JSDOM(read("batch-picker.html"), {
    runScripts: "outside-only", pretendToBeVisual: true,
    url: `chrome-extension://leafmoor/batch-picker.html#${batchId}`
  });
  const { window } = dom;
  window.matchMedia = query => ({ matches: prefersDark && query === "(prefers-color-scheme: dark)" });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const messages = [];
  const storageListeners = new Set();
  let closed = false;
  const cleanup = window.close.bind(window);
  window.close = () => { closed = true; };
  window.chrome = {
    runtime: {
      getURL: (file) => `chrome-extension://leafmoor/${file}`,
      async sendMessage(message) {
        messages.push({ ...message });
        if (message.type === "CREATE_PROJECT") return { ok: true, project: {
          id: "new-project", name: message.name, ...(message.groupId && { groupId: message.groupId })
        } };
        if (message.type === "CONFIRM_BATCH_SAVE") return confirmResult;
        if (message.type === "GET_BATCH_PICKER" && message.projectsOnly) return { ok: true, payload: projectRefresh };
        return message.type === "GET_BATCH_PICKER" ? payload : { ok: true };
      }
    },
    storage: {
      onChanged: {
        addListener(listener) { storageListeners.add(listener); },
        removeListener(listener) { storageListeners.delete(listener); }
      },
      local: {
        async get(keys) {
          if (keys === "leafMoorCovers") return { leafMoorCovers: { fallback: uploadedPageCover } };
          return {
            leafMoorProjects: [{ id: "work", cover: uploadedProjectCover }],
            leafMoorItems: [
              { id: "missing", projectId: "ideas", image: "local://missing" },
              { id: "fallback", projectId: "ideas", image: "local://fallback" }
            ]
          };
        }
      }
    }
  };
  window.eval(read("picker-ui.js"));
  await window.eval(read("batch-picker.js"));
  return {
    window, messages, cleanup, get closed() { return closed; },
    projectsChanged(changes = { leafMoorProjects: {} }) {
      for (const listener of storageListeners) listener(changes, "local");
    }
  };
}

(async () => {
  const fixture = await openPicker({
    ok: true,
    payload: {
      language: "en", selected: "work", savedCount: 0,
      folders: [{ id: "work", name: "Work" }, { id: "ideas", name: "Ideas" }],
      pages: [{ title: "First page", url: "https://fixture.test/first" }]
    }
  });
  try {
    const shadow = fixture.window.document.getElementById("leafmoor-folder-picker").shadowRoot;
    const confirm = shadow.querySelector(".lon-primary");
    assert.equal(confirm.textContent, "Save to “Work”");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...shadow.querySelectorAll(".lon-folder-thumb")].map((img) => img.src), [uploadedProjectCover, uploadedPageCover]);
    const selected = shadow.querySelector(".lon-folder.is-selected");
    selected.focus();
    const key = (target, key, options) => target.dispatchEvent(new fixture.window.KeyboardEvent("keydown", {
      key, bubbles: true, composed: true, cancelable: true, ...options
    }));
    key(selected, "ArrowDown");
    const nextChoice = shadow.querySelector(".lon-folder.is-selected");
    assert.match(nextChoice.textContent, /Ideas/);
    assert.equal(shadow.activeElement, nextChoice);
    assert.equal(selected.tabIndex, -1);
    key(nextChoice, "ArrowUp");
    assert.equal(shadow.activeElement, selected, "方向键选项目保留原按钮");
    assert.ok(key(shadow.querySelector("summary"), "Enter"));
    assert.ok(key(shadow.querySelector(".lon-foot .lon-ghost"), "Enter"));
    assert.equal(fixture.messages.length, 1, "回车按在清单和取消按钮上时不会走保存");
    const originalChoice = nextChoice;
    originalChoice.click();
    assert.equal(shadow.querySelector(".lon-folder.is-selected"), originalChoice, "选不同项目时保留原按钮");
    selected.click();
    assert.equal(shadow.querySelector(".lon-folder.is-selected"), selected, "鼠标选中保留原按钮");
    selected.dispatchEvent(new fixture.window.MouseEvent("dblclick", { bubbles: true, detail: 2 }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fixture.messages, [
      { type: "GET_BATCH_PICKER", batchId }, { type: "CONFIRM_BATCH_SAVE", batchId, projectId: "work" }
    ]);
    assert.equal(fixture.closed, true);
  } finally { fixture.cleanup(); }

  const ai = await openPicker({
    ok: true,
    payload: {
      language: "zh-CN", theme: "system", selected: "", savedCount: 2,
      folders: [{ id: "", name: "等待整理" }],
      pages: [{ title: "First page", url: "https://fixture.test/first" }],
      ai: { only: false, maxRequests: 1, duplicateSkips: 2 }
    }
  }, true);
  try {
    const document = ai.window.document;
    const shadow = document.getElementById("leafmoor-folder-picker").shadowRoot;
    assert.equal(document.documentElement.dataset.theme, "dark", "AI 确认页跟随系统深色主题");
    assert.equal(shadow.querySelector(".lon-root").dataset.dark, "1");
    const choice = shadow.querySelector(".lon-alternative");
    const confirmation = document.querySelector("#ai-batch-confirm");
    assert.equal(choice.textContent, "AI 逐页整理");
    const enter = new ai.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
    choice.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, false, "键盘能够激活 AI 按钮，且不触发普通保存");
    choice.click();
    assert.equal(confirmation.open, true);
    assert.match(confirmation.textContent, /最多发 1 次模型请求，跳过 2 个重复标签页/);
    assert.deepEqual(ai.messages, [{ type: "GET_BATCH_PICKER", batchId }]);
    document.querySelector("#ai-batch-cancel").click();
    assert.equal(confirmation.open, false);
    assert.equal(ai.closed, false);
    choice.click();
    document.querySelector("#ai-batch-accept").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(ai.messages.at(-1), { type: "CONFIRM_BATCH_SAVE", batchId, mode: "ai" });
    assert.equal(ai.closed, true);
  } finally { ai.cleanup(); }

  const explicitAI = await openPicker({
    ok: true, payload: { language: "en", theme: "light", ai: { only: true, maxRequests: 1, duplicateSkips: 1 } }
  }, true);
  try {
    const document = explicitAI.window.document;
    assert.equal(document.documentElement.dataset.theme, "light", "显式浅色主题优先");
    assert.equal(document.getElementById("leafmoor-folder-picker"), null);
    assert.equal(document.querySelector("#ai-batch-confirm").open, true);
    assert.match(document.querySelector("#ai-batch-details").textContent, /up to 1 request to.+skipping 1 duplicate tab\./);
    document.querySelector("#ai-batch-cancel").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(explicitAI.messages.at(-1), { type: "CANCEL_BATCH_SAVE", batchId });
    assert.equal(explicitAI.closed, true);
  } finally { explicitAI.cleanup(); }

  const batchWithWriting = {
    ok: true, payload: {
      language: "en", selected: "work", savedCount: 1,
      groups: [{ id: "research", name: "Research" }],
      folders: [{ id: "work", name: "Work", groupId: "research" }],
      pages: [{ title: "Example", url: "https://fixture.test/first" }],
      ai: { only: false, maxRequests: 2, duplicateSkips: 1, writing: true, autoMove: true }
    }
  };
  const writing = await openPicker(batchWithWriting);
  try {
    const document = writing.window.document;
    const shadow = document.getElementById("leafmoor-folder-picker").shadowRoot;
    const chooseWrite = shadow.querySelector(".lon-writing");
    const confirm = document.querySelector("#ai-batch-confirm");
    const newProject = shadow.querySelector(".lon-new-input");
    const plain = shadow.querySelector(".lon-primary");
    const organize = shadow.querySelector(".lon-alternative");
    assert.equal(plain.textContent, "Save to “Work” only");
    assert.match(organize.textContent, /Draft & sort/);
    assert.equal(chooseWrite.textContent, "Save to project & draft");
    organize.click();
    assert.match(document.querySelector("#ai-batch-details").textContent, /Clear matches move automatically/);
    document.querySelector("#ai-batch-cancel").click();
    chooseWrite.click();
    assert.equal(confirm.open, true);
    assert.match(confirm.textContent, /Save to “Work” & draft/);
    assert.match(confirm.textContent, /up to 2 requests.+skipping 1 duplicate tab/);
    document.querySelector("#ai-batch-cancel").click();
    assert.equal(confirm.open, false);
    assert.deepEqual(writing.messages, [{ type: "GET_BATCH_PICKER", batchId }]);
    shadow.querySelector(".lon-create-toggle").click();
    assert.equal(shadow.querySelector(".lon-create-group select").value, "research");
    newProject.value = "Fresh reading";
    newProject.dispatchEvent(new writing.window.Event("input", { bubbles: true }));
    chooseWrite.click();
    assert.match(confirm.textContent, /Save to “Fresh reading” & draft/);
    assert.equal(writing.messages.length, 1, "确认写作前不新建项目");
    document.querySelector("#ai-batch-accept").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(writing.messages.slice(1), [
      { type: "CREATE_PROJECT", batchId, name: "Fresh reading", groupId: "research" },
      { type: "CONFIRM_BATCH_SAVE", batchId, mode: "write", projectId: "new-project" }
    ]);
    assert.equal(writing.closed, true);
  } finally { writing.cleanup(); }

  const staleSingle = await openPicker({
    ok: true, payload: { ...batchWithWriting.payload, ai: undefined, writeSingle: true, savedCount: 0 }
  }, false, { ok: false, code: "AI_CONFIG_CHANGED", error: "The AI settings changed." });
  try {
    const shadow = staleSingle.window.document.getElementById("leafmoor-folder-picker").shadowRoot;
    const save = shadow.querySelector(".lon-primary");
    assert.equal(save.textContent, "Save to “Work” & draft");
    save.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(save.hidden, true);
    assert.equal(shadow.querySelector(".lon-reload").hidden, false);
    assert.match(shadow.querySelector(".lon-summary").textContent, /settings changed/);
    assert.equal(staleSingle.closed, false);
  } finally { staleSingle.cleanup(); }

  const justSave = await openPicker(batchWithWriting);
  try {
    const document = justSave.window.document;
    const shadow = document.getElementById("leafmoor-folder-picker").shadowRoot;
    shadow.querySelector(".lon-primary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(document.querySelector("#ai-batch-confirm").open, false);
    assert.deepEqual(justSave.messages.at(-1), { type: "CONFIRM_BATCH_SAVE", batchId, projectId: "work" });
  } finally { justSave.cleanup(); }

  const live = await openPicker(batchWithWriting, false, { ok: true }, {
    groups: [{ id: "archive-study", name: "Reading room" }],
    folders: [
      { id: "", name: "Inbox" },
      { id: "current", name: "Reading list", groupId: "archive-study" }
    ],
    recentProjectIds: ["current"]
  });
  try {
    const shadow = live.window.document.getElementById("leafmoor-folder-picker").shadowRoot;
    const search = shadow.querySelector("input[type=search]");
    search.value = "reading";
    search.dispatchEvent(new live.window.Event("input", { bubbles: true }));
    live.projectsChanged();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(search.value, "reading", "project edits preserve the active search");
    live.projectsChanged({ leafMoorProjectGroups: { newValue: [{ id: "archive-study", name: "Study desk" }] } });
    assert.equal(shadow.querySelector(".lon-group-name").textContent, "Study desk");
    assert.equal(live.messages.length, 2, "renaming the group does not request the whole directory again");
    const save = shadow.querySelector(".lon-primary");
    assert.equal(save.disabled, true, "an unavailable selection requires a new choice");
    shadow.querySelector('.lon-folder[data-project="current"]').click();
    save.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(live.messages.slice(1), [
      { type: "GET_BATCH_PICKER", batchId, projectsOnly: true },
      { type: "CONFIRM_BATCH_SAVE", batchId, projectId: "current" }
    ]);
    assert.equal(live.closed, true);
    live.projectsChanged();
    assert.equal(live.messages.length, 3, "the picker cleans up its project watcher");
  } finally { live.cleanup(); }

  const expired = await openPicker({ ok: false, language: "en", error: "This selection has expired" });
  try {
    const status = expired.window.document.getElementById("batch-status");
    const button = expired.window.document.getElementById("batch-close");
    assert.equal(status.textContent, "This selection has expired");
    assert.equal(button.hidden, false);
    assert.equal(button.textContent, "Close");
    button.click();
    assert.equal(expired.closed, true);
  } finally { expired.cleanup(); }
  console.log("PASS 扩展确认页加载、封面本地读取、AI 费用确认、取消与过期反馈");
})().catch((error) => { console.error(error); process.exitCode = 1; });
