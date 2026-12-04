// node tests/refresh-browser-smoke.cjs <release.zip> [msedge | chrome | chromium-path]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { eventually, launchBrowser, send } = require("./ai-browser-smoke.cjs");

const host = "refresh.example.com";
const firstDescription = "The offline index lets a reader find notes by topic, sort tagged results and save references for reuse.";
const secondDescription = "The offline index also searches document headings and lets a reader group findings under durable topic tags.";
const drafted = "离线索引按主题检索，支持文档标题和标签归类。";

async function server() {
  const requests = [];
  const errors = [];
  const captures = [];
  let holdLast = true;
  let batchMode = "hold";
  const batchReads = [];
  let version = 1;
  const service = http.createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    if (request.method === "OPTIONS") return response.writeHead(204).end();
    if (request.url.startsWith("/batch/")) {
      batchReads.push(request.url);
      if (batchMode === "hold") return;
      const restricted = batchMode === "fail-last" && request.url === "/batch/99";
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": restricted ? "no-store" : "public" })
        .end(`<!doctype html><title>Indexing notes ${request.url.slice(7)}</title>
          <meta name="description" content="${secondDescription}"><article><p>${secondDescription}</p></article>`);
      return;
    }
    if (request.url.startsWith("/resume-")) {
      captures.push(request.url);
      if (holdLast && request.url === "/resume-3") return;
    }
    if (request.url === "/reference" || request.url.startsWith("/resume-")) {
      const description = version === 1 ? firstDescription : secondDescription;
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html>
        <title>Offline index reference</title><meta name="description" content="${description}">
        <meta property="og:image" content="/images/offline-index.png">
        <main><article><h1>Offline index reference</h1><p>${description}</p></article></main>`);
      return;
    }
    if (request.url === "/redirect-2") {
      response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
        .end("<title>Next bookmark</title><main><h1>Next bookmark</h1><p>Read the next page in the background.</p></main>");
      return;
    }
    if (request.url === "/redirect-1") {
      response.writeHead(302, { Location: "/redirected-page" }).end();
      return;
    }
    if (request.url === "/redirected-page") {
      response.writeHead(200, { "Content-Type": "text/html" }).end("<h1>Different page</h1>");
      return;
    }
    if (request.url === "/v1/chat/completions" && request.method === "POST") {
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const payload = JSON.parse(input.messages.find(entry => entry.role === "user").content);
        requests.push(payload);
        const sample = payload.page.title === "Banana bread recipe";
        const match = sample ? payload.candidates.find(entry => entry.name === "Recipes") : null;
        const result = sample ? { choice: match.alias, alternatives: [], clear: true, reason: "Recipe" }
          : { title: "离线索引资料", description: drafted };
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(result) } }]
        }));
      } catch (error) {
        errors.push(error);
        response.writeHead(500).end();
      }
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => service.listen(0, "127.0.0.1", resolve));
  const port = service.address().port;
  return {
    port, requests, errors, captures,
    resume() { holdLast = false; },
    batchReads, setBatchMode(mode) { batchMode = mode; },
    url: `http://${host}:${port}/reference`,
    endpoint: `http://127.0.0.1:${port}/v1`,
    nextVersion() { version++; },
    async close() {
      service.closeAllConnections();
      await new Promise(resolve => service.close(resolve));
    }
  };
}

async function smoke(session, fixture) {
  const { context, id, worker } = session;
  const origin = "chrome-extension://" + id;
  await worker.evaluate(url => chrome.storage.local.set({
    leafMoorItems: [{ id: "refresh-page", url, title: "My classification note", titleEdited: true, description: "Old note",
      projectId: null, status: "reading", savedAt: 123, imageEdited: true, image: "" }],
    leafMoorSettings: { language: "en" },
    leafMoorFilter: "all"
  }), fixture.url);
  const library = await context.newPage();
  await library.goto(origin + "/library.html?from=sidepanel&project=unfiled&filter=all");
  await library.locator(".lon-guide-skip").click();
  const source = await context.newPage();
  await source.goto(fixture.url);
  await library.bringToFront();
  // Opening the source inserts the reading banner above the same bookmark.
  // Position the card first, since scrolling after a right click dismisses its menu.
  await library.locator('#readingSpot[data-id="refresh-page"]').waitFor();
  const card = library.locator('.card[data-id="refresh-page"]');
  await card.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const dialog = library.locator(".lod-root");
  const status = () => send(library, "REFRESH_STATUS");
  const current = () => library.evaluate(async () => (await chrome.storage.local.get("leafMoorItems")).leafMoorItems[0]);
  const showSingle = async () => {
    await card.click({ button: "right" });
    await library.getByRole("menuitem", { name: /refresh bookmark/i }).click();
    await dialog.locator(".lod-ok").waitFor({ state: "visible" });
  };
  const waitRefresh = (otherId) => eventually("refresh completes", async () => {
    const result = await status();
    return result?.batch && result.batch.id !== otherId && !result.batch.running ? result.batch : null;
  }, 22000);

  await showSingle();
  assert.match(await dialog.locator(".lod-message").textContent(), /zero model requests/);
  assert.equal(await dialog.locator('[data-field="rewrite"]').count(), 0);
  await dialog.locator(".lod-ok").click();
  const first = await waitRefresh(null);
  assert.equal(first.updated, 1);
  assert.equal(fixture.requests.length, 0);
  assert.equal((await current()).title, "My classification note");
  assert.equal((await current()).description, firstDescription);
  assert.equal((await current()).image, "");
  assert.equal((await current()).savedAt, 123);
  assert.equal((await current()).status, "reading");

  await source.close();
  fixture.nextVersion();
  const settings = await context.newPage();
  await settings.goto(origin + "/ai-settings.html");
  assert.ok((await send(settings, "AI_PROFILE_CONNECT", { expectedRevision: 0, autoOnSave: false, profile: {
    name: "Local refresh fixture", endpoint: fixture.endpoint, model: "fixture"
  } })).ok);
  await settings.close();
  await library.bringToFront();
  await library.locator("#selectMode").click();
  await card.locator(".select-badge").click();
  await library.locator("#bulkRefresh").click();
  await dialog.locator(".lod-ok").waitFor({ state: "visible" });
  assert.equal(await dialog.locator('[data-field="background"]').isChecked(), false);
  assert.equal(await dialog.locator('[data-field="overwrite"]').isVisible(), false);
  await dialog.locator('[data-field="rewrite"]').check();
  await dialog.locator('[data-field="background"]').check();
  assert.equal(await dialog.locator('[data-field="overwrite"]').isVisible(), true);
  assert.equal(await dialog.locator('[data-field="overwrite"]').isChecked(), false);
  assert.match(await dialog.locator(".lod-message").textContent(), /Up to 1 model requests/);
  await dialog.locator(".lod-ok").click();
  const second = await waitRefresh(first.id);
  assert.equal(second.updated, 1);
  assert.equal(second.writing, 1);
  await eventually("AI draft adopted", async () => (await current()).description === drafted, 20000);
  assert.equal((await current()).title, "My classification note");
  assert.equal(fixture.requests.length, 2);
  assert.match(fixture.requests[1].page.body || fixture.requests[1].page.summary, /document headings/);
  assert.deepEqual(fixture.errors, []);
  const open = await library.evaluate(async url => (await chrome.tabs.query({})).some(tab => tab.url === url), fixture.url);
  assert.equal(open, false, "refresh closed its own temporary tab");

  assert.equal((await send(library, "AI_UNDO_QUICK_WRITE", { batchId: second.id })).undone, 1);
  assert.equal((await current()).description, secondDescription);
  const activity = library.locator("#refreshActivity");
  assert.notEqual(await activity.evaluate(node => getComputedStyle(node).position), "fixed",
    "refresh history stays in the page while the AI result floats above it");
  const undo = activity.getByRole("button", { name: "Undo refresh" });
  if (!await undo.isVisible()) await activity.getByRole("button", { name: "Refresh history" }).click();
  await undo.click();
  await eventually("refresh undo", async () => (await current()).description === firstDescription);
  assert.equal((await current()).title, "My classification note");

  const redirected = [1, 2].map(i => ({
    id: "redirect-" + i, url: new URL("/redirect-" + i, fixture.url).href,
    title: "Original page " + i, savedAt: 200 + i, projectId: null, status: "unread"
  }));
  await library.evaluate(async added => {
    const stored = await chrome.storage.local.get("leafMoorItems");
    await chrome.storage.local.set({ leafMoorItems: [...stored.leafMoorItems, ...added] });
  }, redirected);
  const start = await send(library, "REFRESH_START", { ids: redirected.map(item => item.id),
    generation: 0, allowBackgroundTabs: true });
  assert.ok(start.ok);
  const latest = await waitRefresh(second.id);
  assert.deepEqual(latest.reasons, { TAB_REDIRECTED: 1 });
  assert.equal(latest.updated, 1);
  assert.equal(await library.evaluate(async () => (await chrome.storage.local.get("leafMoorItems"))
    .leafMoorItems.find(item => item.id === "redirect-2").title), "Next bookmark");
  const failures = activity.locator(".refresh-failures");
  if (!await failures.isVisible()) await activity.getByRole("button", { name: "Refresh history" }).click();
  await failures.locator("summary").click();
  await failures.locator("li").waitFor();
  assert.equal(await failures.locator("li").count(), 1);
  assert.match(await failures.locator("li").textContent(), /Original page 1.*redirected page/);
  const leaked = await library.evaluate(async url => (await chrome.tabs.query({})).filter(tab => tab.url === url).length,
    new URL("/redirected-page", fixture.url).href);
  assert.equal(leaked, 1, "the unverified redirect is left open while the next bookmark completes");
}

async function batchSmoke(session, fixture) {
  const pages = Array.from({ length: 100 }, (_, i) => ({
    id: "batch-" + i, url: `http://site${i % 4}.example.com:${fixture.port}/batch/${i}`,
    title: "Original " + i, titleEdited: i === 0, savedAt: i + 1, status: "reading"
  }));
  const entries = [...pages, { id: "pack", kind: "tabs", title: "Keep closed", tabs: [] }];
  await session.worker.evaluate(leafMoorItems => chrome.storage.local.set({ leafMoorItems }), entries);
  const view = await session.context.newPage();
  await view.goto("chrome-extension://" + session.id + "/library.html");
  const start = () => send(view, "REFRESH_START", { ids: entries.map(item => item.id), generation: 0 });
  const finish = id => eventually("100-page refresh", async () => {
    const { batch } = await send(view, "REFRESH_STATUS");
    return batch?.id === id && !batch.running && batch;
  }, 120000);
  const held = await start();
  assert.ok(held.ok);
  await eventually("first pending page", () => fixture.batchReads.length > 0);
  const canceled = await send(view, "REFRESH_CANCEL", { batchId: held.batch.id });
  assert.equal(canceled.batch.canceled, 100);
  fixture.setBatchMode("fail-last");
  const next = await start();
  assert.ok(next.ok);
  const first = await finish(next.batch.id);
  assert.deepEqual([first.updated, first.failed, first.skipped], [99, 1, 1]);
  const beforeRetry = fixture.batchReads.length;
  fixture.setBatchMode("all");
  assert.ok((await send(view, "REFRESH_RETRY", { batchId: first.id })).ok);
  const retried = await finish(first.id);
  assert.deepEqual([retried.updated, retried.failed, retried.skipped], [100, 0, 1]);
  assert.ok(fixture.batchReads.length > beforeRetry);
  assert.deepEqual([...new Set(fixture.batchReads.slice(beforeRetry))], ["/batch/99"]);
  const saved = await view.evaluate(async () => (await chrome.storage.local.get("leafMoorItems")).leafMoorItems);
  assert.equal(saved[0].title, "Original 0");
  assert.equal(saved[99].description, secondDescription);
  assert.equal(fixture.requests.length, 2);
  console.log("PASS 100 bookmarks across four fixture sites, cancellation, selective retry, protected title and skipped pack");
}

async function run() {
  const [, , release, browser = "msedge"] = process.argv;
  assert.ok(release, "expected release ZIP");
  const root = fs.realpathSync(os.tmpdir());
  const work = fs.mkdtempSync(path.join(root, "leafmoor-refresh-browser-"));
  let fixture;
  let session;
  try {
    const extension = path.join(work, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(release), extension]);
    fixture = await server();
    const launch = () => launchBrowser(extension, path.join(work, "profile"), browser, [
      // Keep the local fixture on loopback even when the machine has a system proxy.
      "--no-proxy-server", "--host-resolver-rules=MAP *.example.com 127.0.0.1",
      `--ip-address-space-overrides=127.0.0.1:${fixture.port}=public`
    ]);
    session = await launch();
    await smoke(session, fixture);
    console.log(`PASS ${browser} refresh UI, zero-cost mode, optional rewrite, temporary tab cleanup and layered undo`);

    // Close the library, then restart the entire browser while the last page is pending.
    const items = [1, 2, 3].map(i => ({
      id: "resume-" + i, url: new URL("/resume-" + i, fixture.url).href, title: "Original " + i, savedAt: i
    }));
    await session.worker.evaluate(leafMoorItems => chrome.storage.local.set({ leafMoorItems }), items);
    const library = await session.context.newPage();
    await library.goto("chrome-extension://" + session.id + "/library.html");
    const started = await send(library, "REFRESH_START", { ids: items.map(item => item.id), generation: 0 });
    assert.ok(started.ok);
    await library.close();
    await eventually("last page pending after library closes", () => fixture.captures.includes("/resume-3"), 22000);
    const completed = fixture.captures.filter(url => url !== "/resume-3");
    assert.ok(completed.includes("/resume-1") && completed.includes("/resume-2"));
    await session.close();
    session = null;
    fixture.resume();
    session = await launch();
    await eventually("background refresh resumes after browser restart", async () => session.worker.evaluate(async () => {
      const { leafMoorItems } = await chrome.storage.local.get("leafMoorItems");
      return leafMoorItems.length === 3 && leafMoorItems.every(item => item.description?.includes("document headings"));
    }), 22000);
    assert.deepEqual(fixture.captures.filter(url => url !== "/resume-3"), completed);
    assert.equal(fixture.requests.length, 2, "resuming a metadata refresh must not call the model");
    console.log(`PASS ${browser} closed library and full restart without repeating committed pages`);
    await batchSmoke(session, fixture);
  } finally {
    try { await session?.close(); } finally { await fixture?.close(); }
    const resolved = fs.realpathSync(work);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("leafmoor-refresh-browser-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
