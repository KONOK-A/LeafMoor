// Read the current video's public metadata in either a live document or a parsed HTML response.
(() => {
  const youtubeHosts = /^(?:(?:www|m|music)\.)?youtube\.com$|^(?:www\.)?youtube-nocookie\.com$/i;
  const shortHosts = /^(?:www\.)?youtu\.be$/i;
  const videoKey = /^[A-Za-z0-9_-]{1,11}$/;
  const thumbnailHosts = /^(?:i\d*\.ytimg\.com|img\.youtube\.com)$/i;
  const thumbnailPath = /^\/(?:vi|vi_webp|an_webp)\/([^/]+)\//;
  const platformSummaries = [
    /^enjoy the videos and music you love\b/i,
    /^在\s*YouTube\s*上(?:畅享|盡情享受|尽享)/i,
    /^YouTube でお気に入りの動画や音楽を楽しみ/u,
    /^YouTube에서 마음에 드는 동영상과 음악을 감상하고/u,
    /^disfruta de los vídeos y la música que te gustan, sube material original/i,
    /^profitez des vidéos et de la musique que vous aimez, mettez en ligne des contenus originaux/i
  ];
  const viewCount = String.raw`(?:[\d,.]+(?:\s*[KMB万萬亿億])?\s+views?|(?:观看次数|觀看次數)\s*[:：]?\s*[\d,.]+\s*(?:次)?|[\d,.]+(?:\s*[万萬亿億])?\s*次[观看觀賞]+)`;
  const datePrefix = String.raw`(?:(?:streamed live on\s+)?[a-z]{3,9}\.?\s+\d{1,2},\s*\d{4}|\d{4}年\d{1,2}月\d{1,2}日|\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago|\d+\s*(?:秒|分钟|分鐘|小时|小時|天|周|週|个月|個月|年)前)`;
  const counter = new RegExp(String.raw`^${viewCount}(?=\s|[·•,，]|$)`, "i");
  const published = new RegExp(String.raw`^(?:[·•,，]\s*)?${datePrefix}(?=\s|[·•]|$)`, "i");
  const placeholders = /^(?:no description(?: available)?|no summary|暂无(?:摘要|简介)|暫無(?:摘要|簡介)|[-—–]+)[。.!！]?$/i;

  function videoId(value) {
    if (typeof value !== "string" || !/^https?:\/\/[^/?#]*(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(value.trim())) return "";
    try {
      const url = new URL(value);
      if (url.username || url.password || url.port) return "";
      let id;
      if (shortHosts.test(url.hostname)) {
        id = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
      } else if (youtubeHosts.test(url.hostname)) {
        id = /^\/watch\/?$/.test(url.pathname)
          ? url.searchParams.get("v")
          : /^\/(?:shorts|embed|live|v)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
      }
      return id && videoKey.test(id) && !/^(?:undefined|null)$/i.test(id) ? id : "";
    } catch {
      return "";
    }
  }

  const cap = (text) => text.slice(0, 6000).replace(/[\uD800-\uDBFF]$/, "").trimEnd();

  function cleanDescription(value, url) {
    if (typeof value !== "string") return "";
    if (url && !videoId(url)) return value;
    const lines = value.slice(0, 12000).replace(/\r\n?/g, "\n").split("\n");
    const cleaned = [];
    let dateFollowsCounter = false;
    for (const line of lines) {
      let text = line.trim();
      if (!text) { cleaned.push(""); continue; }
      if (platformSummaries.some(pattern => pattern.test(text))) continue;
      const hasCounter = counter.test(text);
      if (hasCounter || dateFollowsCounter) {
        text = text.replace(counter, "").trimStart().replace(published, "").replace(/^[\s·•,，]+/, "");
      }
      dateFollowsCounter = hasCounter && !text;
      if (/^(?:(?:…|\.\.\.)\s*)?(?:show more|show less|more|更多|展开|展開|收起)$/i.test(text)) continue;
      cleaned.push(text);
    }
    const result = cleaned.join("\n").replace(/\n{3,}/g, "\n\n")
      .replace(/\s*(?:…|\.\.\.)\s*(?:more|更多|展开|展開)\s*$/i, "").trim();
    return placeholders.test(result) ? "" : cap(result);
  }

  function cleanTitle(value) {
    if (typeof value !== "string") return "";
    const title = value.replace(/\s+/g, " ").trim().replace(/\s*[-–—|]\s*YouTube\s*$/i, "").trim();
    return /^YouTube$/i.test(title) ? "" : title;
  }

  function videoThumbnail(value, url) {
    if (!value) return null;
    try {
      const image = new URL(value, url);
      if (!/^https?:$/.test(image.protocol) || image.username || image.password || image.port ||
          !thumbnailHosts.test(image.hostname)) return null;
      const id = thumbnailPath.exec(image.pathname)?.[1];
      return id ? { id, url: image.href } : null;
    } catch {
      return null;
    }
  }

  function referenceId(reference, url) {
    if (!reference) return "";
    try { return videoId(new URL(reference, url).href); }
    catch { return ""; }
  }

  function fromMeta(url, { title, description, image, canonical } = {}) {
    const id = videoId(url);
    if (!id) return { title: "", description: "", image: "" };
    const parsedImage = videoThumbnail(image, url);
    const verifiedImage = parsedImage?.id === id ? parsedImage.url : "";
    const reference = referenceId(canonical, url);
    const belongsToVideo = reference ? reference === id && (!parsedImage || Boolean(verifiedImage)) : Boolean(verifiedImage);
    return {
      title: belongsToVideo ? cleanTitle(title) : "",
      description: belongsToVideo ? cleanDescription(description) : "",
      image: verifiedImage || `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`
    };
  }

  // The videoDetails object is JSON inside an inline script. Its ID must match the requested video.
  function playerDetails(doc, id) {
    for (const script of Array.from(doc.scripts).slice(0, 80)) {
      const text = script.textContent;
      const keys = /"videoDetails"\s*:\s*\{/g;
      for (let scanned = 0; scanned < 6; scanned++) {
        const match = keys.exec(text);
        if (!match) break;
        const start = keys.lastIndex - 1;
        const end = Math.min(text.length, start + 30000);
        let depth = 0;
        let quoted = false;
        for (let index = start; index < end; index++) {
          const character = text[index];
          if (quoted && character === "\\") { index++; continue; }
          if (character === '"') quoted = !quoted;
          if (quoted) continue;
          if (character === "{") depth++;
          if (character === "}") depth--;
          if (depth === 0) {
            try {
              const details = JSON.parse(text.slice(start, index + 1));
              if (details.videoId === id) return details;
            } catch {}
            break;
          }
        }
      }
    }
    return {};
  }

  function readDescription(root) {
    if (!root) return "";
    const parts = [
      root.querySelector("#description-text, .description-content"),
      root.querySelector("#description-inline-expander #expanded"),
      root.querySelector("#description-inline-expander, #description, ytm-expandable-video-description-body-renderer")
    ];
    for (const part of parts) {
      if (!part) continue;
      const copy = part.cloneNode(true);
      copy.querySelectorAll("button, [role='button'], script, style, #expand, #collapse, #info-container, #info, #factoids, [hidden], [aria-hidden='true']").forEach(node => node.remove());
      copy.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
      copy.querySelectorAll("p, li").forEach(node => node.append("\n"));
      const text = cleanDescription(copy.textContent);
      if (text) return text;
    }
    return "";
  }

  function metadata(doc, url) {
    const id = videoId(url);
    if (!id) return { title: "", description: "", body: "", image: "" };
    const meta = selector => doc.querySelector(selector)?.content || "";
    const canonical = doc.querySelector('link[rel~="canonical"]')?.getAttribute("href");
    const references = [canonical, meta('meta[property="og:url"]'), meta('meta[property="og:video:url"]')]
      .map(reference => referenceId(reference, url)).filter(Boolean);
    const oldId = references.find(reference => reference !== id);
    const short = new URL(url).pathname.startsWith("/shorts/");
    const player = doc.querySelector(short
      ? "ytd-reel-video-renderer[is-active], ytm-reel-video-renderer[is-active]"
      : "ytd-watch-flexy:not([hidden]), ytm-watch");
    const activeId = player?.getAttribute("video-id");
    const stalePlayer = activeId && activeId !== id;
    const currentPlayer = !stalePlayer && (activeId === id || !oldId);
    const root = currentPlayer
      ? (short ? player : (player || doc).querySelector("ytd-watch-metadata") || player?.querySelector("#primary"))
      : null;
    const embedded = playerDetails(doc, id);
    const share = fromMeta(url, {
      title: meta('meta[property="og:title"]') || meta('meta[name="title"]'),
      description: meta('meta[property="og:description"]') || meta('meta[name="description"]'),
      image: meta('meta[property="og:image"]'),
      canonical: (oldId || references[0]) && `https://www.youtube.com/watch?v=${oldId || references[0]}`
    });
    const domTitle = cleanTitle(root?.querySelector(short ? "h2, h1" : "h1")?.textContent);
    const shareImage = videoThumbnail(meta('meta[property="og:image"]'), url);
    const docTitle = !oldId && !stalePlayer && (!shareImage || shareImage.id === id) ? cleanTitle(doc.title) : "";
    const title = cleanTitle(embedded.title) || domTitle || (stalePlayer ? "" : share.title) || docTitle;
    const inlineDescription = readDescription(root);
    const playerDescription = cleanDescription(embedded.shortDescription);
    // The inline pane can show only a folded excerpt. Prefer the original when it is longer.
    const description = inlineDescription.length > playerDescription.length ? inlineDescription
      : playerDescription || (typeof embedded.shortDescription !== "string" && !stalePlayer ? share.description : "");
    const images = Array.isArray(embedded.thumbnail?.thumbnails) ? embedded.thumbnail.thumbnails : [];
    const playerImage = videoThumbnail(images.at(-1)?.url, url);
    return { title, description, body: description, image: playerImage?.id === id ? playerImage.url : share.image };
  }

  globalThis.LeafMoorYouTube = { videoId, metadata, cleanDescription, fromMeta };
})();
