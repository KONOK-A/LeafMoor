// Optional article extraction for the source document of a just-saved item.
(function () {
  "use strict";

  const MAX_BODY_CHARS = 6000;
  const EXTRACT_TIMEOUT_MS = 1800;

  function isReadableTab(tab, url) {
    return tab?.url === url && Number.isInteger(tab.id) && tab.id >= 0
      && Number.isInteger(tab.windowId) && tab.windowId >= 0
      && !tab.incognito && !tab.discarded && !tab.frozen && !tab.pendingUrl
      && tab.status !== "loading" && tab.status !== "unloaded";
  }

  async function isCurrentTab({ tabId, windowId, url }) {
    const tab = await chrome.tabs.get(tabId);
    return isReadableTab(tab, url) && tab.id === tabId && tab.windowId === windowId;
  }

  function isSourceDocument(injection, documentId) {
    return injection?.frameId === 0 && injection.documentId === documentId;
  }

  async function findSourceDocument(url, signal) {
    const matches = (await chrome.tabs.query({})).filter((tab) => isReadableTab(tab, url));
    // An explicit collection selection identifies one URL. Several open copies may hold different page state.
    if (matches.length !== 1 || signal.aborted) return null;
    const [{ id: tabId, windowId }] = matches;
    const tabRef = { tabId, windowId, url };
    if (!await isCurrentTab(tabRef) || signal.aborted) return null;

    const [probe] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: "ISOLATED", injectImmediately: true,
      func: () => {
        if (window !== window.top || document.prerendering || globalThis.navigation?.transition) return null;
        return { url: location.href, navigationEntryId: globalThis.navigation?.currentEntry?.id || "" };
      }
    });
    if (probe?.frameId !== 0 || typeof probe.documentId !== "string" || !probe.documentId
      || probe.result?.url !== url || signal.aborted || !await isCurrentTab(tabRef) || signal.aborted) return null;
    return { ...tabRef, documentId: probe.documentId, navigationEntryId: probe.result.navigationEntryId };
  }

  async function readBody(tabRef, signal, deadline) {
    if (!await isCurrentTab(tabRef) || signal.aborted) return "";

    const { tabId, documentId, url, navigationEntryId } = tabRef;
    const target = { tabId, documentIds: [documentId] };
    // Mozilla Readability 0.6.0, commit 04fd32f72b448c12b02ba6c40928b67e510bac49.
    // https://github.com/mozilla/readability/tree/0.6.0
    const [setup] = await chrome.scripting.executeScript({
      target, world: "ISOLATED", injectImmediately: true,
      files: ["vendor/Readability.js", "content-ai-body.js"]
    });
    if (!isSourceDocument(setup, documentId) || signal.aborted
      || !await isCurrentTab(tabRef) || signal.aborted) return "";

    const [body] = await chrome.scripting.executeScript({
      target, world: "ISOLATED", injectImmediately: true,
      func: (expectedUrl, entryId, limit, expiresAt) =>
        globalThis.__laterOnExtractArticle?.(expectedUrl, entryId, limit, expiresAt) || "",
      args: [url, navigationEntryId, MAX_BODY_CHARS, deadline]
    });
    if (!isSourceDocument(body, documentId) || signal.aborted
      || typeof body.result !== "string" || !body.result || body.result.length > MAX_BODY_CHARS) return "";

    return await isCurrentTab(tabRef) && !signal.aborted ? body.result : "";
  }

  async function withDeadline(signal, fallback, task) {
    if (signal?.aborted) return fallback;
    const deadline = Date.now() + EXTRACT_TIMEOUT_MS;
    const timeout = AbortSignal.timeout(EXTRACT_TIMEOUT_MS);
    const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let cancel;
    const cancelled = new Promise((resolve) => {
      cancel = () => resolve(fallback);
      cancellation.addEventListener("abort", cancel, { once: true });
    });
    try {
      return await Promise.race([task(cancellation, deadline), cancelled]);
    } catch {
      return fallback;
    } finally {
      cancellation.removeEventListener("abort", cancel);
    }
  }

  function isPage(item) {
    return item?.kind !== "tabs" && !item?.incognito && !item?.aiExcluded && /^https?:\/\//i.test(item?.url || "");
  }

  async function findOpen(item, signal) {
    if (!isPage(item)) return null;
    const { url } = item;
    return withDeadline(signal, null, (cancellation) => findSourceDocument(url, cancellation));
  }

  async function extract(item, tabRef, signal) {
    const { tabId, windowId, url, documentId, navigationEntryId = "" } = tabRef || {};
    if (!isPage(item) || tabRef?.incognito || url !== item.url || !Number.isInteger(tabId) || tabId < 0
      || !Number.isInteger(windowId) || windowId < 0 || typeof documentId !== "string" || !documentId) return "";

    return withDeadline(signal, "", (cancellation, deadline) =>
      readBody({ tabId, windowId, url, documentId, navigationEntryId }, cancellation, deadline));
  }

  globalThis.LaterOnAIBody = Object.freeze({ findOpen, extract });
})();
