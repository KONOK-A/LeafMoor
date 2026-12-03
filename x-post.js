// Shared by the extension worker, the isolated page world and the offscreen parser.
(() => {
  "use strict";

  const MAX_TEXT = 6000;
  const MAX_QUOTE = 1600;
  const MAX_EMBED_HTML = 64 * 1024;
  const HOST = /^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/i;
  const POST_PATH = /^\/(?:([a-z0-9_]{1,15})|i\/web)\/status\/([1-9]\d{0,19})(?:\/(?:photo|video)\/[1-9]\d*)?\/?$/i;
  const POST = 'article, [data-testid="tweet"]';
  const QUOTE = '[data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"], div[role="link"]';
  const RICH_TEXT = '[data-testid="longformRichTextComponent"], [data-testid="twitterArticleRichTextView"], [data-testid="twitterArticleReadView"]';
  const POST_TEXT = '[data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap';
  const AUTHOR = '[data-testid="User-Name"], .x-middot-group, [data-post-avatar="true"]';
  const HIDDEN = '[hidden], [inert], [aria-hidden="true" i], .sr-only, .visually-hidden';
  const NON_CONTENT = 'aside, nav, footer, form, button, input, textarea, select, dialog, details:not([open]), [role~="button"], [role~="dialog"], [role~="navigation"], [role~="toolbar"], [role~="menu"], [data-testid="tweet-text-show-more-link"], [contenteditable]:not([contenteditable="false" i]), script, style, template, iframe, object, embed, noscript, svg';
  const BLOCK = 'address, blockquote, dd, div, dl, dt, h1, h2, h3, h4, h5, h6, li, ol, p, pre, section, ul';
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  function webUrl(value, base) {
    if (typeof value !== "string" || !value || value.length > 8192 ||
        /^[a-z]+:\/\/[^/?#]*@/i.test(value) || /^\/\/[^/?#]*@/.test(value)) return null;
    try {
      const url = new URL(value, base);
      return /^https?:$/.test(url.protocol) && HOST.test(url.hostname) && !url.port && !url.username && !url.password
        ? url : null;
    } catch {
      return null;
    }
  }

  function reference(value, base) {
    const url = webUrl(value, base);
    const match = url && POST_PATH.exec(url.pathname);
    return match && { id: match[2], author: match[1] && match[1].toLowerCase() !== "i" ? `@${match[1]}` : "" };
  }

  const id = (url) => reference(url)?.id || "";
  const cap = (value, max) => value.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();

  function plain(value, max) {
    if (typeof value !== "string") return "";
    return cap(value.slice(0, max * 4)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
      .replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim(), max);
  }

  function author(value) {
    const name = plain(value, 80);
    return /^@[a-z0-9_]{1,15}$/i.test(name) ? name : "";
  }

  function profile(value, base) {
    const url = webUrl(value, base);
    const match = url && /^\/([a-z0-9_]{1,15})\/?$/i.exec(url.pathname);
    return match ? `@${match[1]}` : "";
  }

  function date(value) {
    if (typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/i.test(value)) return "";
    const day = value.slice(0, 10);
    const midnight = new Date(`${day}T00:00:00Z`);
    if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return "";
    if (value.length === day.length) return day;
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant.toISOString() : "";
  }

  function dateLabel(value) {
    const cleaned = value.slice(0, 100);
    const numeric = /\b(\d{4})(?:年\s*|[/-])(\d{1,2})(?:月\s*|[/-])(\d{1,2})(?:日|\b)/u.exec(cleaned);
    if (numeric) return date(`${numeric[1]}-${numeric[2].padStart(2, "0")}-${numeric[3].padStart(2, "0")}`);
    const match = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),\s+(\d{4})\b/i.exec(cleaned);
    if (!match) return "";
    const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase()) + 1;
    return date(`${match[3]}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}`);
  }

  function normalize(snapshot, url) {
    const linked = reference(url);
    if (!linked || !snapshot || typeof snapshot !== "object" || snapshot.id !== linked.id) return null;
    const text = plain(snapshot.text, MAX_TEXT);
    const quotedText = plain(snapshot.quote?.text, MAX_QUOTE);
    if (!text && !quotedText) return null;
    const quote = quotedText ? { text: quotedText, author: author(snapshot.quote.author) } : undefined;
    return {
      id: linked.id,
      text,
      author: author(snapshot.author) || linked.author,
      publishedAt: date(snapshot.publishedAt),
      ...(quote && { quote }),
      source: snapshot.source === "public" ? "public" : "local"
    };
  }

  function visibility(document) {
    const cache = new WeakMap();
    const displayed = element => {
      const ownStyle = document.defaultView?.getComputedStyle(element) ?? element.style;
      return !element.matches(HIDDEN) && ownStyle?.display !== "none" && ownStyle?.visibility !== "hidden" &&
        ownStyle?.visibility !== "collapse" && ownStyle?.contentVisibility !== "hidden" && ownStyle?.opacity !== "0";
    };
    return function visible(element) {
      for (let node = element; node; node = node.parentElement) {
        if (!cache.has(node)) cache.set(node, displayed(node));
        if (!cache.get(node)) return false;
      }
      return true;
    };
  }

  function readText(node, visible, limit) {
    let result = "";
    let visited = 0;
    function visit(child, depth) {
      if (visited++ >= 2500 || result.length >= limit || depth > 48) return;
      if (child.nodeType === 3) {
        result += child.substringData(0, limit - result.length);
        return;
      }
      if (child.nodeType !== 1 || !visible(child) || child.matches(NON_CONTENT) ||
          (child !== node && child.matches(`${QUOTE}, ${POST}`))) return;
      // Embed markup represents attached media with a short link inside the paragraph.
      if (child.localName === "a" && /^pic\.(?:twitter|x)\.com\/\w+$/i.test(child.textContent.trim())) return;
      if (child.localName === "br" || child.matches(BLOCK)) result += "\n";
      if (child.localName === "img") {
        const alt = child.getAttribute("alt") || "";
        if (alt.length <= 24 && /\p{Extended_Pictographic}/u.test(alt)) result += alt;
      }
      for (let next = child.firstChild; next && visited < 2500 && result.length < limit; next = next.nextSibling) {
        visit(next, depth + 1);
      }
      if (child.matches(BLOCK)) result += "\n";
    }
    visit(node, 0);
    return plain(result, limit);
  }

  function owned(root, selector) {
    const post = root.closest(POST);
    const quote = root.closest(QUOTE);
    return Array.from(root.querySelectorAll(selector)).filter(node =>
      node.closest(POST) === post && node.closest(QUOTE) === quote && !node.closest(NON_CONTENT));
  }

  function body(root, visible, limit) {
    for (const selector of [RICH_TEXT, POST_TEXT]) {
      for (const node of owned(root, selector)) {
        const value = readText(node, visible, limit);
        if (value) return value;
      }
    }
    return "";
  }

  function postAuthor(root, base, visible) {
    for (const link of owned(root, `:is(${AUTHOR}) a[href]`)) {
      const header = link.closest(AUTHOR);
      if (!header || !root.contains(header) || link.closest(POST_TEXT) || !visible(link)) continue;
      const handle = profile(link.getAttribute("href"), base);
      if (handle) return handle;
    }
    return "";
  }

  function permalink(post, base, visible) {
    const links = owned(post, "a[href]").filter(link => !link.closest(`${POST_TEXT}, ${RICH_TEXT}`) &&
      !/\/(?:photo|video)\/\d+\/?(?:[?#]|$)/i.test(link.getAttribute("href")));
    const dated = links.filter(link => link.querySelector("time[datetime]") && visible(link));
    const wrapper = post.parentElement?.closest('div[role="link"][data-href]');
    const wrapperRef = reference(wrapper?.getAttribute("data-href"), base);
    // X's newer post pages put the permalink in an aria-current timestamp link.
    // An accessibility-only anchor is also used for the post URL in some layouts.
    const dedicated = links.filter(link => link.matches('[aria-current="page"], a[aria-hidden="true"], [rel~="bookmark"], [data-testid="tweetTimestamp"]')
      || (link.matches("[data-base-ui-tooltip-trigger]") && dateLabel(link.textContent)));
    for (const candidates of [dated, dedicated]) {
      const targets = candidates.map(link => ({ link, ref: reference(link.getAttribute("href"), base) }))
        .filter(({ ref }) => ref);
      if (!targets.length) continue;
      const matched = targets[0];
      if ((wrapperRef && wrapperRef.id !== matched.ref.id) || targets.some(({ ref }) => ref.id !== matched.ref.id)) return null;
      return {
        ...matched.ref,
        publishedAt: targets.map(({ link }) => visible(link)
          ? date(link.querySelector("time[datetime]")?.getAttribute("datetime")) || dateLabel(link.textContent)
          : "").find(Boolean) || ""
      };
    }
    return wrapperRef;
  }

  function quotedPost(post, base, visible) {
    for (const card of post.querySelectorAll(QUOTE)) {
      if (card.closest(POST) !== post || !visible(card) || !card.querySelector(`${POST_TEXT}, ${RICH_TEXT}`)) continue;
      const nested = card.querySelector(POST);
      const root = nested || card;
      const text = body(root, visible, MAX_QUOTE);
      const quoted = reference(card.getAttribute("data-href"), base);
      if (text) return { text, author: postAuthor(root, base, visible) || quoted?.author || "" };
    }
    return undefined;
  }

  function extract(document, url) {
    const wanted = id(url);
    if (!wanted || !document?.querySelectorAll || (document.defaultView && id(document.URL) !== wanted)) return null;
    const visible = visibility(document);
    for (const [index, post] of Array.from(document.querySelectorAll(POST)).entries()) {
      if (index >= 100) break;
      if (post.parentElement?.closest(POST) || post.closest(NON_CONTENT) || !visible(post)) continue;
      const link = permalink(post, url, visible);
      if (link?.id !== wanted) continue;
      const snapshot = normalize({
        ...link,
        author: postAuthor(post, url, visible) || link.author,
        text: body(post, visible, MAX_TEXT),
        quote: quotedPost(post, url, visible),
        source: "local"
      }, url);
      if (snapshot) return snapshot;
    }
    return null;
  }

  function fromEmbed(data, url) {
    const wanted = id(url);
    if (!wanted || id(data?.url) !== wanted || typeof data.html !== "string" ||
        data.html.length > MAX_EMBED_HTML || typeof document === "undefined") return null;
    // Templates keep the returned HTML inert. Nothing is attached to the offscreen document.
    const template = document.createElement("template");
    template.innerHTML = data.html;
    const blocks = template.content.querySelectorAll("blockquote.twitter-tweet");
    if (blocks.length !== 1) return null;
    const block = blocks[0];
    const link = Array.from(block.children).at(-1);
    const linked = link?.matches("a[href]") && reference(link.getAttribute("href"));
    if (linked?.id !== wanted) return null;
    const paragraphs = Array.from(block.children).filter(node => node.localName === "p");
    const visible = visibility(template.content.ownerDocument);
    const text = paragraphs.map(paragraph => readText(paragraph, visible, MAX_TEXT)).filter(Boolean).join("\n\n");
    return normalize({
      id: wanted, text, author: linked.author || profile(data.author_url),
      publishedAt: dateLabel(link.textContent), source: "public"
    }, url);
  }

  function text(snapshot) {
    if (!snapshot) return "";
    const main = plain(snapshot.text, MAX_TEXT);
    // Author and publication time belong in the saved record, outside the drafting excerpt.
    const quote = plain(snapshot.quote?.text, MAX_QUOTE);
    const quotedAuthor = author(snapshot.quote?.author);
    const label = quotedAuthor ? `Quoted post (${quotedAuthor}):` : "Quoted post:";
    const quoteLimit = MAX_TEXT - main.length - label.length - (main ? 3 : 1);
    const quoteExcerpt = quoteLimit > 0 ? cap(quote, quoteLimit) : "";
    return [main, quoteExcerpt && `${label}\n${quoteExcerpt}`].filter(Boolean).join("\n\n");
  }

  globalThis.LeafMoorX = Object.freeze({ id, normalize, extract, fromEmbed, text });
})();
