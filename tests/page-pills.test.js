const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const script = fs.readFileSync(path.resolve(__dirname, "..", "page-pills.js"), "utf8");
const pageUrl = "https://example.com/article";
const guide = { text: "Click the LeafMoor icon to open the side panel.", dismiss: "Dismiss tip" };

function capturePills(t) {
  const dom = new JSDOM("", { url: pageUrl, runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());
  const timers = new Map();
  let sequence = 0;
  window.setTimeout = (callback, delay) => {
    const id = ++sequence;
    timers.set(id, { callback, delay });
    return id;
  };
  window.clearTimeout = (id) => timers.delete(id);
  window.eval(script);
  const stack = () => window.document.querySelector("#leafmoor-pill-stack");
  const tick = (delay) => {
    for (const [id, timer] of [...timers]) {
      if (timer.delay !== delay || !timers.delete(id)) continue;
      timer.callback();
    }
  };
  return { window, render: window.LeafMoorPagePills.render, stack, timers, tick };
}

test("the first-save tip keeps the success message and can be dismissed with the keyboard", (t) => {
  const { window, render, stack, timers } = capturePills(t);
  assert.equal(render([{ text: "Page added", guide }], 0, "", pageUrl), true);
  const card = stack().firstElementChild;
  const status = card.querySelector('[role="status"]');
  assert.equal(status.firstChild.textContent, "Page added");
  assert.equal(status.querySelector(".leafmoor-pill-note").textContent, guide.text);
  const close = card.querySelector("button");
  assert.equal(close.getAttribute("aria-label"), guide.dismiss);
  assert.equal(timers.size, 1);
  close.focus();
  assert.equal(timers.size, 0);
  close.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(stack(), null);
});

test("the tip times out without interaction and the old document receives no notice", (t) => {
  const { render, stack, tick } = capturePills(t);
  assert.equal(render([{ text: "Page added", guide }], 0, "", "https://example.com/old"), false);
  assert.equal(stack(), null);
  render([{ text: "Page added", guide }], 0, "", pageUrl);
  tick(9000);
  assert.equal(stack(), null);
  render([{ text: "Page added" }], 0, "", pageUrl);
  assert.equal(stack().firstElementChild.textContent, "Page added");
  assert.equal(stack().querySelector("button"), null);
});
