// Worker-only migration. Publish all new local keys and the completion marker
// together, after the databases are durable. Cleanup can resume on a later wake.
(() => {
  const cleanupKey = "leafMoorUpgradeCleanup";
  const local = chrome.storage.local;
  const suffixes = [
    "Items", "Projects", "Order", "Covers", "Settings", "ReadingPositions", "CollectionGeneration",
    "ActiveProject", "LastProjectId", "CurrentItem", "Filter", "FilterChosen", "OnboardingSeen",
    "PanelProjectScrollLeft", "CleanupV165", "RecentItems", "Diag", "PanelDiag", "LocateDiag",
    "AIRevision", "AIJobs", "AIJobBatches", "AIQuickWriteApprovals", "DeepVideoJob", "DeepVideoJobs", "DeepNeedsPrune", "RefreshBatch"
  ];
  const alarmSuffixes = ["AutoClean", "AIJobsRecovery", "DeepVideoRecovery", "DeepVideoPrune", "RefreshRecovery"];

  async function identify(key, endings, matches) {
    for (const suffix of endings) {
      if (key.endsWith(suffix) && await matches(key.slice(0, -suffix.length))) return suffix;
    }
    return null;
  }

  function removeDatabase(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Close older extension pages to finish the upgrade"));
    });
  }

  async function cleanup(plan, matches) {
    // Revalidate persisted cleanup targets before removing anything.
    const databases = [];
    for (const name of plan.databases) {
      if (await identify(name, ["AI", "VideoSummaries", "Materials"], matches)) databases.push(name);
    }
    await globalThis.LeafMoorDatabaseUpgrade.finalize(databases);
    for (const name of databases) await removeDatabase(name);
    const keys = [];
    for (const key of plan.keys) if (await identify(key, suffixes, matches)) keys.push(key);
    for (const alarm of await chrome.alarms?.getAll?.() || []) {
      if (await identify(alarm.name, alarmSuffixes, matches)) await chrome.alarms.clear(alarm.name);
    }
    await local.remove([...keys, cleanupKey]);
  }

  async function run(versionKey, matches) {
    const state = await local.get([versionKey, cleanupKey]);
    let plan = state[cleanupKey];
    if (!state[versionKey]) {
      // getKeys is available from Chromium 130. Older versions enumerate once on upgrade.
      const keys = local.getKeys ? await local.getKeys() : Object.keys(await local.get(null));
      const names = new Map();
      for (const key of keys) {
        const suffix = await identify(key, suffixes, matches);
        if (!suffix) continue;
        const next = "leafMoor" + suffix;
        if (keys.includes(next) || names.has(next)) throw new Error("Conflicting collection keys");
        names.set(next, key);
      }
      const databases = await globalThis.LeafMoorDatabaseUpgrade.run(matches);
      const previous = [...names.values()];
      const values = previous.length ? await local.get(previous) : {};
      const write = { [versionKey]: 1 };
      for (const [next, key] of names) {
        if (!Object.hasOwn(values, key)) throw new Error("Collection changed during upgrade");
        write[next] = values[key];
      }
      if (previous.length || databases.length) {
        plan = { keys: previous, databases };
        write[cleanupKey] = plan;
      }
      await local.set(write);
    }
    if (plan) await cleanup(plan, matches).catch(() => {
      console.warn("LeafMoor will retry storage cleanup on the next background start.");
    });
  }

  globalThis.LeafMoorUpgrade = { run };
})();
