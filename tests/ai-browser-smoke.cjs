// node tests/ai-browser-smoke.cjs <release.zip> [msedge | chrome | path/to/chrome-for-testing]
// Requires Python and Playwright. Set LEAFMOOR_PLAYWRIGHT to a preinstalled package path if needed.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const host = "reading.example.com";
const token = "leafmoor-smoke-fake-key";
const rejectedToken = "leafmoor-smoke-rejected-key";
const projects = { engineering: "Engineering", birds: "野鸟观察" };
const fixtures = {
  historic: { title: "野鸟观察：候鸟迁徙", project: "birds", excerpt: "平原上的候鸟在秋天沿着河谷迁徙。研究人员记录了候鸟过境时间、群体大小和风速。" },
  single: { title: "Engineering: reliable web services", project: "engineering", excerpt: "The team measures reliable service behavior under bursts of traffic, then tests how requests recover after brief outages." },
  manual: { title: "Engineering: incident response", project: "engineering", excerpt: "The engineering team practices handling service interruptions, documenting the sequence of events and verifying recovery." },
  batch: { title: "野鸟观察：冬季湿地", project: "birds", excerpt: "冬季湿地提供充足的栖息地，调查员每天记录鸟类的羽色、活动范围与觅食习惯。" },
  stale: { title: "Engineering: stale result fixture", project: "engineering", hold: true, excerpt: "A late response must preserve the reader's manual project choice after a job has already begun." },
  interrupt: { title: "Engineering: interrupted worker fixture", project: "engineering", hold: true, excerpt: "A browser worker can stop after an outbound request starts, leaving its provider outcome unknown." },
  control: { title: "野鸟观察：森林调查", project: "birds", excerpt: "观察员在森林中沿固定路线重复调查鸣叫与鸟巢位置，用相同方法比较不同季节的数据。" }
};
const fixtureUrl = (key) => `https://${host}/${key}`;

async function eventually(label, read, timeout = 6000) {
  const until = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < until);
  throw new Error(`Timed out waiting for ${label}`);
}

async function startModel() {
  const requests = [];
  const errors = [];
  const held = new Map();
  const server = http.createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (request.method === "OPTIONS") return response.writeHead(204).end();
    try {
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/v1/chat/completions");
      if (request.headers.authorization === `Bearer ${rejectedToken}`) return response.writeHead(401).end();
      assert.equal(request.headers.authorization, `Bearer ${token}`);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(input.model, "leafmoor-fake-model");
      const payload = JSON.parse(input.messages.find((message) => message.role === "user").content);
      const fixture = Object.values(fixtures).find(({ title }) => title.normalize("NFKC") === payload.page.title);
      const sample = payload.page.title === "Banana bread recipe";
      assert.ok(sample || fixture, "provider received an unexpected article");
      const expectedName = sample ? "Recipes" : projects[fixture.project];
      const choice = payload.candidates.find(({ name }) => name === expectedName)?.alias;
      assert.ok(choice, "provider did not receive the intended candidate");
      const reply = () => {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
          choice, alternatives: [], clear: true, reason: "The article matches the project's subject."
        }) } }] }));
      };
      requests.push(payload);
      if (fixture?.hold) held.set(fixture.title, reply);
      else reply();
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    requests, errors,
    endpoint: `http://127.0.0.1:${server.address().port}/v1`,
    forFixture: (key) => requests.filter(({ page }) => page.title === fixtures[key].title.normalize("NFKC")),
    reply(key) { held.get(fixtures[key].title)?.(); },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

async function launchBrowser(extension, profile, browser, args = []) {
  const { chromium } = require(process.env.LEAFMOOR_PLAYWRIGHT || "playwright");
  const chromeChannel = browser === "chrome";
  const browserOption = browser === "msedge" || chromeChannel ? { channel: browser } : { executablePath: path.resolve(browser) };
  const context = await chromium.launchPersistentContext(profile, {
    ...browserOption, headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [...(chromeChannel ? ["--enable-unsafe-extension-debugging"]
      : [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]), ...args]
  });
  try {
    let id;
    if (chromeChannel) {
      const client = await context.browser().newBrowserCDPSession();
      try {
        ({ id } = await client.send("Extensions.loadUnpacked", { path: extension }));
      } finally { await client.detach(); }
    }
    const matchWorker = (worker) => id ? worker.url() === `chrome-extension://${id}/background.js`
      : /^chrome-extension:\/\/[a-p]+\/background\.js$/.test(worker.url());
    const worker = context.serviceWorkers().find(matchWorker)
      || await context.waitForEvent("serviceworker", { predicate: matchWorker, timeout: 10000 });
    return { context, worker, id: id || new URL(worker.url()).hostname, close: () => context.close() };
  } catch (error) {
    await context.close();
    throw error;
  }
}

function send(page, type, fields) {
  return page.evaluate((message) => chrome.runtime.sendMessage(message), { type, ...fields });
}

async function stopWorker(context, library, worker) {
  const client = await context.newCDPSession(library);
  try {
    let version;
    let stopped = false;
    client.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
      for (const entry of versions) {
        if (entry.scriptURL !== worker.url()) continue;
        if (!version && entry.runningStatus === "running") version = entry.versionId;
        if (entry.versionId === version && entry.runningStatus === "stopped") stopped = true;
      }
    });
    await client.send("ServiceWorker.enable");
    await eventually("MV3 service worker version", () => version);
    await client.send("ServiceWorker.stopWorker", { versionId: version });
    await eventually("MV3 service worker stopped", () => stopped);
  } finally {
    await client.detach();
  }
}

async function reviewInNativeSidePanel(context, library, origin, windowId, itemId) {
  const closeReview = library.locator("#closeAIReview");
  if (await closeReview.isVisible()) await closeReview.click();
  await library.evaluate((windowId) => {
    const button = document.createElement("button");
    button.id = "open-native-panel-for-smoke";
    button.textContent = "Open native side panel";
    button.onclick = async () => {
      try {
        await chrome.sidePanel.open({ windowId });
        button.dataset.openResult = "opened";
      } catch (error) {
        button.dataset.openResult = error.message;
      }
    };
    document.body.prepend(button);
  }, windowId);
  const trigger = library.locator("#open-native-panel-for-smoke");
  await trigger.click();
  await trigger.and(library.locator("[data-open-result]")).waitFor();
  assert.equal(await trigger.getAttribute("data-open-result"), "opened");

  // The native side panel is a CDP target outside Playwright's tab collection.
  const client = await context.newCDPSession(library);
  let sessionId;
  try {
    const target = await eventually("native side panel target", async () => {
      const { targetInfos } = await client.send("Target.getTargets");
      return targetInfos.find(({ url }) => url === `${origin}/sidepanel.html`);
    });
    ({ sessionId } = await client.send("Target.attachToTarget", { targetId: target.targetId, flatten: false }));
    let reply;
    client.on("Target.receivedMessageFromTarget", (event) => {
      if (event.sessionId !== sessionId) return;
      const response = JSON.parse(event.message);
      if (response.id === 1) reply = response;
    });
    const inspectPanel = async (itemId) => {
      const nativeContexts = await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"], documentUrls: [location.href] });
      const scoped = await chrome.runtime.sendMessage({ type: "AI_REVIEW_STATE", itemId });
      const unscoped = await chrome.runtime.sendMessage({ type: "AI_REVIEW_STATE" }).catch(() => null);
      return { registered: nativeContexts.length > 0, scoped, rejected: !unscoped?.success };
    };
    await client.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({
      id: 1, method: "Runtime.evaluate", params: {
        expression: `(${inspectPanel})(${JSON.stringify(itemId)})`, awaitPromise: true, returnByValue: true
      }
    }) });
    await eventually("native side panel review response", () => reply);
    assert.ok(!reply.error && !reply.result.exceptionDetails, JSON.stringify(reply));
    return reply.result.result.value;
  } finally {
    try {
      if (sessionId) await client.send("Target.detachFromTarget", { sessionId });
    } finally { await client.detach(); }
  }
}

async function smoke({ context, worker, id }, model) {
  const origin = `chrome-extension://${id}`;
  context.setDefaultTimeout(8000);
  await context.route(`https://${host}/**`, async (route) => {
    const key = new URL(route.request().url()).pathname.slice(1);
    const fixture = fixtures[key];
    if (!fixture) return route.fulfill({ status: 404 });
    const paragraph = `<p>Excerpt-${key} ${fixture.excerpt.repeat(6)}</p>`;
    await route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html>
      <title>${fixture.title}</title><meta name="description" content="Brief summary.">
      <main><article>${paragraph}${paragraph}<p hidden>Hidden-canary</p><form><textarea>Form-canary</textarea></form></article></main>` });
  });

  const openExtension = async (file) => {
    const page = await context.newPage();
    await page.goto(`${origin}/${file}`);
    return page;
  };
  const openFixture = async (key, query = "") => {
    const page = await context.newPage();
    await page.goto(fixtureUrl(key) + query);
    return page;
  };
  const ordinary = await openExtension("settings.html");
  const library = await openExtension("library.html");
  await library.locator(".lon-guide-skip").click();
  const panel = await openExtension("sidepanel.html");
  const ai = await openExtension("ai-settings.html");
  const configure = (patch) => send(ordinary, "UPDATE_SETTINGS", { patch });
  const store = () => library.evaluate(() => chrome.storage.local.get(null));
  const item = async (key) => (await store()).leafMoorItems?.find(({ url }) => url?.split("?", 1)[0] === fixtureUrl(key));
  const saved = (key) => eventually(`saved ${key}`, () => item(key));
  const review = (itemId) => send(library, "AI_REVIEW_STATE", itemId ? { itemId } : {});
  const waitJob = async (key, status) => {
    let jobs;
    try {
      return await eventually(`${key} ${status}`, async () => {
        const savedItem = await item(key);
        if (!savedItem) return null;
        jobs = (await review(savedItem.id)).jobs;
        return jobs?.find((job) => job.status === status);
      });
    } catch (error) {
      const observed = jobs?.map(({ status, code }) => ({ status, code })) || [];
      const providerError = model.errors.at(-1)?.message;
      throw new Error(`${error.message}. Observed jobs: ${JSON.stringify(observed)}${providerError ? `. Provider: ${providerError}` : ""}`, { cause: error });
    }
  };
  const tabInfo = (page) => panel.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url), page.url());
  const saveFromPanel = async (page) => {
    const { id: tabId, windowId, url } = await tabInfo(page);
    const result = await send(panel, "QUICK_SAVE_TAB", { source: "panel", tabId, windowId, url });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  };
  const waitPicker = () => context.waitForEvent("page", { predicate: async (page) => {
    await page.waitForURL(`${origin}/batch-picker.html#*`);
    return true;
  } });
  const move = (itemId, projectId) => send(library, "MUTATE_ITEMS", { operation: "update", ids: [itemId], patch: { projectId } });
  const allowed = async (key, payload) => {
    const { page, candidates } = payload;
    assert.equal(page.hostname, host);
    assert.ok(page.body.includes(`Excerpt-${key}`));
    assert.ok(page.body.length <= 6000);
    assert.doesNotMatch(JSON.stringify(page), /Hidden-canary|Form-canary|https:\/\//i);
    assert.ok(candidates.every((candidate) => !Object.hasOwn(candidate, "id")));
    assert.doesNotMatch(JSON.stringify(await store()), new RegExp(`Excerpt-${key}|${token}`));
  };

  await ai.locator("#aiControls").waitFor();
  assert.equal(await ai.locator("#aiEnabled").isChecked(), false);
  assert.equal(await ai.locator("#aiEnabled").isDisabled(), true);
  const denied = await send(library, "AI_CONFIG_GET").catch(() => null);
  assert.ok(!denied?.ok);
  assert.equal((await configure({ language: "en", askFolderOnSingle: false, askFolderOnBatch: true })).ok, true);
  await ai.reload();
  await ai.locator("#aiControls").waitFor();
  const ids = {};
  for (const [key, name] of Object.entries(projects)) {
    const created = await send(library, "CREATE_PROJECT", { name });
    assert.equal(created.ok, true);
    ids[key] = created.project.id;
  }
  const historicPage = await openFixture("historic");
  await saveFromPanel(historicPage);
  const historic = await saved("historic");
  assert.equal(historic.projectId, null);
  assert.deepEqual((await review(historic.id)).jobs, []);
  assert.equal(model.requests.length, 0);
  console.log("PASS default off, ordinary save and trusted settings sender");

  await ai.locator("#aiProfileForm").waitFor();
  await ai.locator("#aiProviderTemplate").selectOption("");
  await ai.locator("#aiProfileName").fill("Smoke profile");
  await ai.locator("#aiProfileModel").fill("leafmoor-fake-model");
  await ai.locator("#aiProfileEndpoint").fill(model.endpoint);
  await ai.locator("#aiProfileKey").fill(token);
  await ai.locator("#aiConnectAuto").check();
  await ai.locator("#aiProfileForm button[type=submit]").click();
  await eventually("one action tested, selected and enabled the profile", async () => (await review()).ready);
  assert.equal(model.requests.length, 1);
  assert.equal(model.requests[0].page.title, "Banana bread recipe");
  assert.equal(Object.hasOwn(model.requests[0].page, "body"), false);
  const tested = await send(ai, "AI_CONFIG_GET");
  assert.equal(tested.config.profiles[0].tested, true);
  assert.equal(tested.config.profiles[0].hasKey, true);
  assert.equal(tested.config.activeId, tested.config.profiles[0].id);
  assert.equal(tested.config.enabled, true);
  assert.equal(tested.config.autoOnSave, true);
  assert.equal(tested.config.autoApply, true);
  assert.equal(tested.config.autoWrite, true);
  assert.equal(tested.config.bodyMode, "all");
  assert.deepEqual(tested.config.bodyDomains, []);
  assert.doesNotMatch(JSON.stringify(tested), new RegExp(token));
  await ai.locator("[data-action=edit]").click();
  await ai.locator("#aiProfileKey").fill(rejectedToken);
  await ai.locator("#aiProfileForm button[type=submit]").click();
  await eventually("failed connection leaves the working profile active", async () =>
    /authorization failed|密钥验证失败/i.test(await ai.locator("#aiProfileNotice").innerText()));
  assert.deepEqual((await send(ai, "AI_CONFIG_GET")).config, tested.config);
  await ai.locator("#aiCancelEdit").click();
  // Exercise the existing classification-only preference on a connected profile.
  assert.equal((await send(ai, "AI_CONFIG_UPDATE", { config: { autoOnSave: true, autoApply: false, autoWrite: false } })).ok, true);
  await ai.reload();
  const saveMode = ai.locator("#aiSaveMode");
  await eventually("the persisted classification-only policy", async () => await saveMode.inputValue() === "classify");
  const autoOnSave = ai.locator("#aiAutoOnSave");
  await autoOnSave.locator("..").click();
  await eventually("automatic saves paused", async () => (await send(ai, "AI_CONFIG_GET")).config.autoOnSave === false);
  await autoOnSave.locator("..").click();
  await eventually("automatic saves resumed", async () => (await send(ai, "AI_CONFIG_GET")).config.autoOnSave === true);
  assert.equal(await saveMode.inputValue(), "classify");
  assert.equal(await ai.locator("#aiAutoApply").isChecked(), false);
  console.log("PASS one-step connection, new-save opt-in, and preservation of a working profile after a failed edit");

  const singlePage = await openFixture("single");
  await saveFromPanel(singlePage);
  const single = await saved("single");
  assert.equal(single.projectId, null);
  const singleJob = await waitJob("single", "suggested");
  assert.equal(singleJob.evidence, "body");
  await allowed("single", model.forFixture("single")[0]);
  assert.equal((await send(library, "AI_APPLY", { jobId: singleJob.id })).success, true);
  assert.equal((await item("single")).projectId, ids.engineering);
  await singlePage.close();

  assert.equal((await configure({ askFolderOnSingle: true })).ok, true);
  const manualPage = await openFixture("manual");
  const pendingManual = waitPicker();
  assert.equal((await saveFromPanel(manualPage)).pending, true);
  const manualPicker = await pendingManual;
  const saveWithoutDraft = manualPicker.locator(".lon-primary");
  await saveWithoutDraft.waitFor();
  assert.equal((await send(ai, "AI_CONFIG_UPDATE", { config: { autoWrite: true } })).ok, true);
  await saveWithoutDraft.click();
  await manualPicker.locator(".lon-reload").waitFor();
  assert.equal(await item("manual"), undefined);
  assert.equal(model.forFixture("manual").length, 0);
  assert.equal((await send(ai, "AI_CONFIG_UPDATE", { config: { autoWrite: false } })).ok, true);
  await manualPicker.locator(".lon-reload").click();
  await manualPicker.locator(".lon-folder").filter({ hasText: projects.birds }).click();
  await manualPicker.locator(".lon-primary").click();
  const manual = await saved("manual");
  assert.equal(manual.projectId, ids.birds);
  assert.deepEqual((await review(manual.id)).jobs, []);
  assert.equal(model.forFixture("manual").length, 0);
  await manualPage.close();
  assert.equal((await configure({ askFolderOnSingle: false })).ok, true);
  console.log("PASS saved before review, open-page text without site setup, and manual destination priority");

  const batchPage = await openFixture("batch");
  const duplicate = await openFixture("batch", "?utm_source=smoke");
  const { windowId } = await tabInfo(batchPage);
  const pendingBatch = waitPicker();
  // Native browser shortcut events are outside DOM automation. Invoke the shared command entry in the real worker.
  await worker.evaluate((windowId) => handleCommand("save-all-tabs", { windowId }), windowId);
  const batch = await pendingBatch;
  const beforeConfirm = model.requests.length;
  await batch.locator(".lon-alternative").click();
  assert.match(await batch.locator("#ai-batch-details").innerText(), /up to 1 request\b.*skipping 2 duplicate/s);
  assert.equal(model.requests.length, beforeConfirm);
  assert.equal(await item("batch"), undefined);
  await batch.locator("#ai-batch-cancel").click();
  assert.equal(await batch.locator("#ai-batch-confirm").isVisible(), false);
  await batch.locator(".lon-alternative").click();
  await batch.locator("#ai-batch-accept").click();
  const batchJob = await waitJob("batch", "suggested");
  assert.equal(model.forFixture("batch").length, 1);
  assert.equal((await store()).leafMoorItems.filter(({ url }) => url?.split("?", 1)[0] === fixtureUrl("batch")).length, 1);
  assert.equal(model.forFixture("historic").length, 0);
  assert.equal((await item("historic")).projectId, null);
  assert.equal((await send(library, "AI_DISMISS", { jobId: batchJob.id })).success, true);
  await batchPage.close();
  await duplicate.close();
  console.log("PASS whole-window AI confirmation, request cap and duplicate suppression");

  await library.reload();
  await library.locator(".project-nav[data-project='unfiled']").click();
  await library.locator("#selectMode").click();
  await library.locator(`.card[data-id='${historic.id}'] .select-badge`).click();
  await library.locator("#bulkAIWrite").click();
  await library.locator('.ai-bulk-modes [value="classify"]').check();
  await eventually("classification-only budget", async () =>
    /Draft 0.*Sort 1.*Up to 1 model requests/s.test(await library.locator(".ai-bulk-budget").innerText()));
  assert.equal(model.forFixture("historic").length, 0);
  await library.locator(".lod-ok").click();
  const historicJob = await waitJob("historic", "suggested");
  assert.equal(historicJob.source, "selected");
  await allowed("historic", model.forFixture("historic")[0]);
  await library.locator("#openAIReview").click();
  await library.locator("#aiReviewPending").click();
  await library.locator("#aiPreviewMoves").click();
  assert.match(await library.locator(".ai-move-preview").innerText(), /野鸟观察/);
  await library.getByRole("button", { name: "Move pages", exact: true }).click();
  await waitJob("historic", "applied");
  assert.equal((await item("historic")).projectId, ids.birds);
  await library.locator("#aiReviewHistory").click();
  await library.locator(`[data-ai-job='${historicJob.id}']`).getByRole("button", { name: "Undo changes", exact: true }).click();
  await waitJob("historic", "undone");
  assert.equal((await item("historic")).projectId, null);
  console.log("PASS historical selection confirmation, open source excerpt, bulk preview/apply and undo");

  assert.equal((await send(ai, "AI_CONFIG_UPDATE", { config: { autoApply: true } })).ok, true);
  const stalePage = await openFixture("stale");
  await saveFromPanel(stalePage);
  await eventually("provider accepted the stale fixture request", () => model.forFixture("stale").length);
  assert.equal((await move((await saved("stale")).id, ids.birds)).ok, true);
  model.reply("stale");
  await waitJob("stale", "stale");
  assert.equal((await item("stale")).projectId, ids.birds);
  assert.equal((await send(ai, "AI_CONFIG_UPDATE", { config: { autoApply: false } })).ok, true);
  console.log("PASS manual move wins over a pending provider result");

  const interruptPage = await openFixture("interrupt");
  await saveFromPanel(interruptPage);
  await eventually("provider accepted the worker-interruption fixture request", () => model.forFixture("interrupt").length);
  const interrupted = await waitJob("interrupt", "running");
  await stopWorker(context, library, worker);
  model.reply("interrupt");
  const resumed = await waitJob("interrupt", "interrupted");
  assert.equal(resumed.id, interrupted.id);
  assert.equal(resumed.code, "INTERRUPTED");
  assert.equal(resumed.canRetry, true);
  await saveFromPanel(await openFixture("control"));
  await waitJob("control", "suggested");
  assert.equal(model.forFixture("interrupt").length, 1);
  assert.equal((await item("interrupt")).projectId, null);
  console.log("PASS real MV3 worker interruption, restart and no automatic resubmission");

  const panelWindowId = (await tabInfo(interruptPage)).windowId;
  await panel.close();
  const { registered, scoped, rejected } = await reviewInNativeSidePanel(context, library, origin, panelWindowId, resumed.itemId);
  assert.ok(registered, "browser did not register a native SIDE_PANEL context");
  assert.ok(scoped.success, JSON.stringify(scoped));
  assert.ok(scoped.jobs.length && scoped.jobs.every(({ itemId }) => itemId === resumed.itemId));
  assert.deepEqual(scoped.batches, []);
  assert.ok(rejected);
  console.log("PASS native side panel sender receives item-scoped review only");
  assert.deepEqual(model.errors, []);
}

async function run() {
  const [, , archive, browser = "msedge"] = process.argv;
  if (!archive) throw new Error("Usage: node ai-browser-smoke.cjs <release.zip> [msedge | chrome | path/to/chrome-for-testing]");
  const tempRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tempRoot, "leafmoor-ai-browser-"));
  const extension = path.join(temp, "extension");
  let model;
  let session;
  try {
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension], { stdio: "inherit" });
    const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
    assert.equal(manifest.manifest_version, 3);
    model = await startModel();
    session = await launchBrowser(extension, path.join(temp, "profile"), browser);
    await smoke(session, model);
    console.log(`PASS ${path.basename(archive)} (${manifest.version})`);
  } finally {
    try { await session?.close(); } finally { await model?.close(); }
    const resolved = fs.realpathSync(temp);
    if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("leafmoor-ai-browser-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}

module.exports = { eventually, launchBrowser, send, stopWorker };

if (require.main === module) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
