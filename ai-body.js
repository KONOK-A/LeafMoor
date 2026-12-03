// Optional article extraction from a verified tab or an anonymous HTTP response.
(function () {
  "use strict";

  const MAX_BODY_CHARS = 6000;
  const EXTRACT_TIMEOUT_MS = 1800;
  const PUBLIC_TIMEOUT_MS = 4500;
  const MAX_HTML_BYTES = 2 * 1024 * 1024;
  const MIN_PUBLIC_ADDRESS_CHROMIUM = 151;
  const OFFSCREEN_PATH = "ai-body-offscreen.html";
  const METADATA = Object.freeze({ text: "", source: "metadata" });
  const AUTH_PARAMS = new Set([
    "accesskey", "apikey", "auth", "authcode", "authentication", "authorization", "awsaccesskeyid",
    "bearer", "code", "expires", "hdnea", "jwt", "key", "keypairid", "passcode", "password",
    "policy", "resourcekey", "rlkey", "samlresponse", "session", "sessionid", "sharekey", "sig", "signed", "ticket"
  ]);
  const AUTH_PARAM_PATTERN = /^(?:xamz|xgoog)|(?:credential|secret|signature|token)$/;
  const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/;
  let openingOffscreen;
  let closingOffscreen;
  let pendingParses = 0;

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

  async function findSourceDocument(expectedUrl, signal, matchesAlias) {
    const tabs = await chrome.tabs.query({});
    let matches = tabs.filter((tab) => isReadableTab(tab, expectedUrl));
    if (!matches.length && matchesAlias) {
      matches = tabs.filter(tab => isReadableTab(tab, tab.url) && matchesAlias(tab.url));
    }
    // An explicit collection selection identifies one URL. Several open copies may hold different page state.
    if (matches.length !== 1 || signal.aborted) return null;
    const [{ id: tabId, windowId, url }] = matches;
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
    const site = globalThis.LeafMoorSites?.match(url);
    // Mozilla Readability 0.6.0, commit 04fd32f72b448c12b02ba6c40928b67e510bac49.
    // https://github.com/mozilla/readability/tree/0.6.0
    const [setup] = await chrome.scripting.executeScript({
      target, world: "ISOLATED", injectImmediately: true,
      files: site ? [site.file, "site-content.js", "content-ai-body.js"]
        : ["vendor/Readability.js", "page-content.js", "content-ai-body.js"]
    });
    if (!isSourceDocument(setup, documentId) || signal.aborted
      || !await isCurrentTab(tabRef) || signal.aborted) return "";

    const [body] = await chrome.scripting.executeScript({
      target, world: "ISOLATED", injectImmediately: true,
      func: (expectedUrl, entryId, limit, expiresAt) =>
        globalThis.__leafMoorExtractArticle?.(expectedUrl, entryId, limit, expiresAt) || "",
      args: [url, navigationEntryId, MAX_BODY_CHARS, deadline]
    });
    if (!isSourceDocument(body, documentId) || signal.aborted
      || typeof body.result !== "string" || !body.result || body.result.length > MAX_BODY_CHARS) return "";

    return await isCurrentTab(tabRef) && !signal.aborted ? body.result : "";
  }

  async function withDeadline(signal, fallback, task, timeoutMs = EXTRACT_TIMEOUT_MS) {
    if (signal?.aborted) return fallback;
    const deadline = Date.now() + timeoutMs;
    const timeout = AbortSignal.timeout(timeoutMs);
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

  function sameAllowedVideo(item, url, config) {
    const youtube = globalThis.LeafMoorYouTube;
    const id = youtube?.videoId(item.url);
    if (id) {
      if (youtube.videoId(url) !== id) return false;
    } else {
      const video = globalThis.LeafMoorBili?.video(item.url);
      if (!video || globalThis.LeafMoorBili.video(url)?.key !== video.key) return false;
    }
    if (new URL(item.url).hostname === new URL(url).hostname) return true;
    const model = globalThis.LeafMoorAIModel;
    return Boolean(config && model.liveBodyAllowed(item, config) && model.liveBodyAllowed({ url }, config));
  }

  async function findOpen(item, signal, config) {
    if (!isPage(item)) return null;
    const { url } = item;
    const postId = globalThis.LeafMoorX?.id(url);
    const matchesAlias = postId ? candidate => globalThis.LeafMoorX.id(candidate) === postId &&
      new URL(candidate).hostname === new URL(url).hostname
      : candidate => sameAllowedVideo(item, candidate, config);
    return withDeadline(signal, null, cancellation => findSourceDocument(url, cancellation, matchesAlias));
  }

  async function extract(item, tabRef, signal, config) {
    const { tabId, windowId, url, documentId, navigationEntryId = "" } = tabRef || {};
    if (!isPage(item) || tabRef?.incognito || !Number.isInteger(tabId) || tabId < 0
      || !Number.isInteger(windowId) || windowId < 0 || typeof documentId !== "string" || !documentId) return "";
    if (url !== item.url && !sameAllowedVideo(item, url, config)) return "";

    if (globalThis.LeafMoorX?.id(url)) {
      const post = await globalThis.LeafMoorXSave.capture(tabRef, { signal });
      return post ? globalThis.LeafMoorX.text(post) : "";
    }
    return withDeadline(signal, "", (cancellation, deadline) =>
      readBody({ tabId, windowId, url, documentId, navigationEntryId }, cancellation, deadline));
  }

  function anonymousTarget(value) {
    let url;
    let path;
    let fragment;
    try {
      url = new URL(value);
      path = decodeURIComponent(url.pathname);
      fragment = decodeURIComponent(url.hash.slice(1));
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 8192) return null;
    if (fragment && !/^[\p{L}\p{N}_.-]{1,192}$/u.test(fragment)) return null;
    if (/(?:^|\/)(?:login|log[-_]?in|sign[-_]?in|sso|oauth2?|authorize|magic[-_]?link|reset[-_]?password|access[-_]?token)(?:[/.]|$)/i.test(path)
      || path.split("/").some(segment => JWT.test(segment))) return null;
    for (const [key, value] of url.searchParams) {
      const normalized = key.toLowerCase().replace(/[^a-z\d]/g, "");
      if (AUTH_PARAMS.has(normalized) || AUTH_PARAM_PATTERN.test(normalized) || JWT.test(value)) return null;
    }
    url.hash = "";
    return { url: url.href, fragment };
  }

  function responseRequiresPrivacy(headers) {
    const directives = (headers.get("cache-control") || "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
    return /(?:^|,)\s*(?:private|no-store)(?=\s*(?:=|,|$))/i.test(directives)
      || headers.has("www-authenticate") || headers.has("proxy-authenticate");
  }

  function supportsPublicFetch(url, options) {
    const chromium = navigator.userAgentData?.brands?.find(({ brand }) => brand === "Chromium");
    // Earlier Chromium builds bypassed the targetAddressSpace check for extensions.
    if (!/^\d+$/.test(chromium?.version) || Number(chromium.version) < MIN_PUBLIC_ADDRESS_CHROMIUM) return false;
    try { return new Request(url, options).targetAddressSpace === "public"; }
    catch { return false; }
  }

  async function tabImages(item, ref, config, signal, encode) {
    if (!isPage(item) || !ref?.documentId || !Number.isInteger(ref.tabId) ||
        !globalThis.LeafMoorAIModel.liveBodyAllowed(item, config)) return [];
    const post = globalThis.LeafMoorX?.id(item.url);
    if (ref.url !== item.url && !(post && globalThis.LeafMoorX.id(ref.url) === post &&
        new URL(ref.url).hostname === new URL(item.url).hostname) && !sameAllowedVideo(item, ref.url, config)) return [];

    return withDeadline(signal, [], async (cancellation, deadline) => {
      if (!await isCurrentTab(ref) || cancellation.aborted) return [];
      const { tabId, documentId, url, navigationEntryId = "" } = ref;
      const files = ["page-content.js"];
      if (post) files.unshift("x-post.js");
      if (globalThis.LeafMoorYouTube?.videoId(url)) files.unshift("youtube-page.js");
      if (globalThis.LeafMoorBili?.videoId(url)) files.unshift("bilibili.js");
      if (globalThis.LeafMoorGitHub?.kind(url)) files.unshift("github-page.js");
      const target = { tabId, documentIds: [documentId] };
      const [setup] = await chrome.scripting.executeScript({ target, files, world: "ISOLATED", injectImmediately: true });
      if (!isSourceDocument(setup, documentId) || cancellation.aborted) return [];
      const [result] = await chrome.scripting.executeScript({
        target, world: "ISOLATED", injectImmediately: true,
        func: (...args) => globalThis.LeafMoorPageContent.collectImages(...args),
        args: [url, navigationEntryId, deadline, item.imageEdited ? "" : item.image || "", encode]
      });
      if (!isSourceDocument(result, documentId) || cancellation.aborted || !await isCurrentTab(ref) ||
          !Array.isArray(result.result)) return [];
      return result.result.slice(0, 8);
    }, 3500);
  }

  async function publicImage(url, maxBytes, signal) {
    return withDeadline(signal, "", async (cancellation, deadline) => {
      const allowed = anonymousTarget(url);
      if (!allowed || !allowed.url.startsWith("https:")) return "";
      const options = {
        method: "GET", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
        redirect: "error", targetAddressSpace: "public", signal: cancellation,
        headers: { Accept: "image/jpeg,image/png,image/webp,image/gif" }
      };
      if (!supportsPublicFetch(allowed.url, options)) return "";
      const response = await fetch(allowed.url, options);
      const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const byteLimit = 8 * 1024 * 1024;
      try {
        if (response.status !== 200 || response.redirected || response.url !== allowed.url || responseRequiresPrivacy(response.headers)
          || !/^image\/(?:jpeg|png|webp|gif)$/.test(mime || "") || !response.body
          || Number(response.headers.get("content-length")) > byteLimit) return "";
        const reader = response.body.getReader();
        const chunks = [];
        let bytes = 0;
        try {
          while (!cancellation.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > byteLimit) return "";
            chunks.push(value);
          }
        } finally {
          if (cancellation.aborted || bytes > byteLimit) void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (!bytes || cancellation.aborted) return "";
        return parseOffscreen({ type: "leafmoor-compress-image", blob: new Blob(chunks, { type: mime }), maxBytes }, deadline, cancellation);
      } finally {
        if (response.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
      }
    }, 5000);
  }

  async function readPayload(response, signal, format) {
    const type = response.headers.get("content-type") || "";
    const json = format === "embed" || format === "thread";
    const accepted = json ? /^\s*application\/json\s*(?:;|$)/i : /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;
    const githubType = (format === "readme" || format === "thread") &&
      /^\s*application\/vnd\.github\.html\+json\s*(?:;|$)/i.test(type);
    const limit = format === "embed" ? 128 * 1024 : MAX_HTML_BYTES;
    // X serves its JSON as an attachment. Ordinary article downloads still stay out of the parser.
    if ((!accepted.test(type) && !githubType)
      || (format !== "embed" && /^\s*attachment\b/i.test(response.headers.get("content-disposition") || ""))
      || Number(response.headers.get("content-length")) > limit || !response.body) return "";

    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) return "";
        chunks.push(value);
      }
    } finally {
      if (signal.aborted || size > limit) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (signal.aborted || !size) return "";

    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (json) return JSON.parse(new TextDecoder().decode(bytes));
    const mimeCharset = /;\s*charset\s*=\s*["']?([\w.-]+)/i.exec(type)?.[1];
    const start = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
    const metaCharset = /<meta\s[^>]*?\bcharset\s*=\s*["']?([\w.-]+)/i.exec(start)?.[1];
    const html = new TextDecoder(mimeCharset || metaCharset || "utf-8").decode(bytes);
    return /^\s*</.test(html) && !html.includes("\0") ? html : "";
  }

  function getOffscreenContexts() {
    return chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)] });
  }

  function openOffscreen() {
    if (!openingOffscreen) {
      openingOffscreen = (async () => {
        await closingOffscreen;
        if (!(await getOffscreenContexts()).length) {
          await chrome.offscreen.createDocument({
            url: OFFSCREEN_PATH,
            reasons: ["DOM_PARSER"],
            justification: "Parse anonymous article responses and compress images for AI writing."
          });
        }
        const url = chrome.runtime.getURL(OFFSCREEN_PATH);
        const exactClients = (await clients.matchAll({ type: "window", includeUncontrolled: true })).filter(client => client.url === url);
        return exactClients.length === 1 ? exactClients[0] : null;
      })().finally(() => { openingOffscreen = undefined; });
    }
    return openingOffscreen;
  }

  function closeOffscreenWhenUnused() {
    if (!pendingParses && !closingOffscreen) {
      closingOffscreen = (async () => {
        if ((await getOffscreenContexts()).length && !pendingParses) await chrome.offscreen.closeDocument();
      })().catch(() => {}).finally(() => { closingOffscreen = undefined; });
    }
  }

  async function parseOffscreen(message, deadline, signal) {
    pendingParses += 1;
    try {
      const client = await openOffscreen();
      if (!client || signal.aborted || Date.now() >= deadline) return "";
      // Only the offscreen parser receives the anonymous response.
      const { port1, port2 } = new MessageChannel();
      let cancel;
      try {
        const result = await new Promise((resolve, reject) => {
          cancel = () => resolve("");
          signal.addEventListener("abort", cancel, { once: true });
          port1.onmessage = (event) => resolve(event.data);
          port1.onmessageerror = reject;
          client.postMessage({ ...message, deadline }, [port2]);
        });
        return signal.aborted ? "" : result;
      } finally {
        signal.removeEventListener("abort", cancel);
        port1.close();
        port2.close();
      }
    } finally {
      pendingParses -= 1;
      closeOffscreenWhenUnused();
    }
  }

  async function fetchPublic(item, signal, deadline, config, includeImages = false) {
    const postId = globalThis.LeafMoorX?.id(item.url);
    const target = anonymousTarget(item.url);
    if (!target || signal.aborted) return "";
    let format = "html";
    let accept = "text/html, application/xhtml+xml";
    const github = globalThis.LeafMoorGitHub?.publicRequest(item.url);
    const videoId = globalThis.LeafMoorYouTube?.videoId(item.url);
    const biliUrl = globalThis.LeafMoorBili?.watchUrl(item.url);
    if (github) {
      target.url = github.url;
      format = github.kind === "repo" ? "readme" : "thread";
      accept = "application/vnd.github.html+json";
    } else if (videoId) {
      target.url = "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
    } else if (biliUrl) {
      target.url = biliUrl;
    }
    if ((github || videoId || biliUrl) && globalThis.LeafMoorAIModel.blocked({ url: target.url }, config)) return "";
    const postUrl = postId && "https://x.com/i/status/" + postId;
    if (postUrl) {
      format = "embed";
      accept = "application/json";
      // Send only the public post ID. Query parameters, usernames and fragments stay local.
      target.url = "https://publish.x.com/oembed?url=" + encodeURIComponent(postUrl)
        + "&omit_script=true&hide_thread=true&dnt=true";
    }
    const options = {
      method: "GET", credentials: "omit", referrer: "", referrerPolicy: "no-referrer",
      cache: "no-store", redirect: "error", targetAddressSpace: "public", signal,
      headers: { Accept: accept }
    };
    if (!supportsPublicFetch(target.url, options)) return "";
    // Fetch as the extension worker so the site's service worker cannot intercept the request.
    const response = await fetch(target.url, options);
    try {
      if (response.status !== 200 || response.redirected || response.url !== target.url
        || signal.aborted || responseRequiresPrivacy(response.headers)) return "";
      const payload = await readPayload(response, signal, format);
      if (!payload || signal.aborted) return "";
      if (postUrl) {
        const post = await parseOffscreen({ type: "leafmoor-x-embed", data: payload, url: postUrl }, deadline, signal);
        return globalThis.LeafMoorX.normalize(post, postUrl);
      }
      let html = payload;
      if (format === "thread") {
        const actual = globalThis.LeafMoorGitHub.publicRequest(payload.html_url);
        if (actual?.kind !== github.kind || actual.url.toLowerCase() !== github.url.toLowerCase() ||
            String(payload.number) !== github.url.split("/").at(-1) || typeof payload.body_html !== "string") return "";
        html = payload.body_html;
      }
      const message = globalThis.LeafMoorSites?.match(item.url)
        ? { type: "leafmoor-site-article", html, url: github ? item.url.split(/[?#]/)[0] : target.url }
        : { type: "leafmoor-anonymous-article", html, fragment: target.fragment };
      if (includeImages) Object.assign(message, { includeImages, pageUrl: item.url });
      const parsed = await parseOffscreen(message, deadline, signal);
      if (typeof parsed === "string") return parsed.length <= MAX_BODY_CHARS ? parsed : "";
      if (!includeImages || !parsed || typeof parsed.text !== "string" || parsed.text.length > MAX_BODY_CHARS ||
          !Array.isArray(parsed.imageCandidates)) return "";
      return parsed;
    } finally {
      if (response.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
    }
  }

  async function postMaterial(item, tabRef, config, signal, allowPublic, localFill = false) {
    const posts = globalThis.LeafMoorX;
    const model = globalThis.LeafMoorAIModel;
    const saved = posts.normalize(item.xPost, item.url);
    const canRead = localFill || model.liveBodyAllowed(item, config);
    if (saved?.source === "public" && allowPublic) {
      return { text: posts.text(saved), source: "publicSnapshot" };
    }
    if (saved && canRead) return { text: posts.text(saved), source: "snapshot" };
    if (canRead) {
      const live = await withDeadline(signal, null, async cancellation => {
        // A URL can change when X strips tracking parameters or opens a photo.
        // Keep the saved hostname so its site rules also apply to the captured text.
        const samePost = url => posts.id(url) === posts.id(item.url) &&
          new URL(url).hostname === new URL(item.url).hostname;
        const ref = tabRef === undefined ? await findSourceDocument(item.url, cancellation, samePost) : tabRef;
        if (!ref || !samePost(ref.url)) return null;
        return globalThis.LeafMoorXSave.capture(ref, { signal: cancellation, waitMs: 650 });
      });
      if (live && !signal?.aborted) return { text: posts.text(live), source: "live", xPost: live };
    }
    if (!allowPublic || signal?.aborted || model.blocked({ url: "https://publish.x.com/" }, config)) return METADATA;
    const post = await withDeadline(signal, null, (cancellation, deadline) =>
      fetchPublic(item, cancellation, deadline), PUBLIC_TIMEOUT_MS);
    return post && !signal?.aborted ? { text: posts.text(post), source: "public", xPost: post } : METADATA;
  }

  async function fillXPost(item, config) {
    if (!isPage(item) || !globalThis.LeafMoorX.id(item.url) || globalThis.LeafMoorAIModel.blocked(item, config)) return null;
    // Backfilling stores a snapshot without starting an AI job.
    const material = await postMaterial(item, undefined, config, undefined, true, true);
    return material.xPost || null;
  }

  async function forWriting(item, tabRef, config, signal, options = {}) {
    const model = globalThis.LeafMoorAIModel;
    if (!isPage(item) || tabRef?.incognito || signal?.aborted || model.blocked(item, config)) return METADATA;
    const allowPublicFetch = options.manual === true ? options.allowPublicFetch ?? config.autoWrite : config.autoWrite;
    if (globalThis.LeafMoorX?.id(item.url)) {
      return postMaterial(item, tabRef, config, signal, allowPublicFetch === true);
    }

    if (model.liveBodyAllowed(item, config)) {
      const reference = tabRef === undefined ? await findOpen(item, signal, config) : tabRef;
      const text = await extract(item, reference, signal, config);
      if (text && !signal?.aborted) return { text, source: "live" };
      const saved = globalThis.LeafMoorSites?.savedGitHubText(item);
      if (saved && !signal?.aborted) return { text: saved, source: "snapshot" };
    }
    if (allowPublicFetch !== true) return METADATA;

    // 已保存的完整视频简介可以直接拟写。旧版截断的简介仍尝试公开补全。
    const youtube = globalThis.LeafMoorYouTube;
    if (youtube?.videoId(item.url)) {
      const saved = youtube.cleanDescription(item.description ?? item.summary);
      if (saved && !/(?:…|\.\.\.)$/.test(saved)) return METADATA;
    }
    const result = await withDeadline(signal, "", (cancellation, deadline) =>
      fetchPublic(item, cancellation, deadline, config, options.includeImages === true), PUBLIC_TIMEOUT_MS);
    if (!result || signal?.aborted) return METADATA;
    if (typeof result === "string") return { text: result, source: "public" };
    return { ...result, source: "public" };
  }

  globalThis.LeafMoorAIBody = Object.freeze({
    findOpen, extract, forWriting, fillXPost, tabImages, publicImage,
    anonymousTarget, responseRequiresPrivacy, supportsPublicFetch
  });
})();
