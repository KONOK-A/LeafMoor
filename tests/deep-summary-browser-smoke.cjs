// Run with a release ZIP and Chrome or Edge. Video, captions and model replies are synthetic.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { eventually, launchBrowser, send } = require("./ai-browser-smoke.cjs");

const watch = "https://www.youtube.com/watch?v=FiXtUrE0001";
const bili = "https://www.bilibili.com/video/BV1fixture0001/?p=2";
const trackStart = 14;
const duration = 60;

function wave() {
  const bytes = 8000 * duration * 2;
  const data = Buffer.alloc(44 + bytes);
  data.write("RIFF");
  data.writeUInt32LE(bytes + 36, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(bytes, 40);
  return data;
}

function fixturePage(long) {
  return `<!doctype html><title>${long ? "Long video" : "Short video"}</title>
    <video preload="metadata" src="/fixture-deep.wav"></video>
    <script>
      window.__INITIAL_STATE__ = { p: 2, cid: 402, videoData: {
        aid: 91, bvid: "BV1fixture0001", pages: [{page: 1, cid: 401}, {page: 2, cid: 402, duration: 60}]
      } };
      const video = document.querySelector("video");
      const captions = video.addTextTrack("captions", "English", "en");
      captions.mode = "hidden";
      if (${long}) {
        for (let index = 0; index < 75; index++)
          captions.addCue(new VTTCue(index * 0.8, (index + 1) * 0.8,
            "A practical example of arranging materials. ".repeat(18) + String(index)));
      } else {
        captions.addCue(new VTTCue(0, 2, "Open Godot and start a new project."));
        captions.addCue(new VTTCue(${trackStart}, 24, "Add a camera to the scene."));
        captions.addCue(new VTTCue(42, 60, "Test the camera movement in the editor."));
      }
    </script>`;
}

async function serve() {
  const calls = [];
  const errors = [];
  let barrier;
  let interruptNext = false;
  let emptySegments = false;
  const server = http.createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "content-type");
    if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
    try {
      assert.equal(request.url, "/v1/chat/completions");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")).messages.at(-1).content);
      let result;
      if (input.page?.title === "Banana bread recipe") {
        result = { choice: "p1", alternatives: [], clear: true, reason: "Recipe" };
      } else {
        calls.push(input);
        const held = barrier;
        barrier = null;
        await held;
        assert.doesNotMatch(JSON.stringify(input), /youtube\.com|bilibili\.com/);
        if (interruptNext) {
          interruptNext = false;
          response.writeHead(429).end();
          return;
        }
        if (input.segment) {
          result = { notes: emptySegments ? [] : [{ cueId: input.cues[0].id, text: "Arrange materials." }] };
        } else {
          const anchor = input.cues?.[1] || input.notes[0];
          const title = calls.length === 9 ? "Video notes revisited" : calls.length === 10 ? "Video notes from editor" : "Video notes";
          result = { title, description: "Understand the setup in context.",
            highlights: [{ cueId: anchor.id || anchor.cueId, text: "A shared technique" }] };
        }
      }
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result), role: "assistant" } }]
      }));
    } catch (error) {
      errors.push(error.message);
      response.writeHead(500).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port, calls, errors, close: () => new Promise(resolve => server.close(resolve)),
    failNext() { interruptNext = true; },
    setEmptySegments() { emptySegments = true; },
    holdNext() {
      let release;
      barrier = new Promise(resolve => { release = resolve; });
      return release;
    }
  };
}

async function exercise({ context, id }, provider) {
  const audio = wave();
  const routeFixture = long => async route => {
    if (!route.request().url().endsWith(".wav")) {
      return route.fulfill({ contentType: "text/html", body: fixturePage(long) });
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(await route.request().headerValue("range") || "");
    if (!range) return route.fulfill({ contentType: "audio/wav", body: audio });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
    return route.fulfill({ status: 206, contentType: "audio/wav", body: audio.subarray(start, end + 1),
      headers: { "Accept-Ranges": "bytes", "Content-Range": "bytes " + start + "-" + end + "/" + audio.length } });
  };
  await context.route("https://www.youtube.com/**", routeFixture(false));
  await context.route("https://www.bilibili.com/**", routeFixture(true));
  const origin = "chrome-extension://" + id;
  async function open(url) {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const response = await page.goto(url);
    if (!url.startsWith("chrome-extension://")) assert.equal(response?.status(), 200);
    return page;
  }
  const settings = await open(origin + "/settings.html");
  await send(settings, "UPDATE_SETTINGS", { patch: { language: "en" } });
  const library = await open(origin + "/library.html");
  await library.locator(".lon-guide-skip").click();
  const ai = await open(origin + "/ai-settings.html");
  const config = (await send(ai, "AI_CONFIG_GET")).config;
  const connected = await send(ai, "AI_PROFILE_CONNECT", {
    profile: { name: "Deep fixture", endpoint: "http://127.0.0.1:" + provider.port + "/v1", model: "deep-fixture" },
    expectedRevision: config.revision, autoOnSave: false
  });
  assert.ok(connected.ok, connected.error);
  const source = await open(watch);
  const second = await open(bili);
  for (const page of [source, second]) {
    await page.waitForFunction(() => Number.isFinite(document.querySelector("video").duration));
  }
  // A saved short link must resolve to the same permitted watch tab for captions and seeking.
  const short = { id: "short", url: "https://youtu.be/FiXtUrE0001", title: "Short video", source: "YouTube", description: "My own notes",
    descriptionEdited: true, savedAt: 100, status: "unread" };
  const long = { id: "long", url: bili, title: "Long video", source: "Bilibili", savedAt: 101, status: "unread" };
  await library.evaluate(items => chrome.storage.local.set({ leafMoorItems: items, leafMoorCollectionGeneration: "deep-fixture-v6" }), [short, long]);
  const items = () => library.evaluate(async () => (await chrome.storage.local.get("leafMoorItems")).leafMoorItems);
  const item = async id => (await items()).find(row => row.id === id);
  const detail = library.locator("#itemDetails");
  const action = name => detail.locator('[data-deep-action="' + name + '"]');

  async function summarize(saved, requests, title = "Video notes") {
    await library.bringToFront();
    await library.locator("#searchInput").fill(saved.title);
    await library.locator('.card[data-id="' + saved.id + '"] .title-link').click();
    const before = provider.calls.length;
    await action("prepare").click();
    await action("confirm").waitFor();
    assert.equal(provider.calls.length, before);
    assert.match(await detail.locator(".lod-deep-confirm").textContent(), new RegExp("\\b" + requests + "\\b"));
    await action("confirm").click();
    const output = await eventually("deep result committed", async () => {
      const current = await item(saved.id);
      return current?.videoSummaryId && current.videoSummaryId !== saved.videoSummaryId && current;
    });
    await detail.locator(".lod-deep-toggle").waitFor();
    assert.equal(provider.calls.length, before + requests);
    assert.equal(output.title, title);
    return output;
  }

  const written = await summarize(short, 1);
  assert.equal(written.description, "My own notes");
  const fold = detail.locator(".lod-deep-toggle");
  assert.equal(await fold.evaluate(element => element.open), false);
  await fold.locator("summary").click();
  await action("seek").click();
  await source.waitForFunction(time => Math.abs(document.querySelector("video").currentTime - time) < 0.5, trackStart);
  await library.bringToFront();
  await library.keyboard.press("Escape");
  const longResult = await summarize(long, 7);
  assert.ok(longResult.videoSummaryId);
  assert.ok(provider.calls.some(call => call.coverage === "sampled" && call.segment === 6));
  await action("undo").click();
  await eventually("deep undo persisted", async () => !(await item("long")).videoSummaryId);
  await library.keyboard.press("Escape");

  await settings.bringToFront();
  await settings.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = blob => {
      if (blob.type === "application/json") void blob.text().then(text => { window.deepFixtureBackup = text; });
      return create(blob);
    };
    HTMLAnchorElement.prototype.click = function () { window.deepFixtureFilename = this.download; };
  });
  await settings.locator("#exportBtn").click();
  const backup = await eventually("backup export", () => settings.evaluate(() => window.deepFixtureBackup));
  const payload = JSON.parse(backup);
  assert.match(await settings.evaluate(() => window.deepFixtureFilename), /^leafmoor-backup-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(payload.type, "leafmoor-backup", "new exports use the current format identifier");
  assert.equal(payload.version, 6);
  assert.equal(payload.videoSummaries[written.videoSummaryId].highlights[0].start, trackStart);
  assert.equal(Object.hasOwn(payload.videoSummaries[written.videoSummaryId], "undo"), false);
  assert.ok((await send(library, "MUTATE_ITEMS", { operation: "delete", ids: ["short"] })).ok);
  await settings.locator("#importFile").setInputFiles({ name: "deep-fixture.json", mimeType: "application/json", buffer: Buffer.from(backup) });
  await settings.locator(".lod-root:not([hidden]) .lod-ok").click();
  const restored = await eventually("backup restored", async () => {
    const found = (await items()).find(row => row.url === short.url);
    return found?.videoSummaryId && found;
  });
  assert.notEqual(restored.videoSummaryId, written.videoSummaryId);
  await library.bringToFront();
  await library.locator("#searchInput").fill(restored.title);
  await library.locator('.card[data-id="' + restored.id + '"] .title-link').click();
  await detail.locator(".lod-deep-toggle").waitFor();
  await action("undo").waitFor({ state: "visible" });
  await detail.locator(".lod-deep-toggle summary").click();
  assert.equal(await action("seek").textContent(), "0:14");
  await library.keyboard.press("Escape");
  const redone = await summarize(restored, 1, "Video notes revisited");
  await action("undo").click();
  await eventually("undo retained the imported highlights", async () => {
    const current = await item(restored.id);
    return current?.videoSummaryId && current.videoSummaryId !== redone.videoSummaryId && current.title === restored.title;
  });
  // The restored reference reaches storage before the dialog finishes its IndexedDB read.
  await detail.locator(".lod-deep-toggle").waitFor({ state: "visible" });
  assert.equal(await detail.locator(".lod-deep-toggle").count(), 1);
  assert.equal(await action("seek").textContent(), "0:14");
  await library.keyboard.press("Escape");
  await detail.waitFor({ state: "hidden" });
  const card = library.locator('.card[data-id="' + restored.id + '"]');
  await card.hover();
  await card.locator(".edit").click();
  const editor = library.locator(".lod-root:not([hidden])");
  const editorAction = name => editor.locator('[data-deep-action="' + name + '"]');
  const titleInput = editor.locator('[data-field="title"]');
  const descriptionInput = editor.locator('[data-field="description"]');
  await editorAction("prepare").click();
  const release = provider.holdNext();
  try {
    await editorAction("confirm").click();
    await eventually("editor deep request dispatched", () => provider.calls.length === 10);
    await descriptionInput.fill("Unsaved note during deep summary");
  } finally {
    release();
  }
  await eventually("the editor updated its pristine title", async () => await titleInput.inputValue() === "Video notes from editor");
  assert.equal(await descriptionInput.inputValue(), "Unsaved note during deep summary");
  await editor.locator(".lod-cancel").click();

  async function openDetails(id) {
    const saved = await item(id);
    await library.locator("#searchInput").fill(saved.title);
    await library.locator('.card[data-id="' + id + '"] .title-link').click();
    await action("prepare").waitFor();
    return saved;
  }

  await openDetails(restored.id);
  await action("prepare").click();
  provider.failNext();
  await action("confirm").click();
  await action("retry").waitFor();
  await library.keyboard.press("Escape");

  await openDetails("long");
  await action("prepare").click();
  provider.setEmptySegments();
  const beforeEmpty = provider.calls.length;
  await action("confirm").click();
  await detail.getByText("No useful points could be extracted", { exact: false }).waitFor();
  assert.equal(await action("retry").count(), 0);
  assert.equal(provider.calls.length - beforeEmpty, 6);
  await library.keyboard.press("Escape");

  const beforeRetry = await openDetails(restored.id);
  await action("retry").click();
  assert.match(await detail.locator(".lod-deep-confirm").textContent(), /Up to 1 model request/);
  const count = provider.calls.length;
  await action("confirm").click();
  await eventually("retry kept the first video checkpoint", async () => (await item(restored.id)).videoSummaryId !== beforeRetry.videoSummaryId);
  assert.equal(provider.calls.length - count, 1);
  await library.keyboard.press("Escape");

  const recent = await openDetails(restored.id);
  await action("prepare").click();
  provider.failNext();
  await action("confirm").click();
  await action("retry").waitFor();
  await library.keyboard.press("Escape");

  const activity = await send(library, "AI_REVIEW_STATE", { itemId: recent.id });
  const failed = activity.deepJobs.find(job => job.status === "failed");
  const successful = activity.deepJobs.find(job => job.summaryId === recent.videoSummaryId);
  assert.deepEqual(failed.undoFields, []);
  assert.deepEqual(successful.undoFields, ["title", "videoSummaryId"]);
  await library.locator("#openAIReview").click();
  await library.locator("#aiReviewHistory").click();
  const row = library.locator('[data-ai-job="' + successful.id + '"]');
  await row.getByText("Undo individual changes").click();
  await row.getByRole("button", { name: "Undo highlights" }).click();
  await eventually("highlights restored without changing the AI title", async () => {
    const saved = await item(recent.id);
    return saved.videoSummaryId !== recent.videoSummaryId && saved.title === recent.title;
  });
  await row.locator('[data-ai-focus$="AI_DEEP_UNDO"]').click();
  await eventually("title remained individually undoable", async () => (await item(recent.id)).title === beforeRetry.title);
  assert.deepEqual(provider.errors, []);
}

async function run() {
  const [, , archive, browser = "msedge"] = process.argv;
  if (!archive) throw new Error("Usage: node tests/deep-summary-browser-smoke.cjs <release.zip> [msedge | chrome]");
  const tempRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tempRoot, "leafmoor-deep-browser-"));
  let fixture;
  let session;
  try {
    const extension = path.join(temp, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension], { stdio: "inherit" });
    fixture = await serve();
    session = await launchBrowser(extension, path.join(temp, "profile"), browser, [
      "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1", "--no-proxy-server"
    ]);
    await exercise(session, fixture);
    console.log(`PASS ${browser} caption summaries, requests, seek, field undo, backup and independent retries`);
  } finally {
    try { await session?.close(); }
    finally {
      await fixture?.close();
      const resolved = fs.realpathSync(temp);
      if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("leafmoor-deep-browser-")) {
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
    }
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
