const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const read = (name) => readFileSync(path.join(root, name), "utf8");
const source = read("ai-body.js");
const url = "https://example.com/article?id=42#reading";
const item = { id: "saved-42", url };
const sourceTab = { id: 7, windowId: 2, url, status: "complete" };
const tabRef = { tabId: 7, windowId: 2, url, documentId: "original", navigationEntryId: "entry-42" };
const firstParagraph = "这篇文章介绍了候鸟如何寻找方向，以及研究人员在迁徙季节如何观测夜空。";
const secondParagraph = "植物と野鳥の関係は季節によって変わり、森の中ではさまざまな音を聞くことができる。";
const thirdParagraph = "Les oiseaux traversent les montagnes au lever du soleil, puis ils se reposent près de la rivière. ";
const article = `<main><article><p>${firstParagraph.repeat(5)}</p><p>${secondParagraph.repeat(5)}</p><p>${thirdParagraph.repeat(4)}</p></article></main>`;

function browser(t, markup = article) {
  const dom = new JSDOM(`<!doctype html><title>Observations</title>${markup}`, { url, runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());
  window.navigation = { currentEntry: { id: tabRef.navigationEntryId }, transition: null };
  window.fetch = () => assert.fail("Extraction must avoid network requests");
  const state = { tab: { ...sourceTab }, documentId: tabRef.documentId, frameId: 0, injections: [], reads: [], queries: 0 };
  const context = vm.createContext({
    AbortSignal,
    chrome: {
      tabs: {
        async get(tabId) {
          state.reads.push(tabId);
          return state.getTab ? state.getTab() : state.tab;
        },
        async query() {
          state.queries += 1;
          return state.openTabs || [state.tab];
        }
      },
      scripting: {
        async executeScript(details) {
          state.injections.push(details);
          assert.equal(details.target.tabId, sourceTab.id);
          assert.equal(details.world, "ISOLATED");
          if (details.target.documentIds) {
            assert.deepEqual(Array.from(details.target.documentIds), [tabRef.documentId]);
            if (!details.target.documentIds.includes(state.documentId)) throw new Error("Document is gone");
          } else {
            assert.deepEqual(Array.from(details.target.frameIds), [0]);
          }
          const injection = { frameId: state.frameId, documentId: state.documentId };
          if (details.files) {
            for (const file of details.files) window.eval(read(file));
            state.afterSetup?.();
          } else {
            injection.result = window.eval(`(${details.func.toString()})(...${JSON.stringify(details.args || [])})`);
          }
          return [injection];
        }
      }
    }
  });
  vm.runInContext(source, context, { filename: "ai-body.js" });
  return { window, state, ...context.LaterOnAIBody };
}

test("extracts multilingual article text and excludes form, hidden, and interface content", async (t) => {
  const hiddenMarkup = `<div hidden>SECRET</div><div aria-hidden='true'>SECRET</div><div class='hidden-css'>SECRET</div>
    <div style='visibility:hidden'>SECRET</div><details><p>SECRET</p></details><div inert>SECRET</div>
    <form><label>SECRET</label><input value='SECRET'><textarea>SECRET</textarea></form>
    <div contenteditable>SECRET</div><button>SECRET</button><p class='lateron-inline-translation'>SECRET</p>
    <div id='lateron-reading-position'>SECRET</div><div role='dialog'>SECRET</div><nav>SECRET</nav>`;
  const { window, state, extract } = browser(t, `<style>.hidden-css { display: none; }</style>` + article.replace("</article>", `${hiddenMarkup}</article>`));
  const original = window.document.documentElement.outerHTML;
  const text = await extract(item, tabRef);
  assert.ok(text.includes(firstParagraph));
  assert.ok(text.includes(secondParagraph));
  assert.ok(text.includes(thirdParagraph.trim()));
  assert.ok(text.includes(`${firstParagraph} ${secondParagraph}`));
  assert.doesNotMatch(text, /SECRET|<[^>]+>/);
  assert.equal(window.document.documentElement.outerHTML, original);
  assert.equal(state.injections.length, 2);
  assert.deepEqual(Array.from(state.injections[0].files), ["vendor/Readability.js", "content-ai-body.js"]);
});

test("caps body length at 6000 without splitting a surrogate pair", async (t) => {
  const { extract } = browser(t, `<article><p>${"A".repeat(5999)}${"🐦".repeat(3000)}</p></article>`);
  assert.equal(await extract(item, tabRef), "A".repeat(5999));
});

test("skips unverified, changed, pending, private, and unloaded tabs before injecting", async (t) => {
  const { state, extract } = browser(t);
  assert.equal(await extract(item, undefined), "");
  assert.equal(await extract(item, { ...tabRef, documentId: "" }), "");
  assert.equal(await extract(item, { ...tabRef, incognito: true }), "");
  assert.equal(await extract(item, { ...tabRef, url: url.replace("id=42", "id=41") }), "");
  assert.deepEqual(state.reads, []);
  for (const change of [{ windowId: 3 }, { discarded: true }, { frozen: true }, { incognito: true }, { status: "loading" },
    { status: "unloaded" }, { pendingUrl: url }, { url: url.replace("id=42", "id=41") }]) {
    state.tab = { ...sourceTab, ...change };
    assert.equal(await extract(item, tabRef), "");
  }
  assert.deepEqual(state.injections, []);
});

test("rechecks exact renderer URL and SPA history entry before reading", async (t) => {
  const { window, extract } = browser(t);
  window.history.pushState({}, "", "?id=41#reading");
  assert.equal(await extract(item, tabRef), "");
  window.history.replaceState({}, "", url);
  window.navigation.currentEntry.id = "different-entry-at-the-same-url";
  assert.equal(await extract(item, tabRef), "");
  window.navigation.currentEntry.id = tabRef.navigationEntryId;
  window.navigation.transition = {};
  assert.equal(await extract(item, tabRef), "");
});

test("rejects a same-URL reload across the two injections and ignores child frames", async (t) => {
  const { state, extract } = browser(t);
  state.afterSetup = () => { state.documentId = "replacement"; };
  assert.equal(await extract(item, tabRef), "");
  assert.equal(state.injections.length, 2);
  state.documentId = tabRef.documentId;
  state.frameId = 1;
  assert.equal(await extract(item, tabRef), "");
  assert.equal(state.injections.length, 3);
});

test("an aborted extraction leaves an in-flight tab lookup without injecting", async (t) => {
  const { state, extract } = browser(t);
  let resolveTab;
  state.getTab = () => new Promise((resolve) => { resolveTab = resolve; });
  const controller = new AbortController();
  const pending = extract(item, tabRef, controller.signal);
  controller.abort();
  assert.equal(await pending, "");
  resolveTab(state.tab);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.injections, []);
});

test("manual lookup binds a single already-loaded exact URL and never guesses among duplicate tabs", async (t) => {
  const { window, state, findOpen, extract } = browser(t);
  assert.equal(await findOpen({ ...item, aiExcluded: true }), null);
  assert.equal(await findOpen({ ...item, url: "file:///private.txt" }), null);
  assert.equal(state.queries, 0);
  state.openTabs = [{ ...sourceTab, id: 8, url: url.replace("id=42", "id=41") }, { ...sourceTab, discarded: true }];
  assert.equal(await findOpen(item), null);
  state.openTabs = [sourceTab, { ...sourceTab, id: 8 }];
  assert.equal(await findOpen(item), null);
  assert.deepEqual(state.injections, []);

  state.openTabs = [sourceTab, { ...sourceTab, id: 8, incognito: true }];
  const found = await findOpen(item);
  assert.deepEqual({ ...found }, tabRef);
  assert.ok((await extract(item, found)).includes(firstParagraph));

  window.history.pushState({}, "", "?id=41#reading");
  assert.equal(await findOpen(item), null);
});
