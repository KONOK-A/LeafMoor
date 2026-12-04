// Run against a release ZIP with Chrome or Edge. All requests use local fixtures.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { deflateSync } = require("node:zlib");
const { eventually, launchBrowser, send } = require("./ai-browser-smoke.cjs");

const host = "visual.example.com";
const fixtureTitle = (key) => "Vision fixture " + key;
const generatedTitle = (key) => "Image notes " + key;
const keys = ["quick", "editor", "batchA", "batchB", "automatic", "fallback"];

function png(red) {
  const width = 640;
  const height = 480;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (1 + width * 3) + 1 + x * 3;
      pixels[at] = x < width / 2 ? red : 25;
      pixels[at + 1] = y < height / 2 ? 155 : 55;
      pixels[at + 2] = 205;
    }
  }
  function chunk(type, data) {
    const name = Buffer.from(type);
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length);
    name.copy(result, 4);
    data.copy(result, 8);
    let crc = -1;
    for (const value of Buffer.concat([name, data])) {
      crc ^= value;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    result.writeUInt32BE((crc ^ -1) >>> 0, result.length - 4);
    return result;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))
  ]);
}

async function fixtureServer() {
  const images = [50, 110, 170, 230].map(png);
  const calls = [];
  const failures = [];
  let port;
  const server = http.createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "content-type");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    const pathname = new URL(request.url, "http://fixture").pathname;
    if (pathname === "/favicon.ico") {
      response.writeHead(204).end();
      return;
    }
    if (pathname.startsWith("/image/")) {
      const image = images[Number(pathname.split("/").at(-1))];
      response.writeHead(image ? 200 : 404, { "Content-Type": "image/png" }).end(image);
      return;
    }
    const key = pathname.slice(1);
    if (keys.includes(key)) {
      const title = fixtureTitle(key);
      const photo = (image) => `<img width="640" height="480" src="/image/${image}" alt="Example design">`;
      const text = key === "fallback" ? "<p>Teams use this diagram to understand the system layout and compare local service dependencies before deployment.</p>" : "";
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html>
        <title>${title}</title><meta property="og:title" content="${title}">
        <meta property="og:image" content="http://${host}:${port}/image/0">
        <main><article><h1>${title}</h1>${text}${[0, 0, 1, 2, 3].map(photo).join("")}</article></main>`);
      return;
    }
    try {
      assert.equal(request.url, "/v1/chat/completions");
      assert.equal(request.method, "POST");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const content = message.messages.find(entry => entry.role === "user").content;
      const attached = Array.isArray(content) ? content.filter(entry => entry.type === "image_url") : [];
      const text = Array.isArray(content) ? content.find(entry => entry.type === "text").text : content;
      let output;
      if (text === "Read the colors from left to right.") {
        assert.equal(attached.length, 1);
        calls.push({ key: "vision-probe", model: message.model });
        output = message.model === "images" ? { left: "cyan", right: "magenta" } : { left: "black", right: "white" };
      } else {
        const { page, candidates } = JSON.parse(text);
        const fixture = keys.find(value => fixtureTitle(value) === page.title);
        if (page.title === "Banana bread recipe") {
          assert.equal(attached.length, 0);
          calls.push({ key: "text-probe", model: message.model });
          output = { choice: "p1", alternatives: [], clear: true, reason: "Recipe" };
        } else {
          assert.ok(fixture, "provider received a known fixture");
          assert.equal(message.model, fixture === "fallback" ? "text" : "images");
          if (fixture === "fallback") {
            assert.equal(attached.length, 0);
          } else {
            assert.ok(attached.length >= 1 && attached.length <= 3);
            const urls = attached.map(part => part.image_url.url);
            assert.equal(new Set(urls).size, urls.length);
            assert.ok(urls.every(url => /^data:image\/(?:jpeg|png|webp);base64,/.test(url)));
            assert.ok(urls.reduce((sum, url) => sum + Buffer.from(url.split(",")[1], "base64").length, 0) <= 2 * 1024 * 1024);
          }
          assert.doesNotMatch(text, /private_query|https?:\/\//i);
          calls.push({ key: fixture, model: message.model, images: attached.length });
          const writing = { title: generatedTitle(fixture), description: "A visual reference for comparing design variations." };
          output = candidates.length
            ? { choice: null, alternatives: [], clear: false, reason: "", writing }
            : writing;
        }
      }
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: JSON.stringify(output) }, finish_reason: "stop" }]
      }));
    } catch (error) {
      failures.push(error.message);
      response.writeHead(500).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
  return { calls, failures, port, close: () => new Promise(resolve => server.close(resolve)) };
}

async function exercise({ context, id, worker }, { calls, failures, port }) {
  const open = async (url) => {
    const page = await context.newPage();
    await page.goto(url);
    return page;
  };
  const origin = `chrome-extension://${id}`;
  const ordinary = await open(`${origin}/settings.html`);
  const library = await open(`${origin}/library.html`);
  await library.locator(".lon-guide-skip").click();
  const panel = await open(`${origin}/sidepanel.html`);
  const ai = await open(`${origin}/ai-settings.html`);
  const endpoint = `http://127.0.0.1:${port}/v1`;
  const settings = async () => (await send(ai, "AI_CONFIG_GET")).config;
  const profile = model => ({ model, name: model, endpoint });
  assert.ok((await send(ordinary, "UPDATE_SETTINGS", { patch: { askFolderOnSingle: false, language: "en" } })).ok);
  const text = await send(ai, "AI_PROFILE_CONNECT", { profile: profile("text"), expectedRevision: (await settings()).revision, autoOnSave: false });
  assert.ok(text.ok, text.error);
  const rejected = await send(ai, "AI_PROFILE_TEST_VISION", { id: text.id, select: true, expectedRevision: text.config.revision });
  assert.equal(rejected.error, "TEST_FAILED");
  const vision = await send(ai, "AI_PROFILE_TEST_VISION", {
    profile: profile("images"), select: true, expectedRevision: (await settings()).revision
  });
  assert.ok(vision.ok, vision.error);
  assert.equal(vision.config.activeId, text.id);
  assert.equal(vision.config.visionProfileId, vision.id);
  await ai.reload();
  await ai.locator("#aiControls").waitFor();
  assert.equal(await ai.locator("#aiVisionProfile").inputValue(), vision.id);
  console.log("PASS rejects a text-only probe and selects the separate vision model");

  const items = () => library.evaluate(async () => (await chrome.storage.local.get("leafMoorItems")).leafMoorItems || []);
  const urlFor = key => `http://${host}:${port}/${key}?private_query=fixture`;
  const item = async key => (await items()).find(entry => entry.url === urlFor(key));
  const waitDraft = key => eventually(`generated title for ${key}`, async () => {
    const current = await item(key);
    return current?.title === generatedTitle(key) && current;
  }, 12000);
  const callCount = key => calls.filter(call => call.key === key).length;
  const cards = new Map();
  async function save(key) {
    const page = await open(urlFor(key));
    await page.locator("article img").last().evaluate(image => image.decode());
    const tab = await panel.evaluate(async address => (await chrome.tabs.query({})).find(value => value.url === address), page.url());
    const result = await send(panel, "QUICK_SAVE_TAB", { source: "panel", tabId: tab.id, windowId: tab.windowId, url: tab.url });
    assert.ok(result.ok && !result.pending);
    const saved = await eventually(`saved ${key}`, () => item(key));
    cards.set(key, library.locator(`.card[data-id="${saved.id}"]`));
    return page;
  }
  let cachedCount;
  for (const key of keys.slice(0, 4)) {
    const source = await save(key);
    if (key === "batchA") {
      const saved = await item(key);
      cachedCount = await eventually("images cached on save", () => worker.evaluate(async page =>
        (await LeafMoorMaterials.cached(page))?.images?.length, saved), 12000);
      await source.close();
    }
  }
  assert.equal(calls.length, 3);
  await library.locator("#searchInput").fill("Vision fixture");
  async function quick(key) {
    const card = cards.get(key);
    await library.bringToFront();
    await card.hover();
    await card.locator(".ai-quick-write").click();
    await waitDraft(key);
    assert.equal(callCount(key), 1);
  }
  await quick("quick");

  const editor = library.locator(".lod-root");
  const editorCard = cards.get("editor");
  await editorCard.hover();
  await editorCard.locator(".edit").click();
  await editor.locator('[data-writing-action="preview"]').click();
  await editor.locator(".lod-writing-drafts:not([hidden])").waitFor();
  const editViewport = library.viewportSize();
  await library.setViewportSize({ width: 390, height: 760 });
  const saveBounds = await editor.locator(".lod-ok").boundingBox();
  assert.ok(saveBounds && saveBounds.y + saveBounds.height <= 760, "the editor Save button stays in view");
  await editor.locator('[data-writing-action="adopt"][data-writing-field="title"]').click();
  assert.equal((await item("editor")).title, fixtureTitle("editor"));
  await editor.locator(".lod-ok").click();
  await waitDraft("editor");
  assert.equal(callCount("editor"), 1);
  await editor.waitFor({ state: "hidden" });
  if (editViewport) await library.setViewportSize(editViewport);

  await library.locator("#selectMode").click();
  for (const key of ["batchA", "batchB"]) await cards.get(key).locator(".select-badge").click();
  await library.locator("#bulkAIWrite").click();
  await editor.waitFor();
  assert.equal(callCount("batchA") + callCount("batchB"), 0);
  await editor.locator(".lod-ok").click();
  await editor.waitFor({ state: "hidden" });
  for (const key of ["batchA", "batchB"]) {
    await waitDraft(key);
    assert.equal(callCount(key), 1);
  }
  assert.equal(calls.find(call => call.key === "batchA").images, cachedCount);
  console.log("PASS image-only quick action, editor draft and one-confirmation batch with a closed source tab");

  const auto = await send(ai, "AI_CONFIG_UPDATE", {
    expectedRevision: (await settings()).revision, config: { autoOnSave: true, autoWrite: true }
  });
  assert.ok(auto.ok);
  await save("automatic");
  await waitDraft("automatic");
  assert.equal(callCount("automatic"), 1);
  assert.ok((await send(ai, "AI_CONFIG_UPDATE", {
    expectedRevision: (await settings()).revision, config: { autoOnSave: false, visionProfileId: null }
  })).ok);
  await save("fallback");
  await library.bringToFront();
  await library.locator("#searchInput").fill(fixtureTitle("fallback"));
  await eventually("single fallback card", async () => await library.locator(".card").count() === 1);
  await quick("fallback");
  assert.deepEqual(failures, []);
  console.log("PASS vision setting, image-only single and batch writing, editor draft, automatic save, and text fallback");
}

async function run() {
  const [, , archive, browser = "msedge"] = process.argv;
  if (!archive) throw new Error("Usage: node tests/vision-browser-smoke.cjs <release.zip> [msedge | chrome]");
  const tempRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tempRoot, "leafmoor-vision-browser-"));
  const extension = path.join(temp, "extension");
  let session;
  let fixture;
  try {
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension], { stdio: "inherit" });
    fixture = await fixtureServer();
    session = await launchBrowser(extension, path.join(temp, "profile"), browser, [
      `--host-resolver-rules=MAP ${host} 127.0.0.1,MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`,
      `--ip-address-space-overrides=127.0.0.1:${fixture.port}=public`,
      "--no-proxy-server"
    ]);
    await exercise(session, fixture);
    console.log(`PASS ${browser} ${path.basename(archive)}`);
  } finally {
    try { await session?.close(); } finally {
      await fixture?.close();
      const resolved = fs.realpathSync(temp);
      if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("leafmoor-vision-browser-")) {
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
