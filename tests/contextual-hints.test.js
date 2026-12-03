const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "contextual-hints.js"), "utf8");
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, values = {}, language = "zh-CN") {
  const dom = new JSDOM(`<!DOCTYPE html><html lang="${language}"><body>
    <dialog class="lon-guide"></dialog>
    <div id="library" hidden></div><div id="bulk" hidden></div><div id="video" hidden></div>
    <button type="button" id="focus">完成</button>
  </body></html>`, { runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  const doc = window.document;
  const host = id => doc.getElementById(id);
  let update;
  const emit = (changes, area = "local") => update(changes, area);
  const writes = [];
  window.chrome = {
    storage: {
      local: {
        async get() { return structuredClone(values); },
        async set(patch) {
          writes.push(structuredClone(patch));
          Object.assign(values, patch);
          emit(Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, { newValue: value }])));
        }
      },
      onChanged: { addListener(listener) { update = listener; } }
    }
  };
  let resolveGuide;
  window.LeafMoorOnboarding = {
    ready: new Promise(resolve => { resolveGuide = resolve; })
  };
  const observers = [];
  window.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.element = null; }
  };
  function observe(id, ratio) {
    const observer = observers.find(current => current.element?.parentElement === host(id));
    assert.ok(observer, `the ${id} tip should be observed`);
    observer.callback([{ isIntersecting: ratio > 0, intersectionRatio: ratio }]);
  }
  window.eval(source);
  return {
    api: window.LeafMoorContextHints, host, writes, emit, observe, resolveGuide,
    guide(open) {
      doc.querySelector("dialog").toggleAttribute("open", open);
      doc.dispatchEvent(new window.Event(open ? "leafmoor-guide-open" : "leafmoor-guide-close"));
    }
  };
}

test("tips wait for the main guide and count as seen only when visible", async t => {
  const h = fixture(t);
  h.api.show("library", h.host("library"), () => h.host("focus"));
  await turn();
  assert.equal(h.host("library").hidden, true);
  h.guide(true);
  h.resolveGuide();
  await turn();
  assert.equal(h.host("library").hidden, true);
  assert.equal(h.writes.length, 0);
  h.guide(false);
  assert.equal(h.host("library").hidden, false);
  assert.match(h.host("library").querySelector('[role="status"]').textContent, /单击.*双击/);
  h.observe("library", 0.3);
  assert.equal(h.writes.length, 0);
  h.observe("library", 0.7);
  assert.deepEqual(h.writes, [{ leafMoorTipLibrary: true }]);
  assert.equal(h.host("library").hidden, false, "the storage event must not hide the notice it just displayed");
  const button = h.host("library").querySelector("button");
  button.focus();
  button.click();
  assert.equal(h.host("library").hidden, true);
  assert.equal(h.host("focus").ownerDocument.activeElement, h.host("focus"));
  h.api.show("library", h.host("library"));
  assert.equal(h.host("library").hidden, true);
});

test("turning off tips hides them immediately and leaves unviewed tips available", async t => {
  const h = fixture(t, {}, "en");
  h.api.show("bulk", h.host("bulk"));
  h.resolveGuide();
  await turn();
  assert.match(h.host("bulk").textContent, /mark as read/);
  h.emit({ leafMoorSettings: { newValue: { contextualTips: false } } });
  assert.equal(h.host("bulk").hidden, true);
  assert.equal(await h.api.wants("video"), false);
  assert.equal(h.writes.length, 0);
  h.emit({ leafMoorSettings: { newValue: { contextualTips: true } } });
  assert.equal(h.host("bulk").hidden, false);
  h.emit({ leafMoorTipBulk: { newValue: true } });
  assert.equal(h.host("bulk").hidden, true, "a tip already seen elsewhere should not reappear here");
});

test("prior tutorial dismissal and prior use stay independent of other tips", async t => {
  const h = fixture(t, { leafMoorOnboardingSeen: true, leafMoorTipLibrary: true });
  h.resolveGuide();
  await turn();
  h.api.show("library", h.host("library"));
  h.api.complete("video");
  h.api.show("video", h.host("video"));
  h.api.show("bulk", h.host("bulk"));
  assert.equal(h.host("library").hidden, true);
  assert.equal(h.host("video").hidden, true);
  assert.equal(h.host("bulk").hidden, false);
  assert.deepEqual(h.writes, [{ leafMoorTipVideo: true }]);
});
