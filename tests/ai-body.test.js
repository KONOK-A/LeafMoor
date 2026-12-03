const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const read = (name) => readFileSync(path.join(root, name), "utf8");
const source = read("ai-body.js");
const siteFiles = ["bilibili.js", "github-page.js", "youtube-page.js", "site-content.js"];
const url = "https://example.com/article?id=42#reading";
const anonymousUrl = "https://example.com/article?id=42";
const item = { id: "saved-42", url };
const sourceTab = { id: 7, windowId: 2, url, status: "complete" };
const tabRef = { tabId: 7, windowId: 2, url, documentId: "original", navigationEntryId: "entry-42" };
const firstParagraph = "这篇文章介绍了候鸟如何寻找方向，以及研究人员在迁徙季节如何观测夜空。";
const secondParagraph = "植物と野鳥の関係は季節によって変わり、森の中ではさまざまな音を聞くことができる。";
const thirdParagraph = "Les oiseaux traversent les montagnes au lever du soleil, puis ils se reposent près de la rivière. ";
const article = `<main><article><p>${firstParagraph.repeat(5)}</p><p>${secondParagraph.repeat(5)}</p><p>${thirdParagraph.repeat(4)}</p></article></main>`;
const defaults = { autoWrite: true, bodyMode: "listed", bodyDomains: [], excludedDomains: [] };
const granted = { ...defaults, bodyDomains: ["example.com"] };
const metadata = { text: "", source: "metadata" };
const publicArticle = `<title>Field notes</title><main><article id="reading"><p>Anonymous article. ${thirdParagraph.repeat(10)}</p>
  <p hidden>HIDDEN-CONTENT</p><p style="display:none">HIDDEN-CONTENT</p><span aria-hidden="true">HIDDEN-CONTENT</span>
  <form><label>HIDDEN-CONTENT<textarea>HIDDEN-CONTENT</textarea></label></form><script>HIDDEN-CONTENT</script>
  <iframe src="https://images.example.com/resource">HIDDEN-CONTENT</iframe></article></main>`;
const biliUrl = "https://www.bilibili.com/video/BV1uQ8E6LE6G/";
const biliItem = { ...item, url: biliUrl };
const biliDescription = "用实例演示怎样辨认写作中的重复表达，并通过调整句式让正文更自然。";
const biliDescriptionLimit = "图".repeat(5999);
const longBiliDescription = biliDescriptionLimit + "🐦与更多内容";
const biliRecommendations = `<main><article><p>相关推荐 ${firstParagraph.repeat(15)}</p>
  <p>评论区 ${secondParagraph.repeat(15)}</p></article></main>`;

function response(body = publicArticle, options = {}) {
  const reply = new Response(body, { status: options.status || 200, headers: { "Content-Type": "text/html; charset=utf-8", ...options.headers } });
  Object.defineProperty(reply, "url", { value: options.url || anonymousUrl });
  return reply;
}

function browser(t, markup = article, pageUrl = url) {
  const dom = new JSDOM(`<!doctype html><title>Observations</title>${markup}`, { url: pageUrl, runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());
  window.navigation = { currentEntry: { id: tabRef.navigationEntryId }, transition: null };
  window.fetch = () => assert.fail("Extraction must avoid network requests");
  const state = {
    tab: { ...sourceTab, url: pageUrl }, documentId: tabRef.documentId, frameId: 0, injections: [], reads: [], queries: 0,
    fetches: [], creates: 0, closes: 0, messages: 0, hasOffscreen: false, supportsAddressSpace: true,
    brands: [{ brand: "Chromium", version: "158" }],
    respond: () => response()
  };
  const extensionOrigin = "chrome-extension://leafmoor-test-id";
  const getURL = (file) => `${extensionOrigin}/${file}`;
  let offscreen;
  function initializeOffscreen() {
    const dom = new JSDOM(read("ai-body-offscreen.html"), { url: getURL("ai-body-offscreen.html"), runScripts: "outside-only" });
    t.after(() => dom.window.close());
    const serviceWorker = {
      addEventListener(type, listener) {
        assert.equal(type, "message");
        serviceWorker.onmessage = listener;
      },
      startMessages() {}
    };
    Object.defineProperty(dom.window.navigator, "serviceWorker", { value: serviceWorker });
    dom.window.chrome = { runtime: { getURL } };
    dom.window.matchMedia = (media) => ({ matches: media === "screen" });
    dom.window.CSS = { supports: (condition) => /^\(display:\s*grid\)$/.test(condition) };
    dom.window.CSSStyleSheet.prototype.replaceSync = function (css) {
      const style = dom.window.document.createElement("style");
      style.textContent = css;
      dom.window.document.head.append(style);
      this.cssRules = style.sheet.cssRules;
      style.remove();
    };
    for (const file of [...siteFiles, "page-content.js", "vendor/Readability.js", "content-ai-body.js", "x-post.js", "ai-body-offscreen.js"]) dom.window.eval(read(file));
    return {
      url: getURL("ai-body-offscreen.html"),
      postMessage(data, ports) {
        state.messages += 1;
        serviceWorker.onmessage({ data, ports, origin: dom.window.location.origin, source: { scriptURL: getURL("background.js") } });
      }
    };
  }
  const context = vm.createContext({
    AbortSignal, AbortController, setTimeout, clearTimeout,
    Request: class extends Request {
      constructor(url, options) {
        super(url, options);
        if (state.supportsAddressSpace) this.targetAddressSpace = options.targetAddressSpace;
      }
    },
    TextDecoder,
    Uint8Array,
    URL,
    MessageChannel,
    navigator: { get userAgentData() { return { brands: state.brands }; } },
    clients: {
      async matchAll() { return state.hasOffscreen ? [{ url: getURL("settings.html") }, offscreen] : []; }
    },
    async fetch(target, options) {
      state.fetches.push({ target, options });
      return state.respond(options.signal);
    },
    chrome: {
      runtime: {
        getURL,
        async getContexts() { return state.hasOffscreen ? [{}] : []; }
      },
      offscreen: {
        async createDocument(details) {
          state.creates += 1;
          assert.equal(details.url, "ai-body-offscreen.html");
          assert.deepEqual(Array.from(details.reasons), ["DOM_PARSER"]);
          await state.pauseCreation;
          state.hasOffscreen = true;
          offscreen ||= initializeOffscreen();
        },
        async closeDocument() { state.closes += 1; state.hasOffscreen = false; }
      },
      tabs: {
        async get(tabId) {
          state.reads.push(tabId);
          return state.getTab ? state.getTab() : state.tab;
        },
        async query() {
          state.queries += 1;
          return state.openTabs || [state.tab];
        }
      },
      scripting: {
        async executeScript(details) {
          state.injections.push(details);
          assert.equal(details.target.tabId, sourceTab.id);
          assert.equal(details.world, "ISOLATED");
          if (details.target.documentIds) {
            assert.deepEqual(Array.from(details.target.documentIds), [tabRef.documentId]);
            if (!details.target.documentIds.includes(state.documentId)) throw new Error("Document is gone");
          } else {
            assert.deepEqual(Array.from(details.target.frameIds), [0]);
          }
          const injection = { frameId: state.frameId, documentId: state.documentId };
          if (details.files) {
            for (const file of details.files) window.eval(read(file));
            state.afterSetup?.();
          } else {
            injection.result = await window.eval(`(${details.func.toString()})(...${JSON.stringify(details.args || [])})`);
          }
          return [injection];
        }
      }
    }
  });
  for (const file of siteFiles) vm.runInContext(read(file), context, { filename: file });
  vm.runInContext(read("x-post.js"), context, { filename: "x-post.js" });
  vm.runInContext(read("x-post-save.js"), context, { filename: "x-post-save.js" });
  vm.runInContext(read("ai-model.js"), context, { filename: "ai-model.js" });
  vm.runInContext(source, context, { filename: "ai-body.js" });
  return { window, state, navigate: url => dom.reconfigure({ url }), ...context.LeafMoorAIBody };
}

test("extracts multilingual article text and excludes form, hidden, and interface content", async (t) => {
  const hiddenMarkup = `<div hidden>SECRET</div><div aria-hidden='true'>SECRET</div><div class='hidden-css'>SECRET</div>
    <div style='visibility:hidden'>SECRET</div><details><p>SECRET</p></details><div inert>SECRET</div>
    <form><label>SECRET</label><input value='SECRET'><textarea>SECRET</textarea></form>
    <div contenteditable>SECRET</div><button>SECRET</button><p class='leafmoor-inline-translation'>SECRET</p>
    <div id='leafmoor-reading-position'>SECRET</div><div role='dialog'>SECRET</div><nav>SECRET</nav>
    <section class="related-posts"><p>SECRET</p></section><div data-ad-slot="5">SECRET</div>
    <div id="onetrust-banner-sdk">SECRET</div><div id="comments">SECRET</div>`;
  const { window, state, extract } = browser(t, `<style>.hidden-css { display: none; }</style>` + article.replace("</article>", `${hiddenMarkup}</article>`));
  const original = window.document.documentElement.outerHTML;
  const text = await extract(item, tabRef);
  assert.ok(text.includes(firstParagraph));
  assert.ok(text.includes(secondParagraph));
  assert.ok(text.includes(thirdParagraph.trim()));
  assert.ok(text.includes(`${firstParagraph} ${secondParagraph}`));
  assert.doesNotMatch(text, /SECRET|<[^>]+>/);
  assert.equal(window.document.documentElement.outerHTML, original);
  assert.equal(state.injections.length, 2);
  assert.deepEqual(Array.from(state.injections[0].files), ["vendor/Readability.js", "page-content.js", "content-ai-body.js"]);
});

test("caps body length at 6000 without splitting a surrogate pair", async (t) => {
  const { extract } = browser(t, `<article><p>${"A".repeat(5999)}${"🐦".repeat(3000)}</p></article>`);
  assert.equal(await extract(item, tabRef), "A".repeat(5999));
});

test("skips unverified, changed, pending, private, and unloaded tabs before injecting", async (t) => {
  const { state, extract } = browser(t);
  assert.equal(await extract(item, undefined), "");
  assert.equal(await extract(item, { ...tabRef, documentId: "" }), "");
  assert.equal(await extract(item, { ...tabRef, incognito: true }), "");
  assert.equal(await extract(item, { ...tabRef, url: url.replace("id=42", "id=41") }), "");
  assert.deepEqual(state.reads, []);
  for (const change of [{ windowId: 3 }, { discarded: true }, { frozen: true }, { incognito: true }, { status: "loading" },
    { status: "unloaded" }, { pendingUrl: url }, { url: url.replace("id=42", "id=41") }]) {
    state.tab = { ...sourceTab, ...change };
    assert.equal(await extract(item, tabRef), "");
  }
  assert.deepEqual(state.injections, []);
});

test("rechecks exact renderer URL and SPA history entry before reading", async (t) => {
  const { window, extract } = browser(t);
  window.history.pushState({}, "", "?id=41#reading");
  assert.equal(await extract(item, tabRef), "");
  window.history.replaceState({}, "", url);
  window.navigation.currentEntry.id = "different-entry-at-the-same-url";
  assert.equal(await extract(item, tabRef), "");
  window.navigation.currentEntry.id = tabRef.navigationEntryId;
  window.navigation.transition = {};
  assert.equal(await extract(item, tabRef), "");
});

test("rejects a same-URL reload across the two injections and ignores child frames", async (t) => {
  const { state, extract } = browser(t);
  state.afterSetup = () => { state.documentId = "replacement"; };
  assert.equal(await extract(item, tabRef), "");
  assert.equal(state.injections.length, 2);
  state.documentId = tabRef.documentId;
  state.frameId = 1;
  assert.equal(await extract(item, tabRef), "");
  assert.equal(state.injections.length, 3);
});

test("an aborted extraction leaves an in-flight tab lookup without injecting", async (t) => {
  const { state, extract } = browser(t);
  let resolveTab;
  state.getTab = () => new Promise((resolve) => { resolveTab = resolve; });
  const controller = new AbortController();
  const pending = extract(item, tabRef, controller.signal);
  controller.abort();
  assert.equal(await pending, "");
  resolveTab(state.tab);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.injections, []);
});

test("manual lookup binds a single already-loaded exact URL and never guesses among duplicate tabs", async (t) => {
  const { window, state, findOpen, extract } = browser(t);
  assert.equal(await findOpen({ ...item, aiExcluded: true }), null);
  assert.equal(await findOpen({ ...item, url: "file:///private.txt" }), null);
  assert.equal(state.queries, 0);
  state.openTabs = [{ ...sourceTab, id: 8, url: url.replace("id=42", "id=41") }, { ...sourceTab, discarded: true }];
  assert.equal(await findOpen(item), null);
  state.openTabs = [sourceTab, { ...sourceTab, id: 8 }];
  assert.equal(await findOpen(item), null);
  assert.deepEqual(state.injections, []);

  state.openTabs = [sourceTab, { ...sourceTab, id: 8, incognito: true }];
  const found = await findOpen(item);
  assert.deepEqual({ ...found }, tabRef);
  assert.ok((await extract(item, found)).includes(firstParagraph));

  window.history.pushState({}, "", "?id=41#reading");
  assert.equal(await findOpen(item), null);
});

test("default writing reads the selected tab or saved X post directly and skips excluded sites", async t => {
  const { state, forWriting } = browser(t);
  const policy = { autoWrite: true, bodyDomains: [], excludedDomains: [] };
  assert.equal((await forWriting(item, undefined, policy)).source, "live");
  const page = { url: "https://x.com/alice/status/321", xPost: {
    id: "321", text: "离线阅读功能发布", author: "@alice", publishedAt: "2026-11-27", source: "local"
  } };
  assert.equal((await forWriting(page, null, policy)).text, page.xPost.text);
  assert.deepEqual({ ...await forWriting(page, null, { ...policy, excludedDomains: ["x.com"] }) }, metadata);
  assert.equal(state.fetches.length, 0);
});

test("writing uses anonymous HTML in a closed tab and never inspects a tab without exact consent", async (t) => {
  const { state, forWriting } = browser(t);
  state.tab = null;
  const result = await forWriting(item, tabRef, { ...defaults, bodyDomains: ["other.example.com"] });
  assert.equal(result.source, "public");
  assert.match(result.text, /Anonymous article/);
  assert.doesNotMatch(result.text, /HIDDEN-CONTENT/);
  assert.deepEqual(state.reads, []);
  assert.deepEqual(state.injections, []);
  assert.equal(state.queries, 0);
  assert.equal(state.fetches.length, 1);
  const [{ target, options }] = state.fetches;
  assert.equal(target, anonymousUrl);
  assert.equal(options.method, "GET");
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrer, "");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.cache, "no-store");
  assert.equal(options.redirect, "error");
  assert.equal(options.targetAddressSpace, "public");
  assert.deepEqual(Object.keys(options.headers), ["Accept"]);
  assert.equal(state.creates, 1);
  assert.equal(state.messages, 1);
  assert.equal(state.closes, 1);
});

test("short public articles reach the writing model's evidence check", async t => {
  const { state, forWriting } = browser(t);
  state.respond = () => response('<article id="reading"><p>用 Blender 批量烘焙贴图</p></article>');
  const result = await forWriting(item, null, defaults);
  assert.equal(result.source, "public");
  assert.match(result.text, /批量烘焙贴图/);
});

test("a closed ordinary article can provide its own image candidates for vision", async t => {
  const { state, forWriting } = browser(t);
  state.respond = () => response('<main id="reading"><article><p>How to adjust the main viewport.</p>' +
    '<img width="640" height="380" src="/viewport.jpg">' +
    '<aside><img width="640" height="380" src="/recommendation.jpg"></aside></article></main>');
  const result = await forWriting(item, null, defaults, undefined, { includeImages: true });
  assert.equal(result.source, "public");
  assert.match(result.text, /adjust the main viewport/);
  assert.deepEqual([...result.imageCandidates], ["https://example.com/viewport.jpg"]);
});

test("writing reads only the live Bilibili description and rechecks the video document", async t => {
  const markup = `<link rel="canonical" href="${biliUrl}">
    <div id="v_desc"><span class="basic-desc-info">${biliDescription}</span></div>${biliRecommendations}`;
  const { window, state, forWriting } = browser(t, markup, biliUrl);
  const live = { ...defaults, autoWrite: false, bodyDomains: ["www.bilibili.com"] };
  const ref = { ...tabRef, url: biliUrl };
  assert.deepEqual({ ...await forWriting(biliItem, ref, live) }, { text: biliDescription, source: "live" });
  assert.deepEqual(Array.from(state.injections[0].files), ["bilibili.js", "site-content.js", "content-ai-body.js"]);
  const before = state.injections.length;
  assert.deepEqual({ ...await forWriting(biliItem, ref, { ...live, excludedDomains: ["bilibili.com"] }) }, metadata);
  assert.deepEqual({ ...await forWriting(biliItem, ref, { ...live, bodyDomains: [] }) }, metadata);
  assert.equal(state.injections.length, before);

  window.document.querySelector("#v_desc .basic-desc-info").textContent = longBiliDescription;
  assert.equal((await forWriting(biliItem, ref, live)).text, biliDescriptionLimit);
  window.history.pushState({}, "", "/video/BV1xx411c7mD/");
  assert.deepEqual({ ...await forWriting(biliItem, ref, live) }, metadata);
  window.history.replaceState({}, "", biliUrl);
  window.document.querySelector("#v_desc").remove();
  assert.deepEqual({ ...await forWriting(biliItem, ref, live) }, metadata);
  assert.deepEqual(state.fetches, []);
});

test("anonymous Bilibili HTML supplies the current video's description and skips recommendations or access pages", async t => {
  const { state, forWriting } = browser(t);
  const video = (url, description) => `<title>写作练习_哔哩哔哩_bilibili</title>
    <script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "VideoObject", url, description })}</script>`;
  state.respond = () => response(video(biliUrl, biliDescription) + biliRecommendations, { url: biliUrl });
  assert.deepEqual({ ...await forWriting(biliItem, null, defaults) }, { text: biliDescription, source: "public" });
  assert.equal(state.fetches[0].options.credentials, "omit");
  assert.equal(state.fetches[0].options.targetAddressSpace, "public");

  state.respond = () => response(video(biliUrl, longBiliDescription), { url: biliUrl });
  assert.equal((await forWriting(biliItem, null, defaults)).text, biliDescriptionLimit);

  for (const html of [biliRecommendations, video("https://www.bilibili.com/video/BV1xx411c7mD/", biliDescription),
    '<title>Sign in</title>' + video(biliUrl, biliDescription)]) {
    state.respond = () => response(html, { url: biliUrl });
    assert.deepEqual({ ...await forWriting(biliItem, null, defaults) }, metadata);
  }
});

test("Bilibili writing uses the same part on desktop and mobile, respecting both site rules", async t => {
  const watch = biliUrl + "?p=2";
  const mobile = { ...biliItem, url: biliUrl.replace("www.", "m.").slice(0, -1) + "?spm_id_from=feed&p=2" };
  const html = `<title>第二集</title><div id="v_desc"><div class="basic-desc-info">${biliDescription}</div></div>
    <meta property="og:description" content="${biliDescription}">`;
  const { state, forWriting } = browser(t, html, watch);
  const allowed = { ...defaults, autoWrite: false, bodyDomains: ["m.bilibili.com", "www.bilibili.com"] };
  assert.deepEqual({ ...await forWriting(mobile, undefined, { ...allowed, bodyDomains: ["m.bilibili.com"] }) }, metadata);
  assert.deepEqual({ ...await forWriting(mobile, undefined, allowed) }, { text: biliDescription, source: "live" });
  assert.deepEqual({ ...await forWriting({ ...mobile, url: mobile.url.replace("p=2", "p=3") }, undefined, allowed) }, metadata);
  const excluded = { ...allowed, autoWrite: true, excludedDomains: ["www.bilibili.com"] };
  assert.deepEqual({ ...await forWriting(mobile, undefined, excluded) }, metadata);
  assert.equal(state.fetches.length, 0);
  state.respond = () => response(html, { url: watch });
  assert.deepEqual({ ...await forWriting(mobile, null, defaults) }, { text: biliDescription, source: "public" });
  assert.equal(state.fetches[0].target, watch);
});

test("YouTube writing finds the same video across playback URLs and respects both domains", async t => {
  const id = "jNQXAC9IVRw";
  const watch = "https://www.youtube.com/watch?v=" + id;
  const short = { ...item, url: "https://youtu.be/" + id + "?t=45" };
  const intro = "演示如何记录光线变化。\n01:20 调整曝光";
  const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: {
    videoId: id, title: "光线", shortDescription: intro
  } })}</script><main>无关推荐</main>`;
  const { state, forWriting } = browser(t, html, watch + "&list=PL123&t=60");
  const allowed = { ...defaults, autoWrite: false, bodyDomains: ["youtu.be", "www.youtube.com"] };
  assert.deepEqual({ ...await forWriting(short, undefined, allowed) }, { text: intro, source: "live" });
  const excluded = { ...allowed, autoWrite: true, excludedDomains: ["youtube.com"] };
  assert.deepEqual({ ...await forWriting(short, undefined, excluded) }, metadata);
  assert.deepEqual({ ...await forWriting({ ...short, description: intro }, null, defaults) }, metadata);
  assert.equal(state.fetches.length, 0);
  state.respond = () => response(html, { url: watch });
  assert.deepEqual({ ...await forWriting({ ...short, description: "旧版截断…" }, null, defaults) }, { text: intro, source: "public" });
  assert.equal(state.fetches[0].target, watch);
});

test("closed GitHub pages reuse the saved excerpt only when local text is allowed", async t => {
  const { state, forWriting } = browser(t);
  const repo = { ...item, url: "https://github.com/example/notes", githubText: "Saved README text" };
  const local = { ...defaults, autoWrite: false, bodyDomains: ["github.com"] };
  assert.deepEqual({ ...await forWriting(repo, null, local) }, { source: "snapshot", text: repo.githubText });
  assert.deepEqual({ ...await forWriting(repo, null, { ...local, bodyDomains: [] }) }, metadata);
  assert.deepEqual({ ...await forWriting(repo, null, { ...local, excludedDomains: ["github.com"] }) }, metadata);
  assert.equal(state.fetches.length, 0);
});

test("GitHub public writing uses rendered README or the matching opening post and honors exclusions", async t => {
  const { state, forWriting } = browser(t);
  const repo = { ...item, url: "https://github.com/example/notes?tab=readme-ov-file#overview" };
  const endpoint = "https://api.github.com/repos/example/notes";
  const body = "按项目整理阅读笔记，支持离线搜索。";
  const excluded = { ...defaults, excludedDomains: ["api.github.com"] };
  assert.deepEqual({ ...await forWriting(repo, null, excluded) }, metadata);
  assert.equal(state.fetches.length, 0);
  state.respond = () => response(`<div id="readme"><article class="markdown-body"><p>${body}</p></article></div>`, {
    url: endpoint + "/readme", headers: { "Content-Type": "application/vnd.github.html+json; charset=utf-8" }
  });
  assert.deepEqual({ ...await forWriting(repo, null, defaults) }, { text: body, source: "public" });
  assert.equal(state.fetches[0].target, endpoint + "/readme");
  assert.equal(state.fetches[0].options.credentials, "omit");
  const pull = { ...item, url: "https://github.com/example/notes/pull/42#issuecomment-123" };
  const reply = html_url => response(JSON.stringify({ html_url, number: 42, body_html: `<p>${body}</p>` }), {
    url: endpoint + "/issues/42", headers: { "Content-Type": "application/json" }
  });
  state.respond = () => reply(pull.url);
  assert.deepEqual({ ...await forWriting(pull, null, defaults) }, { text: body, source: "public" });
  state.respond = () => reply("https://github.com/example/notes/issues/42");
  assert.deepEqual({ ...await forWriting(pull, null, defaults) }, metadata);
});

test("X writing reads short public posts by ID, rejects mismatches and never parses replies as articles", async t => {
  const { state, forWriting } = browser(t);
  const page = { ...item, url: "https://twitter.com/alice/status/321/photo/1?ref=tracking" };
  const postUrl = "https://x.com/alice/status/321";
  const data = {
    url: postUrl, author_name: "Alice", author_url: "https://x.com/alice", type: "rich", provider_name: "X",
    html: '<blockquote class="twitter-tweet"><p lang="zh">今天发布了离线阅读功能</p>— Alice (@alice) ' +
      '<a href="https://x.com/alice/status/321">March 21, 2026</a></blockquote>'
  };
  const reply = (payload, type = "application/json") => response(payload, {
    url: state.fetches.at(-1).target, headers: { "Content-Type": type, "Content-Disposition": "attachment; filename=json.json" }
  });
  state.respond = () => reply(JSON.stringify(data));
  const result = await forWriting(page, undefined, defaults);
  assert.equal(result.source, "public");
  assert.equal(result.xPost.source, "public");
  assert.equal(result.xPost.id, "321");
  assert.match(result.text, /离线阅读/);
  assert.equal(state.queries, 0);
  const request = state.fetches[0];
  assert.equal(request.options.credentials, "omit");
  assert.equal(request.options.redirect, "error");
  assert.equal(new URL(request.target).origin, "https://publish.x.com");
  assert.equal(new URL(request.target).searchParams.get("url"), "https://x.com/i/status/321");
  assert.doesNotMatch(request.target, /alice|tracking/);
  for (const invalid of [
    () => reply(JSON.stringify({ ...data, url: postUrl + "9" })),
    () => reply(publicArticle, "text/html"),
    () => reply("{"),
    () => reply(JSON.stringify({ ...data, extra: "x".repeat(131072) }))
  ]) {
    state.respond = invalid;
    assert.deepEqual({ ...await forWriting(page, undefined, defaults) }, metadata);
  }
});

test("live X capture matches tracking and photo variants only on the same authorized host and post", async t => {
  const markup = '<article><a href="/alice/status/321"><time datetime="2026-01-12">Jan 12</time></a>' +
    '<div data-testid="tweetText">离线阅读功能发布</div></article>';
  const { state, navigate, forWriting, fillXPost } = browser(t, markup);
  const page = { ...item, url: "https://x.com/alice/status/321?s=20" };
  const config = { ...defaults, autoWrite: false, bodyDomains: ["x.com"] };
  state.tab.url = "https://x.com/alice/status/321/photo/1";
  navigate(state.tab.url);
  const live = await forWriting(page, undefined, config);
  assert.equal(live.source, "live");
  assert.equal(live.xPost.text, "离线阅读功能发布");
  assert.equal((await fillXPost(page, defaults)).source, "local");
  state.injections.length = 0;
  for (const other of ["https://twitter.com/alice/status/321", "https://x.com/alice/status/322"]) {
    state.tab.url = other;
    navigate(other);
    assert.deepEqual({ ...await forWriting(page, undefined, config) }, metadata);
  }
  assert.equal(state.injections.length, 0);
  assert.equal(state.fetches.length, 0);
});

test("closed X snapshots honor local site grants, public consent and exclusions independently", async t => {
  const { state, forWriting, fillXPost } = browser(t);
  const post = { id: "321", text: "离线模式上线", author: "@alice", publishedAt: "", source: "local" };
  const page = { ...item, url: "https://x.com/alice/status/321", xPost: post };
  const publicPage = { ...page, xPost: { ...post, source: "public" } };
  const local = { ...defaults, bodyDomains: ["x.com"] };
  const denied = { manual: true, allowPublicFetch: false };
  const excluded = { ...local, excludedDomains: ["x.com"] };
  assert.equal((await forWriting(page, null, local, undefined, denied)).source, "snapshot");
  assert.equal((await forWriting(publicPage, null, defaults)).source, "publicSnapshot");
  assert.deepEqual({ ...await forWriting(page, null, granted, undefined, denied) }, metadata);
  assert.deepEqual({ ...await forWriting(publicPage, null, defaults, undefined, denied) }, metadata);
  assert.deepEqual({ ...await forWriting(page, null, excluded) }, metadata);
  assert.equal(await fillXPost({ ...page, xPost: undefined }, excluded), null);
  assert.equal(state.queries, 0);
  assert.equal(state.fetches.length, 0);
  state.respond = () => response("", { status: 404 });
  assert.deepEqual({ ...await forWriting(page, undefined, defaults) }, metadata);
  assert.equal(state.queries, 0);
  assert.equal(state.fetches.length, 1);
});

test("writing uses a verified live document when granted even if saved description is useful", async (t) => {
  const { state, forWriting } = browser(t);
  const described = { ...item, description: thirdParagraph.repeat(5) };
  const captured = await forWriting(described, tabRef, granted);
  assert.equal(captured.source, "live");
  assert.match(captured.text, /候鸟/);
  assert.equal(state.queries, 0);
  const manual = await forWriting(described, undefined, granted);
  assert.deepEqual(manual, captured);
  assert.equal(state.queries, 1);
  assert.equal(state.fetches.length, 0);

  state.documentId = "old-reference";
  assert.equal((await forWriting(described, tabRef, granted)).source, "public");
  assert.equal((await forWriting(described, null, granted)).source, "public");
  assert.equal(state.queries, 1);
});

test("anonymous body uses matching media and supported CSS visibility rules only", async (t) => {
  const { state, forWriting } = browser(t);
  state.respond = () => response(`<style media="print">article { visibility:hidden }</style><style>
    @media print { article { display:none } }
    @media screen { .screen-hidden { display:none } }
    @supports (display:grid) { .support-hidden { display:none } }
    @supports (display:unsupported-value) { article { display:none } }
    </style>${publicArticle.replace("</article>", '<p class="screen-hidden">HIDDEN-CONTENT</p><p class="support-hidden">HIDDEN-CONTENT</p></article>')}`);
  const result = await forWriting(item, null, defaults);
  assert.equal(result.source, "public");
  assert.match(result.text, /Anonymous article/);
  assert.doesNotMatch(result.text, /HIDDEN-CONTENT/);
});

test("disabling automatic writing leaves only the separately granted live source for manual writing", async (t) => {
  const { state, forWriting } = browser(t);
  const disabled = { ...granted, autoWrite: false };
  assert.equal((await forWriting(item, undefined, disabled)).source, "live");
  state.tab = null;
  assert.deepEqual({ ...await forWriting(item, tabRef, disabled) }, metadata);
  assert.deepEqual({ ...await forWriting(item, undefined, { ...defaults, autoWrite: false }) }, metadata);
  assert.deepEqual(state.fetches, []);
});

test("without a public address-space restriction writing keeps the live grant and avoids anonymous requests", async (t) => {
  const { state, forWriting } = browser(t);
  state.supportsAddressSpace = false;
  assert.equal((await forWriting(item, tabRef, granted)).source, "live");
  assert.deepEqual({ ...await forWriting(item, tabRef, defaults) }, metadata);
  assert.deepEqual(state.fetches, []);
  assert.equal(state.creates, 0);
});

test("address-space detection skips Chromium builds that could bypass extension enforcement", async (t) => {
  const { state, forWriting } = browser(t);
  for (const version of ["149", "150"]) {
    state.brands = [{ brand: "Chromium", version }];
    assert.deepEqual({ ...await forWriting(item, null, defaults) }, metadata);
  }
  state.brands = [{ brand: "Unrecognized", version: "158" }];
  assert.deepEqual({ ...await forWriting(item, null, defaults) }, metadata);
  assert.deepEqual(state.fetches, []);
  state.brands = [{ brand: "Chromium", version: "151" }];
  assert.equal((await forWriting(item, null, defaults)).source, "public");
});

test("writing honors privacy exclusions and refuses HTTP lookups that may carry credentials or SPA routes", async (t) => {
  const { state, forWriting } = browser(t);
  for (const candidate of [{ ...item, incognito: true }, { ...item, aiExcluded: true }, { ...item, kind: "tabs" },
    ...["http://127.0.0.1/article", "https://work.internal/report", "https://usr:pass@example.com/article"].map(url => ({ ...item, url }))]) {
    assert.deepEqual({ ...await forWriting(candidate, undefined, granted) }, metadata);
  }
  assert.deepEqual({ ...await forWriting(item, undefined, { ...granted, excludedDomains: ["example.com"] }) }, metadata);
  assert.deepEqual({ ...await forWriting(item, { ...tabRef, incognito: true }, granted) }, metadata);
  for (const url of ["https://example.com/articles?X-Amz-Signature=secret", "https://example.com/articles?access_token=secret",
    "https://example.com/articles?share_token=secret", "https://example.com/articles?resourcekey=secret",
    "https://www.dropbox.com/scl/fi/id/filename?rlkey=secret&dl=0",
    "https://example.com/login?next=article", "https://example.com/article#!/report/42", "https://example.com/article#%2Freport%2F42"]) {
    assert.deepEqual({ ...await forWriting({ ...item, url }, undefined, defaults) }, metadata);
  }
  assert.equal(state.fetches.length, 0);
  assert.equal(state.queries, 0);
});

test("anonymous writing discards responses carrying privacy directives or authentication challenges before reading", async (t) => {
  const { state, forWriting } = browser(t);
  let readAttempts = 0;
  const restricted = [
    { "Cache-Control": "No-Store, max-age=300" },
    { "Cache-Control": 'public, private="Authorization, Content-Type"' },
    { "WWW-Authenticate": 'Basic realm="members"' },
    { "Proxy-Authenticate": 'Basic realm="internal"' }
  ];
  for (const headers of restricted) {
    const reply = response(publicArticle, { headers });
    reply.body.getReader = () => { readAttempts += 1; };
    state.respond = () => reply;
    assert.deepEqual({ ...await forWriting(item, null, defaults) }, metadata);
  }
  assert.equal(readAttempts, 0);
  assert.equal(state.creates, 0);
  assert.equal(state.fetches.length, restricted.length);

  for (const headers of [{}, { "Cache-Control": 'public, max-age=3600, ext="cache hints, private"' }]) {
    state.respond = () => response(publicArticle, { headers });
    assert.equal((await forWriting(item, null, defaults)).source, "public");
  }
});

test("writing falls back for non-article responses and unresolved fragments without reading a live tab", async (t) => {
  const { state, forWriting } = browser(t);
  const invalid = [
    () => response(publicArticle, { status: 403 }),
    () => response(publicArticle, { url: "https://example.com/redirected" }),
    () => response(publicArticle, { headers: { "Content-Type": "application/json" } }),
    () => response(publicArticle, { headers: { "Content-Length": "2097153" } }),
    () => response(`<p>${"A".repeat(2097153)}</p>`),
    () => response(`<title>Sign in</title><main><form><input type="password"></form>${publicArticle}</main>`),
    () => response(`<main><meta http-equiv="refresh" content="0; url=https://other.example.com">${publicArticle}</main>`),
    () => response(`<title>Page not found</title>${publicArticle}`),
    () => response(`<article><p>Loading...</p></article>`),
    () => response(publicArticle.replace('id="reading"', 'id="different-section"'))
  ];
  for (const makeResponse of invalid) {
    state.respond = makeResponse;
    assert.deepEqual({ ...await forWriting(item, tabRef, defaults) }, metadata);
  }
  assert.equal(state.fetches.length, invalid.length);
  assert.deepEqual(state.injections, []);
});

test("concurrent public parsing shares the offscreen document and drops an aborted parse", async (t) => {
  const { state, forWriting } = browser(t);
  let resume;
  state.pauseCreation = new Promise((resolve) => { resume = resolve; });
  const controller = new AbortController();
  const abandoned = forWriting(item, tabRef, defaults, controller.signal);
  const continued = forWriting(item, tabRef, defaults);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.creates, 1);
  controller.abort();
  assert.deepEqual({ ...await abandoned }, metadata);
  resume();
  assert.equal((await continued).source, "public");
  assert.equal(state.messages, 1);
  assert.equal(state.closes, 1);
  assert.equal(state.hasOffscreen, false);
});

test("only manual consent overrides automatic public fetching, while live consent still applies", async (t) => {
  const { state, forWriting } = browser(t);
  const autoOff = { ...defaults, autoWrite: false };
  const allow = { manual: true, allowPublicFetch: true };
  const deny = { manual: true, allowPublicFetch: false };
  state.tab = null;
  assert.deepEqual({ ...await forWriting(item, undefined, autoOff, undefined, { allowPublicFetch: true }) }, metadata);
  assert.deepEqual({ ...await forWriting(item, undefined, defaults, undefined, deny) }, metadata);
  assert.deepEqual({ ...await forWriting({ ...item, incognito: true }, undefined, autoOff, undefined, allow) }, metadata);
  assert.equal(state.fetches.length, 0);
  assert.equal(state.queries, 0);

  assert.equal((await forWriting(item, undefined, autoOff, undefined, allow)).source, "public");
  assert.equal(state.fetches.length, 1);
  assert.equal(state.fetches[0].options.credentials, "omit");
  assert.deepEqual({ ...await forWriting(item, undefined, autoOff) }, metadata);

  state.tab = { ...sourceTab };
  assert.equal((await forWriting(item, undefined, granted, undefined, deny)).source, "live");
  assert.equal(state.queries, 1);
  assert.equal(state.fetches.length, 1);
});
