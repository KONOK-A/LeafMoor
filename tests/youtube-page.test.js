const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "youtube-page.js"), "utf8");
const video = "jNQXAC9IVRw";
const previous = "abc012DEF34";
const url = `https://www.youtube.com/watch?v=${video}`;
const thumb = id => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
const watch = id => `https://www.youtube.com/watch?v=${id}`;
const player = (id, title, description) => `<script>var ytInitialPlayerResponse = ${JSON.stringify({
  videoDetails: { videoId: id, title, shortDescription: description, thumbnail: { thumbnails: [{ url: thumb(id) }] } }
})};</script>`;

function page(html = "", address = url) {
  const { window } = new JSDOM(html, { url: address, runScripts: "outside-only" });
  window.eval(source);
  return { window, api: window.LeafMoorYouTube, doc: window.document };
}

test("recognizes YouTube videos, Shorts, live, short links and privacy-enhanced embeds", () => {
  const { api } = page();
  for (const candidate of [
    url + "&list=WL&t=45",
    `https://m.youtube.com/watch/?v=${video}`,
    `https://youtu.be/${video}?si=example`,
    `https://www.youtube.com/shorts/${video}`,
    `https://www.youtube.com/live/${video}`,
    `https://www.youtube-nocookie.com/embed/${video}`
  ]) assert.equal(api.videoId(candidate), video);
  for (const candidate of [
    "https://www.youtube.com/shorts/undefined",
    "https://www.youtube.com/playlist?list=PL",
    "https://www.youtube.com/@creator",
    `https://www.youtube.com.invalid/watch?v=${video}`,
    `https://example.invalid/?q=https://youtube.com/watch?v=${video}`,
    `http://youtube.com:8080/watch?v=${video}`,
    `https://example.invalid@youtube.com/watch?v=${video}`
  ]) assert.equal(api.videoId(candidate), "");
  assert.equal(api.videoId("https://youtu.be/ABC123"), "ABC123");
});

test("uses the full current description and keeps chapter breaks", () => {
  const description = "设置测试环境。\n\n00:00 导入模型\n02:30 查看输出";
  const { doc, api, window } = page(`
    <link rel="canonical" href="${url}">
    <ytd-watch-flexy video-id="${video}"><ytd-watch-metadata>
      <h1>本次测试</h1>
      <ytd-text-inline-expander id="description-inline-expander"><span id="description-text">设置测试环境。</span><button>Show more</button></ytd-text-inline-expander>
    </ytd-watch-metadata></ytd-watch-flexy>
    <div id="comments">COMMENT_MARKER</div><div id="related">RECOMMENDATION_MARKER</div>
    ${player(video, "本次测试", description)}`);
  assert.deepEqual({ ...api.metadata(doc, url) }, { title: "本次测试", description, body: description, image: thumb(video) });
  assert.equal(window.ytInitialPlayerResponse, undefined);
});

test("rejects the previous video's HTML during a transition and accepts the identified current player", () => {
  const { doc, api } = page(`
    <link rel="canonical" href="${watch(previous)}">
    <meta property="og:description" content="PREVIOUS_METADATA">
    <meta property="og:image" content="${thumb(previous)}">
    <title>Previous video - YouTube</title>
    <ytd-watch-flexy video-id="${previous}"><ytd-watch-metadata>
      <h1>Previous video</h1><div id="description">PREVIOUS_DOM</div>
    </ytd-watch-metadata></ytd-watch-flexy>
    ${player(previous, "Previous video", "PREVIOUS_EMBEDDED")}`);
  assert.deepEqual({ ...api.metadata(doc, url) }, { title: "", description: "", body: "", image: thumb(video) });
  const shell = doc.querySelector("ytd-watch-flexy");
  shell.setAttribute("video-id", video);
  shell.querySelector("h1").textContent = "Current video";
  shell.querySelector("#description").textContent = "当前视频短简介";
  const current = api.metadata(doc, url);
  assert.equal(current.title, "Current video");
  assert.equal(current.body, "当前视频短简介");
  assert.equal(current.image, thumb(video));
});

test("reads the active Short only and omits controls, recommendation panels and hidden text", () => {
  const address = `https://www.youtube.com/shorts/${video}`;
  const { api, doc } = page(`
    <ytd-reel-video-renderer video-id="${previous}"><h2>Previous</h2><div id="description">STALE_SHORT</div></ytd-reel-video-renderer>
    <ytd-reel-video-renderer is-active video-id="${video}">
      <h2>手冲咖啡</h2>
      <div id="description"><p>先润湿滤纸。<br>然后称量。</p><span hidden>HIDDEN_TEXT</span><button>展开</button></div>
    </ytd-reel-video-renderer>
    <div id="description">RECOMMENDATION_TEXT</div>`, address);
  assert.deepEqual({ ...api.metadata(doc, address) }, {
    title: "手冲咖啡", description: "先润湿滤纸。\n然后称量。", body: "先润湿滤纸。\n然后称量。", image: thumb(video)
  });
});

test("accepts only share metadata tied to the current video", () => {
  const { api } = page();
  const share = {
    title: "视频摘要 - YouTube",
    description: "观看次数：12,345 次\n2026年12月1日\n4K 航拍\n…更多",
    image: `https://i.ytimg.com/vi_webp/${video}/hqdefault.webp`
  };
  assert.deepEqual({ ...api.fromMeta(url, share) }, { title: "视频摘要", description: "4K 航拍", image: share.image });
  assert.equal(api.fromMeta(url, { ...share, canonical: watch(previous) }).description, "");
  assert.equal(api.fromMeta(url, { ...share, image: "https://example.invalid/avatar.jpg" }).title, "");
  assert.equal(api.fromMeta(url, { ...share, image: thumb(previous), canonical: url }).description, "");
  assert.equal(api.fromMeta(url, { ...share, image: "", canonical: url }).description, "4K 航拍");
  assert.equal(api.fromMeta(url, { ...share, description: "Enjoy the videos and music you love on YouTube." }).description, "");
  assert.equal(api.fromMeta(url, { ...share, description: "YouTube でお気に入りの動画や音楽を楽しみ、オリジナルのコンテンツをアップロード。" }).description, "");
});

test("leaves empty video descriptions empty and bounds long text at complete characters", () => {
  const { api, doc } = page(`
    <link rel="canonical" href="${url}">
    <meta property="og:description" content="RELATED_CONTENT">
    ${player(video, "Only a title", "")}
    <main><div id="description">RECOMMENDATION_SNIPPET</div></main>`);
  assert.equal(api.metadata(doc, url).body, "");
  assert.equal(api.cleanDescription("1,961 views • Dec 1, 2026 介绍滤镜配置...more", url), "介绍滤镜配置");
  assert.equal(api.cleanDescription("2026年12月1日演出录像\n00:20 第一幕", url), "2026年12月1日演出录像\n00:20 第一幕");
  assert.equal(api.cleanDescription("图".repeat(5999) + "🦜 and more", url), "图".repeat(5999));
});
