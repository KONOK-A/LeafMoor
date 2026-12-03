const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const page = { id: "story", url: "https://example.org/gallery", title: "设计截图", savedAt: 17 };
const config = { enabled: true, revision: 1, autoWrite: true, excludedDomains: [] };
const policy = {
  blocked: (item, options) => options.excludedDomains.includes(new URL(item.url).hostname),
  liveBodyAllowed: (_, options) => options.bodyMode !== "listed",
  bodyAllowed: (_, options) => options.bodyMode !== "listed",
  visionReady: options => options.vision !== false
};
const prefixed = (size, value) => "data:image/jpeg;base64," + Buffer.alloc(size, value).toString("base64");

function setup() {
  const saved = new Map();
  const calls = [];
  const state = {
    reference: { url: page.url, tabId: 7, documentId: "doc" },
    current: "Current page",
    track: null,
    async forWriting(item, reference) {
      calls.push(["body", item.id, reference?.tabId]);
      return { text: state.current, source: "live" };
    },
    async tabImages() {
      calls.push(["images"]);
      return [1, 2, 3, 4].map((n) => ({ url: "https://example.org/main-" + n + ".jpg", data: prefixed(650000, n) }));
    }
  };
  const ctx = vm.createContext({
    URL, AbortController, AbortSignal,
    LeafMoorAIModel: policy,
    LeafMoorAIBody: {
      findOpen: async () => state.reference,
      tabImages: (...args) => state.tabImages(...args),
      forWriting: (...args) => state.forWriting(...args)
    },
    LeafMoorCaptions: {
      identity: url => url.includes("video") ? "video-id" : "",
      collect: async (item, reference, signal, options) => {
        state.captionRequest = { reference, options };
        return state.track;
      },
      sample: track => track.cues.map(cue => cue.text).join(" ")
    },
    LeafMoorMaterialCache: {
      get: async item => saved.get(item.id),
      put: async (item, generation, value, signal) => { if (!signal.aborted) saved.set(item.id, value); },
      invalidate: async ids => ids.forEach(id => saved.delete(id)),
      clear: async () => saved.clear()
    }
  });
  for (const file of ["page-content.js", "materials.js"]) vm.runInContext(read(file), ctx);
  return { api: ctx.LeafMoorMaterials, state, calls };
}

test("selects relevant image candidates and keeps the two MiB / three image bounds", async () => {
  const { api, calls, state } = setup();
  const result = await api.collect(page, undefined, config, undefined, { manual: true });
  assert.equal(result.images.length, 3);
  assert.equal(result.text, state.current);
  assert.equal(result.materialKind, "screenshot");
  assert.deepEqual(calls, [["body", page.id, 7], ["images"]]);
  const closed = await api.collect(page, null, config, undefined, { manual: true });
  assert.equal(closed.source, "snapshot");
  assert.deepEqual(closed.images, result.images);
  assert.equal(calls.length, 2);
  const blocked = await api.collect(page, null, { ...config, excludedDomains: ["example.org"] });
  assert.equal(blocked.images, undefined);
  await api.invalidate([page.id]);
  assert.equal(await api.cached(page), undefined);
});

test("uses fresh live text, and partial captions can upgrade without repeating a full track", async () => {
  const { api, state } = setup();
  await api.collect(page, undefined, config);
  state.current = "New page text";
  assert.equal((await api.collect(page, undefined, config, undefined, { manual: true })).text, "New page text");
  const video = { ...page, id: "movie", url: "https://example.org/video" };
  const cues = [{ start: 15, text: "Partial" }];
  state.track = { identity: "video-id", coverage: "partial", cues };
  const options = { captionsOnly: true };
  assert.equal((await api.collect(video, undefined, config, undefined, options)).captionText, "Partial");
  state.track = { identity: "video-id", coverage: "full", cues: [{ start: 15, text: "Full captions" }] };
  assert.equal((await api.collect(video, undefined, config, undefined, options)).captionText, "Full captions");
  state.track = { identity: "video-id", coverage: "partial", cues };
  assert.equal((await api.collect(video, undefined, config, undefined, { ...options, refresh: true })).captionText, "Full captions");
});

test("a loading player can supply verified captions while an explicit offline request cannot search tabs", async () => {
  const { api, state } = setup();
  state.reference = null;
  state.track = { identity: "video-id", coverage: "full", cues: [{ start: 2, text: "Ready player" }] };
  const video = { ...page, url: "https://example.org/video" };
  const options = { captionsOnly: true };
  assert.equal((await api.collect(video, null, config, undefined, options)).captions, undefined);
  assert.equal(state.captionRequest, undefined);
  assert.equal((await api.collect(video, undefined, config, undefined, options)).captionText, "Ready player");
  assert.equal(state.captionRequest.reference, undefined);
  assert.equal(state.captionRequest.options, config);
});

test("coalesces capture, preserves another caller on cancel, and invalidates in-flight data", async () => {
  const { api, state } = setup();
  let respond;
  state.forWriting = () => new Promise(resolve => { respond = resolve; });
  const first = new AbortController();
  const second = new AbortController();
  const request1 = api.collect(page, undefined, config, first.signal);
  const request2 = api.collect(page, undefined, config, second.signal);
  await new Promise(resolve => setImmediate(resolve));
  first.abort();
  respond({ source: "live", text: "Still active" });
  assert.equal((await request1).text, "");
  assert.equal((await request2).text, "Still active");
  const updating = api.collect(page, undefined, config, undefined, { refresh: true });
  await new Promise(resolve => setImmediate(resolve));
  await api.invalidate([page.id]);
  respond({ source: "live", text: "Old data after removal" });
  assert.equal((await updating).text, "");
  assert.equal(await api.cached(page), undefined);
});

test("restored items do not join an older capture with the same URL, ID and save date", async () => {
  const { api, state } = setup();
  const releases = [];
  state.forWriting = () => new Promise(resolve => releases.push(resolve));
  const previous = api.collect(page, undefined, config);
  const restored = api.collect({ ...page, aiWriting: { identityRevision: "restored" } }, undefined, config);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 2);
  releases[0]({ source: "live", text: "Old page" });
  releases[1]({ source: "live", text: "Restored page" });
  assert.equal((await previous).text, "Old page");
  assert.equal((await restored).text, "Restored page");
});

test("image extraction skips recommendations, duplicates and unrelated X posts", () => {
  const article = new JSDOM('<main><article><img width="640" height="400" src="/main.jpg?w=640">' +
    '<img width="960" height="600" src="/main.jpg?w=960"><img width="24" height="24" src="/avatar.png">' +
    '<div class="related-articles"><img width="900" height="600" src="/recommendation.jpg"></div></article></main>',
  { url: "https://example.org/story", runScripts: "outside-only" });
  article.window.eval(read("page-content.js"));
  assert.deepEqual([...article.window.LeafMoorPageContent.images(article.window.document, article.window.location.href)],
    ["https://example.org/main.jpg?w=640"]);
  article.window.close();
  const post = new JSDOM('<article data-testid="tweet"><a href="/sample/status/1"><time></time></a>' +
    '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/wrong.jpg"></div></article>' +
    '<article data-testid="tweet"><a href="/sample/status/2"><time></time></a>' +
    '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/current.jpg"></div></article>',
  { url: "https://x.com/sample/status/2/photo/1", runScripts: "outside-only" });
  post.window.eval(read("x-post.js"));
  post.window.eval(read("page-content.js"));
  assert.deepEqual([...post.window.LeafMoorPageContent.images(post.window.document, post.window.location.href)],
    ["https://pbs.twimg.com/media/current.jpg"]);
  post.window.close();
});
