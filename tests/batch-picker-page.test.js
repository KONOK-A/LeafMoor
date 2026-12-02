const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const batchId = "29d87831-1577-4e8c-9abe-a90cb5518b7c";
const uploadedProjectCover = "data:image/png;base64,AA==";
const uploadedPageCover = "data:image/png;base64,AB==";

async function openPicker(payload) {
  const dom = new JSDOM(read("batch-picker.html"), {
    runScripts: "outside-only", pretendToBeVisual: true,
    url: `chrome-extension://lateron/batch-picker.html#${batchId}`
  });
  const { window } = dom;
  const messages = [];
  let closed = false;
  const cleanup = window.close.bind(window);
  window.close = () => { closed = true; };
  window.chrome = {
    runtime: {
      getURL: (file) => `chrome-extension://lateron/${file}`,
      async sendMessage(message) {
        messages.push({ ...message });
        return message.type === "GET_BATCH_PICKER" ? payload : { ok: true };
      }
    },
    storage: {
      local: {
        async get(keys) {
          if (keys === "laterOnCovers") return { laterOnCovers: { fallback: uploadedPageCover } };
          return {
            laterOnProjects: [{ id: "work", cover: uploadedProjectCover }],
            laterOnItems: [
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
  return { window, messages, cleanup, get closed() { return closed; } };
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
    const shadow = fixture.window.document.getElementById("lateron-folder-picker").shadowRoot;
    const confirm = shadow.querySelector(".lon-primary");
    assert.equal(confirm.textContent, "Add to “Work”");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...shadow.querySelectorAll(".lon-folder-thumb")].map((img) => img.src), [uploadedProjectCover, uploadedPageCover]);
    confirm.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fixture.messages, [
      { type: "GET_BATCH_PICKER", batchId }, { type: "CONFIRM_BATCH_SAVE", batchId, projectId: "work" }
    ]);
    assert.equal(fixture.closed, true);
  } finally { fixture.cleanup(); }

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
  console.log("PASS 扩展确认页加载、封面本地读取、确认与过期反馈");
})().catch((error) => { console.error(error); process.exitCode = 1; });
