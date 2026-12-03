const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
// The upstream attribution is intentionally retained in the documentation.
const upstream = /github\.com\/gaoyiiiii\/([\w-]+)/.exec(read("README.md"))[1];
const prefix = upstream[0].toLowerCase() + upstream.slice(1);
const oldItems = prefix + "Items";
const oldSettings = prefix + "Settings";

test("extension, build and test sources consistently use the current project name", () => {
  const files = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name);
  for (const dir of ["_locales", "scripts", "tests"]) {
    for (const file of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      const name = path.join(dir, file);
      if (fs.statSync(path.join(root, name)).isFile()) files.push(name);
    }
  }
  const source = files.filter(name => /\.(?:[cm]?js|json|html|css|py)$/i.test(name) &&
    !/^tests[\\/](?:fixtures[\\/]|[a-z]+-preview\.html$)/.test(name));
  const oldName = upstream.toLowerCase();
  assert.notEqual(oldName, "leafmoor");
  assert.deepEqual(source.filter(name => name.toLowerCase().includes(oldName) ||
    read(name).toLowerCase().includes(oldName)), []);
});

function worker(data, options = {}) {
  const calls = [];
  const local = {
    getKeys: async () => Object.keys(data),
    async get(keys) {
      const names = keys === null ? Object.keys(data) : [keys].flat();
      return structuredClone(Object.fromEntries(names.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]])));
    },
    async set(values) {
      if (options.failWrite) throw Error("write failed");
      Object.assign(data, structuredClone(values));
    },
    async remove(keys) {
      if (options.failCleanup) throw Error("cleanup interrupted");
      for (const key of [keys].flat()) delete data[key];
    }
  };
  if (options.olderBrowser) delete local.getKeys;
  const context = vm.createContext({
    crypto: webcrypto, TextEncoder,
    chrome: { storage: { local }, alarms: {
      getAll: async () => [{ name: prefix + "AutoClean" }, { name: "leafMoorAutoClean" }],
      clear: async name => calls.push(name)
    } },
    LeafMoorDatabaseUpgrade: {
      async run() { calls.push("copy"); return []; },
      async finalize() { calls.push("finalize"); }
    }
  });
  for (const file of ["storage-upgrade.js", "storage.js"]) vm.runInContext(read(file), context, { filename: file });
  return { ...context.LeafMoorStorage, calls };
}

test("first reads and writes wait for one upgrade, including on browsers without getKeys", async () => {
  const data = { [oldItems]: [{ id: "one", title: upstream }], [oldSettings]: { language: "en" }, otherItems: [7] };
  const { local, calls } = worker(data, { olderBrowser: true });
  const [saved] = await Promise.all([local.get("leafMoorItems"), local.set({ leafMoorSettings: { language: "zh-CN" } })]);
  assert.deepEqual(saved.leafMoorItems, [{ id: "one", title: upstream }]);
  assert.deepEqual(data.leafMoorSettings, { language: "zh-CN" });
  assert.deepEqual(data.otherItems, [7]);
  assert.equal(oldItems in data || oldSettings in data, false);
  assert.deepEqual(calls, ["copy", "finalize", prefix + "AutoClean"]);
});

test("a failed commit retains the original collection and allows retry", async () => {
  const data = { [oldItems]: [1] };
  const options = { failWrite: true };
  const { ready } = worker(data, options);
  await assert.rejects(ready(), /write failed/);
  assert.deepEqual(data, { [oldItems]: [1] });
  options.failWrite = false;
  await ready();
  assert.deepEqual(data.leafMoorItems, [1]);
  assert.equal(oldItems in data, false);
});

test("cleanup resumes after restart without restoring removed items or overwriting edits", async () => {
  const data = { [oldItems]: [1], [oldSettings]: { language: "en" } };
  const first = worker(data, { failCleanup: true });
  await first.ready();
  assert.ok(data.leafMoorUpgradeCleanup);
  await first.local.set({ leafMoorItems: [], leafMoorSettings: { language: "zh-CN" } });
  const second = worker(data);
  await second.ready();
  assert.equal(second.calls.includes("copy"), false);
  assert.deepEqual(data, { leafMoorStorageVersion: 1, leafMoorItems: [], leafMoorSettings: { language: "zh-CN" } });
});

test("conflicting keys stop migration before copying databases or deleting either copy", async () => {
  const data = { [oldItems]: [1], leafMoorItems: [2] };
  const { local, calls } = worker(data);
  await assert.rejects(local.get("leafMoorItems"), /Conflicting/);
  assert.deepEqual(calls, []);
  assert.deepEqual(data, { [oldItems]: [1], leafMoorItems: [2] });
});

test("a newly opened view waits for the worker and drops only the obsolete preview snapshot", async () => {
  const events = [];
  let finish;
  const oldPreview = prefix + "PanelCache";
  const localStorage = {
    [oldPreview]: "stale", leafMoorPanelCache: "current", otherPanelCache: "unrelated",
    removeItem(key) { delete this[key]; }
  };
  const context = vm.createContext({
    crypto: webcrypto, TextEncoder, localStorage,
    chrome: {
      storage: { local: { async get(key) { events.push(key); return {}; } } },
      runtime: { sendMessage({ type }) {
        events.push(type);
        return new Promise(resolve => { finish = resolve; });
      } }
    }
  });
  vm.runInContext(read("storage.js"), context);
  const loading = context.LeafMoorStorage.local.get("leafMoorItems");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["leafMoorStorageVersion", "LEAFMOOR_STORAGE_READY"]);
  finish({ ok: true });
  await loading;
  assert.equal(events.at(-1), "leafMoorItems");
  assert.equal(oldPreview in localStorage, false);
  assert.equal(localStorage.leafMoorPanelCache, "current");
  assert.equal(localStorage.otherPanelCache, "unrelated");
});
