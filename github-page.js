// Shared by bookmark capture and AI text extraction.
(() => {
  const siteRoutes = new Set([
    "about", "account", "apps", "blog", "codespaces", "collections", "contact", "copilot", "customer-stories",
    "enterprise", "events", "explore", "features", "github-copilot", "join", "login", "marketplace", "new",
    "notifications", "organizations", "orgs", "pricing", "resources", "search", "security", "settings",
    "site", "solutions", "sponsors", "topics", "trending", "users"
  ]);
  const repoPath = /^\/([a-z\d][a-z\d-]*)\/([\w.-]+)(?:\/(issues|pull)\/([1-9]\d*))?\/?$/i;
  const noDescription = /^(?:no description(?:, website, or topics)?(?: provided)?|暂无(?:简介|描述|摘要))[.!。]?$/i;
  const accessPage = /^(?:sign in to github|log in to github|page not found|rate limit exceeded|too many requests|verify (?:your identity|you are human)|404(?:: not found)?)(?:\s*[·•]\s*GitHub)?$/i;
  const threadSuffix = /(?:^|\s*[·•]\s*)(Issue|Pull Request|PR)\s*#([1-9]\d*)\s*[·•]\s*([a-z\d-]+\/[\w.-]+)(?:\s*[·•]\s*GitHub)?$/i;
  const excludedContent = [
    "script", "style", "template", "noscript", "nav", "aside", "form", "button", "svg", "img", "pre",
    "details:not([open])", "[hidden]", '[aria-hidden="true"]', '[data-hidden="true"]', ".sr-only",
    ".visually-hidden", ".d-none", ".anchor", ".octicon", ".js-comment-header", ".js-comment-edit-form"
  ].join(", ");
  const blockTags = new Set(["div", "p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "br", "tr", "hr"]);
  const MAX_BODY = 6000;
  const MAX_SUMMARY = 500;
  const MAX_TITLE = 300;

  function pageFromUrl(url) {
    if (typeof url !== "string" || !/^https?:\/\/(?:www\.)?github\.com\//i.test(url)) return null;
    const match = repoPath.exec(new URL(url).pathname);
    if (!match || siteRoutes.has(match[1].toLowerCase())) return null;
    const type = match[3]?.toLowerCase();
    return {
      kind: type === "issues" ? "issue" : type || "repo",
      repo: match[1] + "/" + match[2],
      number: match[4] || ""
    };
  }

  const kind = url => pageFromUrl(url)?.kind || "";
  const squeeze = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const sameRepo = (left, right) => left?.toLowerCase() === right.toLowerCase();

  function publicRequest(url) {
    const page = pageFromUrl(url);
    if (!page) return null;
    const route = page.number ? "issues/" + page.number : "readme";
    return { url: "https://api.github.com/repos/" + page.repo + "/" + route, kind: page.kind };
  }

  function samePage(page, reference, url) {
    if (!reference) return true;
    let other;
    try { other = pageFromUrl(new URL(reference, url).href); } catch { return false; }
    return other?.kind === page.kind && other.number === page.number && sameRepo(other.repo, page.repo);
  }

  function clip(text, limit, ellipsis = "") {
    if (text.length <= limit) return text;
    return text.slice(0, limit - ellipsis.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + ellipsis;
  }

  function cleanDescription(value, url) {
    if (typeof value !== "string") return "";
    const page = pageFromUrl(url);
    if (!page) return value;
    let text = squeeze(value);
    if (noDescription.test(text) || /^(?:GitHub is where people build software\b|You signed (?:in|out) (?:with|in) another tab)/i.test(text)) return "";
    const thread = threadSuffix.exec(text);
    if (page.number) return thread && sameRepo(thread[3], page.repo) ? "" : text;
    const escaped = page.repo.replace(/[.*+?{}$^()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp("(?:^|\\s+)Contribute to " + escaped + " development by creating an account on GitHub[.!…]*$", "i"), "")
      .replace(new RegExp("(?:^|\\s+[-–—·]\\s+)" + escaped + "(?:\\s*[·•]\\s*GitHub)?$", "i"), "")
      .trim();
    return noDescription.test(text) ? "" : text;
  }

  function threadTitle(page, title, socialTitle) {
    const suffix = threadSuffix.exec(title);
    if (suffix && (suffix[2] !== page.number || !sameRepo(suffix[3], page.repo) ||
        (suffix[1].toLowerCase() === "issue") !== (page.kind === "issue"))) return "";
    let subject = suffix ? title.slice(0, suffix.index).trim() : title;
    if (socialTitle && suffix?.[1].toLowerCase() === "pull request") {
      subject = subject.replace(/\s+by\s+[\w-]+(?:\[bot\])?$/i, "");
    } else if (!suffix) {
      subject = subject.replace(new RegExp("(?:\\s+[-–—·]\\s*|\\s+)#" + page.number + "$"), "");
    }
    const label = page.kind === "issue" ? "Issue" : "PR";
    const identity = label + " #" + page.number + " · " + page.repo;
    return subject ? clip(subject, Math.max(1, MAX_TITLE - identity.length - 3), "…") + " · " + identity : identity;
  }

  function cover(value, url, page) {
    if (!value) return "";
    let image;
    try { image = new URL(value, url); } catch { return ""; }
    if (!/^https?:$/.test(image.protocol) || image.username || image.password ||
        /^avatars\d*\.githubusercontent\.com$/i.test(image.hostname) ||
        /\/(?:avatar|identicon|github-social|favicon|logos_page)[^/]*[/.\-_]/i.test(image.pathname)) return "";
    if (image.hostname === "opengraph.githubassets.com") {
      const path = image.pathname.replace(/^\/[^/]+/, "");
      if (!path || !samePage(page, path, url)) return "";
    }
    return image.href;
  }

  function fromMeta(url, { title, description, image, canonical } = {}) {
    const page = pageFromUrl(url);
    const heading = squeeze(title).replace(/\s+[·•]\s*GitHub$/i, "");
    const repoHeading = /^GitHub\s*-\s*([a-z\d-]+\/[\w.-]+)(?:\s*:\s*|$)/i.exec(heading);
    if (!page || !samePage(page, canonical, url) || accessPage.test(heading) ||
        (repoHeading && !sameRepo(repoHeading[1], page.repo))) {
      return { title: "", description: "", image: "" };
    }
    const subject = sameRepo(heading, page.repo) || /^github(?:$|\s+-\s+)/i.test(heading) ? "" : heading;
    const topic = page.number ? threadTitle(page, subject, true) : page.repo;
    return {
      title: topic,
      description: topic ? clip(cleanDescription(description, url), MAX_SUMMARY, "…") : "",
      image: topic ? cover(image, url, page) : ""
    };
  }

  function readableText(root, limit, isVisible) {
    if (!root || root.closest(excludedContent)) return "";
    let text = "";
    let visited = 0;
    const view = root.ownerDocument.defaultView;
    const visible = isVisible || (element => {
      const style = view?.getComputedStyle(element) || element.style;
      return style?.display !== "none" && !["hidden", "collapse"].includes(style?.visibility) &&
        style?.opacity !== "0" && style?.contentVisibility !== "hidden";
    });
    for (let node = root.parentElement; node; node = node.parentElement) {
      if (!visible(node)) return "";
    }

    function visit(node, depth = 0) {
      visited += 1;
      if (node.nodeType === 3) text += node.data.slice(0, limit - text.length);
      if (node.nodeType !== 1 || depth >= 32 || node.matches(excludedContent) || !visible(node)) return;
      const block = blockTags.has(node.localName);
      if (block && text) text += "\n";
      for (const child of node.childNodes) {
        if (text.length >= limit || visited >= 1800) break;
        visit(child, depth + 1);
      }
      if (block && text) text += "\n";
    }

    visit(root);
    return clip(text, limit).replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n")
      .replace(/\n{2,}/g, "\n").replace(/[\uD800-\uDBFF]$/, "").trim();
  }

  function metadata(doc, url, isVisible) {
    const page = pageFromUrl(url);
    const empty = { title: "", description: "", image: "", body: "" };
    if (!page || accessPage.test(doc.title.trim())) return empty;
    const meta = name => doc.querySelector('meta[property="' + name + '"]')?.content
      || doc.querySelector('meta[name="' + name + '"]')?.content;
    const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
    const ogUrl = meta("og:url");
    const repo = meta("octolytics-dimension-repository_nwo");
    if (!samePage(page, canonical, url) || !samePage(page, ogUrl, url) || (repo && !sameRepo(repo, page.repo))) return empty;

    const social = fromMeta(url, {
      title: meta("og:title") || doc.title,
      description: meta("og:description") || meta("description"),
      image: meta("og:image") || meta("twitter:image")
    });
    if (page.kind === "repo") {
      const readme = doc.querySelector('#readme.markdown-body, #readme .markdown-body, react-app[app-name="code-view"] article.markdown-body, article.markdown-body.entry-content[itemprop="text"]');
      const about = doc.querySelector('main p[class^="description__"], #repo-content-pjax-container p.f4.my-3, [itemprop="about"]');
      const body = readableText(readme, MAX_BODY, isVisible);
      const summary = cleanDescription(readableText(about, MAX_SUMMARY, isVisible), url);
      return {
        ...social,
        description: summary || social.description || clip(squeeze(body), MAX_SUMMARY, "…"),
        body
      };
    }

    const firstPost = doc.querySelector('[data-testid="issue-body-viewer"], #issue-body-viewer, .js-command-palette-pull-body .js-comment-body, [id^="issue-"] .js-comment-body');
    const subject = doc.querySelector('[data-testid="issue-title"], .js-issue-title, h1 bdi.markdown-title');
    const text = readableText(firstPost, MAX_BODY, isVisible);
    const title = squeeze(readableText(subject, MAX_TITLE, isVisible));
    const body = noDescription.test(text) ? "" : text;
    return {
      ...social,
      title: title ? threadTitle(page, title, false) : social.title,
      description: body ? clip(squeeze(body), MAX_SUMMARY, "…") : social.description,
      body
    };
  }

  function publicBody(doc, url, isVisible) {
    const page = kind(url);
    if (!page) return "";
    const root = page === "repo" ? doc.querySelector("#readme.markdown-body, #readme .markdown-body, article.markdown-body") : doc.body;
    const text = readableText(root, MAX_BODY, isVisible);
    return noDescription.test(text) ? "" : text;
  }

  globalThis.LeafMoorGitHub = { kind, cleanDescription, fromMeta, metadata, publicRequest, publicBody };
})();
