const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const preview = {
  ok: true, language: "en", dateName: "2026-12-02", suggestedTitle: "2026-12-02-02", projects: [{ id: "work", name: "Work" }],
  tabs: [{ title: "<b>First</b>", url: "https://example.test/1" }, { title: "Second", url: "https://example.test/2" }]
};
async function page(t, respond) {
  const dom = new JSDOM(read("tab-pack.html"), { url: "chrome-extension://test/tab-pack.html#request", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.chrome = { runtime: { sendMessage: async message => respond(message) } };
  await window.eval(read("tab-pack.js"));
  return { window, get: selector => window.document.querySelector(selector) };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("tab pack confirmation defaults to keeping tabs and reports partial closures", async t => {
  const messages = [];
  const { get, window } = await page(t, message => {
    messages.push({ ...message });
    if (message.type === "GET_TAB_PACK") return preview;
    return messages.length === 2 ? { ok: false, error: "Storage busy" } : { ok: true, title: "Research", count: 2, closed: 1, closeFailed: 1 };
  });
  assert.equal(get("#tab-list li").firstChild.textContent, "<b>First</b>");
  assert.equal(get("#tab-list b"), null);
  assert.equal(get("#close-tabs").checked, false);
  assert.equal(get("#project").selectedIndex, 0);
  assert.equal(get("#pack-title").placeholder, preview.suggestedTitle);
  get("#save").click();
  await tick();
  assert.deepEqual(messages.at(-1), { type: "CONFIRM_TAB_PACK", token: "request", title: "", projectId: null, closeTabs: false });
  assert.equal(get("#status").textContent, "Storage busy");
  assert.equal(get("#save").disabled, false);
  get("#project").value = "work";
  get("#pack-title").value = " Research ";
  get("#close-tabs").click();
  assert.equal(get("#close-hint").hidden, false);
  get("#save").click();
  window.document.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await tick();
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.at(-1), { type: "CONFIRM_TAB_PACK", token: "request", title: "Research", projectId: "work", closeTabs: true });
  assert.match(get("#status").textContent, /Research.*2 tabs.*1 closed.*close 1/);
  assert.equal(get("#pack-form").hidden, true);
});

test("expired previews expose only the close action", async t => {
  const { get } = await page(t, () => ({ ok: false, error: "Preview expired", language: "en" }));
  assert.equal(get("#status").textContent, "Preview expired");
  assert.equal(get("#pack-form").hidden, true);
  assert.equal(get("#done").hidden, false);
});

test("a preview that expires while filling in the form cannot be submitted again", async t => {
  const { get } = await page(t, ({ type }) => type === "GET_TAB_PACK" ? preview : {
    ok: false, expired: true, error: "Reopen the preview."
  });
  get("#save").click();
  await tick();
  assert.equal(get("#status").textContent, "Reopen the preview.");
  assert.equal(get("#done").hidden, false);
  assert.equal(get("#pack-form").hidden, true);
});
