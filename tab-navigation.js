// Shared tab reuse and settings navigation.
// A normal click returns to an already-open page (even in another window)
// instead of quietly creating a duplicate tab.
(function () {
  function comparable(url) {
    try {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) return "";
      return globalThis.LeafMoorUrl?.normalize
        ? globalThis.LeafMoorUrl.normalize(parsed.href)
        : parsed.href;
    } catch {
      return "";
    }
  }

  async function findOpen(target, options = {}) {
    const expected = comparable(target);
    if (!expected) return null;
    const tabs = await chrome.tabs.query({}).catch(() => []);
    const matches = tabs.filter((tab) => tab.id != null && tab.id !== options.excludeTabId
      && comparable(options.committed ? tab.url : tab.pendingUrl || tab.url) === expected);
    return matches.find((tab) => tab.active) || matches[0] || null;
  }

  async function activate(tab) {
    if (tab?.id == null) return false;
    const activeTab = await chrome.tabs.update(tab.id, { active: true }).catch(() => null);
    if (!activeTab) return false;
    const activeUrl = activeTab.pendingUrl || activeTab.url;
    if (activeUrl && comparable(activeUrl) !== comparable(tab.pendingUrl || tab.url)) return false;
    const windowId = activeTab.windowId ?? tab.windowId;
    if (windowId != null && typeof chrome.windows?.update === "function") {
      await chrome.windows.update(windowId, { focused: true }).catch(() => null);
    }
    return true;
  }

  function isPlainClick(event) {
    return !event.defaultPrevented && event.button === 0
      && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  }

  function rememberPage(event, state = {}) {
    if (!isPlainClick(event)) return;
    const navigation = window.navigation;
    const entry = navigation?.currentEntry;
    if (!entry) return;
    // no-referrer can hide the history URL across documents. Identify the page by its path.
    navigation.updateCurrentEntry({ state: { ...entry.getState(), ...state, leafMoorPage: window.location.pathname } });
  }

  function bindBackLink(link) {
    link.addEventListener("click", (event) => {
      if (!isPlainClick(event)) return;
      const navigation = window.navigation;
      const previous = navigation?.entries()[navigation.currentEntry?.index - 1];
      const previousPath = previous?.url ? new URL(previous.url).pathname : previous?.getState()?.leafMoorPage;
      if (previousPath !== new URL(link.href).pathname) return;

      event.preventDefault();
      navigation.back().committed.catch((error) => {
        if (error.name === "InvalidStateError") window.location.href = link.href;
      });
    });
  }

  globalThis.LeafMoorTabs = { comparable, findOpen, activate, rememberPage, bindBackLink };
})();
