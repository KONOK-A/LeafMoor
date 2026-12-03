// Usage: node tests/contextual-hints-browser-smoke.cjs <extension.zip> [chrome|msedge] [screenshots]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, send, eventually } = require("./ai-browser-smoke.cjs");

const article = {
  id: "page", title: "A field guide to coastal plants", url: "https://example.com/guide",
  description: "Identify common plants by their leaves, stems, and habitat."
};
const uncached = {
  id: "uncached", title: "An introduction to tides", url: "https://www.youtube.com/watch?v=FiXtUrE0001",
  description: "Read a tide chart before planning a walk along the shore."
};
const cached = {
  id: "cached", title: "Photographing the coast at low tide", url: "https://www.youtube.com/watch?v=FiXtUrE0002",
  description: "Find a steady camera position, work with reflections, and keep a safe route back."
};

async function exercise({ context, id, worker }, endpoint, screenshots) {
  let videoRequests = 0;
  await context.route("https://www.youtube.com/**", route => {
    videoRequests++;
    return route.abort();
  });
  const origin = "chrome-extension://" + id;
  const items = [article, uncached, cached].map((item, index) => ({
    ...item, savedAt: Date.now() - index * 86400000, status: "unread"
  }));
  await worker.evaluate(async values => {
    await globalThis.LeafMoorStorage.ready();
    await chrome.storage.local.set({
      leafMoorItems: values, leafMoorSettings: { contextualTips: true, language: "en" }
    });
    const target = values[2];
    await globalThis.LeafMoorMaterialCache.put(target, 0, {
      captions: {
        identity: globalThis.LeafMoorCaptions.identity(target.url),
        coverage: "full",
        cues: [{ start: 0, text: "A short verified subtitle." }]
      }
    }, new AbortController().signal);
  }, items);

  const ai = await context.newPage();
  await ai.goto(origin + "/ai-settings.html");
  const { config } = await send(ai, "AI_CONFIG_GET");
  const connected = await send(ai, "AI_PROFILE_CONNECT", {
    profile: { endpoint, name: "Fixture", model: "fixture" },
    expectedRevision: config.revision, autoOnSave: false
  });
  assert.ok(connected.ok, connected.error);
  await ai.close();

  const url = origin + "/library.html?from=sidepanel&project=unfiled&filter=all";
  const library = await context.newPage();
  await library.setViewportSize({ width: 1280, height: 850 });
  const screenshot = name => screenshots && library.screenshot({
    path: path.join(screenshots, name + ".png"),
    animations: "disabled"
  });
  await library.goto(url);
  const guide = library.locator("dialog.lon-guide[open]");
  await guide.waitFor();
  const listTip = library.locator("#libraryContextTip");
  assert.equal(await listTip.isVisible(), false);
  await guide.locator(".lon-guide-skip").click();
  await guide.waitFor({ state: "hidden" });
  await listTip.waitFor();
  assert.match(await listTip.innerText(), /Click a card.*Double-click/);
  await screenshot("library-tip");
  await listTip.getByRole("button", { name: "Got it" }).focus();
  await library.keyboard.press("Enter");
  await listTip.waitFor({ state: "hidden" });
  assert.equal(await library.evaluate(() => document.activeElement.id), "selectMode");
  await eventually("the library tip is persisted", () => worker.evaluate(async () =>
    (await chrome.storage.local.get("leafMoorTipLibrary")).leafMoorTipLibrary));
  await library.reload();
  await library.locator('.card[data-id="page"]').waitFor();
  assert.equal(await listTip.isVisible(), false);

  await library.locator("#selectMode").click();
  const bulkTip = library.locator("#bulkContextTip");
  assert.equal(await bulkTip.isVisible(), false);
  await library.locator('.card[data-id="page"] .select-badge').click();
  await bulkTip.waitFor();
  assert.match(await bulkTip.innerText(), /Select more pages/);
  await screenshot("bulk-tip");
  await library.setViewportSize({ width: 430, height: 850 });
  assert.equal(await library.locator("#bulkBar").evaluate(bar => {
    const { left, right, top, bottom } = bar.getBoundingClientRect();
    return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
  }), true, "the hint and bulk actions fit together in a narrow window");
  await library.setViewportSize({ width: 1280, height: 850 });
  await bulkTip.getByRole("button", { name: "Got it" }).click();
  assert.equal(await library.locator('#cardGrid .card.selected').count(), 1);
  await library.locator("#bulkDone").click();
  assert.equal(await bulkTip.isVisible(), false);

  const details = library.locator("#itemDetails");
  const deepTip = details.locator(".video-context-tip");
  async function openDetails(item) {
    await library.locator(`.card[data-id="${item.id}"] .title-link`).click();
    await details.locator('[data-deep-action="prepare"]').waitFor();
  }
  await openDetails(uncached);
  assert.equal(await deepTip.isVisible(), false);
  await details.locator(".detail-close").click();

  await openDetails(cached);
  await deepTip.waitFor();
  assert.match(await deepTip.innerText(), /Captions are available.*timestamps/);
  assert.equal(await details.locator(".detail-reading").evaluate(node => node === document.activeElement), true);
  await screenshot("video-tip");

  const settings = await context.newPage();
  await settings.goto(origin + "/settings.html");
  const changed = await send(settings, "UPDATE_SETTINGS", { patch: { contextualTips: false } });
  assert.ok(changed.ok);
  await deepTip.waitFor({ state: "hidden" });
  assert.equal(await details.isVisible(), true);
  await library.bringToFront();
  await details.locator(".detail-close").click();
  await openDetails(cached);
  assert.equal(await deepTip.isVisible(), false);
  assert.equal(videoRequests, 0, "checking for known subtitles must not open a video or fetch subtitles");
}

async function run() {
  const [, , archive, browser = "msedge", screenshots] = process.argv;
  if (!archive) throw new Error("An extension ZIP is required");
  if (screenshots) fs.mkdirSync(screenshots, { recursive: true });
  const tempRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tempRoot, "leafmoor-context-browser-"));
  const extension = path.join(temp, "extension");
  let requests = 0;
  const server = http.createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "content-type");
    if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
    request.resume();
    requests++;
    const result = { choice: "p1", alternatives: [], clear: true, reason: "Recipe" };
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result), role: "assistant" } }]
    }));
  });
  let session;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension]);
    session = await launchBrowser(extension, path.join(temp, "profile"), browser);
    await exercise(session, `http://127.0.0.1:${server.address().port}/v1`, screenshots);
    assert.equal(requests, 1, "only the explicit connection test may call the model fixture");
    console.log(`PASS ${browser} contextual tips, dismissal, focus, cached subtitles, and settings toggle`);
  } finally {
    try { await session?.close(); } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      const resolved = fs.realpathSync(temp);
      if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("leafmoor-context-browser-")) {
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
