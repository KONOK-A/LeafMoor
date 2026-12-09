// Every extension page and the worker wait for the same committed storage version.
// Only the worker migrates data. A page opened during an upgrade must not initialize
// an empty collection or overwrite settings while the old data is still being copied.
(() => {
  const versionKey = "leafMoorStorageVersion";
  const local = chrome.storage.local;
  let pending;
  let reported = false;

  // Match the exact historical namespace by its lowercase UTF-8 SHA-256 fingerprint.
  // The prefix comes from an existing key, database or backup. A suffix alone is
  // insufficient to identify a database that can be moved or a backup we can import.
  async function legacyNamespace(prefix) {
    if (typeof prefix !== "string" || !/^[a-z]+$/i.test(prefix)) return false;
    const bytes = new TextEncoder().encode(prefix.toLowerCase());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("") ===
      "836f47aa3397e4cded78d4176fcbb5e2876321ce8f042c7489430ec351e428d9";
  }

  function reportFailure() {
    if (typeof document === "undefined" || reported) return;
    reported = true;
    const show = () => {
      const english = chrome.i18n.getUILanguage().startsWith("en");
      const dialog = document.createElement("dialog");
      const title = document.createElement("strong");
      title.textContent = english ? "Couldn’t open your library" : "暂时打不开收藏库";
      const hint = document.createElement("p");
      hint.textContent = english
        ? "Local storage didn’t finish initializing. Close other LeafMoor tabs and try again. Don’t uninstall the extension, or your local saves will be lost."
        : "本地数据还没初始化完。先关掉其他 LeafMoor 标签页再重试；请不要卸载扩展，以免丢失本地收藏。";
      const retry = document.createElement("button");
      retry.textContent = english ? "Retry" : "重试";
      retry.onclick = () => location.reload();
      dialog.addEventListener("cancel", event => event.preventDefault());
      dialog.append(title, hint, retry);
      document.body.append(dialog);
      dialog.showModal();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show, { once: true });
    else show();
  }

  async function open() {
    if (globalThis.LeafMoorUpgrade) {
      await globalThis.LeafMoorUpgrade.run(versionKey, legacyNamespace);
      return;
    }
    if (!(await local.get(versionKey))[versionKey]) {
      const result = await chrome.runtime.sendMessage({ type: "LEAFMOOR_STORAGE_READY" });
      if (!result?.ok) throw new Error("Storage upgrade incomplete");
    }
    // The old instant-preview snapshot is disposable and can contain private titles.
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.endsWith("PanelCache") && key !== "leafMoorPanelCache" &&
            await legacyNamespace(key.slice(0, -"PanelCache".length))) localStorage.removeItem(key);
      }
    } catch { /* Local snapshots are optional. */ }
  }

  function ready() {
    if (!pending) pending = open().catch(error => {
      pending = null;
      reportFailure();
      throw error;
    });
    return pending;
  }

  globalThis.LeafMoorStorage = {
    ready, legacyNamespace,
    local: {
      async get(keys) { await ready(); return local.get(keys); },
      async set(values) { await ready(); return local.set(values); },
      async remove(keys) { await ready(); return local.remove(keys); }
    }
  };
})();
