// Subtitle collection and timestamp navigation for bookmarked videos.
(() => {
  const CAPTURE_TIMEOUT = 9000;
  const MAX_CUES = 18000;
  const MAX_TEXT = 64000;

  function video(value) {
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
      const youtube = globalThis.LeafMoorYouTube?.videoId(url.href);
      if (youtube) return { platform: "youtube", id: youtube, key: "youtube:" + youtube };
      return globalThis.LeafMoorBili?.video(url.href) || null;
    } catch {
      return null;
    }
  }

  const identity = value => video(value)?.key || "";

  function boundedTimeline(cues) {
    const span = Math.max(1, cues.at(-1).start - cues[0].start);
    const buckets = Array.from({ length: 16 }, () => []);
    for (const cue of cues) {
      const index = Math.min(15, Math.floor((cue.start - cues[0].start) / span * 16));
      buckets[index].push(cue);
    }
    const populated = buckets.filter(bucket => bucket.length);
    const budget = Math.floor(MAX_TEXT / populated.length);
    return populated.flatMap(bucket => {
      const total = bucket.reduce((sum, cue) => sum + cue.text.length, 0);
      if (total <= budget) return bucket;
      const limit = Math.max(2, Math.floor(bucket.length * budget / total));
      const sampled = [];
      let chars = 0;
      const last = bucket.at(-1);
      const middleBudget = budget - last.text.length;
      if (bucket[0].text.length <= middleBudget) {
        sampled.push(bucket[0]);
        chars += bucket[0].text.length;
      }
      for (let index = 1; index < limit - 1; index++) {
        const cue = bucket[Math.round(index * (bucket.length - 1) / (limit - 1))];
        if (chars + cue.text.length > middleBudget) continue;
        sampled.push(cue);
        chars += cue.text.length;
      }
      if (last.text.length <= budget) sampled.push(last);
      return sampled;
    });
  }

  function normalize(track, key) {
    if (!key || track?.identity !== key || !Array.isArray(track.cues)) return null;
    const cues = [];
    let sampled = track.sampled === true || track.cues.length > MAX_CUES;
    const count = Math.min(track.cues.length, MAX_CUES);
    for (let index = 0; index < count; index++) {
      const row = track.cues[Math.round(index * (track.cues.length - 1) / Math.max(1, count - 1))];
      if (!row || !Number.isFinite(row.start) || row.start < 0 || typeof row.text !== "string") continue;
      const start = row.start;
      const end = Number.isFinite(row.end) && row.end >= start ? row.end : undefined;
      if (row.text.length > 2000) sampled = true;
      const text = row.text.slice(0, 2000).replace(/<\/?(?:c|v|i|b|u|ruby|rt)(?:[.\s][^>]*)?>/gi, "")
        .replace(/[\uD800-\uDBFF]$/, "").replace(/\s+/g, " ").trim();
      if (!text || /^(?:\[(?:music|applause|laughter)\]|[（(](?:音乐|掌声|笑声)[）)]|[♪♫\s]+)[.。]?$/i.test(text)) continue;
      cues.push({ start, ...(end === undefined ? {} : { end }), text });
    }
    cues.sort((left, right) => left.start - right.start);
    const compact = [];
    for (const cue of cues) {
      const previous = compact.at(-1);
      if (previous && cue.start - previous.start <= 5 && cue.text.startsWith(previous.text) &&
          (cue.start - previous.start <= 1.5 || (previous.end ?? previous.start) >= cue.start)) {
        previous.text = cue.text;
        if (cue.end !== undefined) previous.end = Math.max(previous.end ?? previous.start, cue.end);
      } else {
        compact.push(cue);
      }
    }
    if (!compact.length) return null;
    const language = typeof track.language === "string" && /^[\w-]{1,32}$/.test(track.language) ? track.language : "";
    const duration = Number.isFinite(track.duration) && track.duration > 0 ? track.duration : undefined;
    const chapters = Array.isArray(track.chapters)
      ? [...new Set(track.chapters.slice(0, 100).filter(start => Number.isFinite(start) && start >= 0 &&
        (duration === undefined || start <= duration)))].sort((a, b) => a - b) : [];
    const last = compact.at(-1);
    // Even a complete track response may contain only a section of the video.
    const spansTimeline = duration !== undefined && compact[0].start <= Math.max(30, duration * 0.1) &&
      (last.end ?? last.start) >= duration * 0.8;
    const overBudget = compact.reduce((total, cue) => total + cue.text.length, 0) > MAX_TEXT;
    return {
      identity: key, language, automatic: track.automatic === true,
      coverage: track.coverage === "full" && spansTimeline ? "full" : "partial",
      ...(sampled || overBudget ? { sampled: true } : {}),
      ...(duration === undefined ? {} : { duration }),
      ...(chapters.length ? { chapters } : {}), cues: overBudget ? boundedTimeline(compact) : compact
    };
  }

  function timestamp(seconds) {
    const time = Math.floor(seconds);
    return [Math.floor(time / 3600), Math.floor(time / 60) % 60, time % 60]
      .map(part => String(part).padStart(2, "0")).join(":");
  }

  function estimateTokens(text) {
    let count = 0;
    for (const [part] of text.matchAll(/[A-Za-z]+|\d+|[^\s]/gu)) {
      if (/^[A-Za-z]/.test(part)) count += Math.ceil(part.length / 4);
      else if (/^\d/.test(part)) count += Math.ceil(part.length / 3);
      else if (part.codePointAt(0) > 0xffff) count += 2;
      else count += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(part) ? 1.5 : 1;
    }
    // Timestamp and line break overhead are included in each line's budget.
    return Math.ceil(count) + 1;
  }

  function chooseInterval(rows, chapters, maxTokens, maxChars) {
    const last = rows.length - 1;
    const anchors = new Set([0, last, Math.round(last / 2)]);
    const localChapters = chapters.filter(start => start >= rows[0].start && start <= rows[last].start);
    const step = Math.max(1, Math.ceil(localChapters.length / 4));
    for (let i = 0; i < localChapters.length; i += step) {
      anchors.add(rows.findIndex(row => row.start >= localChapters[i]));
    }
    let tokens = 0;
    let chars = 0;
    const selected = new Set();
    function add(index) {
      const row = rows[index];
      if (!row || selected.has(index) || tokens + row.tokens > maxTokens || chars + row.line.length + 1 > maxChars) return;
      selected.add(index);
      tokens += row.tokens;
      chars += row.line.length + 1;
    }
    for (const index of anchors) add(index);
    for (let radius = 1; radius <= last && tokens < maxTokens && chars < maxChars; radius++) {
      for (const index of anchors) {
        add(index + radius);
        add(index - radius);
      }
    }
    if (selected.size) return [...selected].sort((a, b) => a - b).map(index => rows[index].line);
    if (maxTokens < 10 || maxChars < 12) return [];
    // A single long caption may exceed its entire interval budget.
    let low = 0;
    let high = Math.min(rows[0].line.length, maxChars - 1);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (estimateTokens(rows[0].line.slice(0, mid)) <= maxTokens) low = mid;
      else high = mid - 1;
    }
    return [rows[0].line.slice(0, low).replace(/[\uD800-\uDBFF]$/, "").trimEnd()];
  }

  function sample(track, budget = 8000) {
    const cues = track?.cues;
    if (!Array.isArray(cues) || !cues.length || !Number.isSafeInteger(budget) || budget < 1) return "";
    const maxChars = 24000;
    const rows = cues.map(({ start, text }) => {
      const line = timestamp(start) + " " + text;
      return { start, line, tokens: estimateTokens(line) };
    });
    const full = rows.map(row => row.line).join("\n");
    if (full.length <= maxChars && rows.reduce((total, row) => total + row.tokens, 0) <= budget) return full;
    // Divide the available time range, so a long introduction cannot crowd out the end.
    const bins = Array.from({ length: 12 }, () => []);
    const first = cues[0].start;
    const span = Math.max(1, cues.at(-1).start - first);
    for (const row of rows) {
      const bin = Math.min(bins.length - 1, Math.floor((row.start - first) / span * bins.length));
      bins[bin].push(row);
    }
    const nonempty = bins.filter(bin => bin.length);
    const tokenShare = Math.floor(budget / nonempty.length);
    const charShare = Math.floor(maxChars / nonempty.length);
    return nonempty.flatMap(bin => chooseInterval(bin, track.chapters || [], tokenShare, charShare)).join("\n");
  }

  function current(tab, url, windowId) {
    return tab?.url === url && tab.windowId === windowId && !tab.incognito && !tab.discarded && !tab.frozen &&
      !tab.pendingUrl && tab.status !== "unloaded";
  }

  async function probe(tab) {
    const [entry] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: () => {
        if (window !== window.top || document.prerendering || globalThis.navigation?.transition) return null;
        return { url: location.href, navigationEntryId: globalThis.navigation?.currentEntry?.id || "" };
      }
    });
    if (entry?.frameId !== 0 || !entry.documentId || entry.result?.url !== tab.url) return null;
    return { tabId: tab.id, windowId: tab.windowId, url: tab.url, documentId: entry.documentId,
      navigationEntryId: entry.result.navigationEntryId };
  }

  function allowedHost(item, url, config) {
    if (new URL(url).hostname === new URL(item.url).hostname) return true;
    const model = globalThis.LeafMoorAIModel;
    return Boolean(config && model?.liveBodyAllowed(item, config) && model.liveBodyAllowed({ url }, config));
  }

  async function findTab(item, key, config) {
    const tabs = await chrome.tabs.query({});
    const available = tabs.filter(tab => current(tab, tab.url, tab.windowId) && identity(tab.url) === key &&
      allowedHost(item, tab.url, config));
    const exact = available.filter(tab => tab.url === item.url);
    if (exact.length === 1) return probe(exact[0]);
    return available.length === 1 ? probe(available[0]) : null;
  }

  // In the page world, read only the video identity and the playlist mapping exposed to the player.
  function biliState(url, entry, expected) {
    if (location.href !== url || (globalThis.navigation?.currentEntry?.id || "") !== entry ||
        globalThis.navigation?.transition) return null;
    const initial = globalThis.__INITIAL_STATE__;
    const data = initial?.videoData;
    const matches = expected.id.startsWith("av") ? "av" + data?.aid === expected.id : data?.bvid === expected.id;
    if (!matches || Number(initial?.p ?? 1) !== expected.part) return null;
    const part = data.pages?.find(row => Number(row.page) === expected.part);
    const cid = Number(part?.cid ?? (expected.part === 1 ? data.cid : 0));
    const active = document.querySelector(".bpx-state-multi-active-item[data-cid]")?.getAttribute("data-cid");
    if (!Number.isSafeInteger(cid) || cid < 1 || Number(initial.cid ?? cid) !== cid || (active && Number(active) !== cid)) return null;
    return { cid, aid: data.aid, bvid: data.bvid, duration: part?.duration ?? data.duration };
  }

  async function stateFor(ref, expected) {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: ref.tabId, documentIds: [ref.documentId] }, world: "MAIN",
      func: biliState, args: [ref.url, ref.navigationEntryId || "", expected]
    });
    return result?.frameId === 0 && result.documentId === ref.documentId ? result.result : null;
  }

  async function collect(item, ref, signal, config) {
    const expected = video(item?.url);
    if (!expected || item.incognito || item.aiExcluded || item.kind === "tabs" || ref === null || signal?.aborted) return null;
    let cancel;
    let target;
    const taskId = crypto.randomUUID();
    const deadline = Date.now() + CAPTURE_TIMEOUT;
    try {
      ref = ref || await findTab(item, expected.key, config);
      if (!ref?.documentId || ref.incognito || signal?.aborted || identity(ref.url) !== expected.key ||
          !allowedHost(item, ref.url, config) ||
          !current(await chrome.tabs.get(ref.tabId), ref.url, ref.windowId)) return null;
      target = { tabId: ref.tabId, documentIds: [ref.documentId] };
      const state = expected.platform === "bilibili" ? await stateFor(ref, expected) : null;
      if (expected.platform === "bilibili" && !state) return null;
      const [setup] = await chrome.scripting.executeScript({ target, world: "ISOLATED", files: ["content-captions.js"] });
      if (setup?.frameId !== 0 || setup.documentId !== ref.documentId || signal?.aborted) return null;
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let onAbort;
      const aborted = new Promise(resolve => {
        onAbort = () => {
          void chrome.scripting.executeScript({ target, world: "ISOLATED",
            func: id => globalThis.__leafMoorCaptions?.cancel(id), args: [taskId] }).catch(() => {});
          resolve(null);
        };
        cancellation.addEventListener("abort", onAbort, { once: true });
      });
      cancel = () => cancellation.removeEventListener("abort", onAbort);
      if (cancellation.aborted) return null;
      const result = await Promise.race([aborted, chrome.scripting.executeScript({
        target, world: "ISOLATED", injectImmediately: true,
        func: request => globalThis.__leafMoorCaptions?.read(request),
        args: [{ taskId, url: ref.url, entry: ref.navigationEntryId || "", expected, state, deadline }]
      })]);
      if (cancellation.aborted || !result || !current(await chrome.tabs.get(ref.tabId), ref.url, ref.windowId)) return null;
      if (state && (await stateFor(ref, expected))?.cid !== state.cid) return null;
      const [read] = result;
      return read?.frameId === 0 && read.documentId === ref.documentId ? normalize(read.result, expected.key) : null;
    } catch {
      return null;
    } finally {
      cancel?.();
    }
  }

  function seekUrl(value, expected, seconds) {
    const url = new URL(value);
    if (expected.platform === "youtube" && !/^\/(?:watch|shorts|live|embed)\b/.test(url.pathname)) {
      return "https://www.youtube.com/watch?v=" + expected.id + "&t=" + Math.floor(seconds) + "s";
    }
    url.hash = "";
    if (expected.platform === "youtube" && url.pathname.startsWith("/embed/")) {
      url.searchParams.delete("t");
      url.searchParams.set("start", String(Math.floor(seconds)));
    } else if (expected.platform === "youtube" && url.pathname !== "/watch") {
      return "https://www.youtube.com/watch?v=" + expected.id + "&t=" + Math.floor(seconds) + "s";
    } else {
      if (expected.platform === "youtube") url.searchParams.delete("start");
      url.searchParams.set("t", String(Math.floor(seconds)) + (expected.platform === "youtube" ? "s" : ""));
    }
    return url.href;
  }

  async function seek(item, seconds) {
    const expected = video(item?.url);
    if (!expected || item.kind === "tabs" || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400) {
      return { ok: false, code: "INVALID_VIDEO_TIME" };
    }
    try {
      const tabs = await chrome.tabs.query({});
      const matching = tabs.filter(tab => current(tab, tab.url, tab.windowId) && identity(tab.url) === expected.key);
      for (const tab of matching.sort((left, right) => Number(right.active) - Number(left.active))) {
        const ref = await probe(tab);
        if (!ref || !current(await chrome.tabs.get(tab.id), ref.url, ref.windowId)) continue;
        const state = expected.platform === "bilibili" ? await stateFor(ref, expected) : null;
        if (expected.platform === "bilibili" && !state) continue;
        const target = { tabId: tab.id, documentIds: [ref.documentId] };
        await chrome.scripting.executeScript({ target, world: "ISOLATED", files: ["content-captions.js"] });
        const [result] = await chrome.scripting.executeScript({
          target, world: "ISOLATED", func: request => globalThis.__leafMoorCaptions?.jump(request),
          args: [{ url: ref.url, entry: ref.navigationEntryId || "", expected, state, seconds }]
        });
        if (!result?.result || result.documentId !== ref.documentId ||
            !current(await chrome.tabs.get(tab.id), ref.url, ref.windowId)) continue;
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
        return { ok: true, tabId: tab.id, windowId: tab.windowId };
      }
      const tab = await chrome.tabs.create({ url: seekUrl(item.url, expected, seconds), active: true });
      return { ok: true, tabId: tab.id, windowId: tab.windowId };
    } catch {
      return { ok: false, code: "VIDEO_OPEN_FAILED" };
    }
  }

  globalThis.LeafMoorCaptions = Object.freeze({ identity, collect, sample, seek, normalize });
})();
