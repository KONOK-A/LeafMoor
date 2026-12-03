// Only the matching extractor is injected into a tab. Extension pages load all three.
(() => {
  function match(url) {
    const github = globalThis.LeafMoorGitHub;
    const kind = github?.kind(url);
    if (kind) return { name: "github", kind, file: "github-page.js", source: "GitHub", adapter: github };
    const youtube = globalThis.LeafMoorYouTube;
    if (youtube?.videoId(url)) return { name: "youtube", file: "youtube-page.js", source: "YouTube", adapter: youtube };
    const bili = globalThis.LeafMoorBili;
    if (bili?.videoId(url)) return { name: "bilibili", file: "bilibili.js", adapter: bili };
    return null;
  }

  function readBody(doc, url, limit) {
    const site = match(url);
    if (!site) return "";
    const text = site.name === "bilibili"
      ? site.adapter.descriptionFromDocument(doc, url)
      : site.adapter.metadata(doc, url).body;
    return (text || "").slice(0, limit).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  }

  function savedGitHubText(item) {
    if (!item?.githubText || typeof item.githubText !== "string" || item.kind === "tabs" ||
        item.incognito || item.aiExcluded || !globalThis.LeafMoorGitHub?.kind(item.url)) return "";
    return item.githubText.slice(0, 6000).replace(/[\uD800-\uDBFF]$/, "").trim();
  }

  globalThis.LeafMoorSites = { match, readBody, savedGitHubText };
})();
