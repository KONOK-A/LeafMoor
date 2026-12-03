// Shared URL canonicalization for matching the active tab with saved items.
(function () {
  const TRACKING_PARAMS = new Set([
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
    "utm_source_platform", "utm_creative_format", "utm_marketing_tactic",
    "fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "igshid"
  ]);

  function normalize(url) {
    try {
      const parsed = new URL(url);
      // 同一 YouTube 视频可能来自稍后观看、播放列表、短链接或移动端。
      // 用视频 ID 匹配；保留原始网址用于实际打开，不改变播放时间或列表。
      const hostname = parsed.hostname.toLowerCase();
      const youtube = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(hostname);
      let videoId = "";
      if (["http:", "https:"].includes(parsed.protocol) && !parsed.port) {
        if (["youtu.be", "www.youtu.be"].includes(hostname)) {
          videoId = parsed.pathname.match(/^\/([^/]+)\/?$/)?.[1] || "";
        } else if (youtube) {
          videoId = /^\/watch\/?$/.test(parsed.pathname)
            ? parsed.searchParams.get("v") || ""
            : parsed.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)\/?$/)?.[1] || "";
        }
      }
      if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        return `https://youtube.com/watch?v=${videoId}`;
      }
      // 主机、路径、查询参数顺序和片段都可能区分页面，尤其是以 # 路由的站点。
      // 去掉已知跟踪参数，同时保留剩余参数的原始编码。
      if (parsed.search && [...parsed.searchParams.keys()].some((key) => TRACKING_PARAMS.has(key))) {
        const kept = parsed.search.slice(1).split("&").filter((part) => {
          try {
            const key = decodeURIComponent(part.split("=", 1)[0]);
            return !TRACKING_PARAMS.has(key);
          } catch {
            return true;
          }
        });
        parsed.search = kept.length ? `?${kept.join("&")}` : "";
      }
      return parsed.href;
    } catch {
      return String(url || "").trim();
    }
  }

  globalThis.LeafMoorUrl = { normalize };
})();
