const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { webcrypto } = require("node:crypto");
const { JSDOM } = require("jsdom");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const youtube = "https://www.youtube.com/watch?v=aircAruvnKk&list=one";
const bili = "https://www.bilibili.com/video/BV1Gf4y1y7wc/?p=2";

function runtime(t, url = youtube, markup = "<video></video>") {
  const { window } = new JSDOM(markup, { url, runScripts: "outside-only" });
  t.after(() => window.close());
  window.TextDecoder = TextDecoder;
  window.AbortSignal = AbortSignal;
  window.AbortController = AbortController;
  window.navigation = { currentEntry: { id: "entry" }, transition: null };
  Object.defineProperty(window.HTMLMediaElement.prototype, "duration", { value: 100 });
  window.HTMLElement.prototype.getClientRects = function () {
    return this.closest("[hidden]") ? [] : [{}];
  };
  window.fetch = async () => { throw new Error("Fixture has no network route"); };

  const tab = { id: 5, windowId: 3, url, status: "complete" };
  const state = { tab, documentId: "doc", tabs: [tab], created: [] };
  const context = vm.createContext({
    URL, AbortSignal, crypto: webcrypto,
    chrome: {
      tabs: {
        get: async () => state.tab,
        query: async () => state.tabs,
        update: async () => state.tab,
        async create(options) {
          state.created.push(options.url);
          return { id: 6, windowId: 3 };
        }
      },
      windows: { update: async () => {} },
      scripting: {
        async executeScript({ target, files, func, args }) {
          if (target.documentIds && !target.documentIds.includes(state.documentId)) throw new Error("stale document");
          let result;
          if (files) for (const file of files) window.eval(read(file));
          else result = await window.eval(`(${func})(...${JSON.stringify(args || [])})`);
          return [{ frameId: 0, documentId: state.documentId, result }];
        }
      }
    }
  });
  for (const file of ["youtube-page.js", "bilibili.js", "captions.js"]) vm.runInContext(read(file), context);
  return { window, state, api: context.LeafMoorCaptions };
}

const plain = object => JSON.parse(JSON.stringify(object));

test("caption identity drops timing parameters but distinguishes Bilibili parts and rejects aliases on unrelated hosts", t => {
  const { api } = runtime(t);
  assert.equal(api.identity(youtube), "youtube:aircAruvnKk");
  assert.equal(api.identity("https://youtu.be/aircAruvnKk?t=90"), api.identity(youtube));
  assert.equal(api.identity("https://www.youtube.com/shorts/aircAruvnKk"), api.identity(youtube));
  assert.equal(api.identity(bili), "bilibili:BV1Gf4y1y7wc:2");
  assert.notEqual(api.identity(bili), api.identity(bili.replace("p=2", "p=1")));
  assert.equal(api.identity(bili + "&p=3"), "");
  assert.equal(api.identity("https://www.youtube.com.example.org/watch?v=aircAruvnKk"), "");
});

test("normalization merges rolling cues, retains timing, and estimates coverage", t => {
  const { api } = runtime(t);
  const key = api.identity(youtube);
  const source = { identity: key, coverage: "full", automatic: true, language: "en", duration: 100, cues: [
    { start: 3, end: 5, text: "Render the" }, { start: 4, end: 6, text: "Render the image" },
    { start: 10, text: "[Music]" }, { start: 90, text: "Read the output" }
  ] };
  assert.deepEqual(plain(api.normalize(source, key)), { identity: key, coverage: "full", automatic: true,
    language: "en", duration: 100, cues: [{ start: 3, end: 6, text: "Render the image" }, { start: 90, text: "Read the output" }] });
  assert.equal(api.normalize({ ...source, cues: source.cues.slice(0, 2) }, key).coverage, "partial");
  assert.equal(api.normalize(source, "youtube:wrong"), null);
});

test("single-request sampling accounts for language, keeps chapters, and represents the entire timeline", t => {
  const { api } = runtime(t);
  const cues = Array.from({ length: 250 }, (_, index) => ({ start: index * 30, text: "Caption " + index + " " + "a".repeat(100) }));
  const text = api.sample({ cues, chapters: [2340] }, 2400);
  assert.ok(text.length > 2400 && text.length <= 24000);
  assert.match(text, /00:00:00 Caption 0/);
  assert.match(text, /00:39:00 Caption 78/);
  assert.match(text, /01:0\d:\d\d Caption 12\d/);
  assert.match(text, /02:04:30 Caption 249/);
  const cjk = api.sample({ cues: cues.map(cue => ({ ...cue, text: "文".repeat(100) })) }, 2400);
  assert.ok(cjk.length < text.length / 2);
  const tall = api.sample({ cues: cues.slice(0, 12).map(cue => ({ ...cue, text: "文".repeat(2000) })) }, 2400);
  assert.match(tall, /00:05:30 文/);
});

test("caption cache samples oversized full tracks across time and preserves original coverage separately", t => {
  const { api } = runtime(t);
  const key = api.identity(youtube);
  const cues = Array.from({ length: 480 }, (_, index) => ({ start: index * 30, text: index + " " + "文".repeat(300) }));
  const result = api.normalize({ identity: key, coverage: "full", duration: 14400, cues }, key);
  assert.equal(result.coverage, "full");
  assert.equal(result.sampled, true);
  assert.ok(result.cues.reduce((sum, cue) => sum + cue.text.length, 0) <= 64000);
  assert.equal(result.cues[0].start, 0);
  assert.ok(result.cues.some(cue => cue.start >= 7050 && cue.start <= 7350));
  assert.equal(result.cues.at(-1).start, 14370);
});

test("existing full native cues are used quietly, without reading a different video", async t => {
  const { window, api } = runtime(t, youtube, '<ytd-watch-flexy video-id="aircAruvnKk"><video></video></ytd-watch-flexy>');
  const player = window.document.querySelector("video");
  Object.defineProperty(player, "textTracks", { value: [{ kind: "captions", language: "en", cues: [
    { startTime: 3, endTime: 8, text: "First native cue" }, { startTime: 81, endTime: 93, text: "Last native cue" }
  ] }] });
  const result = await api.collect({ url: youtube });
  assert.equal(result.coverage, "full");
  assert.equal(result.cues.at(-1).text, "Last native cue");
  player.parentElement.setAttribute("video-id", "stale");
  assert.equal(await api.collect({ url: youtube }), null);
});

test("the current YouTube video uses its own available automatic track", async t => {
  const { window, api } = runtime(t, youtube, '<ytd-watch-flexy video-id="aircAruvnKk"><video></video></ytd-watch-flexy>');
  const playerResponse = { videoDetails: { videoId: "aircAruvnKk" }, captions: { playerCaptionsTracklistRenderer: {
    captionTracks: [
      { languageCode: "en", baseUrl: "https://www.youtube.com/api/timedtext?v=other" },
      { languageCode: "en", baseUrl: "https://example.test/api/timedtext?v=aircAruvnKk" },
      { languageCode: "en", kind: "asr", baseUrl: "https://www.youtube.com/api/timedtext?v=aircAruvnKk" }
    ]
  } } };
  const script = window.document.createElement("script");
  script.textContent = "var ytInitialPlayerResponse = " + JSON.stringify(playerResponse);
  window.document.head.append(script);
  const requests = [];
  window.fetch = async url => {
    requests.push(url);
    return new Response('<transcript><text start="3" dur="2">A test</text><text start="90">A result</text></transcript>');
  };
  const track = await api.collect({ url: youtube });
  assert.deepEqual(requests, ["https://www.youtube.com/api/timedtext?v=aircAruvnKk"]);
  assert.equal(track.automatic, true);
  assert.equal(track.language, "en");
  assert.deepEqual(plain(track.cues), [{ start: 3, end: 5, text: "A test" }, { start: 90, text: "A result" }]);
});

test("the temporary YouTube transcript panel and description are restored after reading", async t => {
  const { window, api } = runtime(t, youtube, `<ytd-watch-flexy video-id="aircAruvnKk"><video></video>
    <div id="description-inline-expander"><button id="expand">More</button><button id="collapse" hidden>Less</button>
    <ytd-video-description-transcript-section-renderer hidden><button>Show transcript</button></ytd-video-description-transcript-section-renderer></div>
    <ytd-engagement-panel-section-list-renderer target-id="engagement-panel-searchable-transcript" hidden>
       <div id="visibility-button"><button>Close</button></div>
       <transcript-segment-view-model><div class="ytwTranscriptSegmentViewModelTimestamp">0:03</div><span role="text">First cue</span></transcript-segment-view-model>
       <transcript-segment-view-model><div class="ytwTranscriptSegmentViewModelTimestamp">1:32</div><span role="text">Last cue</span></transcript-segment-view-model>
    </ytd-engagement-panel-section-list-renderer></ytd-watch-flexy>`);
  const doc = window.document;
  const transcriptTrigger = doc.querySelector("ytd-video-description-transcript-section-renderer");
  const panel = doc.querySelector("ytd-engagement-panel-section-list-renderer");
  doc.querySelector("#expand").onclick = () => {
    doc.querySelector("#expand").hidden = true;
    doc.querySelector("#collapse").hidden = false;
    transcriptTrigger.hidden = false;
  };
  transcriptTrigger.querySelector("button").onclick = () => { panel.hidden = false; };
  panel.querySelector("button").onclick = () => { panel.hidden = true; };
  doc.querySelector("#collapse").onclick = () => { transcriptTrigger.hidden = true; };
  const track = await api.collect({ url: youtube });
  assert.deepEqual(plain(track.cues), [{ start: 3, text: "First cue" }, { start: 92, text: "Last cue" }]);
  assert.equal(panel.hidden, true);
  assert.equal(transcriptTrigger.hidden, true);
});

test("the Bilibili API is checked against the playing part before using its caption track", async t => {
  const { window, api } = runtime(t, bili, '<div class="bpx-player-video-wrap"><video></video></div>');
  const initial = { bvid: "BV1Gf4y1y7wc", cid: 222, p: 2, videoData: {
    bvid: "BV1Gf4y1y7wc", aid: 123, pages: [{ page: 1, cid: 111 }, { page: 2, cid: 222 }]
  } };
  window.__INITIAL_STATE__ = initial;
  const requested = [];
  window.fetch = async input => {
    const url = new URL(input);
    requested.push(url);
    if (url.hostname === "api.bilibili.com") {
      assert.equal(url.searchParams.get("cid"), "222");
      return Response.json({ code: 0, data: { cid: 222, bvid: initial.bvid, subtitle: { subtitles: [
        { lan: "en", subtitle_url: "https://example.test/extract" },
        { lan: "zh-CN", subtitle_url: "https://i0.hdslb.com/bfs/subtitle/sample.json" }
      ] } } });
    }
    assert.equal(url.hostname, "i0.hdslb.com");
    return Response.json({ body: [{ from: 2, to: 7, content: "这条是第二集" }, { from: 87, to: 93, content: "第二集结尾" }] });
  };
  const result = await api.collect({ url: bili });
  assert.equal(result.identity, "bilibili:BV1Gf4y1y7wc:2");
  assert.equal(result.cues[0].text, "这条是第二集");
  assert.equal(requested.length, 2);
  initial.cid = 111;
  assert.equal(await api.collect({ url: bili }), null);
  assert.equal(requested.length, 2);
});

test("timestamp links seek a reused verified player or open the selected part with a start time", async t => {
  const { window, state, api } = runtime(t, youtube, '<ytd-watch-flexy video-id="aircAruvnKk"><video></video></ytd-watch-flexy>');
  const result = await api.seek({ url: youtube }, 84);
  assert.equal(result.ok, true);
  assert.equal(result.tabId, 5);
  assert.equal(window.document.querySelector("video").currentTime, 84);
  assert.equal(state.created.length, 0);
  state.tabs = [];
  assert.equal((await api.seek({ url: bili }, 31.2)).ok, true);
  const target = new URL(state.created[0]);
  assert.equal(target.searchParams.get("p"), "2");
  assert.equal(target.searchParams.get("t"), "31");
});
