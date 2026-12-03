// Shared by the page extractor, the collection views and the AI article reader.
(() => {
  function videoId(url) {
    if (typeof url !== "string" || !/^https?:\/\/(?:(?:www|m)\.)?bilibili\.com\//i.test(url)) return "";
    const match = /^\/(?:zh-Han[st]\/)?video\/(BV[a-z0-9]+|av\d+)\/?$/i.exec(new URL(url).pathname);
    return match?.[1] || "";
  }

  // Tracking, playback time and locale may change during navigation. The part must match.
  function video(value) {
    const raw = videoId(value);
    if (!raw) return null;
    const parts = new URL(value).searchParams.getAll("p");
    if (parts.length > 1 || (parts.length && !/^\d{1,5}$/.test(parts[0]))) return null;
    const part = Number(parts[0] || 1);
    if (!part) return null;
    const id = /^av/i.test(raw) ? raw.toLowerCase() : "BV" + raw.slice(2);
    return { platform: "bilibili", id, part, key: "bilibili:" + id + ":" + part };
  }

  function watchUrl(value) {
    const target = video(value);
    if (!target) return "";
    return "https://www.bilibili.com/video/" + target.id + "/" + (target.part > 1 ? "?p=" + target.part : "");
  }

  function cleanTitle(value) {
    return (value || "").trim().replace(/(?:\s*[_|·-]\s*(?:哔哩哔哩|bilibili))+$/i, "").trim();
  }

  function differentVideo(url, reference) {
    if (!reference) return false;
    const id = videoId(url);
    let other;
    try { other = videoId(new URL(reference, url).href); } catch { return false; }
    // av 链接的规范地址可能使用 BV 号。
    return Boolean(other && other.slice(0, 2).toLowerCase() === id.slice(0, 2).toLowerCase() && other !== id);
  }

  // B 站分享标签把多项统计、作者介绍和推荐视频接在简介后面。
  // 用连续的统计字段识别分界，保留讨论播放量或点赞数的正常文案。
  const stats = /(?:^|[,，\s])(?:视频)?播放量\s*[:：]?\s*\d[\d,.万亿+]*\s*[、，,]\s*(?:弹幕[量数]?|点赞数?)\s*[:：]?\s*\d[\d.万亿+]*/u;
  const statsTail = /^\s*(?:[、，,]\s*(?:点赞|投币|投硬币|收藏|转发|视频作者|作者简介|相关视频|相关推荐)|…|$)/u;
  const credits = /(?:^|[,，]\s*)视频作者\s*[:：]?\s*[^,，\n]{1,100}[,，]\s*作者简介[\s:：]/u;
  const empty = /^(?:[-—–]+|暂无(?:视频)?(?:简介|摘要)|no summary)?[。.!！]?$/i;

  function cleanDescription(value) {
    if (typeof value !== "string") return "";
    const match = stats.exec(value);
    const hasStats = match && statsTail.test(value.slice(match.index + match[0].length));
    let text = (hasStats ? value.slice(0, match.index) : value).split(credits, 1)[0];
    if (text !== value) {
      text = text.replace(/[,，\s]+$/u, "").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, "&");
    }
    text = text.trim();
    return empty.test(text) ? "" : text;
  }

  function descriptionFromDocument(doc, url) {
    if (!videoId(url)) return "";
    if (differentVideo(url, doc.querySelector('link[rel="canonical"]')?.getAttribute("href")) ||
        differentVideo(url, doc.querySelector('meta[property="og:url"]')?.content)) return "";

    const intro = doc.querySelector("#v_desc .basic-desc-info, #v_desc .desc-info-text, .video-info .video-desc");
    if (intro) {
      const copy = intro.cloneNode(true);
      copy.querySelectorAll("button, script, style, .toggle-btn, .desc-info-toggle").forEach(node => node.remove());
      copy.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
      const text = cleanDescription(copy.textContent);
      if (text) return text;
    }

    for (const script of Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).slice(0, 8)) {
      let data;
      try { data = JSON.parse(script.textContent); } catch { continue; }
      const entries = Array.isArray(data) ? data : data?.["@graph"] ?? [data];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (entry?.["@type"] !== "VideoObject" || differentVideo(url, entry.url || entry["@id"])) continue;
        const text = cleanDescription(entry.description);
        if (text) return text;
      }
    }
    for (const selector of ['meta[property="og:description"]', 'meta[name="twitter:description"]', 'meta[name="description"]']) {
      const text = cleanDescription(doc.querySelector(selector)?.content);
      if (text) return text;
    }
    return "";
  }

  globalThis.LeafMoorBili = { videoId, video, watchUrl, cleanTitle, differentVideo, cleanDescription, descriptionFromDocument };
})();
