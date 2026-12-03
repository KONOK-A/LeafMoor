// Runs in the extension's isolated world. Player data stays within its first-party page.
(() => {
  if (globalThis.__leafMoorCaptions) return;
  const TAKEOVER = ["pointerdown", "touchstart", "keydown", "wheel"];
  const MAX_CUES = 18000;
  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_TRANSFER_CHARS = 192000;
  let active;

  function sameDocument({ url, entry }) {
    return window === window.top && !document.prerendering && location.href === url &&
      !globalThis.navigation?.transition && (globalThis.navigation?.currentEntry?.id || "") === entry;
  }

  function activeVideo({ expected, state }) {
    if (expected.platform === "youtube") {
      const watch = document.querySelector("ytd-watch-flexy[video-id]:not([hidden]), ytd-reel-video-renderer[is-active][video-id]");
      if (watch && watch.getAttribute("video-id") !== expected.id) return null;
      if (document.querySelector(".html5-video-player.ad-showing")) return null;
      return watch?.querySelector("video") || document.querySelector("#movie_player video, video");
    }
    if (!state || !Number.isSafeInteger(state.cid)) return null;
    const part = document.querySelector(".bpx-state-multi-active-item[data-cid]")?.getAttribute("data-cid");
    if (part && Number(part) !== state.cid) return null;
    return document.querySelector(".bpx-player-video-wrap video, #bilibili-player video, video");
  }

  function trackPriority(track) {
    const language = track.language.toLowerCase();
    const preferred = Array.from(navigator.languages || [navigator.language || ""]).map(value => value.toLowerCase());
    const rank = preferred.findIndex(value => value === language || value.split("-")[0] === language.split("-")[0]);
    return (rank < 0 ? 0 : 20 - Math.min(rank, 15)) + (track.automatic ? 0 : 5);
  }

  function spread(rows, limit = MAX_CUES) {
    const count = Math.min(rows.length, limit);
    return Array.from({ length: count }, (_, index) =>
      rows[Math.round(index * (rows.length - 1) / Math.max(1, count - 1))]);
  }

  function nativeTrack(media) {
    const tracks = [];
    for (const track of Array.from(media.textTracks || [])) {
      if (!["captions", "subtitles"].includes(track.kind) || !track.cues?.length) continue;
      const cues = spread(track.cues).map(cue => ({
        start: cue.startTime, end: cue.endTime,
        text: cue.getCueAsHTML ? cue.getCueAsHTML().textContent : cue.text
      }));
      tracks.push({ cues, language: track.language || "", automatic: false, coverage: "full",
        sampled: track.cues.length > MAX_CUES });
    }
    return tracks.sort((left, right) => trackPriority(right) - trackPriority(left))[0] || null;
  }

  function jsonObject(text, start) {
    const end = Math.min(text.length, start + 260000);
    let depth = 0;
    let quoted = false;
    for (let index = start; index < end; index++) {
      const character = text[index];
      if (quoted && character === "\\") { index++; continue; }
      if (character === '"') quoted = !quoted;
      if (quoted) continue;
      if (character === "{") depth++;
      if (character === "}" && --depth === 0) {
        try { return JSON.parse(text.slice(start, index + 1)); } catch { return null; }
      }
    }
    return null;
  }

  function youtubeTracks(id) {
    for (const script of Array.from(document.scripts).slice(0, 90)) {
      const source = script.textContent;
      const anchor = /\bytInitialPlayerResponse\s*=\s*\{/.exec(source);
      if (!anchor) continue;
      const player = jsonObject(source, anchor.index + anchor[0].length - 1);
      if (player?.videoDetails?.videoId !== id) continue;
      const list = player.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (!Array.isArray(list)) continue;
      return list.slice(0, 70).flatMap(track => {
        try {
          const url = new URL(track.baseUrl);
          if (url.protocol !== "https:" || url.username || url.password || url.port ||
              url.origin !== location.origin || url.pathname !== "/api/timedtext" || url.searchParams.get("v") !== id) return [];
          return [{ url: url.href, language: track.languageCode || "", automatic: track.kind === "asr" }];
        } catch { return []; }
      });
    }
    return [];
  }

  async function getText(url, signal, credentials, timeout = 1500) {
    const local = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    const response = await fetch(url, { signal: local, credentials, redirect: "error", cache: "no-store" });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) return "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    try {
      while (!local.aborted) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        size += value.byteLength;
        if (size > MAX_BYTES) return "";
        text += decoder.decode(value, { stream: true });
      }
      return "";
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  function parseYouTube(text) {
    if (text.trimStart().startsWith("{")) {
      const events = JSON.parse(text)?.events;
      const captions = Array.isArray(events) ? events.filter(event => Array.isArray(event.segs) && Number.isFinite(event.tStartMs)) : [];
      const cues = spread(captions).map(event => ({ start: event.tStartMs / 1000,
        end: (event.tStartMs + event.dDurationMs) / 1000,
        text: event.segs.slice(0, 150).map(segment => segment.utf8 || "").join("") }));
      return { cues, sampled: captions.length > MAX_CUES };
    }
    if (!text.trimStart().startsWith("<") || /<!DOCTYPE/i.test(text)) return { cues: [] };
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (!["transcript", "timedtext"].includes(xml.documentElement.localName)) return { cues: [] };
    const rows = xml.querySelectorAll("text[start],p[t]");
    const cues = spread(rows).map(row => {
      const asSeconds = row.localName === "text";
      const scale = asSeconds ? 1 : 1000;
      const start = Number(row.getAttribute(asSeconds ? "start" : "t")) / scale;
      const duration = row.getAttribute(asSeconds ? "dur" : "d");
      return { start, ...(duration == null ? {} : { end: start + Number(duration) / scale }), text: row.textContent };
    });
    return { cues, sampled: rows.length > MAX_CUES };
  }

  function parseBilibili(text) {
    const rows = JSON.parse(text).body;
    if (!Array.isArray(rows)) return { cues: [] };
    return { cues: spread(rows).map(row => ({ start: row.from, end: row.to, text: row.content })),
      sampled: rows.length > MAX_CUES };
  }

  function biliSubtitleUrl(value) {
    try {
      const url = new URL(value, location.href);
      if (url.protocol !== "https:" || url.username || url.password || url.port ||
          !/^(?:aisubtitle|subtitle|i[0-2])\.hdslb\.com$/.test(url.hostname) ||
          !/^\/bfs\/(?:ai_)?subtitle\//.test(url.pathname)) return "";
      return url.href;
    } catch {
      return "";
    }
  }

  async function biliTracks(state, signal) {
    if (!/^BV[A-Za-z0-9]+$/.test(state.bvid || "") || !Number.isSafeInteger(state.cid) || state.cid < 1) return [];
    const params = new URLSearchParams({ bvid: state.bvid, cid: String(state.cid) });
    // Ask Bilibili's own player endpoint within the existing browser session.
    const response = JSON.parse(await getText("https://api.bilibili.com/x/player/v2?" + params, signal, "include", 2000));
    const metadata = response?.data;
    if (response?.code !== 0 || Number(metadata?.cid) !== state.cid ||
        (metadata.bvid && metadata.bvid !== state.bvid) ||
        (metadata.need_login_subtitle === true && !(Number(metadata.login_mid) > 0)) ||
        (metadata.aid != null && state.aid != null && Number(metadata.aid) !== Number(state.aid))) return [];
    const list = metadata.subtitle?.subtitles;
    if (!Array.isArray(list)) return [];
    return list.slice(0, 40).flatMap(track => {
      const url = biliSubtitleUrl(track?.subtitle_url);
      return url ? [{ url, language: track.lan || "", automatic: track.is_ai === true || track.type === 1 ||
        /^(?:ai[-_]|asr)/i.test(track.lan || "") }] : [];
    });
  }

  async function networkTrack(request, signal) {
    try {
      const youtube = request.expected.platform === "youtube";
      const choices = youtube ? youtubeTracks(request.expected.id) : await biliTracks(request.state, signal);
      const [track] = choices.sort((a, b) => trackPriority(b) - trackPriority(a));
      if (!track || signal.aborted || !sameDocument(request)) return null;
      const text = await getText(track.url, signal, youtube ? "same-origin" : "omit");
      if (!text) return null;
      const parsed = youtube ? parseYouTube(text) : parseBilibili(text);
      return parsed.cues.length ? { ...parsed, language: track.language, automatic: track.automatic, coverage: "full" } : null;
    } catch {
      return null;
    }
  }

  function visible(element) {
    return element && element.getClientRects().length > 0 && !element.closest("[hidden], [aria-hidden='true']") &&
      !["hidden", "collapse"].includes(getComputedStyle(element).visibility);
  }

  const youTubeRows = "ytd-transcript-segment-renderer, transcript-segment-view-model";
  const biliPanels = "[data-bili-transcript], [data-testid='subtitle-list'], .bpx-player-subtitle-list, .bili-subtitle-x-subtitle-list";
  const biliRows = "[data-subtitle-start], .bpx-player-subtitle-list-item, .bili-subtitle-x-subtitle-list-item";

  function seconds(value) {
    if (typeof value !== "string" || !/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(value.trim())) return NaN;
    return value.trim().split(":").reduce((total, unit) => total * 60 + Number(unit), 0);
  }

  function transcript(request) {
    const youtube = request.expected.platform === "youtube";
    const matches = document.querySelectorAll(youtube ? youTubeRows : biliRows);
    const rows = spread(matches);
    const cues = [];
    for (const row of rows) {
      if (!visible(row) || (!youtube && !row.closest(biliPanels))) continue;
      const time = row.getAttribute("data-subtitle-start") || row.getAttribute("data-start") ||
        row.querySelector(".segment-timestamp, .ytwTranscriptSegmentViewModelTimestamp, .subtitle-time, [data-caption-time]")?.textContent;
      const content = row.querySelector(".segment-text, .ytwTranscriptSegmentViewModelText, .subtitle-text, [data-caption-text], [role='text'], yt-formatted-string")?.textContent;
      const start = seconds(time);
      if (Number.isFinite(start) && content?.trim()) cues.push({ start, text: content.trim() });
    }
    if (!cues.length) return null;
    const panel = rows[0].closest(youtube ? "ytd-engagement-panel-section-list-renderer" : biliPanels);
    const language = panel?.getAttribute("lang") || "";
    const selection = panel?.querySelector("[role='option'][aria-selected='true'], option:checked");
    const automatic = /auto.generated|自动生成|自動生成|自動字幕/i.test(selection?.textContent || "");
    return { cues, language, automatic, coverage: "full", sampled: matches.length > MAX_CUES };
  }

  function chapters(request) {
    const explicit = Array.from(document.querySelectorAll("[data-chapter-start], [data-chapter][data-start]")).slice(0, 100)
      .map(node => seconds(node.getAttribute("data-chapter-start") || node.getAttribute("data-start")));
    if (request.expected.platform !== "youtube") return explicit.filter(Number.isFinite);
    const chapterTimes = Array.from(document.querySelectorAll("ytd-macro-markers-list-item-renderer #time"))
      .slice(0, 100).map(node => seconds(node.textContent));
    for (const anchor of Array.from(document.querySelectorAll("#description-inline-expander a[href]")).slice(0, 100)) {
      try {
        const url = new URL(anchor.href, location.href);
        if (url.hostname !== location.hostname || url.searchParams.get("v") !== request.expected.id) continue;
        const time = url.searchParams.get("t");
        if (time && /^\d+s?$/.test(time)) chapterTimes.push(Number(time.replace(/s$/, "")));
      } catch { /* A malformed page link cannot identify a chapter. */ }
    }
    return [...explicit, ...chapterTimes].filter(Number.isFinite);
  }

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function panelTrack(request, operation) {
    if (!sameDocument(request) || operation.controller.signal.aborted) return null;
    const youtube = request.expected.platform === "youtube";
    const available = selector => Array.from(document.querySelectorAll(selector)).find(visible);
    const transcriptButton = "ytd-video-description-transcript-section-renderer button, [data-action='show-transcript']";
    const biliButton = "[data-action='show-subtitle-list'], .bpx-player-subtitle-list-trigger, .bili-subtitle-x-subtitle-list-trigger, button[aria-label='字幕列表'], button[aria-label='查看字幕列表']";
    if (transcript(request)) return null;
    const more = youtube && !available(transcriptButton) &&
      document.querySelector("ytd-video-description-transcript-section-renderer") &&
      available("#description-inline-expander #expand, tp-yt-paper-button#expand");
    let trigger = available(youtube ? transcriptButton : biliButton);
    if (!more && !trigger) return null;
    const changes = { description: false, transcript: false };
    const position = { x: window.scrollX, y: window.scrollY, focus: document.activeElement };
    const canContinue = () => sameDocument(request) && !operation.controller.signal.aborted && Date.now() < request.deadline;
    try {
      if (more) {
        more.click();
        changes.description = true;
        for (let tries = 0; tries < 8 && !trigger && canContinue(); tries++) {
          trigger = available(transcriptButton);
          if (!trigger) await pause(75);
        }
      }
      if (!trigger || !canContinue()) return null;
      trigger.click();
      changes.transcript = true;
      // Wait for two successive reads with the same extent so lazy-rendered rows can arrive.
      let priorExtent = "";
      let result = null;
      for (let tries = 0; tries < 36 && canContinue(); tries++) {
        const snapshot = transcript(request);
        if (snapshot) {
          result = snapshot;
          const extent = snapshot.cues.length + ":" + snapshot.cues.at(-1).start;
          if (extent === priorExtent) return result;
          priorExtent = extent;
        }
        await pause(125);
      }
      return canContinue() ? result : null;
    } finally {
      if (sameDocument(request) && !operation.takeover) {
        if (changes.transcript) {
          if (youtube) {
            const row = available(youTubeRows);
            const panel = row?.closest("ytd-engagement-panel-section-list-renderer") ||
              document.querySelector('ytd-engagement-panel-section-list-renderer[target-id*="transcript" i] #visibility-button')?.closest("ytd-engagement-panel-section-list-renderer");
            const close = panel?.querySelector("#visibility-button button") || panel?.querySelector("#visibility-button");
            close?.click();
          } else {
            const close = document.querySelector(biliPanels)?.querySelector("[data-action='close-subtitle-list'], .subtitle-list-close, button[aria-label='关闭字幕列表']");
            if (close) close.click();
            else if (trigger.getAttribute("aria-expanded") === "true") trigger.click();
          }
        }
        if (changes.description) available("#description-inline-expander #collapse, tp-yt-paper-button#collapse")?.click();
        if (position.focus?.isConnected && document.activeElement !== position.focus) position.focus.focus({ preventScroll: true });
        if (window.scrollX !== position.x || window.scrollY !== position.y) window.scrollTo(position.x, position.y);
      }
    }
  }

  async function read(request) {
    if (active || !sameDocument(request) || Date.now() >= request.deadline) return null;
    const media = activeVideo(request);
    if (!media) return null;
    const controller = new AbortController();
    const operation = { controller, id: request.taskId, takeover: false };
    const takeover = event => {
      if (!event.isTrusted) return;
      operation.takeover = true;
      controller.abort();
    };
    for (const name of TAKEOVER) window.addEventListener(name, takeover, { capture: true, passive: true });
    active = operation;
    try {
      const duration = Number.isFinite(media.duration) ? media.duration : request.state?.duration;
      const existing = transcript(request) || nativeTrack(media);
      const last = existing?.cues.at(-1);
      const complete = last && duration && existing.cues[0].start <= Math.max(30, duration * 0.1) &&
        (last.end ?? last.start) >= duration * 0.8;
      const track = complete ? existing : await networkTrack(request, controller.signal) ||
        await panelTrack(request, operation) || existing;
      if (!track || controller.signal.aborted || !sameDocument(request) || activeVideo(request) !== media) return null;
      const raw = track.cues.filter(cue => typeof cue.text === "string");
      const cues = raw.map(cue => ({ ...cue, text: cue.text.slice(0, 2000).replace(/[\uD800-\uDBFF]$/, "") }));
      // Keep the entire timeline represented even when returning a large track from the renderer.
      let bounded = cues;
      let size = bounded.reduce((total, cue) => total + cue.text.length, 0);
      while (size > MAX_TRANSFER_CHARS) {
        bounded = spread(cues, Math.max(2, Math.floor(bounded.length * MAX_TRANSFER_CHARS / size)));
        size = bounded.reduce((total, cue) => total + cue.text.length, 0);
      }
      return { ...track, cues: bounded, sampled: track.sampled || bounded !== cues || raw.some(cue => cue.text.length > 2000),
        identity: request.expected.key, duration, chapters: chapters(request) };
    } finally {
      active = null;
      for (const name of TAKEOVER) window.removeEventListener(name, takeover, true);
    }
  }

  function jump(request) {
    if (!sameDocument(request)) return false;
    const media = activeVideo(request);
    if (!media || !Number.isFinite(media.duration) || request.seconds > media.duration) return false;
    media.currentTime = request.seconds;
    return true;
  }

  globalThis.__leafMoorCaptions = Object.freeze({
    read, jump,
    cancel(id) {
      if (active?.id === id) active.controller.abort();
    }
  });
})();
