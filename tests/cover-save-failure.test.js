const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const installWorker = require("./helpers/item-mutation");

function readFunction(source, name) {
  const start = source.search(new RegExp("^(?:async )?function " + name + "\\(", "m"));
  assert.ok(start >= 0, name);
  const end = source.indexOf("\n}", start) + 2;
  return source.slice(start, end);
}

(async () => {
  for (const file of ["library.js", "sidepanel.js"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");
    const oldCover = "data:image/jpeg;base64,old";
    const newCover = "data:image/jpeg;base64,new";
    const store = {
      leafMoorItems: [{ id: "a", title: "Old", description: "Summary", image: "local://a" }],
      leafMoorCovers: { a: oldCover }
    };
    let failWrite = false;
    let dialogReady;
    let tellDialog;
    let visible;
    let notice;
    const context = vm.createContext({
      chrome: { storage: { local: {
        async get(keys) { return structuredClone(Object.fromEntries(keys.map(key => [key, store[key]]))); },
        async set(patch) {
          if (failWrite) throw new Error("write failure");
          Object.assign(store, structuredClone(patch));
        }
      } }, runtime: {} },
      collectionRevision: 0, collectionGeneration: 0, items: structuredClone(store.leafMoorItems), covers: { ...store.leafMoorCovers },
      status: {}, tr: key => key, IS_EMPTY_SUMMARY: /^$/,
      showToast(text) { notice = text; }, renderProjects() {}, renderProjectFilters() {},
      render() { visible = structuredClone({ item: context.items[0], cover: context.covers.a }); },
      resolveImage() { return context.covers.a; }, ensureDialogLoaded: async () => {},
      LeafMoorDialog: { prompt(options) {
        return new Promise(resolve => { tellDialog = resolve; dialogReady(options); });
      } }
    });
    installWorker(context);
    vm.runInContext(["isTabPack", "commitItemMutation", "editItem"].map(name => readFunction(source, name)).join("\n"), context);

    const opening = new Promise(resolve => { dialogReady = resolve; });
    const firstEdit = context.editItem(context.items[0]);
    assert.equal((await opening).cover.value, oldCover);
    // A second view replaces the cover while the title editor remains open.
    context.covers.a = newCover;
    store.leafMoorCovers.a = newCover;
    tellDialog({ ok: true, values: { title: "Revised", cover: oldCover } });
    await firstEdit;
    assert.equal(store.leafMoorCovers.a, newCover, file);
    assert.equal(visible.cover, newCover);
    assert.equal(visible.item.title, "Revised", "updates the card even before a storage notification");
    assert.equal(visible.item.description, "Summary", "a title-only edit leaves the summary intact");

    const removing = new Promise(resolve => { dialogReady = resolve; });
    const secondEdit = context.editItem(context.items[0]);
    assert.equal((await removing).cover.value, newCover);
    failWrite = true;
    tellDialog({ ok: true, values: { cover: "" } });
    await secondEdit;
    assert.equal(store.leafMoorCovers.a, newCover);
    assert.equal(store.leafMoorItems[0].image, "local://a");
    assert.equal(file === "library.js" ? notice : context.status.textContent, "operationFailed");
  }
  console.log("PASS edits preserve concurrent cover changes and leave the previous cover intact after a failed write");
})().catch(error => { console.error(error); process.exitCode = 1; });
