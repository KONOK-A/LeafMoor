// Shared by live collectors and the inert HTML parser.
(() => {
  const ignoredRegions = [
    "nav", "aside", "footer", "dialog", "[popover]", "[hidden]", "[inert]", '[aria-hidden="true" i]',
    '[role~="navigation"]', '[role~="complementary"]', '[role~="dialog"]', '[role~="banner"]',
    "[data-ad-slot]", "[data-ad-client]", "#onetrust-banner-sdk", "#didomi-host",
    ".cookie-banner", ".cookie-notice", ".consent-banner", ".paywall", ".newsletter-signup", ".adsbygoogle",
    ".related-posts", ".related-articles", ".recommendations", ".recommended-content",
    "#comments", "#disqus_thread", ".comments-area", ".comment-list", '[data-testid="reply"]',
    '[id^="leafmoor-"]', ".leafmoor-inline-translation"
  ].join(", ");
  const imageNoise = /(?:^|[\/_.-])(?:logo|favicon|avatar|sprite|placeholder|spacer|blank|qrcode|qr-code|default-cover)(?:[\/_.-]|$)/i;
  const knownThumbnail = /^\/(?:vi|vi_webp|an_webp)\/([^/]+)\//;
  const thumbnailHost = /^(?:i[0-9]*\.ytimg\.com|img\.youtube\.com)$/i;
  const empty = /^(?:[-…\s]+|暂无(?:摘要|简介|描述)|无(?:摘要|简介)|no (?:description|summary)(?: available)?|welcome to (?:our|the) (?:site|website)|enable javascript to continue|sign in to continue|loading|page not found|access denied)[.!。！\s]*$/i;
  const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };

  function ignored(node) {
    return Boolean(node.closest(ignoredRegions));
  }

  function cleanDescription(value) {
    if (typeof value !== "string") return "";
    const lines = value.replace(/&(?:amp|quot|apos|lt|gt|nbsp|#0?39);/gi, text => {
      const key = text.slice(1, -1).toLowerCase();
      return entities[key] ?? "'";
    }).split(/\r\n?|\n/);
    const seen = new Set();
    return lines.map(line => line.replace(/[^\S\n]+/g, " ").trim()).filter(line => {
      if (!line) return true;
      if (empty.test(line) || (line.length >= 20 && seen.has(line))) return false;
      seen.add(line);
      return true;
    }).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function invalidTitle(value) {
    return typeof value !== "string" || !value.trim() || empty.test(value.trim()) ||
      /^(?:404(?:\s+not found)?|please wait|just a moment|checking your browser)[.!…\s]*$/i.test(value.trim());
  }

  function imageUrl(value, pageUrl) {
    if (!value || value.length > 4096) return "";
    try {
      const url = new URL(value, pageUrl);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
          imageNoise.test(url.pathname) || /\.svgz?$/i.test(url.pathname) ||
          /^avatars\d*\.githubusercontent\.com$/i.test(url.hostname) ||
          /\/(?:profile_images|profile_banners|fe-platform|fe-static)\//i.test(url.pathname)) return "";
      const videoId = globalThis.LeafMoorYouTube?.videoId(pageUrl);
      if (videoId && (thumbnailHost.test(url.hostname) ? knownThumbnail.exec(url.pathname)?.[1] !== videoId : true)) return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  function imageKey(value) {
    const url = new URL(value);
    if (/^(?:pbs|video)\.twimg\.com$/.test(url.hostname)) {
      url.searchParams.delete("name");
      url.searchParams.delete("format");
    } else if (thumbnailHost.test(url.hostname)) {
      const match = knownThumbnail.exec(url.pathname);
      if (match) return "youtube:" + match[1];
    }
    for (const name of ["w", "h", "width", "height", "quality", "resize", "dpr"]) url.searchParams.delete(name);
    return url.href;
  }

  function selectedPost(doc, pageUrl) {
    const id = globalThis.LeafMoorX?.id(pageUrl);
    if (!id) return null;
    for (const article of Array.from(doc.querySelectorAll('article[data-testid="tweet"]')).slice(0, 30)) {
      const link = article.querySelector("a[href*='/status/'] time")?.closest("a");
      if (!link) continue;
      try {
        if (globalThis.LeafMoorX.id(new URL(link.getAttribute("href"), pageUrl).href) === id) return article;
      } catch {}
    }
    return null;
  }

  function imageEntries(doc, pageUrl, cover, isVisible) {
    const video = globalThis.LeafMoorYouTube?.videoId(pageUrl) || globalThis.LeafMoorBili?.videoId(pageUrl);
    const post = globalThis.LeafMoorX?.id(pageUrl);
    const github = globalThis.LeafMoorGitHub?.kind(pageUrl);
    const candidates = [];
    const imageRoot = post ? selectedPost(doc, pageUrl)
      : github ? doc.querySelector(github === "repo" ? "#readme .markdown-body, article.markdown-body" : '[data-testid="issue-body-viewer"], .js-comment-body')
        : doc.querySelector('main article, article, main, [role="main"]') || doc.body;
    const visibility = new WeakMap();
    function visible(node) {
      if (!node) return true;
      if (visibility.has(node)) return visibility.get(node);
      const style = doc.defaultView?.getComputedStyle(node) || node.style;
      const shown = (!isVisible || isVisible(node)) && style?.display !== "none" &&
        !["hidden", "collapse"].includes(style?.visibility) && style?.opacity !== "0" &&
        style?.contentVisibility !== "hidden" && visible(node.parentElement);
      visibility.set(node, shown);
      return shown;
    }
    const add = (value, score, node) => {
      const url = imageUrl(value, pageUrl);
      if (url) candidates.push({ url, score, node });
    };
    if (!video && imageRoot) {
      const selector = post ? '[data-testid="tweetPhoto"] img' : "img";
      for (const node of Array.from(imageRoot.querySelectorAll(selector)).slice(0, 64)) {
        if (ignored(node) || (post && node.closest('article[data-testid="tweet"]') !== imageRoot)) continue;
        const width = node.naturalWidth || node.clientWidth || Number(node.getAttribute("width"));
        const height = node.naturalHeight || node.clientHeight || Number(node.getAttribute("height"));
        if ((width && width < 180) || (height && height < 100) || /(?:头像|二维码|logo|avatar|qr code)/i.test(node.alt)) continue;
        if (!visible(node)) continue;
        const lazy = ["data-src", "data-original", "data-lazy-src", "data-actualsrc", "data-echo"]
          .map(name => node.getAttribute(name)).find(Boolean);
        const srcset = node.getAttribute("data-srcset") || node.getAttribute("srcset")
          || node.closest("picture")?.querySelector("source[srcset]")?.getAttribute("srcset") || "";
        const lastCandidate = srcset.split(",").at(-1)?.trim().split(/\s+/, 1)[0];
        const value = imageUrl(node.currentSrc, pageUrl) || imageUrl(lazy, pageUrl)
          || imageUrl(lastCandidate, pageUrl) || node.getAttribute("src");
        const score = 10 + (imageRoot === doc.body ? 0 : 4) + (node.closest("figure") ? 4 : 0)
          + (width >= 600 && height >= 300 ? 3 : 0);
        add(value, score, node);
      }
      if (!post) {
        for (const node of Array.from(imageRoot.querySelectorAll('[style*="background"]')).slice(0, 24)) {
          if (ignored(node) || !visible(node) || node.clientWidth < 280 || node.clientHeight < 140) continue;
          const link = /url\(["']?([^"')]+)["']?\)/i.exec(node.style.backgroundImage)?.[1];
          add(link, 8);
        }
      }
    }
    if (!post) {
      const preview = cover || doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute("content");
      add(preview, video ? 30 : 7);
    }
    const keys = new Set();
    return candidates.sort((a, b) => b.score - a.score).filter(candidate => {
      const key = imageKey(candidate.url);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    }).slice(0, 8);
  }

  const images = (doc, pageUrl, cover, isVisible) => imageEntries(doc, pageUrl, cover, isVisible).map(entry => entry.url);

  async function encodeImage(drawable, width, height, maxBytes) {
    if (width < 180 || height < 100 || width * height > 24_000_000 || typeof OffscreenCanvas !== "function") return "";
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return "";
    try {
      const limit = Math.min(1, 1536 / Math.max(width, height));
      for (const scale of [1, 0.8, 0.64]) {
        canvas.width = Math.round(width * limit * scale);
        canvas.height = Math.round(height * limit * scale);
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(drawable, 0, 0, canvas.width, canvas.height);
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.86 });
        if (blob.size > maxBytes) continue;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bytesText = "";
        for (let offset = 0; offset < bytes.length; offset += 16384) {
          bytesText += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
        }
        return "data:image/jpeg;base64," + btoa(bytesText);
      }
    } catch {
      // A cross-origin image can taint the canvas. The worker may fetch a public copy instead.
    }
    return "";
  }

  async function collectImages(expectedUrl, entryId, expiresAt, cover, encode) {
    const current = () => window === window.top && !document.prerendering && location.href === expectedUrl &&
      !globalThis.navigation?.transition && (globalThis.navigation?.currentEntry?.id || "") === entryId &&
      Date.now() < expiresAt;
    if (!current()) return [];
    const entries = imageEntries(document, expectedUrl, cover);
    let remaining = 2 * 1024 * 1024;
    let encoded = 0;
    const result = [];
    for (const { url, node } of entries) {
      if (!current()) return [];
      let data = "";
      if (encode && encoded < 3 && node?.complete && node.currentSrc === url && remaining > 32768) {
        data = await encodeImage(node, node.naturalWidth, node.naturalHeight, Math.min(1024 * 1024, remaining));
        if (data) {
          encoded++;
          remaining -= Math.ceil((data.length - "data:image/jpeg;base64,".length) * 3 / 4);
        }
      }
      result.push({ url, data });
    }
    return current() ? result : [];
  }

  globalThis.LeafMoorPageContent = { ignored, cleanDescription, invalidTitle, imageUrl, imageKey, images, encodeImage, collectImages };
})();
