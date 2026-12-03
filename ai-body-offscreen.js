(function () {
  "use strict";

  const MAX_HTML_CHARS = 2 * 1024 * 1024;
  const MAX_CSS_CHARS = 128 * 1024;
  const MAX_CSS_RULES = 1200;
  const MAX_ARTICLE_CHARS = 6000;
  const SHELL_TITLE = /^(?:4(?:01|03|04|10)|5\d\d)\b|^(?:access denied|bad gateway|forbidden|just a moment|not found|page not found|service unavailable|sign in|log[ -]?in|unauthorized|unavailable|找不到页面|页面不存在|访问受限|登录)(?:[\s.!。…]*$|\s*[|–—-]\s+|\s+to\s+)/iu;
  const SHELL_TEXT = /^(?:loading[.…\s]*$|正在加载[。…\s]*$|(?:please\s+)?(?:sign|log)\s*in\s+to\s+(?:continue|access|read|view)|(?:please\s+)?enable javascript\s+to\s+(?:continue|run|use)|checking your browser|verifying (?:you are human|your browser)|请(?:先)?登录(?:后|以|继续)|请启用\s*javascript)/iu;
  const SHELL_ELEMENTS = 'meta[http-equiv="refresh" i], input[type="password" i], #challenge-form, [id^="cf-chl-"]';

  function hidesContent(style) {
    return style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse"
      || style?.getPropertyValue("content-visibility") === "hidden" || style?.opacity === "0";
  }

  function visibilityCheck(source, deadline) {
    const selectors = [];
    let remainingChars = MAX_CSS_CHARS;
    let remainingRules = MAX_CSS_RULES;

    function collect(rules, depth = 0) {
      if (depth === 8) return;
      for (const rule of rules) {
        if (--remainingRules < 0 || Date.now() >= deadline) return;
        if (rule.type === CSSRule.MEDIA_RULE && !matchMedia(rule.conditionText).matches) continue;
        if (rule.type === CSSRule.SUPPORTS_RULE && !CSS.supports(rule.conditionText)) continue;
        if (rule.selectorText && hidesContent(rule.style)) selectors.push(rule.selectorText);
        if (rule.cssRules) collect(rule.cssRules, depth + 1);
      }
    }

    // Inspect inline declarations without applying styles or loading imports or URLs.
    for (const style of source.querySelectorAll("style")) {
      if ((style.type && style.type.toLowerCase() !== "text/css") || (style.media && !matchMedia(style.media).matches)) continue;
      const css = style.textContent;
      remainingChars -= css.length;
      if (remainingChars < 0 || remainingRules <= 0 || Date.now() >= deadline) break;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      collect(sheet.cssRules);
    }
    const hidden = [".hidden", ".d-none", ".invisible", ...selectors].join(", ");
    return node => !hidesContent(node.style) && !node.matches(hidden);
  }

  function isAccessPage(source) {
    return Boolean(source.querySelector(SHELL_ELEMENTS)) || SHELL_TITLE.test(source.title.trim())
      || Array.from(source.querySelectorAll("h1")).some(heading => SHELL_TITLE.test(heading.textContent.trim()));
  }

  function readArticle(html, fragment, deadline) {
    // This document has no browsing context. Readability reads a second, sanitized copy.
    const source = new DOMParser().parseFromString(html, "text/html");
    if (isAccessPage(source)) return "";
    if (fragment && !source.getElementById(fragment)
      && !Array.from(source.getElementsByName(fragment)).some(node => node.localName === "a")) return "";

    const text = globalThis.__laterOnReadArticle(source, MAX_ARTICLE_CHARS, deadline, visibilityCheck(source, deadline));
    return !SHELL_TEXT.test(text) && Date.now() < deadline ? text : "";
  }

  function readVideoDescription(html, url, deadline) {
    if (!globalThis.LaterOnBili?.videoId(url)) return "";
    const source = new DOMParser().parseFromString(html, "text/html");
    if (isAccessPage(source)) return "";
    const description = globalThis.LaterOnBili.descriptionFromDocument(source, url);
    return Date.now() < deadline ? description.slice(0, MAX_ARTICLE_CHARS).replace(/[\uD800-\uDBFF]$/, "").trimEnd() : "";
  }

  navigator.serviceWorker.addEventListener("message", (event) => {
    const port = event.ports[0];
    if (!port || event.origin !== location.origin || event.source?.scriptURL !== chrome.runtime.getURL("background.js")) return;
    const { type, html, fragment, deadline } = event.data || {};
    let result = "";
    try {
      if (type === "lateron-x-embed" && Number.isFinite(deadline) && Date.now() < deadline) {
        const { data, url } = event.data;
        result = globalThis.LaterOnX.fromEmbed(data, url);
      } else if (typeof html === "string" && html.length <= MAX_HTML_CHARS && Number.isFinite(deadline) && Date.now() < deadline) {
        if (type === "lateron-anonymous-article" && typeof fragment === "string" && fragment.length <= 192) {
          result = readArticle(html, fragment, deadline);
        } else if (type === "lateron-bilibili-video") {
          result = readVideoDescription(html, event.data.url, deadline);
        }
      }
    } catch {
      // Malformed or non-article responses fall back to saved metadata in the worker.
    } finally {
      port.postMessage(result);
      port.close();
    }
  });
  navigator.serviceWorker.startMessages();
})();
