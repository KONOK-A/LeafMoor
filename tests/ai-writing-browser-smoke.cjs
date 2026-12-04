// node tests/ai-writing-browser-smoke.cjs <release.zip> [msedge | chrome | path/to/chrome-for-testing]
// Uses two loopback servers and a disposable browser profile. Requires Python and Playwright.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { eventually, launchBrowser, send, stopWorker } = require("./ai-browser-smoke.cjs");

const publicHost = "reading.example.com";
const excludedHost = "excluded.example.com";
const modelKey = "leafmoor-writing-fake-provider-key";
const sessionCookie = "leafmoor_smoke_session=fictional-browser-login";
const privateCanary = "PRIVATE-ARTICLE-CANARY";
const hiddenCanary = "HIDDEN-ARTICLE-CANARY";
const project = "Engineering";
const manualProject = "Field Studies";
const originalDescription = "A saved publisher description.";
const historicalDescription = "Engineering teams measure service availability, compare operation logs after outages, and validate their recovery procedures against documented targets.";
const fixtures = {
  smartFirst: { title: "Engineering: Joint reliability checks", description: historicalDescription },
  smartRetry: { title: "Engineering: Joint release tests", description: historicalDescription },
  defaultOff: { title: "Service health during rollout", description: historicalDescription },
  connectedOff: { title: "Service health with an active provider", description: historicalDescription },
  noCandidates: { title: "Measuring availability after rollout" },
  quickPanel: { title: "Scheduling tests for the on-call rotation", manualTitle: "My annotated on-call rotation checklist" },
  quickBatchTitle: { title: "Engineering: Checking operation logs", manualTitle: "My notes on the operation logs" },
  quickBatchSummary: { title: "Engineering: Rehearsing regional failover" },
  quickBatchMove: { title: "Engineering: Tracking recovery milestones" },
  quickBatchProtected: { title: "Engineering: Service metrics and annotations", manualTitle: "My own service metrics title" },
  quickBatchSparse: { title: "New tab", private: true },
  combined: { title: "Engineering: OriginalSearchableMarker in release monitoring" },
  manualProject: { title: "Engineering: Reducing latency in a monitored service" },
  explicitInbox: { title: "Engineering: Establishing a latency baseline" },
  manualPreview: { title: "Engineering: Comparing alerts with an incident timeline", description: historicalDescription },
  sparsePublic: { title: "Home" },
  sparsePrivate: { title: "Untitled", private: true },
  publicClosed: { title: "Engineering: Recovery testing on closed public article" },
  privateClosed: {
    title: "Engineering: An authenticated article",
    description: "Recovery drills identify untested restoration steps.",
    private: true
  },
  excluded: { title: "Engineering: An excluded article", host: excludedHost },
  batchA: { title: "Engineering: Request queues" },
  batchB: { title: "Engineering: Cache invalidation" },
  batchC: { title: "Engineering: Graceful shutdown" },
  batchManual: { title: "Engineering: Fault isolation while deploying" }
};
const batchKeys = ["batchA", "batchB", "batchC"];
const xPosts = {
  xSaved: { id: "1928000000000000001", text: "The backup restored every document.", quote: "The team updated the migration guide." },
  xWindow: { id: "1928000000000000002", text: "Cache metrics reveal the bottleneck.", host: "twitter.com" },
  xLocalHistory: { id: "1928000000000000003", text: "The ferry resumed its evening service.", host: "twitter.com" },
  xPublicHistory: { id: "1928000000000000004", text: "The archive opened its trail maps.", public: true },
  xUnavailable: { id: "1928000000000000005", text: "A deleted post is unavailable." },
  xAutoHistory: { id: "1928000000000000006", text: "The observatory moved its open night.", public: true },
  xEditorHistory: { id: "1928000000000000007", text: "The museum extended its opening hours.", public: true }
};
const xAuthor = "leafmoor_test";
const xReply = "UNRELATED-POST-CANARY";
const xHidden = "HIDDEN-POST-CANARY";
const xDate = "2025-05-29T09:00:00.000Z";
const xUrl = (key) => `https://${xPosts[key].host || "x.com"}/${xAuthor}/status/${xPosts[key].id}?s=20`;
assert.match(xAuthor, /^[a-z0-9_]{1,15}$/i, "the fixture must use a valid X handle");
const bodyMarker = (key) => `ARTICLE-BODY-${key}`;
const draft = (key) => ({
  title: `Reliable services: ${key}`,
  description: `This article explains how engineers assess service recovery, document operational results, and verify that monitoring detects outages and reports them to the team (${key}).`
});
const revisedDraft = {
  title: "Measuring service health throughout a rollout",
  description: "Track service availability during a rollout and check recovery against the documented targets."
};

async function localServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: server.address().port,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  };
}

function articleHtml(key, body) {
  const fixture = fixtures[key];
  const paragraph = `<p>${body} Engineering teams examine service latency after traffic increases and record when availability starts to recover. They compare operational logs with the incident timeline and test several ways to reduce the delay.</p>`;
  const subresources = fixture.private ? "" : '<img src="/parser-subresource/image" alt=""><iframe src="/parser-subresource/frame"></iframe>';
  return `<!doctype html><html lang="en"><title>${fixture.title}</title>
    <meta name="description" content="${fixture.description || originalDescription}">
    <style>.private-decoration { display: none; }</style>
    <main><article><h1>${fixture.title}</h1>${paragraph.repeat(5)}
    <p hidden>${hiddenCanary}</p><p class="private-decoration">${hiddenCanary}</p>
    <form><textarea>${hiddenCanary}</textarea></form>
    ${subresources}</article></main></html>`;
}

function postHtml(key) {
  const { text, quote } = xPosts[key];
  const post = (url, body, quoted) => `<article data-testid="tweet">
    <div data-testid="User-Name"><a href="/${xAuthor}">LeafMoor Fixture</a></div>
    <a href="${url}"><time datetime="${xDate}">May 29</time></a>
    <div data-testid="tweetText">${body}<span hidden>${xHidden}</span></div>
    ${quoted ? `<div data-testid="quoteTweet" role="link" tabindex="0">
      <div data-testid="User-Name"><a href="/quoted_fixture">Quoted Fixture</a></div>
      <div data-testid="tweetText">${quoted}</div>
    </div>` : ""}
  </article>`;
  return `<!doctype html><title>X</title><main>${post(`/${xAuthor}/status/1928000000000000099`, xReply)}
    ${post(xUrl(key), text, quote)}${post(`/${xAuthor}/status/1928000000000000100`, xReply)}</main>`;
}

async function routeXPosts(context) {
  const lookups = [];
  await context.route(/^https:\/\/(?:x\.com|twitter\.com)\//, async (route) => {
    const key = Object.keys(xPosts).find((entry) => xUrl(entry) === route.request().url());
    if (!key || !route.request().isNavigationRequest()) return route.fulfill({ status: 404 });
    await route.fulfill({ contentType: "text/html; charset=utf-8", body: postHtml(key) });
  });
  await context.route(/^https:\/\/publish\.x\.com\/oembed\?/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const target = url.searchParams.get("url");
    const key = Object.keys(xPosts).find((entry) => target === `https://x.com/i/status/${xPosts[entry].id}`);
    const headers = await request.allHeaders();
    lookups.push({ key, target, params: Object.fromEntries(url.searchParams), cookie: headers.cookie,
      authorization: headers.authorization, referer: headers.referer, worker: !!request.serviceWorker() });
    if (!key || !xPosts[key].public) return route.fulfill({ status: 404 });
    const canonical = `https://x.com/${xAuthor}/status/${xPosts[key].id}`;
    await route.fulfill({ json: {
      url: canonical, author_name: "LeafMoor Fixture", author_url: `https://x.com/${xAuthor}`,
      provider_name: "X", type: "rich", version: "1.0",
      html: `<blockquote class="twitter-tweet"><p>${xPosts[key].text}</p>— LeafMoor Fixture (@${xAuthor}) <a href="${canonical}">May 29, 2025</a></blockquote>`
    } });
  });
  return lookups;
}

async function startArticles() {
  const requests = [];
  const server = await localServer((request, response) => {
    const key = new URL(request.url, "http://fixture").pathname.slice(1);
    const { cookie, authorization, referer } = request.headers;
    requests.push({ key, cookie, authorization, referer, destination: request.headers["sec-fetch-dest"] });
    if (!Object.hasOwn(fixtures, key)) return response.writeHead(404).end();
    const authenticated = cookie?.includes(sessionCookie);
    if (fixtures[key].private && !authenticated) {
      return response.writeHead(401, { "Content-Type": "text/html; charset=utf-8" })
        .end("<!doctype html><title>Sign in</title><p>Please sign in to read the article.</p>");
    }
    const body = fixtures[key].private ? privateCanary : bodyMarker(key);
    return response.writeHead(200, { "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": fixtures[key].private ? "private, no-store" : "public, max-age=0" })
      .end(articleHtml(key, body));
  });
  return {
    ...server, requests,
    url(key) { return `http://${fixtures[key].host || publicHost}:${server.port}/${key}`; }
  };
}

async function startModel() {
  const requests = [];
  const errors = [];
  const held = new Map();
  const server = await localServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (request.method === "OPTIONS") return response.writeHead(204).end();
    try {
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/v1/chat/completions");
      assert.equal(request.headers.authorization, `Bearer ${modelKey}`);
      assert.equal(request.headers.cookie, undefined);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(input.model, "leafmoor-fake-writing-model");
      const payload = JSON.parse(input.messages.find(({ role }) => role === "user").content);
      const key = Object.keys(fixtures).find((key) => {
        const { title, manualTitle } = fixtures[key];
        return title === payload.page.title || (manualTitle && manualTitle === payload.page.title);
      }) || Object.keys(xPosts).find((key) => payload.page.body?.includes(xPosts[key].text));
      const sample = payload.page.title === "Banana bread recipe";
      assert.ok(sample || key, `Unexpected provider input title: ${payload.page.title}`);
      const expected = sample ? "Recipes" : project;
      const choice = payload.candidates.find(({ name }) => name === expected)?.alias || null;
      assert.ok(!sample || choice, "Provider test omitted the synthetic Recipes candidate");
      assert.ok(payload.candidates.every((candidate) => !Object.hasOwn(candidate, "id")));
      assert.doesNotMatch(JSON.stringify(payload), new RegExp(`${privateCanary}|${hiddenCanary}|fictional-browser-login|${modelKey}|https?://`, "i"));
      const instructions = input.messages[0].content;
      requests.push({ key: sample ? "sample" : key, payload, instructions });
      if (key === "smartRetry" && requests.filter(entry => entry.key === key).length === 1) {
        return response.writeHead(429).end();
      }
      await held.get(key);
      const writingOnly = instructions.startsWith("Write a bookmark ");
      // Returning both fields also covers providers that ignore a request for only one field.
      const writing = key === "defaultOff" && requests.filter((entry) => entry.key === key).length === 2
        ? revisedDraft : draft(key);
      const result = writingOnly ? writing : { choice, alternatives: [], clear: !!choice, reason: choice ? "Engineering service operations match." : "" };
      if (!sample && !writingOnly && /\bwriting\b/i.test(instructions)) result.writing = draft(key);
      const json = JSON.stringify(result);
      const content = key === "sparsePublic" ? ["```json", json, "```"].join("\n") : json;
      return response.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] }));
    } catch (error) {
      errors.push(error);
      return response.writeHead(500).end();
    }
  });
  return {
    ...server, requests, errors, endpoint: `http://127.0.0.1:${server.port}/v1`,
    hold(key) {
      let release;
      held.set(key, new Promise((resolve) => { release = resolve; }));
      return () => { held.delete(key); release(); };
    }
  };
}

async function smoke({ context, worker, id }, articles, model) {
  const origin = `chrome-extension://${id}`;
  context.setDefaultTimeout(8000);
  const open = async (url) => {
    const page = await context.newPage();
    await page.goto(url);
    return page;
  };
  const settings = await open(`${origin}/settings.html`);
  const library = await open(`${origin}/library.html`);
  await library.locator(".lon-guide-skip").click();
  const panel = await open(`${origin}/sidepanel.html`);
  const ai = await open(`${origin}/ai-settings.html`);
  const configure = (patch) => send(settings, "UPDATE_SETTINGS", { patch });
  const configureAI = (config) => send(ai, "AI_CONFIG_UPDATE", { config });
  const currentConfig = async () => (await send(ai, "AI_CONFIG_GET")).config;
  const store = () => library.evaluate(() => chrome.storage.local.get(null));
  const matches = async (key) => (await store()).leafMoorItems?.filter(({ url }) => url?.split("?", 1)[0] === articles.url(key)) || [];
  const item = async (key) => (await matches(key))[0];
  const saved = (key) => eventually(`saved ${key}`, () => item(key), 10000);
  const seen = (key) => model.requests.filter((request) => request.key === key).map(({ payload }) => payload);
  const review = (itemId) => send(library, "AI_REVIEW_STATE", itemId ? { itemId } : {});
  const waitJob = async (key, accept) => {
    const { id } = await saved(key);
    let jobs;
    try {
      return await eventually(`AI result for ${key}`, async () => {
        jobs = (await review(id)).jobs;
        return jobs?.find(accept);
      }, 12000);
    } catch (error) {
      throw new Error(`${error.message}. Jobs: ${JSON.stringify(jobs)}. Provider: ${model.errors.at(-1)?.message || "no handler error"}`, { cause: error });
    }
  };
  const tabInfo = (page) => panel.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url), page.url());
  const saveFromPanel = async (page) => {
    const { id: tabId, windowId, url } = await tabInfo(page);
    const result = await send(panel, "QUICK_SAVE_TAB", { source: "panel", tabId, windowId, url });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  };
  const openFixture = (key, suffix = "") => open(articles.url(key) + suffix);
  const saveFixture = async (key) => {
    const page = await openFixture(key);
    if (fixtures[key].private) assert.match(await page.locator("article").innerText(), new RegExp(privateCanary));
    await saveFromPanel(page);
    await page.close();
    return saved(key);
  };
  const createProject = async (name) => {
    const result = await send(library, "CREATE_PROJECT", { name });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.project.id;
  };
  const waitPicker = () => context.waitForEvent("page", { predicate: async (page) => {
    await page.waitForURL(`${origin}/batch-picker.html#*`);
    return true;
  } });
  const card = (itemId) => library.locator(`.card[data-id="${itemId}"]`);
  const edit = async (itemId) => {
    // A settings or source tab may still be active. Reveal the button in the
    // foreground before hovering so a scroll during the click cannot lose hover.
    await library.bringToFront();
    const button = card(itemId).locator(".edit");
    await button.scrollIntoViewIfNeeded();
    await card(itemId).hover();
    await button.click();
  };
  const writingAction = (action, field) => library.locator(`.lod-writing [data-writing-action="${action}"]${field ? `[data-writing-field="${field}"]` : ""}`);
  const editorField = (field) => library.locator(`.lod-root [data-field="${field}"]`);
  const assertDraft = async (key, fields = ["title", "description"]) => {
    const current = await saved(key);
    for (const field of fields) assert.equal(current[field], draft(key)[field], `${key} ${field}`);
    return current;
  };

  await ai.locator("#aiControls").waitFor();
  assert.equal((await currentConfig()).autoWrite, false);
  assert.equal((await configure({ language: "en", askFolderOnSingle: false, askFolderOnBatch: true })).ok, true);
  await ai.reload();
  await ai.locator("#aiControls").waitFor();
  const historical = await saveFixture("defaultOff");
  assert.equal(historical.title, fixtures.defaultOff.title);
  assert.deepEqual((await review(historical.id)).jobs, []);
  assert.equal(model.requests.length, 0);
  const connect = ai.locator("#aiProfileForm button[type=submit]");
  await connect.waitFor();
  assert.match(await connect.innerText(), /connect and enable|连接并启用/i);
  const template = ai.locator("#aiProviderTemplate");
  assert.equal(await template.inputValue(), "deepseek");
  await template.selectOption("");
  await ai.locator("#aiProfileName").fill("Local writing smoke profile");
  await ai.locator("#aiProfileModel").fill("leafmoor-fake-writing-model");
  await ai.locator("#aiProfileEndpoint").fill(model.endpoint);
  await ai.locator("#aiProfileKey").fill(modelKey);
  const connectAuto = ai.locator("#aiConnectAuto");
  assert.equal(await connectAuto.isVisible(), true);
  assert.equal(await connectAuto.isChecked(), false);
  await connect.click();
  try {
    await eventually("AI enabled after a single connect submission", async () => {
      const config = await currentConfig();
      return config.enabled && config.profiles.find(({ id, tested }) => id === config.activeId && tested);
    });
  } catch (error) {
    throw new Error(`${error.message}. Provider: ${model.errors.at(-1)?.message || "no handler error"}. Requests: ${model.requests.length}. ${await ai.locator("#aiProfileNotice").textContent()}`, { cause: error });
  }
  assert.deepEqual(model.requests.map(({ key }) => key), ["sample"]);
  assert.equal((await currentConfig()).autoOnSave, false);
  assert.equal((await currentConfig()).autoWrite, false);
  await eventually("enabled switch reflects the connected profile", () => ai.locator("#aiEnabled").isChecked());
  const connectedOff = await saveFixture("connectedOff");
  assert.equal(connectedOff.title, fixtures.connectedOff.title);
  assert.deepEqual((await review(connectedOff.id)).jobs, []);
  assert.deepEqual(model.requests.map(({ key }) => key), ["sample"]);
  console.log("PASS a single connect submission tests and activates AI, while new-save automation stays off by default");

  await ai.locator("#aiAutoOnSave").locator("..").click();
  await eventually("new-save AI opt-in with automatic writing", async () => {
    const config = await currentConfig();
    return config.autoOnSave && config.autoWrite;
  });
  assert.equal((await configureAI({ writingLanguage: "en", autoApply: true, bodyDomains: [], excludedDomains: [excludedHost] })).ok, true);

  await context.addCookies([
    { name: "leafmoor_smoke_session", value: "fictional-browser-login", url: articles.url("combined") }
  ]);
  const noCandidatesPage = await openFixture("noCandidates");
  await saveFromPanel(noCandidatesPage);
  await waitJob("noCandidates", ({ status }) => status === "written");
  assert.equal((await assertDraft("noCandidates")).projectId, null);
  assert.equal(seen("noCandidates").length, 1);
  assert.deepEqual(seen("noCandidates")[0].candidates, []);
  await noCandidatesPage.close();
  console.log("PASS default off, explicit writing opt-in and automatic writing without projects");

  const engineeringId = await createProject(project);
  const manualId = await createProject(manualProject);
  assert.equal((await configureAI({ autoOnSave: false, autoWrite: false })).ok, true);
  await smokeQuickWriting({ open, origin, panel, articles, model, saveFixture, item, seen, engineeringId, manualId });
  assert.equal((await configureAI({ autoOnSave: true, autoWrite: true })).ok, true);
  const combinedPage = await openFixture("combined");
  await saveFromPanel(combinedPage);
  await waitJob("combined", ({ status }) => status === "applied");
  const combined = await assertDraft("combined");
  assert.equal(combined.projectId, engineeringId);
  assert.equal(seen("combined").length, 1);
  assert.ok(seen("combined")[0].page.body.includes(bodyMarker("combined")));
  assert.ok(seen("combined")[0].candidates.some(({ name }) => name === project));
  await saveFromPanel(combinedPage);
  assert.equal((await matches("combined")).length, 1);
  assert.equal(seen("combined").length, 1);
  assert.equal((await assertDraft("combined")).projectId, engineeringId);
  await combinedPage.close();
  await library.locator("#searchInput").fill("OriginalSearchableMarker");
  await card(combined.id).waitFor();
  assert.match(await card(combined.id).innerText(), /Reliable services: combined/);
  assert.equal(await card(combined.id).locator(".ai-writing-badge").count(), 0);
  await edit(combined.id);
  await writingAction("compare").click();
  const newerTitle = "Newer release monitoring title from another view";
  assert.equal((await send(panel, "MUTATE_ITEMS", {
    operation: "update", ids: [combined.id], patch: { title: newerTitle }
  })).ok, true);
  await writingAction("restore", "title").click();
  assert.equal(await editorField("title").inputValue(), fixtures.combined.title);
  assert.equal((await item("combined")).title, newerTitle);
  await library.locator(".lod-ok").click();
  await eventually("stale restore feedback", async () =>
    /reopen|重新打开/i.test(await library.locator(".lod-writing-status").innerText()));
  assert.equal((await item("combined")).title, newerTitle);
  await library.locator(".lod-cancel").click();
  await edit(combined.id);
  await writingAction("compare").click();
  await writingAction("restore", "title").click();
  await library.locator(".lod-ok").click();
  await eventually("restored original title", async () => (await item("combined")).title === fixtures.combined.title);
  assert.equal((await item("combined")).description, draft("combined").description);
  await edit(combined.id);
  await editorField("title").fill("Handwritten release monitoring title");
  await library.locator(".lod-ok").click();
  await eventually("saved manually edited title", async () => (await item("combined")).titleEdited === true);
  const duplicate = await openFixture("combined", "?utm_source=smoke");
  await saveFromPanel(duplicate);
  assert.equal((await item("combined")).title, "Handwritten release monitoring title");
  assert.equal(seen("combined").length, 1);
  await duplicate.close();
  console.log("PASS combined writing and classification in one call, original-title search, field restore, and duplicate/manual-edit protection");

  assert.equal((await configure({ askFolderOnSingle: true })).ok, true);
  for (const [key, destination, destinationId] of [
    ["manualProject", manualProject, manualId],
    ["explicitInbox", "Inbox", null]
  ]) {
    const manualPage = await openFixture(key);
    const pendingManual = waitPicker();
    assert.equal((await saveFromPanel(manualPage)).pending, true);
    const picker = await pendingManual;
    await picker.locator(".lon-folder").filter({ hasText: destination }).click();
    await picker.locator(".lon-primary").click();
    await waitJob(key, ({ status }) => status === "written");
    assert.equal((await assertDraft(key)).projectId, destinationId);
    assert.equal(seen(key).length, 1);
    assert.deepEqual(seen(key)[0].candidates, []);
    await manualPage.close();
  }
  assert.equal((await configure({ askFolderOnSingle: false })).ok, true);

  assert.equal((await configureAI({ enabled: false })).ok, true);
  const manual = await saveFixture("manualPreview");
  assert.equal((await configureAI({ enabled: true, autoWrite: false })).ok, true);
  await library.locator("#searchInput").fill(fixtures.manualPreview.title);
  await edit(manual.id);
  assert.equal(seen("manualPreview").length, 0);
  await writingAction("preview").click();
  await writingAction("adopt", "title").waitFor();
  assert.equal(await writingAction("generate").count(), 0);
  assert.equal((await item("manualPreview")).title, fixtures.manualPreview.title);
  assert.equal((await item("manualPreview")).description, historicalDescription);
  assert.equal(seen("manualPreview").length, 1);
  assert.deepEqual(seen("manualPreview")[0].candidates, []);
  await writingAction("adopt", "title").click();
  assert.equal(await editorField("title").inputValue(), draft("manualPreview").title);
  assert.equal((await item("manualPreview")).title, fixtures.manualPreview.title);
  assert.equal((await item("manualPreview")).description, historicalDescription);
  await stopWorker(context, library, worker);
  await writingAction("adopt", "description").click();
  assert.equal((await item("manualPreview")).description, historicalDescription);
  await library.locator(".lod-ok").click();
  await eventually("saved the adopted title and summary together", async () =>
    (await item("manualPreview")).title === draft("manualPreview").title &&
    (await item("manualPreview")).description === draft("manualPreview").description);
  const activeWorker = await eventually("restarted MV3 worker", () => context.serviceWorkers().find((candidate) => candidate.url() === worker.url()));
  assert.equal((await item("manualPreview")).projectId, null);
  assert.equal(seen("manualPreview").length, 1);
  assert.ok((await review(manual.id)).jobs.some(job => job.source === "editor" && job.canUndoWriting));
  console.log("PASS writing-only for an explicit project or Inbox and staged editor adoption across an MV3 restart");

  // These old bookmarks have neither an article title nor a usable saved description.
  const sparseKeys = ["sparsePublic", "sparsePrivate"];
  const entries = sparseKeys.map((key) => ({
    id: key, title: fixtures[key].title, description: "暂无摘要", url: articles.url(key),
    source: publicHost, projectId: manualId, read: false
  }));
  await library.evaluate(async (entries) => {
    const { leafMoorItems } = await chrome.storage.local.get("leafMoorItems");
    await chrome.storage.local.set({ leafMoorItems: [...leafMoorItems, ...entries] });
  }, entries);
  assert.equal((await configureAI({ bodyDomains: [] })).ok, true);
  const pastedMarker = "PASTED-EXCERPT";
  for (const key of sparseKeys) {
    await library.locator("#searchInput").fill(articles.url(key));
    await edit(key);
    const status = library.locator(".lod-writing > .lod-writing-status");
    const attempts = () => articles.requests.filter((entry) => entry.key === key);
    assert.equal(attempts().length, 0);
    assert.equal(seen(key).length, 0);
    if (key === "sparsePrivate") {
      await writingAction("preview").click();
      await eventually("insufficient input is identified before any model call", async () =>
        /no model request|未向模型发送请求/i.test(await status.innerText()));
      assert.equal(attempts().length, 1);
      assert.equal(seen(key).length, 0);
      const excerptDetails = library.locator("details.lod-writing-consent");
      if ((await excerptDetails.getAttribute("open")) === null) {
        await excerptDetails.locator("summary").click();
      }
      await library.locator(".lod-writing-excerpt textarea").fill(`${pastedMarker} ${historicalDescription}`);
    }
    await writingAction("preview").click();
    await writingAction("adopt", "description").waitFor();
    assert.equal(seen(key).length, 1);
    assert.equal(attempts().length, 1);
    assert.equal(attempts()[0].cookie, undefined);
    assert.ok(seen(key)[0].page.body.includes(key === "sparsePublic" ? bodyMarker(key) : pastedMarker));
    assert.equal((await item(key)).title, fixtures[key].title);
    await writingAction("adopt-all").click();
    assert.equal((await item(key)).title, fixtures[key].title);
    await library.locator(".lod-ok").click();
    await eventually("old bookmark title and summary were saved", async () =>
      (await item(key)).title === draft(key).title && (await item(key)).description === draft(key).description);
    assert.equal((await item(key)).projectId, manualId);
  }
  assert.ok(!JSON.stringify(await store()).includes(pastedMarker));
  assert.equal((await currentConfig()).autoWrite, false);
  console.log("PASS old bookmarks with missing metadata can draft from a public page or a pasted excerpt with automatic writing off");

  await smokeClosedArticles({ library, context, origin, articles, model, configureAI, saveFixture, seen, item });
  assert.equal((await configureAI({ autoWrite: true })).ok, true);
  const openWindowPicker = async (page) => {
    const { windowId } = await tabInfo(page);
    const pending = waitPicker();
    // Invoke the real service worker's command entry, since browser shortcuts are outside the DOM.
    await activeWorker.evaluate((windowId) => handleCommand("save-all-tabs", { windowId }), windowId);
    return pending;
  };
  const batchPages = [];
  for (const key of batchKeys) batchPages.push(await openFixture(key));
  batchPages.push(await openFixture("batchA", "?utm_source=batch-smoke"));
  batchPages.push(await openFixture("combined"));
  const batch = await openWindowPicker(batchPages[0]);
  const beforeConfirm = model.requests.length;
  await batch.locator(".lon-alternative").click();
  assert.match(await batch.locator("#ai-batch-details").innerText(), /up to 3 requests\b.*(?:skip(?:s)? 2 duplicate|2 duplicate)/is);
  assert.equal(model.requests.length, beforeConfirm);
  assert.equal(await item("batchA"), undefined);
  await batch.locator("#ai-batch-cancel").click();
  await batch.locator(".lon-alternative").click();
  assert.equal(model.requests.length, beforeConfirm);
  await batch.locator("#ai-batch-accept").click();
  for (const key of batchKeys) {
    await waitJob(key, ({ status }) => status === "applied");
    assert.equal((await assertDraft(key)).projectId, engineeringId);
    assert.equal(seen(key).length, 1);
    assert.equal((await matches(key)).length, 1);
  }
  assert.equal(model.requests.length - beforeConfirm, 3);
  assert.equal(seen("combined").length, 1);
  await Promise.all(batchPages.map((page) => page.close()));
  console.log("PASS whole-window preview request cap, zero calls before confirmation, and duplicate suppression");

  const manualBatchPage = await openFixture("batchManual");
  const manualBatchDuplicate = await openFixture("batchManual", "?utm_source=writing-smoke");
  const manualBatch = await openWindowPicker(manualBatchPage);
  await manualBatch.locator(".lon-folder").filter({ hasText: manualProject }).click();
  await manualBatch.locator(".lon-writing").click();
  assert.match(await manualBatch.locator("#ai-batch-details").innerText(), /up to 1 request\b.*skip 1 duplicate/is);
  assert.equal(seen("batchManual").length, 0);
  await manualBatch.locator("#ai-batch-accept").click();
  await waitJob("batchManual", ({ status }) => status === "written");
  assert.equal((await assertDraft("batchManual")).projectId, manualId);
  assert.equal((await matches("batchManual")).length, 1);
  assert.equal(seen("batchManual").length, 1);
  assert.deepEqual(seen("batchManual")[0].candidates, []);
  await Promise.all([manualBatchPage.close(), manualBatchDuplicate.close()]);
  console.log("PASS whole-window writing-only keeps the selected project and uses one request per new URL");

  await smokeXPosts({ context, open, library, ai, model, configureAI, currentConfig, saveFromPanel, openWindowPicker, edit, writingAction, card, seen });
  assert.deepEqual(model.errors, []);
  assert.equal(seen("sample").length, 1);
  assert.equal(seen("connectedOff").length, 0);
  await smokeCombinedRetry({ open, origin, configureAI, saveFixture, item, seen, review, waitJob, engineeringId });
  assert.deepEqual(model.errors, []);
  assert.doesNotMatch(JSON.stringify(await store()), new RegExp(`${privateCanary}|${hiddenCanary}|fictional-browser-login|${modelKey}|ARTICLE-BODY-`, "i"));
}

async function smokeCombinedRetry({ open, origin, configureAI, saveFixture, item, seen, review, waitJob, engineeringId }) {
  assert.equal((await configureAI({ enabled: true, autoOnSave: false, autoApply: true, bodyMode: "all" })).ok, true);
  const first = await saveFixture("smartFirst");
  const failed = await saveFixture("smartRetry");
  const library = await open(origin + "/library.html");
  const find = selector => library.locator(selector);
  const choose = id => find(`.card[data-id="${id}"] .select-badge`).click();
  await find("#searchInput").fill("Engineering: Joint");
  await find(`.card[data-id="${first.id}"]`).waitFor();
  await find("#selectMode").click();
  await choose(first.id);

  // Delay only the reply. Changing to another page with the same count must invalidate the old confirmation.
  await library.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (...args) => {
      const reply = await original(...args);
      if (args[0]?.type === "AI_PREVIEW_QUICK_WRITE") {
        chrome.runtime.sendMessage = original;
        await new Promise(resolve => { globalThis.releaseOldPreview = resolve; });
      }
      return reply;
    };
  });
  await find("#bulkAIWrite").click();
  await library.waitForFunction(() => !!globalThis.releaseOldPreview);
  await choose(first.id);
  await choose(failed.id);
  await library.evaluate(() => releaseOldPreview());
  await eventually("old selection dismissed", () => find("#bulkAIWrite").isEnabled());
  assert.equal(await find(".lod-root:not([hidden])").count(), 0);
  assert.equal(seen("smartFirst").length + seen("smartRetry").length, 0);

  await choose(first.id);
  await find("#bulkAIWrite").click();
  await find('.ai-bulk-modes input[value="smart"]:checked').waitFor();
  await find(".lod-ok").click();
  const written = await waitJob("smartFirst", job => job.status === "applied");
  await waitJob("smartRetry", job => job.status === "failed");
  assert.equal((await item("smartFirst")).projectId, engineeringId);
  assert.equal((await item("smartFirst")).title, draft("smartFirst").title);
  assert.deepEqual(new Set(written.undoFields), new Set(["title", "description", "projectId"]));
  assert.equal(seen("smartFirst").length, 1);
  assert.equal(seen("smartRetry").length, 1);
  const failedCard = find(`.card[data-id="${failed.id}"]`);
  const badge = failedCard.locator('.ai-quick-write[data-ai-phase="failed"]');
  await badge.locator(".ai-card-feedback").waitFor();
  await badge.scrollIntoViewIfNeeded();
  await library.mouse.move(0, 0);
  const resting = await badge.boundingBox();
  await badge.hover();
  assert.deepEqual(await badge.boundingBox(), resting, "retry stays put when edit and delete appear");
  assert.ok(await badge.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const label = button.querySelector(".ai-card-feedback").getBoundingClientRect();
    const target = document.elementFromPoint(label.x + label.width / 2, label.y + label.height / 2);
    // The reading bookmark reserves the left edge, so its secondary controls sit below the badge.
    const others = [...button.closest(".card").querySelectorAll(".edit,.delete")];
    return target?.closest("button") === button && others.length === 2 && others.every(el => {
      const rect = el.getBoundingClientRect();
      const separate = rect.right < bounds.left || rect.top > bounds.bottom;
      return separate && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest("button") === el;
    });
  }), "the retry label and icon share one unobstructed button");
  await find("#openAIReview").click();
  await find("#aiReviewPending").click();
  await find(`[data-ai-focus="${written.batchId}-retry"]`).click();
  await find(".ai-bulk-budget").waitFor();
  assert.match(await find(".ai-bulk-budget").innerText(), /up to 1 model request|最多调用模型\s*1\s*次/i);
  assert.equal(seen("smartRetry").length, 1);
  await find(".lod-ok").click();
  await waitJob("smartRetry", job => job.status === "applied");
  assert.equal(seen("smartFirst").length, 1);
  assert.equal(seen("smartRetry").length, 2);

  // A field-level undo must leave the other field and the project in place.
  await find("#aiReviewHistory").click();
  const section = find(`[data-ai-batch="${written.batchId}"]`);
  const group = section.locator(":scope > details");
  if (!await group.evaluate(el => el.open)) await group.locator(":scope > summary").click();
  const fields = section.locator(`[data-disclosure="${written.id}-fields"]`);
  await fields.locator("summary").click();
  await fields.locator(`[data-ai-focus="${written.id}-undo-title"]`).click();
  await eventually("restore only the original title", async () => (await item("smartFirst")).title === first.title);
  assert.equal((await item("smartFirst")).description, draft("smartFirst").description);
  assert.equal((await item("smartFirst")).projectId, engineeringId);
  const remaining = (await review(first.id)).jobs.find(job => job.id === written.id);
  assert.deepEqual(new Set(remaining.undoFields), new Set(["description", "projectId"]));
  await library.close();
  console.log("PASS changed selection, combined smart request, selective batch retry, and independent title undo");
}

async function smokeQuickWriting({ open, origin, panel, articles, model, saveFixture, item, seen, engineeringId, manualId }) {
  let library = await open(`${origin}/library.html`);
  const beforeSaving = model.requests.length;
  const batchProjects = {
    quickBatchTitle: engineeringId, quickBatchSummary: manualId, quickBatchMove: engineeringId,
    quickBatchProtected: manualId, quickBatchSparse: manualId
  };
  const batch = Object.keys(batchProjects);
  const written = ["quickBatchTitle", "quickBatchSummary", "quickBatchMove"];
  const saved = { defaultOff: await item("defaultOff"), quickPanel: await saveFixture("quickPanel") };
  for (const key of batch.filter((key) => key !== "quickBatchSparse")) saved[key] = await saveFixture(key);
  saved.quickBatchSparse = {
    id: "quickBatchSparse", title: fixtures.quickBatchSparse.title, description: "暂无摘要",
    url: articles.url("quickBatchSparse"), source: publicHost, projectId: manualId, status: "unread", savedAt: Date.now()
  };
  await library.evaluate(async (entry) => {
    const { leafMoorItems } = await chrome.storage.local.get("leafMoorItems");
    await chrome.storage.local.set({ leafMoorItems: [...leafMoorItems, entry] });
  }, saved.quickBatchSparse);
  for (const [key, projectId] of Object.entries({ defaultOff: engineeringId, quickPanel: manualId, ...batchProjects })) {
    if (saved[key].projectId === projectId) continue;
    const result = await send(library, "MUTATE_ITEMS", { operation: "update", ids: [saved[key].id], patch: { projectId } });
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  assert.equal(model.requests.length, beforeSaving);

  const libraryCard = (key) => library.locator(`.card[data-id="${saved[key].id}"]`);
  const projectView = (id) => library.locator(`.project-nav[data-project="${id}"]`).click();
  const search = (text) => library.locator("#searchInput").fill(text);
  const editor = (page) => page.locator(".lod-root");
  const editFields = async (page, card, fields) => {
    await card.locator(".edit").press("Enter");
    for (const [field, value] of Object.entries(fields)) await editor(page).locator(`[data-field="${field}"]`).fill(value);
    await editor(page).locator(".lod-ok").click();
    await editor(page).waitFor({ state: "hidden" });
  };
  const waitFields = (key, expected) => eventually(`stored fields for ${key}`, async () => {
    const current = await item(key);
    return current && Object.entries(expected).every(([field, value]) => current[field] === value);
  }, 12000);
  const articleCard = panel.locator(`.item[data-id="${saved.quickPanel.id}"]`);
  const quickWrite = async (page, card, key, projectId, expected = draft(key)) => {
    const action = card.locator(".ai-quick-write");
    const before = seen(key).length;
    await card.hover();
    assert.match(await action.getAttribute("aria-label"), /draft|rewrite|拟写|重写|拟标题/i);
    await action.click();
    await waitFields(key, { ...expected, projectId });
    if (await action.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)) {
      await page.mouse.move(0, 0);
      await eventually("the writing shortcut hides when the mouse leaves", () =>
        action.evaluate((element) => getComputedStyle(element).opacity === "0" && getComputedStyle(element).pointerEvents === "none"));
      if (page === panel) {
        await eventually("the side panel date returns", () =>
          card.locator(".meta time").evaluate((element) => getComputedStyle(element).opacity === "1"));
      }
    }
    assert.equal(await editor(page).isVisible(), false);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(seen(key).length, before + 1);
    assert.deepEqual(seen(key).at(-1).candidates, []);
  };

  await projectView(engineeringId);
  const firstCard = libraryCard("defaultOff");
  await firstCard.waitFor();
  assert.equal(await firstCard.locator(".ai-card-actions, .ai-undo-write, .ai-writing-badge").count(), 0);
  const firstAction = firstCard.locator(".ai-quick-write");
  await library.mouse.move(0, 0);
  assert.ok(await firstAction.evaluate(button => {
    const card = button.closest(".card").getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    return Math.abs(card.right - bounds.right - 11) <= 1 && Math.abs(bounds.top - card.top - 11) <= 1;
  }), "the AI action is anchored to the top right of the cover");
  if (await firstAction.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)) {
    assert.equal(await firstAction.evaluate((element) => getComputedStyle(element).opacity), "0");
    await firstCard.locator(".edit").press("Tab");
    assert.equal(await firstAction.evaluate((element) => element.matches(":focus-visible")), true);
    assert.equal(await firstAction.evaluate((element) => getComputedStyle(element).opacity), "1");
  }
  await quickWrite(library, firstCard, "defaultOff", engineeringId);
  await quickWrite(library, firstCard, "defaultOff", engineeringId, revisedDraft);
  const review = (fields) => send(library, "AI_REVIEW_STATE", fields);
  const latestBatch = async () => (await review({ summaryOnly: true })).latestWritingBatch;
  const rewritten = await eventually("latest rewrite appears in history", async () => {
    const { latestWritingBatch, jobs } = await review();
    return jobs?.find(({ batchId, canUndoWriting }) => batchId === latestWritingBatch?.id && canUndoWriting);
  });
  assert.equal(await firstCard.locator(".ai-card-actions, .ai-undo-write, .ai-writing-badge").count(), 0);
  await panel.setViewportSize({ width: 420, height: 800 });
  await panel.locator("#searchInput").fill(fixtures.quickPanel.title);
  await quickWrite(panel, articleCard, "quickPanel", manualId);
  const newerTitle = "My reviewed title after AI writing";
  await editFields(library, firstCard, { title: newerTitle });
  await library.locator("#openAIReview").click();
  await library.locator("#aiReviewHistory").click();
  await library.locator(`#aiReviewDialog [data-ai-focus="${rewritten.id}-undo-writing"]`).click();
  await waitFields("defaultOff", { title: newerTitle, description: draft("defaultOff").description, projectId: engineeringId });
  await library.locator("#closeAIReview").click();
  const undoInEditor = async () => {
    await articleCard.locator(".edit").press("Enter");
    await editor(panel).locator('[data-writing-action="compare"]').click();
    await editor(panel).locator('[data-writing-action="undo"]').click();
    await editor(panel).locator(".lod-cancel").click();
  };
  await undoInEditor();
  await waitFields("quickPanel", { title: fixtures.quickPanel.title, description: saved.quickPanel.description, projectId: manualId });
  console.log("PASS compact one-click drafting, redrafting and history undo to the prior version while preserving newer edits");

  await panel.setViewportSize({ width: 360, height: 800 });
  await panel.locator("#searchInput").fill(articles.url("quickPanel"));
  const oldManuscript = { title: "My first on-call notes", description: "First draft of my recovery notes." };
  const manuscript = { title: fixtures.quickPanel.manualTitle,
    description: "My final rotation notes.\nCompare the recovery logs with the previous shift." };
  await editFields(panel, articleCard, oldManuscript);
  await editFields(panel, articleCard, manuscript);
  assert.equal(await articleCard.locator("input.ai-overwrite-handwritten").count(), 0);
  const singleBefore = seen("quickPanel").length;
  const openOverride = async () => {
    await panel.bringToFront();
    await articleCard.locator(".open-item").click({ button: "right" });
    await panel.locator(".folder-menu").getByRole("menuitem", { name: /AI actions|AI 操作/ }).click();
    const menu = panel.locator(".ai-quick-menu");
    await menu.waitFor();
    const allow = menu.getByRole("checkbox");
    assert.equal(await allow.isChecked(), false);
    return allow;
  };
  const cardOverride = await openOverride();
  await cardOverride.check();
  assert.equal(seen("quickPanel").length, singleBefore);
  await panel.locator(".ai-quick-menu").getByRole("button", { name: /Draft title and summary only|仅拟写标题和摘要/ }).click();
  await waitFields("quickPanel", draft("quickPanel"));
  assert.equal(await editor(panel).isVisible(), false);
  assert.equal(seen("quickPanel").length, singleBefore + 1);
  await panel.reload();
  await panel.locator("#searchInput").fill(articles.url("quickPanel"));
  await undoInEditor();
  await waitFields("quickPanel", { ...manuscript, titleEdited: true, descriptionEdited: true, projectId: manualId });
  assert.equal((await item("quickPanel")).aiWriting.title.original, fixtures.quickPanel.title);
  await openOverride();
  await panel.keyboard.press("Escape");
  assert.equal(await panel.locator(".ai-quick-menu").count(), 0);
  console.log("PASS explicit overwrite in the side-panel AI menu and undo to the latest handwritten version after reload");

  await search("quickbatch");
  const manualTitle = fixtures.quickBatchTitle.manualTitle;
  const manualSummary = "My own summary records the results of the scheduled failover exercise and the remaining follow-up work for the operations team.";
  const protectedFields = { title: fixtures.quickBatchProtected.manualTitle, description: "My own summary about team annotations" };
  await editFields(library, libraryCard("quickBatchTitle"), { title: manualTitle });
  await editFields(library, libraryCard("quickBatchSummary"), { description: manualSummary });
  await editFields(library, libraryCard("quickBatchProtected"), protectedFields);
  await waitFields("quickBatchTitle", { title: manualTitle, titleEdited: true });
  await waitFields("quickBatchSummary", { description: manualSummary, descriptionEdited: true });
  await waitFields("quickBatchProtected", { ...protectedFields, titleEdited: true, descriptionEdited: true });

  const beforeBatch = (await latestBatch()).id;
  const before = model.requests.length;
  await library.locator("#selectMode").click();
  for (const key of batch) {
    await libraryCard(key).locator(".select-badge").click();
    assert.equal(await libraryCard(key).locator(".select-check").isChecked(), true);
  }
  const bulkWrite = library.locator("#bulkAIWrite");
  const dialog = editor(library);
  await bulkWrite.click();
  await dialog.waitFor();
  const requestCount = () => dialog.locator(".ai-bulk-budget").innerText();
  assert.match(await requestCount(), /up to 4 model requests|最多调用模型\s*4\s*次/i);
  const batchOverride = () => dialog.locator('input[data-field="overwriteHandwritten"]');
  assert.equal(await batchOverride().isChecked(), false);
  await batchOverride().check();
  assert.match(await requestCount(), /up to 5 model requests|最多调用模型\s*5\s*次/i);
  assert.equal(model.requests.length, before);
  await dialog.locator(".lod-cancel").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(model.requests.length, before);
  assert.equal((await latestBatch()).id, beforeBatch);
  await bulkWrite.click();
  await dialog.waitFor();
  assert.equal(await batchOverride().isChecked(), false);
  assert.match(await requestCount(), /up to 4 model requests|最多调用模型\s*4\s*次/i);

  const release = model.hold("quickBatchMove");
  const progress = () => library.locator("#aiWritingProgress");
  const history = () => library.locator("#aiReviewDialog");
  const reopen = async () => {
    await library.close();
    library = await open(`${origin}/library.html`);
    await library.locator("#openAIReview").waitFor();
  };
  let running;
  try {
    await dialog.locator(".lod-ok").click();
    await dialog.waitFor({ state: "hidden" });
    await eventually("the selected page reaches the local provider", () => seen("quickBatchMove").length);
    await reopen();
    running = await latestBatch();
    assert.equal(running.kind, "writing");
    assert.notEqual(running.id, beforeBatch);
    assert.ok(running.running > 0 && running.done < running.total, JSON.stringify(running));
    await progress().waitFor();
    assert.match(await progress().innerText(), new RegExp(`\\d+/${running.total}\\b`));
    await library.locator("#openAIReview").click();
    await history().waitFor();
    await library.locator("#closeAIReview").click();
  } finally {
    release();
  }

  const completed = await eventually("finished persisted writing batch", async () => {
    const result = await latestBatch();
    return result?.id === running.id && result.done === result.total && !result.queued && !result.running && result;
  }, 12000);
  assert.equal(completed.applied, written.length);
  assert.equal(completed.skipped, 2);
  assert.equal(completed.failed, 0);
  await reopen();
  assert.equal(await progress().isVisible(), false, "completed progress must not stay on the browsing page after reopening");
  const requests = () => model.requests.slice(before).map(({ key }) => key).sort();
  assert.deepEqual(requests(), [...written].sort());
  const instructions = (key) => model.requests.slice(before).find((request) => request.key === key).instructions;
  assert.match(instructions("quickBatchTitle"), /^Write a bookmark summary\./);
  assert.match(instructions("quickBatchSummary"), /^Write a bookmark title\./);
  assert.match(instructions("quickBatchMove"), /^Write a bookmark title and summary\./);
  for (const key of written) assert.deepEqual(seen(key)[0].candidates, []);
  await waitFields("quickBatchTitle", { title: manualTitle, description: draft("quickBatchTitle").description, projectId: engineeringId });
  await waitFields("quickBatchSummary", { title: draft("quickBatchSummary").title, description: manualSummary, projectId: manualId });
  await waitFields("quickBatchMove", { ...draft("quickBatchMove"), projectId: engineeringId });
  await waitFields("quickBatchProtected", { ...protectedFields, projectId: manualId });
  await waitFields("quickBatchSparse", { title: fixtures.quickBatchSparse.title, description: "暂无摘要", projectId: manualId });
  const { jobs } = await review({ itemId: saved.quickBatchSparse.id });
  const sparseJob = jobs.find(({ batchId }) => batchId === completed.id);
  assert.equal(sparseJob?.code, "NO_WRITING_EVIDENCE");

  await search("quickbatch");
  const summaryCard = libraryCard("quickBatchSummary");
  await editFields(library, summaryCard, { title: "An intervening manual failover title" });
  await waitFields("quickBatchSummary", { title: "An intervening manual failover title" });
  await editFields(library, summaryCard, { title: draft("quickBatchSummary").title });
  await waitFields("quickBatchSummary", { title: draft("quickBatchSummary").title, titleEdited: true });
  await libraryCard("quickBatchMove").locator(".project-select").click();
  await library.locator(".lon-folder").filter({ hasText: manualProject }).click();
  await library.locator("#leafmoor-folder-picker").waitFor({ state: "detached" });
  await waitFields("quickBatchMove", { projectId: manualId });

  await library.locator("#openAIReview").click();
  await history().waitFor();
  await library.locator("#aiReviewPending").click();
  await history().locator(`[data-ai-focus="${sparseJob.id}-edit"]`).waitFor();
  await history().locator(`[data-ai-focus="${completed.id}-undo-writing"]`).click();
  await waitFields("quickBatchTitle", { title: manualTitle, description: saved.quickBatchTitle.description, projectId: engineeringId });
  await waitFields("quickBatchSummary", { title: draft("quickBatchSummary").title, description: manualSummary, projectId: manualId });
  await waitFields("quickBatchMove", { title: fixtures.quickBatchMove.title, description: saved.quickBatchMove.description, projectId: manualId });
  await eventually("no eligible fields remain to undo", async () =>
    (await review()).latestWritingBatch?.canUndoWriting === false);
  assert.deepEqual(requests(), [...written].sort());
  assert.equal(seen("defaultOff").length, 2);
  assert.equal(seen("quickPanel").length, singleBefore + 1);
  console.log("PASS cross-project selection, one bulk confirmation, cancellation, persisted progress, request bounds and undo after a move or intervening edits");

  await library.locator("#closeAIReview").click();
  await search("quickbatch");
  const logNotes = "My pre-batch checklist.\nKeep the production and staging log searches separate.";
  await editFields(library, libraryCard("quickBatchTitle"), { description: logNotes });
  await waitFields("quickBatchTitle", { title: manualTitle, description: logNotes, descriptionEdited: true });
  const batchBefore = model.requests.length;
  await library.locator("#selectMode").click();
  for (const key of ["quickBatchTitle", "quickBatchProtected"]) await libraryCard(key).locator(".select-badge").click();
  await library.locator("#bulkAIWrite").click();
  const confirmation = editor(library);
  await confirmation.waitFor();
  const includeHandwritten = confirmation.locator('input[data-field="overwriteHandwritten"]');
  assert.equal(await includeHandwritten.isChecked(), false);
  assert.equal(await confirmation.locator(".lod-ok").isDisabled(), true);
  await includeHandwritten.check();
  assert.match(await confirmation.locator(".ai-bulk-budget").innerText(), /up to 2 model requests|最多调用模型\s*2\s*次/i);
  assert.equal(model.requests.length, batchBefore);
  const laterTitle = "A handwritten title saved during the request";
  const laterSummary = "A handwritten summary saved after the result appeared.";
  const releaseOverride = model.hold("quickBatchTitle");
  try {
    await confirmation.locator(".lod-ok").click();
    await confirmation.waitFor({ state: "hidden" });
    await eventually("confirmed override reached the model", () => model.requests.slice(batchBefore).some(r => r.key === "quickBatchTitle"));
    await editFields(library, libraryCard("quickBatchTitle"), { title: laterTitle });
  } finally {
    releaseOverride();
  }
  await waitFields("quickBatchTitle", { title: laterTitle, description: draft("quickBatchTitle").description });
  await waitFields("quickBatchProtected", draft("quickBatchProtected"));
  await editFields(library, libraryCard("quickBatchProtected"), { description: laterSummary });
  await reopen();
  const overrideBatch = await latestBatch();
  await library.locator("#openAIReview").click();
  await library.locator("#aiReviewHistory").click();
  await history().locator(`[data-ai-focus="${overrideBatch.id}-undo-writing"]`).click();
  await waitFields("quickBatchTitle", { title: laterTitle, description: logNotes, titleEdited: true, descriptionEdited: true });
  await waitFields("quickBatchProtected", { title: protectedFields.title, description: laterSummary, titleEdited: true, descriptionEdited: true });
  assert.deepEqual(model.requests.slice(batchBefore).map(r => r.key).sort(), ["quickBatchProtected", "quickBatchTitle"]);
  await library.close();
  console.log("PASS a handwriting-only batch confirms once and undo restores each overwritten manuscript while keeping newer manual edits");
}

async function smokeClosedArticles({ library, context, origin, articles, model, configureAI, saveFixture, seen, item }) {
  assert.equal((await configureAI({ enabled: false, bodyDomains: [] })).ok, true);
  for (const key of ["publicClosed", "privateClosed", "excluded"]) await saveFixture(key);
  assert.ok(articles.requests.some(({ key, cookie }) => key === "privateClosed" && cookie?.includes(sessionCookie)));
  assert.equal((await configureAI({ enabled: true, autoWrite: true })).ok, true);
  const client = await context.browser().newBrowserCDPSession();
  const targets = new Set();
  try {
    const inspect = ({ targetInfo: { url } }) => {
      if (url.startsWith(origin)) targets.add(url);
    };
    client.on("Target.targetCreated", inspect);
    client.on("Target.targetInfoChanged", inspect);
    await client.send("Target.setDiscoverTargets", { discover: true });
    const requestCount = articles.requests.length;
    const preview = async (key) => {
      const { id: itemId } = await item(key);
      const expected = await library.evaluate(async (id) => {
        const { leafMoorItems, leafMoorCollectionGeneration } = await chrome.storage.local.get(["leafMoorItems", "leafMoorCollectionGeneration"]);
        const page = leafMoorItems.find((entry) => entry.id === id);
        return {
          url: page.url, source: page.source, kind: page.kind, savedAt: page.savedAt,
          ...window.LeafMoorWriting.snapshot(page), generation: leafMoorCollectionGeneration ?? 0
        };
      }, itemId);
      return send(library, "AI_WRITE_PREVIEW", { itemId, expected });
    };
    const staleResult = await send(library, "AI_WRITE_PREVIEW", { itemId: (await item("publicClosed")).id });
    assert.deepEqual(staleResult, { success: false, code: "STALE" });
    assert.equal(seen("publicClosed").length, 0);
    const publicResult = await preview("publicClosed");
    assert.equal(publicResult.success, true, JSON.stringify(publicResult));
    assert.deepEqual(publicResult.draft, draft("publicClosed"));
    assert.equal((await item("publicClosed")).title, fixtures.publicClosed.title);
    assert.equal(seen("publicClosed").length, 1);
    assert.ok(seen("publicClosed")[0].page.body.includes(bodyMarker("publicClosed")));
    const privateResult = await preview("privateClosed");
    assert.equal(privateResult.success, true, JSON.stringify(privateResult));
    assert.deepEqual(privateResult.draft, draft("privateClosed"));
    assert.equal(seen("privateClosed").length, 1);
    assert.equal(seen("privateClosed")[0].page.summary, fixtures.privateClosed.description);
    assert.ok(!seen("privateClosed")[0].page.body);
    const excludedResult = await preview("excluded");
    assert.equal(excludedResult.success, false, JSON.stringify(excludedResult));
    assert.equal(seen("excluded").length, 0);
    const anonymous = articles.requests.slice(requestCount).filter(({ key }) => key !== "favicon.ico");
    assert.deepEqual(anonymous.map(({ key }) => key), ["publicClosed", "privateClosed"]);
    for (const { cookie, authorization, referer, destination } of anonymous) {
      assert.equal(cookie, undefined);
      assert.equal(authorization, undefined);
      assert.equal(referer, undefined);
      assert.notEqual(destination, "document");
    }
    await eventually("native offscreen article parser target", () => [...targets].some((url) => /offscreen/i.test(url)));
    assert.equal(model.requests.filter(({ key }) => key === "publicClosed" || key === "privateClosed" || key === "excluded").length, 2);
  } finally {
    await client.detach();
  }
  console.log("PASS anonymous fetch after tab closure, saved-summary fallback for authenticated pages, and site exclusion");
}

async function smokeXPosts({ context, open, library, ai, model, configureAI, currentConfig, saveFromPanel, openWindowPicker, edit, writingAction, card, seen }) {
  const lookups = await routeXPosts(context);
  await context.addCookies([{ name: "leafmoor_smoke_session", value: "fictional-browser-login", url: "https://publish.x.com" }]);
  const item = (key) => library.evaluate(async (url) => {
    const { leafMoorItems } = await chrome.storage.local.get("leafMoorItems");
    return leafMoorItems.find((item) => item.url?.split("?")[0] === url.split("?")[0]);
  }, xUrl(key));
  const saved = (key) => eventually(`saved X item ${key}`, () => item(key));
  const cardFor = async (key) => card((await saved(key)).id);
  const waitFields = (key, expected) => eventually(`drafted or restored ${key}`, async () => {
    const entry = await item(key);
    return Object.entries(expected).every(([field, value]) => entry?.[field] === value);
  }, 12000);
  const search = (text) => library.locator("#searchInput").fill(text);
  const closeEditor = () => library.locator(".lod-cancel").click();
  const count = () => model.requests.length;
  const baseline = count();
  const verifySnapshot = async (key, source) => {
    const snapshot = await eventually(`X snapshot ${key}`, async () => (await item(key))?.xPost, 12000);
    assert.equal(snapshot.id, xPosts[key].id);
    assert.equal(snapshot.source, source);
    assert.equal(snapshot.text, xPosts[key].text);
    assert.ok(snapshot.author.includes(xAuthor));
    assert.match(snapshot.publishedAt, /^2025-05-29/);
    assert.equal(snapshot.quote?.text, xPosts[key].quote);
    assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(`${xReply}|${xHidden}`));
    return snapshot;
  };

  await library.locator('.project-nav[data-project="all"]').click();
  await search(xAuthor);
  assert.equal((await configureAI({ enabled: false, autoOnSave: false, autoWrite: false, bodyDomains: [] })).ok, true);
  const post = await open(xUrl("xSaved"));
  const collected = await saveFromPanel(post);
  assert.equal(collected.pending, undefined);
  await verifySnapshot("xSaved", "local");
  await post.close();
  const windowPost = await open(xUrl("xWindow"));
  const picker = await openWindowPicker(windowPost);
  await picker.locator(".lon-primary").click();
  await verifySnapshot("xWindow", "local");
  await windowPost.close();
  assert.equal(count(), baseline);
  assert.equal(lookups.length, 0);
  await edit((await saved("xSaved")).id);
  await library.locator(".lod-x-post details > summary").click();
  assert.equal(await library.locator(".lod-x-post-content > .lod-x-post-body").innerText(), xPosts.xSaved.text);
  assert.match(await library.locator(".lod-x-post").innerText(), /quoted_fixture|Quoted Fixture/);
  assert.match(await library.locator(".lod-x-post").innerText(), /The team updated the migration guide/);
  await closeEditor();
  assert.doesNotMatch((await item("xSaved")).description, /The backup restored every document/);
  console.log("PASS single and whole-window X saves retain their own short post snapshots while AI is disabled, with the quote available after closure");

  const historyKeys = ["xLocalHistory", "xPublicHistory", "xUnavailable", "xAutoHistory", "xEditorHistory"];
  await library.evaluate(async (entries) => {
    const { leafMoorItems } = await chrome.storage.local.get("leafMoorItems");
    await chrome.storage.local.set({ leafMoorItems: [...leafMoorItems, ...entries] });
  }, historyKeys.map((key) => ({ id: key, url: xUrl(key), title: "X", description: "", source: xPosts[key].host || "x.com",
    projectId: null, status: "unread", read: false, savedAt: Date.now() })));
  const localHistory = await open(xUrl("xLocalHistory"));
  await library.locator("#selectMode").click();
  for (const key of historyKeys.slice(0, 3)) await (await cardFor(key)).locator(".select-badge").click();
  await library.locator("#bulkFillXPost").click();
  await verifySnapshot("xPublicHistory", "public");
  await verifySnapshot("xLocalHistory", "local");
  await eventually("unavailable X post lookup completed", () => lookups.some(({ key }) => key === "xUnavailable"));
  await eventually("bulk X backfill reports two saved and one skipped", async () =>
    /Saved text for 2 X posts, skipped 1|已补全 2 条 X 原文，跳过 1 条/.test(await library.locator("#toast").innerText()));
  assert.equal((await item("xUnavailable")).xPost, undefined);
  assert.equal((await item("xAutoHistory")).xPost, undefined);
  assert.equal(count(), baseline);
  await localHistory.close();
  if (await library.locator("#selectMode").getAttribute("aria-pressed") === "true") {
    await library.locator("#selectMode").click();
  }
  await edit((await saved("xEditorHistory")).id);
  await writingAction("fill-x-post").click();
  await verifySnapshot("xEditorHistory", "public");
  await library.locator(".lod-x-post details[open]").waitFor();
  assert.equal(await library.locator(".lod-x-post-content > .lod-x-post-body").innerText(), xPosts.xEditorHistory.text);
  assert.equal(count(), baseline);
  await closeEditor();
  console.log("PASS bulk X backfill reads an open legacy Twitter tab and fetches a closed public post while skipping an unavailable post, with zero model calls");

  assert.equal((await configureAI({ enabled: true })).ok, true);
  assert.equal((await currentConfig()).bodyMode, "all");

  // A limited list applies only to the actual hostname of a saved post.
  await ai.reload();
  const limitBodySites = ai.locator("#aiLimitBodySites");
  if (!await ai.locator("#aiAdvanced").evaluate(element => element.open)) {
    await ai.locator("#aiAdvanced > summary").click();
  }
  assert.equal(await limitBodySites.isChecked(), false);
  await limitBodySites.check();
  await ai.locator("#aiBodyDomains").fill("x.com");
  await ai.locator("#aiSitesForm button[type=submit]").click();
  await eventually("the optional site list saved", async () => {
    const { bodyMode, bodyDomains } = await currentConfig();
    return bodyMode === "listed" && bodyDomains.join() === "x.com";
  });
  await edit((await saved("xWindow")).id);
  await writingAction("preview").click();
  await eventually("unauthorized local X snapshot is not sent", async () =>
    /no model request|未请求模型/i.test(await library.locator(".lod-writing > .lod-writing-status").innerText()));
  assert.equal(count(), baseline);
  await closeEditor();
  await ai.evaluate(() => new Promise((resolve, reject) => {
    const openConfig = indexedDB.open("LeafMoorAI", 1);
    openConfig.onerror = () => reject(openConfig.error);
    openConfig.onsuccess = () => {
      const database = openConfig.result;
      const tx = database.transaction("configuration", "readwrite");
      const config = tx.objectStore("configuration");
      const read = config.get("current");
      read.onsuccess = () => {
        const old = read.result;
        delete old.bodyMode;
        config.put(old, "current");
      };
      tx.oncomplete = () => { database.close(); resolve(); };
      tx.onabort = () => { database.close(); reject(tx.error); };
    };
  }));
  assert.equal((await currentConfig()).bodyMode, "all", "older configurations also use selected content by default");

  await edit((await saved("xEditorHistory")).id);
  await library.locator(".lod-x-post details > summary").click();
  await writingAction("use-x-post").click();
  const excerpt = library.locator(".lod-writing-excerpt textarea");
  assert.match(await excerpt.inputValue(), /The museum extended its opening hours/);
  await excerpt.fill("My own excerpt that should stay in place.");
  assert.equal(await writingAction("use-x-post").isDisabled(), true);
  assert.equal(await excerpt.inputValue(), "My own excerpt that should stay in place.");
  assert.equal(count(), baseline);
  await closeEditor();

  const original = await saved("xSaved");
  await (await cardFor("xSaved")).hover();
  await (await cardFor("xSaved")).locator(".ai-quick-write").click();
  await waitFields("xSaved", draft("xSaved"));
  const [sent] = seen("xSaved");
  assert.ok(sent.page.body.includes(xPosts.xSaved.quote));
  assert.match(sent.page.body, /quoted post/i);
  assert.doesNotMatch(sent.page.body, new RegExp(`${xHidden}|${xReply}`));
  assert.doesNotMatch(sent.page.body, /Author:|Published:|2025-05-29/);
  assert.equal(seen("xSaved").length, 1);
  const review = (fields = {}) => send(library, "AI_REVIEW_STATE", fields);
  const xJob = await eventually("X post undo is available from writing history", async () => {
    const { jobs } = await review({ itemId: original.id });
    return jobs?.find(({ canUndoWriting }) => canUndoWriting);
  });
  await library.locator("#openAIReview").click();
  await library.locator("#aiReviewHistory").click();
  await library.locator(`#aiReviewDialog [data-ai-focus="${xJob.id}-undo-writing"]`).click();
  await library.locator("#closeAIReview").click();
  await waitFields("xSaved", { title: original.title, description: original.description });
  await verifySnapshot("xSaved", "local");

  const batch = ["xLocalHistory", "xPublicHistory", "xAutoHistory"];
  const beforeBatch = count();
  const batchOriginals = await Promise.all(batch.map(saved));
  await library.locator("#selectMode").click();
  for (const key of batch) await (await cardFor(key)).locator(".select-badge").click();
  await library.locator("#bulkAIWrite").click();
  const confirmation = library.locator(".lod-root");
  await eventually("a single batch confirmation lists three posts", async () =>
    await confirmation.isVisible() && /up to 3 model requests|最多调用模型\s*3\s*次/i.test(await confirmation.locator(".ai-bulk-budget").innerText()));
  assert.equal(count(), beforeBatch);
  assert.equal((await item("xAutoHistory")).xPost, undefined);
  await confirmation.locator(".lod-ok").click();
  await confirmation.waitFor({ state: "hidden" });
  for (const key of batch) {
    await waitFields(key, draft(key));
    assert.equal(seen(key).length, 1);
    assert.ok(seen(key)[0].candidates.some(candidate => candidate.name === project),
      "smart organization sends project choices in the same request for Inbox posts");
  }
  await verifySnapshot("xAutoHistory", "public");
  assert.ok(seen("xLocalHistory")[0].page.body.includes(xPosts.xLocalHistory.text));
  const { latestWritingBatch } = await review({ summaryOnly: true });
  await library.locator("#openAIReview").click();
  await library.locator("#aiReviewHistory").click();
  await library.locator(`#aiReviewDialog [data-ai-focus="${latestWritingBatch.id}-undo-writing"]`).click();
  for (const [index, key] of batch.entries()) {
    const { title, description } = batchOriginals[index];
    await waitFields(key, { title, description });
    await verifySnapshot(key, key === "xLocalHistory" ? "local" : "public");
  }
  assert.deepEqual(lookups.map(({ key }) => key).sort(), ["xAutoHistory", "xEditorHistory", "xPublicHistory", "xUnavailable", "xWindow"]);
  for (const lookup of lookups) {
    const { cookie, authorization, referer, worker, params, target } = lookup;
    assert.deepEqual(params, { url: target, omit_script: "true", hide_thread: "true", dnt: "true" });
    assert.equal(cookie, undefined);
    assert.equal(authorization, undefined);
    assert.equal(referer, undefined);
    assert.equal(worker, true);
  }
  assert.equal(count(), baseline + 4);
  console.log("PASS closed short X posts use saved content by default for older settings, honor an optional site list, and support batch drafts with undo");
}

async function run() {
  const [, , archive, browser = "msedge"] = process.argv;
  if (!archive) throw new Error("Usage: node tests/ai-writing-browser-smoke.cjs <release.zip> [msedge | chrome | path/to/chrome-for-testing]");
  const tempRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tempRoot, "leafmoor-writing-browser-"));
  const extension = path.join(temp, "extension");
  let articles;
  let model;
  let session;
  try {
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension], { stdio: "inherit" });
    const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.permissions.includes("offscreen"));
    articles = await startArticles();
    model = await startModel();
    session = await launchBrowser(extension, path.join(temp, "profile"), browser, [
      `--host-resolver-rules=MAP ${publicHost} 127.0.0.1,MAP ${excludedHost} 127.0.0.1,MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`,
      // Treat only the disposable content fixture as a public network target.
      `--ip-address-space-overrides=127.0.0.1:${articles.port}=public`,
      "--no-proxy-server"
    ]);
    await smoke(session, articles, model);
    console.log(`PASS ${browser} ${path.basename(archive)} (${manifest.version})`);
  } finally {
    try { await session?.close(); } finally {
      await Promise.all([articles?.close(), model?.close()]);
      const resolved = fs.realpathSync(temp);
      if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("leafmoor-writing-browser-")) {
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
