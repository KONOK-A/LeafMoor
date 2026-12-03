(() => {
  const CAPTURE_TIMEOUT_MS = 1800;
  const RENDER_POLL_MS = 90;

  async function isCurrent({ tabId, windowId, url }) {
    const tab = await chrome.tabs.get(tabId);
    return tab?.id === tabId && tab.windowId === windowId && tab.url === url
      && !tab.incognito && !tab.discarded && !tab.frozen && !tab.pendingUrl && tab.status !== "unloaded";
  }

  function isDocument(entry, documentId) {
    return entry?.frameId === 0 && entry.documentId === documentId;
  }

  async function read({ tabId, url, documentId, navigationEntryId }, waitMs, deadline, signal) {
    const target = { tabId, documentIds: [documentId] };
    const execution = { target, world: "ISOLATED", injectImmediately: true };
    const [installed] = await chrome.scripting.executeScript({ ...execution, files: ["x-post.js"] });
    if (!isDocument(installed, documentId) || signal.aborted) return null;
    const [capture] = await chrome.scripting.executeScript({
      ...execution,
      func: async (expectedUrl, expectedEntry, deadline, waitMs, pollMs) => {
        const end = Math.min(deadline, Date.now() + waitMs);
        do {
          if (Date.now() >= deadline || window !== window.top || document.prerendering
            || location.href !== expectedUrl || globalThis.navigation?.transition
            || (globalThis.navigation?.currentEntry?.id || "") !== expectedEntry) return null;
          const post = globalThis.LeafMoorX?.extract(document, expectedUrl);
          if (post) return post;
          if (Date.now() >= end) return null;
          await new Promise(resolve => setTimeout(resolve, pollMs));
        } while (Date.now() < end);
        return null;
      },
      args: [url, navigationEntryId, deadline, waitMs, RENDER_POLL_MS]
    });
    if (!isDocument(capture, documentId) || !capture.result || signal.aborted) return null;
    // Reading a document by ID can succeed while it is in a session history cache.
    const [current] = await chrome.scripting.executeScript({
      ...execution,
      target: { tabId, frameIds: [0] },
      func: () => globalThis.navigation?.transition ? null : [
        location.href, globalThis.navigation?.currentEntry?.id || ""
      ]
    });
    if (!isDocument(current, documentId) || current.result?.[0] !== url || current.result?.[1] !== navigationEntryId) {
      return null;
    }
    return globalThis.LeafMoorX.normalize({ ...capture.result, source: "local" }, url);
  }

  async function capture(reference, { signal, waitMs = 0 } = {}) {
    const { tabId, windowId, url, documentId, navigationEntryId = "", incognito } = reference || {};
    if (incognito || !globalThis.LeafMoorX?.id(url) || !Number.isInteger(tabId) || tabId < 0
      || !Number.isInteger(windowId) || windowId < 0 || typeof documentId !== "string" || !documentId
      || typeof navigationEntryId !== "string" || signal?.aborted) return null;
    const tab = { tabId, windowId, url, documentId, navigationEntryId };
    const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
    const controller = new AbortController();
    let cancel;
    let timer;
    const cancellation = new Promise(resolve => {
      cancel = () => { controller.abort(); resolve(null); };
      signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(cancel, CAPTURE_TIMEOUT_MS);
    });
    async function collect() {
      if (!await isCurrent(tab) || controller.signal.aborted) return null;
      const post = await read(tab, waitMs, deadline, controller.signal);
      return post && !controller.signal.aborted && await isCurrent(tab) && !controller.signal.aborted ? post : null;
    }
    try {
      return await Promise.race([collect(), cancellation]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  function fallbackTitle(url, post) {
    const handle = /^\/([A-Za-z0-9_]{1,15})\/status\//i.exec(new URL(url).pathname)?.[1];
    const account = handle && handle.toLowerCase() !== "i" ? `@${handle}` : "X";
    if (post) return account;
    return `${account} · #${globalThis.LeafMoorX.id(url)}`;
  }

  function cachedTitle(tab) {
    if (tab.incognito || tab.pendingUrl || (!tab.discarded && !tab.frozen && tab.status !== "unloaded")
      || typeof tab.title !== "string") return "";
    const title = tab.title.trim().slice(0, 512);
    // A cached title can contain X's original post text. Check for summary evidence
    // to distinguish it from a plain tab label that only names the site or account.
    return globalThis.LeafMoorAIModel?.hasWritingEvidence({ url: tab.url, title }, "", ["description"]) ? title : "";
  }

  async function metadata(tab, result) {
    const post = await capture({
      tabId: tab.id, windowId: tab.windowId, url: tab.url,
      documentId: result.documentId, navigationEntryId: result.navigationEntryId, incognito: tab.incognito
    }, { waitMs: 800 });
    const cached = post ? "" : cachedTitle(tab);
    return {
      ...result, title: cached || fallbackTitle(tab.url, post), titleFrom: cached ? "tab" : "none", description: "", source: "X",
      ...(post ? { xPost: post } : {})
    };
  }

  function remember(item, candidate) {
    if (!candidate || globalThis.LeafMoorX?.normalize(item.xPost, item.url)) return false;
    const post = globalThis.LeafMoorX?.normalize(candidate, item.url);
    if (!post) return false;
    item.xPost = post;
    return true;
  }

  globalThis.LeafMoorXSave = { capture, metadata, remember };
})();
