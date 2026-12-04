// Feed committed navigation events to the actual reading tracker in view tests.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

module.exports = function readingTabs(storage) {
  const open = new Map();
  const ignore = { addListener() {} };
  let updated;
  let writes = Promise.resolve();
  const tabs = {
    get: async id => open.get(id),
    query: async () => [...open.values()],
    onUpdated: { addListener(fn) { updated = fn; } },
    onActivated: ignore
  };
  const context = vm.createContext({
    URL, chrome: { storage, tabs, runtime: { onMessage: ignore } },
    queueItemWrite(task) { return writes = writes.then(task); }
  });
  for (const file of ["url-utils.js", "reading-position-background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../..", file), "utf8"), context, { filename: file });
  }
  return (id, url) => {
    const tab = { id, url, active: true };
    open.set(id, tab);
    updated(id, { status: "loading", url }, tab);
    return writes;
  };
};
