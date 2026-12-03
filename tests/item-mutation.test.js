// 真实后台代码 + 隔离、复制式 storage；不抓取网络、不读取真实收藏。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { webcrypto } = require('crypto');
const root = path.resolve(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));
const event = () => ({ addListener() {} });
const store = { leafMoorItems: [], leafMoorSettings: {} };
let failWrite = false;
let onMessage;
const local = {
  async get(keys) {
    const names = typeof keys === 'string' ? [keys] : keys;
    return clone(Object.fromEntries(names.filter(k => k in store).map(k => [k, store[k]])));
  },
  async set(patch) {
    if (failWrite && patch.leafMoorItems) { failWrite = false; throw new Error('fixture write failure'); }
    Object.assign(store, clone(patch));
  },
  async remove(key) { delete store[key]; }
};
const chrome = {
  storage: { local, onChanged: event() },
  alarms: { create() {}, onAlarm: event() },
  contextMenus: { removeAll(cb) { cb?.(); }, create() {}, onClicked: event() },
  commands: { onCommand: event() },
  runtime: { onInstalled: event(), onStartup: event(), onMessage: { addListener(fn) { onMessage = fn; } }, getURL: p => `chrome-extension://fixture/${p}` },
  tabs: { onUpdated: event(), onRemoved: event(), onCreated: event() },
  action: {}, sidePanel: { setPanelBehavior() {} }
};
const ctx = vm.createContext({ chrome, console, URL, crypto: webcrypto, setTimeout, clearTimeout, setInterval, clearInterval, importScripts() {} });
vm.runInContext(fs.readFileSync(path.join(root, 'url-utils.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'collection-storage.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'ai-save.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), ctx);
ctx.showActionFeedback = async () => {};
ctx.notifyTab = async () => {};
ctx.invalidatePendingSaves = async () => {};
const page = name => ({ url: `https://fixture.test/${name}`, title: name, image: "", id: name });
(async () => {
  store.leafMoorItems = [page('delete'), page('keep'), page('recent')];
  store.leafMoorCovers = { delete: 'data:delete', keep: 'data:keep' };
  store.leafMoorOrder = { all: ['delete', 'keep'], project: ['delete', 'recent'] };
  store.leafMoorCurrentItem = 'delete';
  store.leafMoorReadingPositions = { delete: 450, keep: 650 };
  let result = await ctx.mutateItems({ operation: 'delete', ids: ['delete', 'missing'] });
  assert.strictEqual(result.affected, 1);
  assert.deepStrictEqual(store.leafMoorItems.map(it => it.id), ['keep', 'recent']);
  assert.deepStrictEqual(store.leafMoorCovers, { keep: 'data:keep' });
  assert.deepStrictEqual(store.leafMoorOrder, { all: ['keep'], project: ['recent'] });
  assert.strictEqual(store.leafMoorCurrentItem, null);
  assert.deepStrictEqual(store.leafMoorReadingPositions, { keep: 650 });

  store.leafMoorItems = [page('keep'), page('delete')];
  await Promise.all([
    ctx.saveItem(page('concurrent'), { silent: true }),
    ctx.mutateItems({ operation: 'delete', ids: ['delete'] }),
    ctx.mutateItems({ operation: 'update', ids: ['delete'], patch: { status: 'reading' } })
  ]);
  assert.deepStrictEqual(store.leafMoorItems.map(it => it.title).sort(), ['concurrent', 'keep'], '并发添加保留，迟到的状态更新不能复活已删除网页');

  store.leafMoorCovers = { keep: 'data:keep' };
  const before = clone(store);
  failWrite = true;
  await assert.rejects(ctx.mutateItems({ operation: 'delete', ids: ['keep'] }), /fixture write failure/);
  assert.deepStrictEqual(store, before, '提交失败时网页、封面和排序均不改变');
  result = await ctx.mutateItems({ operation: 'delete', ids: ['keep'] });
  assert.strictEqual(result.affected, 1, '失败后可以重试，队列不会堵塞');
  assert.strictEqual(store.leafMoorCovers.keep, undefined);

  store.leafMoorItems = [{ ...page('done'), status: 'done', doneAt: 123 }];
  await ctx.mutateItems({ operation: 'update', ids: ['done'], patch: { status: 'done' } });
  assert.strictEqual(store.leafMoorItems[0].doneAt, 123, '已读日期不因重复标记重置');
  await assert.rejects(ctx.mutateItems({ operation: 'invalid', ids: [] }), /Invalid/);
  store.leafMoorProjects = [{ id: "removed", name: "Removed" }, { id: "work", name: "Work" }];
  store.leafMoorItems = [{ ...page("inside"), projectId: "removed" }];
  await Promise.all([
    ctx.saveItem(page("new"), { silent: true }),
    ctx.deleteProject("removed")
  ]);
  assert.deepStrictEqual(store.leafMoorItems.map(it => it.title), ["new"]);
  await assert.rejects(ctx.mutateItems({ operation: "update", ids: [store.leafMoorItems[0].id], patch: { projectId: "removed" } }), /no longer available/);

  store.leafMoorItems = [{ ...page("cover"), image: "local://cover" }];
  store.leafMoorCovers = { cover: "data:image/jpeg;base64,old" };
  const beforeCover = clone(store);
  failWrite = true;
  await assert.rejects(ctx.mutateItems({ operation: "update", ids: ["cover"], cover: "" }), /fixture write failure/);
  assert.deepStrictEqual(store, beforeCover, "a failed update must preserve the old cover and its reference");
  result = await ctx.mutateItems({ operation: "update", ids: ["cover"], cover: "data:image/jpeg;base64,new" });
  assert.deepStrictEqual(clone(result), { ok: true, affected: 1 }, "a mutation returns a compact acknowledgement");
  assert.strictEqual(store.leafMoorCovers.cover, "data:image/jpeg;base64,new");
  assert.strictEqual(store.leafMoorItems[0].image, "local://cover");

  store.leafMoorReadingPositions = { cover: 800 };
  store.leafMoorDiag = { lastCoverTitle: "Example" };
  const beforeClear = clone(store);
  failWrite = true;
  await assert.rejects(ctx.clearCollection(), /fixture write failure/);
  assert.deepStrictEqual(store, beforeClear, "clear does not leave partial data on failure");
  const requestClear = (url) => new Promise(resolve => {
    if (onMessage({ type: "CLEAR_COLLECTION" }, { url }, resolve) !== true) resolve(undefined);
  });
  assert.strictEqual(await requestClear(chrome.runtime.getURL("library.html")), undefined);
  assert.deepStrictEqual(store, beforeClear, "another extension page cannot clear the collection");
  assert.strictEqual((await requestClear(chrome.runtime.getURL("settings.html"))).ok, true);
  assert.deepStrictEqual(store.leafMoorItems, []);
  assert.deepStrictEqual(store.leafMoorCovers, {});
  assert.deepStrictEqual(store.leafMoorReadingPositions, {});
  assert.deepStrictEqual(store.leafMoorDiag, {});
  assert.strictEqual(store.leafMoorProjects.length, 1, "clear preserves projects");
  assert.ok(store.leafMoorCollectionGeneration);
  store.leafMoorSettings.autoCleanEnabled = true;
  store.leafMoorItems = [page("ordered")];
  await Promise.all([ctx.updateCollectionSettings({ autoCleanEnabled: false }), ctx.updateItemOrder("unfiled", ["ordered"])]);
  assert.strictEqual(store.leafMoorSettings.autoCleanEnabled, false, "a concurrent order write keeps the new cleanup setting");
  assert.strictEqual(store.leafMoorSettings.defaultSort, "custom");

  const duplicateId = "dup";
  store.leafMoorItems = [
    { ...page("old"), id: duplicateId, status: "done", doneAt: Date.now() - 40 * 86400000 },
    { ...page("keep"), id: duplicateId, status: "unread" }
  ];
  store.leafMoorCovers = { [duplicateId]: "data:existing" };
  store.leafMoorSettings.autoCleanEnabled = true;
  await assert.rejects(ctx.mutateItems({ operation: "delete", ids: [duplicateId] }), /same ID/);
  assert.strictEqual(store.leafMoorItems.length, 2);
  await ctx.purgeExpiredItems();
  assert.deepStrictEqual(store.leafMoorItems.map(item => item.title), ["keep"]);
  assert.strictEqual(store.leafMoorCovers[duplicateId], "data:existing");

  store.leafMoorItems = [{ ...page("ai"), projectId: null, aiExcluded: true }];
  const change = patch => ctx.mutateItems({ operation: "update", ids: ["ai"], patch });
  await change({ projectId: null }); // Explicitly keeping a page in the inbox invalidates an earlier suggestion.
  await change({ title: "New title" });
  await change({ status: "reading", aiRevision: 0, aiExcluded: false });
  assert.equal(store.leafMoorItems[0].aiRevision, 2);
  assert.equal(store.leafMoorItems[0].aiExcluded, true);
  store.leafMoorProjects = [{ id: "work", name: "Work" }];
  await ctx.updateProject("work", { aiEligible: false, aiKeywords: ["  Unreal ", "UNREAL", "引擎"] });
  assert.deepEqual(store.leafMoorProjects[0].aiKeywords, ["Unreal", "引擎"]);
  assert.equal(store.leafMoorProjects[0].aiEligible, false);
  store.leafMoorItems = [{ ...page("repo"), url: "https://github.com/example/notes", githubText: "Original README" }];
  await ctx.mutateItems({ operation: "update", ids: ["repo"], patch: { title: "My notes", githubText: "Replacement" } });
  assert.equal(store.leafMoorItems[0].githubText, "Original README");
  await ctx.mutateItems({ operation: "update", ids: ["repo"], patch: { url: "https://example.org/other" } });
  assert.equal(store.leafMoorItems[0].githubText, undefined);
  console.log('PASS 删除原子提交、封面/排序/阅读标记清理、并发添加/修改、失败保留与重试');
})().catch(error => { console.error(error); process.exitCode = 1; });
