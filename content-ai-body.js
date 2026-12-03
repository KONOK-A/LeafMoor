// Loaded in the extension's isolated world; exposes no data to the page.
(function () {
  "use strict";

  const MAX_VISITED_NODES = 3500;
  const MAX_COPIED_CHARS = 48000;
  const MAX_DEPTH = 64;
  const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
  const excluded = [
    "aside", "nav", "footer", "form", "fieldset", "label", "button", "input", "textarea", "select", "option", "datalist",
    "output", "dialog", "summary", "details:not([open])", "iframe", "object", "embed", "template",
    "script", "style", "noscript", "canvas", "audio", "video", "[popover]",
    "[hidden]", "[inert]", "[aria-hidden='true' i]", "[contenteditable]:not([contenteditable='false' i])",
    "[role~='navigation']", "[role~='complementary']", "[role~='contentinfo']", "[role~='banner']",
    "[role~='dialog']", "[role~='alertdialog']", "[role~='form']", "[role~='button']", "[role~='textbox']",
    "[role~='toolbar']", "[role~='menu']", "[role~='search']", "[role~='tablist']",
    ".sr-only", ".visually-hidden", ".screen-reader-text", "[id^='leafmoor-']", ".leafmoor-inline-translation"
  ].join(", ");
  const blocks = new Set([
    "article", "blockquote", "caption", "dd", "div", "dl", "dt", "figcaption", "figure", "h1", "h2", "h3",
    "h4", "h5", "h6", "hr", "li", "main", "ol", "p", "pre", "section", "table", "tbody", "td", "th", "thead", "tr", "ul"
  ]);
  const inline = new Set(["a", "b", "br", "cite", "code", "em", "i", "mark", "q", "s", "small", "span", "strong", "sub", "sup", "time"]);

  function isDisplayed(style) {
    return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse"
      && style.contentVisibility !== "hidden" && style.opacity !== "0";
  }

  function copyVisiblePage(source, expiresAt, getVisibility) {
    const isVisible = node => node.namespaceURI === HTML_NAMESPACE && !node.matches(excluded)
      && !globalThis.LeafMoorPageContent?.ignored(node) && getVisibility(node);
    if (!source.body || !isVisible(source.documentElement) || !isVisible(source.body)) return null;
    const copy = source.implementation.createHTMLDocument(source.title.slice(0, 512));
    let visited = 0;
    let remainingChars = MAX_COPIED_CHARS;

    function copyChildren(parent, destination, depth) {
      for (let child = parent.firstChild; child && visited < MAX_VISITED_NODES && remainingChars > 0
        && Date.now() < expiresAt; child = child.nextSibling) {
        visited += 1;
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.substringData(0, remainingChars);
          destination.append(text);
          remainingChars -= text.length;
        } else if (child.nodeType === Node.ELEMENT_NODE && depth < MAX_DEPTH && isVisible(child)) {
          const tag = child.localName;
          const element = copy.createElement(blocks.has(tag) || inline.has(tag) ? tag : "div");
          for (const attribute of ["id", "class"]) {
            const value = child.getAttribute(attribute);
            if (value) element.setAttribute(attribute, value.slice(0, 192));
          }
          // Preserve the scoring difference for in-page links without copying any destination URLs.
          if (tag === "a" && child.getAttribute("href")?.startsWith("#")) element.setAttribute("href", "#section");
          destination.append(element);
          copyChildren(child, element, depth + 1);
          if (blocks.has(element.localName) || tag === "br") destination.append("\n");
        }
      }
    }

    copyChildren(source.body, copy.body, 0);
    return copy;
  }

  globalThis.__leafMoorReadArticle = function (source, limit, expiresAt, getVisibility) {
    if (typeof Readability !== "function") return "";
    try {
      const copy = copyVisiblePage(source, expiresAt, getVisibility);
      if (!copy || Date.now() >= expiresAt) return "";
      const article = new Readability(copy, {
        maxElemsToParse: MAX_VISITED_NODES + 4,
        charThreshold: 180,
        serializer: () => ""
      }).parse();
      if (!article || Date.now() >= expiresAt) return "";
      const text = globalThis.LeafMoorPageContent?.cleanDescription(article.textContent) ?? article.textContent;
      return text.replace(/\s+/g, " ").trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    } catch {
      return "";
    }
  };

  globalThis.__leafMoorExtractArticle = function (expectedUrl, entryId, limit, expiresAt) {
    if (window !== window.top || document.prerendering || location.href !== expectedUrl || Date.now() >= expiresAt
      || globalThis.navigation?.transition || (globalThis.navigation?.currentEntry?.id || "") !== entryId) return "";
    if (globalThis.LeafMoorSites?.match(expectedUrl)) {
      const text = globalThis.LeafMoorSites.readBody(document, expectedUrl, limit);
      return Date.now() < expiresAt ? text : "";
    }
    return globalThis.__leafMoorReadArticle(document, limit, expiresAt, node => isDisplayed(getComputedStyle(node)));
  };
})();
