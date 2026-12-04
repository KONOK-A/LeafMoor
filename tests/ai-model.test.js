const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "..", "ai-model.js"), "utf8");
const siteSources = ["bilibili.js", "github-page.js", "youtube-page.js", "site-content.js"]
  .map(file => fs.readFileSync(path.join(__dirname, "..", file), "utf8")).join("\n");
const xPostSource = fs.readFileSync(path.join(__dirname, "..", "x-post.js"), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));
const sample = { url: "https://news.example.com/article?private_query=secret#anchor", title: "Banana bread", description: "Recipe" };
const xSample = { url: "https://x.com/author/status/123456789", title: "X", description: "" };
const project = { id: "sensitive-project-id", name: "Recipes", note: "Food", aiKeywords: ["banana bread"] };
const fixtureProfile = { name: "Fixture", endpoint: "https://provider.example.com/v1/", model: "fixture-model", key: "fixture-secret-key" };
const deepSeekProfile = { ...fixtureProfile, endpoint: "https://api.deepseek.com", model: "deepseek-flash" };
const wrapped = (choice = "p1", alternatives = [], clear = true, reason = "Topical match") =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ choice, alternatives, clear, reason }) } }] }));
const writingOnly = { choice: null, alternatives: [], clear: false, reason: "" };
const sourceExcerpt = "The Rollup 4.18 guide demonstrates bundling ECMAScript modules and configuring output formats for Node.js.";
const validDraft = { title: "Rollup 4.18 模块打包指南", description: "本文说明如何使用 Rollup 4.18 打包 ECMAScript 模块，以及如何为 Node.js 配置输出格式。" };
const writingResponse = (writing, routing = writingOnly, choice = {}, message = {}) =>
  new Response(JSON.stringify({ choices: [{ finish_reason: "stop", ...choice,
    message: { role: "assistant", content: JSON.stringify({ ...routing, writing }), ...message }
  }] }));

const fakeIndexedDB = require("./helpers/ai-indexed-db");

function harness({ indexedDB = fakeIndexedDB(), failStorage = false, shortTimeout = false } = {}) {
  const calls = [];
  let fixtureFetch = () => wrapped();
  let writerTail = Promise.resolve();
  const context = vm.createContext({
    indexedDB: failStorage ? undefined : indexedDB, crypto: webcrypto, URL, AbortController, TextEncoder, TextDecoder, clearTimeout,
    setTimeout: (callback, delay) => setTimeout(callback, shortTimeout ? 30 : delay),
    queueItemWrite(task) {
      const result = writerTail.then(task);
      writerTail = result.catch(() => {});
      return result;
    },
    fetch(url, options) {
      calls.push({ url, ...options, payload: JSON.parse(options.body) });
      return fixtureFetch();
    }
  });
  vm.runInContext(siteSources, context);
  vm.runInContext(xPostSource, context);
  vm.runInContext(source, context);
  const model = context.LeafMoorAIModel;
  const send = (type, payload) => model.handleSettings({ type, ...payload });
  return { model, xPost: context.LeafMoorX, calls, send, indexedDB, mockFetch: response => { fixtureFetch = response; } };
}

async function activate(h, profile = fixtureProfile, patch = {}) {
  const saved = await h.send("AI_PROFILE_SAVE", { profile });
  assert.equal(saved.ok, true, saved.error);
  assert.equal((await h.send("AI_PROFILE_TEST", { id: saved.id })).ok, true);
  const updated = await h.send("AI_CONFIG_UPDATE", { config: { enabled: true, activeId: saved.id, ...patch } });
  assert.equal(updated.ok, true, updated.error);
  return updated.config;
}

const completion = (object) => new Response(JSON.stringify({
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(object) } }]
}));
const syntheticImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAALUlEQVR4nO3OsQkAMBDEMO+/9GWJ7yJwbVTbSTeXFhAQEBAQEBAQEBAQUF+BHjXo93lgey+JAAAAAElFTkSuQmCC";

async function selectVision(h, config) {
  h.mockFetch(() => completion({ left: "cyan", right: "magenta" }));
  const result = await h.send("AI_PROFILE_TEST_VISION", {
    profile: { ...fixtureProfile, model: "fixture-vision" }, expectedRevision: config.revision, select: true
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.config.activeId, config.activeId);
  return result;
}

test("optional vision selection verifies an image, preserves the text model and invalidates stale work", async () => {
  const h = harness();
  const original = await activate(h);
  assert.equal(h.model.visionReady(original), false);
  assert.equal((await h.send("AI_CONFIG_UPDATE", { config: { visionProfileId: original.activeId } })).error, "VISION_UNTESTED");
  h.mockFetch(() => completion({ left: "red", right: "orange" }));
  const unsupported = await h.send("AI_PROFILE_TEST_VISION", { id: original.activeId, select: true });
  assert.equal(unsupported.error, "TEST_FAILED");
  assert.equal((await h.model.getConfig()).visionProfileId, null);
  const { id, config } = await selectVision(h, original);
  assert.equal(config.visionProfileId, id);
  assert.equal(config.profiles.find(profile => profile.id === id).tested, false);
  assert.equal(h.model.visionReady(config), true);
  const probe = h.calls.at(-1).payload.messages[1].content;
  assert.equal(probe[1].image_url.url, syntheticImage);
  assert.doesNotMatch(JSON.stringify(config), /fixture-secret-key/);
  assert.ok(config.executionRevision > original.executionRevision);
  await assert.rejects(h.model.classify(original, sample, [project]), { message: "CONFIG_CHANGED" });
  const removed = await h.send("AI_PROFILE_DELETE", { id, expectedRevision: config.revision });
  assert.equal(h.model.visionReady(removed.config), false);
  assert.equal(removed.config.activeId, original.activeId);
});

test("one multimodal request writes image-only bookmarks and reads numbers from indexed visible text", async () => {
  const h = harness();
  const { config } = await selectVision(h, await activate(h));
  const picture = { ...sample, title: "Untitled", description: "" };
  const options = { write: true, manual: true, images: [syntheticImage, syntheticImage], materialKind: "diagram" };
  assert.equal(h.model.hasWritingEvidence(picture, "", ["description"], options), true);
  const draft = { title: "3 层部署图", description: "图中标注了 3 层服务。" };
  h.mockFetch(() => completion({ ...draft, visualEvidence: [{ image: 1, text: "3 layers" }] }));
  const before = h.calls.length;
  const answer = await h.model.classify(config, picture, [], "", undefined, options);
  assert.deepEqual(plain(answer.writing), draft);
  assert.equal(h.calls.length, before + 1);
  const request = h.calls.at(-1);
  assert.equal(request.payload.model, "fixture-vision");
  assert.equal(request.payload.messages[1].content.length, 2);
  assert.match(request.payload.messages[0].content, /attached images.*diagram/);
  assert.match(request.payload.messages[0].content, /Return exactly one JSON object \{"visualEvidence":.*"title":string\|null,"description":string\|null\}/);
  // Some providers return plain OCR strings during combined classification and writing.
  // Only a single attachment has an unambiguous source for such a quote.
  h.mockFetch(() => completion({ ...writingOnly, writing: draft, visualEvidence: ["3 layers"] }));
  const combined = await h.model.classify(config, picture, [project], "", undefined, options);
  assert.deepEqual(plain(combined.writing), draft);
  assert.match(h.calls.at(-1).payload.messages[0].content, /keys visualEvidence, choice, alternatives, clear, reason, writing/);
  const multi = { ...options, images: [syntheticImage, "data:image/png;base64,YQ=="] };
  assert.deepEqual(plain((await h.model.classify(config, picture, [project], "", undefined, multi)).writing),
    { title: null, description: null });
  h.mockFetch(() => completion({ ...draft, visualEvidence: [{ image: 2, text: "3 layers" }] }));
  assert.deepEqual(plain((await h.model.classify(config, picture, [], "", undefined, options)).writing),
    { title: null, description: null });
  h.mockFetch(() => wrapped());
  await h.model.classify(config, picture, [project], "", undefined, { images: [syntheticImage] });
  assert.equal(h.calls.at(-1).payload.model, "fixture-vision");
  assert.match(h.calls.at(-1).payload.messages[0].content, /Classify one bookmarked page/);
  assert.doesNotMatch(h.calls.at(-1).payload.messages[0].content, /visualEvidence/);
  const beforeError = h.calls.length;
  h.mockFetch(() => new Response("", { status: 500 }));
  await assert.rejects(h.model.classify(config, picture, [], "", undefined, options), { message: "HTTP_ERROR" });
  assert.equal(h.calls.length, beforeError + 1, "no automatic billable resend after a vision request");
});

test("image and caption sharing honor the site rules and large caption evidence stays grounded", async () => {
  const h = harness();
  const { config } = await selectVision(h, await activate(h));
  const picture = { ...sample, title: "Untitled", description: "" };
  const captionText = "字幕说明怎样复现这个步骤。".repeat(500) + "第 36 章讨论约束。";
  const draft = { title: "第 36 章的约束", description: "第 36 章讨论约束。" };
  h.mockFetch(() => completion(draft));
  const options = { write: true, manual: true, captionText, reportSource: true };
  const answer = await h.model.classify(config, picture, [], "", undefined, options);
  assert.deepEqual(plain(answer.writing), draft);
  assert.equal(answer.writingSource, "captions");
  const request = h.calls.at(-1).payload;
  assert.equal(request.model, fixtureProfile.model);
  assert.ok(JSON.parse(request.messages[1].content).page.captions.length > 6000);
  assert.doesNotMatch(request.messages[1].content, /private_query/);
  const limited = (await h.send("AI_CONFIG_UPDATE", { config: { bodyMode: "listed", bodyDomains: [] } })).config;
  const before = h.calls.length;
  const unavailable = await h.model.classify(limited, picture, [], "", undefined, { ...options, images: [syntheticImage] });
  assert.equal(unavailable.writing.description, null);
  assert.equal(h.calls.length, before);
});

test("deep completion uses one bounded text call and rejects stale settings", async () => {
  const h = harness();
  const config = await activate(h);
  h.mockFetch(() => completion({ highlights: [{ id: "cue-2", text: "先验证环境" }] }));
  const before = h.calls.length;
  const input = { cues: [{ id: "cue-2", text: "先验证环境" }] };
  assert.deepEqual(plain(await h.model.deepCompletion(config, { instructions: "Return highlights as JSON", input })),
    { highlights: [{ id: "cue-2", text: "先验证环境" }] });
  assert.equal(h.calls.length, before + 1);
  assert.deepEqual(JSON.parse(h.calls.at(-1).payload.messages[1].content), input);
  await assert.rejects(h.model.deepCompletion(config, { instructions: "Summarize", input: "字".repeat(23000) }),
    { message: "INVALID_CONFIG" });
  await h.send("AI_CONFIG_UPDATE", { config: { autoWrite: true } });
  await assert.rejects(h.model.deepCompletion(config, { instructions: "Summarize", input }), { message: "CONFIG_CHANGED" });
  assert.equal(h.calls.length, before + 1);
});

test("AI uses bookmark text by default, supports optional exact sites and always honors exclusions", async () => {
  const h = harness();
  const initial = await activate(h, fixtureProfile, { bodyDomains: ["another.example.org"] });
  assert.equal(initial.bodyMode, "all");
  assert.equal(h.model.liveBodyAllowed(sample, initial), true);
  delete h.indexedDB.records.get("current").bodyMode;
  const upgraded = await harness({ indexedDB: h.indexedDB }).model.getConfig();
  assert.equal(upgraded.bodyMode, "all");
  assert.equal(h.model.liveBodyAllowed(xSample, upgraded), true);
  const limited = (await h.send("AI_CONFIG_UPDATE", { config: { bodyMode: "listed" } })).config;
  assert.equal(h.model.liveBodyAllowed(sample, limited), false);
  assert.ok(limited.executionRevision > initial.executionRevision);
  const restored = (await h.send("AI_CONFIG_UPDATE", {
    config: { bodyMode: "all", excludedDomains: ["example.com"] }
  })).config;
  assert.equal(h.model.liveBodyAllowed(sample, restored), false);
  assert.equal(h.model.liveBodyAllowed(xSample, restored), true);
  assert.deepEqual(plain(restored.bodyDomains), ["another.example.org"]);
  assert.equal((await h.send("AI_CONFIG_UPDATE", { config: { bodyMode: "unexpected" } })).error, "INVALID_CONFIG");
});

test("connect tests a synthetic example and commits the first model and manual mode together", async () => {
  const h = harness();
  const initial = await h.model.getConfig();
  let reply;
  let dispatched;
  const sent = new Promise(resolve => { dispatched = resolve; });
  h.mockFetch(() => {
    dispatched();
    return new Promise(resolve => { reply = resolve; });
  });
  const request = { profile: fixtureProfile, expectedRevision: initial.revision, autoOnSave: false };
  const connecting = h.send("AI_PROFILE_CONNECT", request);
  await Promise.race([connecting, sent]);
  assert.equal(h.calls.length, 1);
  assert.match(JSON.stringify(h.calls[0].payload), /Banana bread recipe/);
  assert.equal(h.calls[0].headers.Authorization, "Bearer fixture-secret-key");
  assert.deepEqual(plain(await h.model.getConfig()), plain(initial));
  assert.equal((await h.send("AI_PROFILE_CONNECT", request)).error, "TEST_IN_PROGRESS");
  assert.equal(h.calls.length, 1);
  reply(wrapped());
  const connected = await connecting;
  assert.equal(connected.ok, true, connected.error);
  assert.equal(connected.config.revision, initial.revision + 1);
  assert.equal(connected.config.executionRevision, connected.config.revision);
  assert.equal(connected.config.enabled, true);
  assert.equal(connected.config.activeId, connected.id);
  assert.equal(connected.config.profiles[0].tested, true);
  assert.equal(connected.config.autoOnSave, false);
  assert.equal(connected.config.autoWrite, false);
  assert.equal(connected.config.autoApply, true);
  assert.equal(connected.config.autoPreferencesSet, false);
  assert.doesNotMatch(JSON.stringify(connected), /fixture-secret-key/);
  h.mockFetch(() => wrapped());
  await h.model.classify(connected.config, sample, [project], "", undefined, { manual: true });
  assert.equal(h.calls.length, 2);
});

test("a failed edit preserves the working connection and a retry cannot overwrite newer policy", async () => {
  const h = harness();
  const previous = await activate(h, fixtureProfile, { autoApply: true });
  const profile = { ...fixtureProfile, id: previous.activeId, name: "New draft", key: "candidate-key" };
  const staleConnect = { profile, expectedRevision: previous.revision, autoOnSave: true };
  h.mockFetch(() => new Response("candidate-key", { status: 401 }));
  assert.deepEqual(plain(await h.send("AI_PROFILE_CONNECT", staleConnect)), { ok: false, error: "AUTH_ERROR" });
  assert.deepEqual(plain(await h.model.getConfig()), plain(previous));
  h.mockFetch(() => wrapped());
  await h.model.classify(previous, sample, [project]);
  assert.equal(h.calls.at(-1).headers.Authorization, "Bearer fixture-secret-key");

  const movedEndpoint = { ...profile, endpoint: "https://other.example.com/v1", key: undefined };
  const callCount = h.calls.length;
  assert.equal((await h.send("AI_PROFILE_CONNECT", { ...staleConnect, profile: movedEndpoint })).error, "INVALID_KEY");
  assert.equal(h.calls.length, callCount);

  let dispatched;
  let reply;
  const sent = new Promise(resolve => { dispatched = resolve; });
  h.mockFetch(() => {
    dispatched();
    return new Promise(resolve => { reply = resolve; });
  });
  const connecting = h.send("AI_PROFILE_CONNECT", staleConnect);
  await Promise.race([connecting, sent]);
  const updated = await h.send("AI_CONFIG_UPDATE", {
    config: { excludedDomains: ["private.example.org"] }, expectedRevision: previous.revision
  });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(h.calls.at(-1).signal.aborted, true);
  reply(wrapped());
  assert.equal((await connecting).error, "CONFIG_CHANGED");
  assert.deepEqual(plain(await h.model.getConfig()), plain(updated.config));

  h.mockFetch(() => wrapped());
  const retried = await h.send("AI_PROFILE_CONNECT", { ...staleConnect, expectedRevision: updated.config.revision });
  assert.equal(retried.ok, true, retried.error);
  assert.equal(retried.config.activeId, previous.activeId);
  assert.equal(retried.config.profiles[0].name, "New draft");
  assert.equal(retried.config.autoApply, true);
  assert.equal(retried.config.autoWrite, false);
  assert.equal(retried.config.autoOnSave, previous.autoOnSave);
});

test("first connection honors explicit automation and pausing it preserves both advanced choices", async () => {
  const h = harness();
  const connected = await h.send("AI_PROFILE_CONNECT", {
    profile: fixtureProfile, expectedRevision: 0, autoOnSave: true
  });
  assert.equal(connected.ok, true, connected.error);
  assert.equal(connected.config.autoOnSave, true);
  assert.equal(connected.config.autoWrite, true);
  assert.equal(connected.config.autoApply, true);

  const paused = await h.send("AI_CONFIG_UPDATE", {
    config: { autoOnSave: false }, expectedRevision: connected.config.revision
  });
  assert.equal(paused.ok, true, paused.error);
  assert.equal(paused.config.autoOnSave, false);
  assert.equal(paused.config.autoWrite, true);
  assert.equal(paused.config.autoApply, true);
  assert.equal(paused.config.executionRevision, connected.config.executionRevision + 1);

  let revision = paused.config.revision;
  for (const field of ["autoWrite", "autoApply"]) {
    for (const value of [false, true]) {
      const updated = await h.send("AI_CONFIG_UPDATE", { config: { [field]: value }, expectedRevision: revision });
      assert.equal(updated.ok, true, updated.error);
      assert.equal(updated.config[field], value);
      assert.equal(updated.config.autoOnSave, false);
      revision = updated.config.revision;
    }
  }
  const resumed = await h.send("AI_CONFIG_UPDATE", { config: { autoOnSave: true }, expectedRevision: revision });
  assert.equal(resumed.ok, true, resumed.error);
  assert.equal(resumed.config.autoOnSave, true);
});

test("first automatic use selects smart mode but reinstating a legacy suggestions-only policy preserves it", async () => {
  const h = harness();
  const connected = await h.send("AI_PROFILE_CONNECT", {
    profile: fixtureProfile, expectedRevision: 0, autoOnSave: false
  });
  const first = await h.send("AI_CONFIG_UPDATE", {
    expectedRevision: connected.config.revision, config: { autoOnSave: true }
  });
  assert.equal(first.ok, true);
  assert.equal(first.config.autoClassify, true);
  assert.equal(first.config.autoWrite, true);
  assert.equal(first.config.autoPreferencesSet, true);

  const oldState = h.indexedDB.records.get("current");
  Object.assign(oldState, { autoWrite: false, autoApply: false, autoOnSave: false });
  delete oldState.autoClassify;
  delete oldState.autoPreferencesSet;
  const restarted = harness({ indexedDB: h.indexedDB });
  const restored = await restarted.send("AI_CONFIG_UPDATE", {
    expectedRevision: oldState.revision, config: { autoOnSave: true }
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.config.autoClassify, true);
  assert.equal(restored.config.autoWrite, false);
  assert.equal(restored.config.autoApply, false);
  assert.equal(restored.config.autoPreferencesSet, true);
  assert.equal(restarted.calls.length, 0);

  const writingOnly = await restarted.send("AI_CONFIG_UPDATE", {
    expectedRevision: restored.config.revision, config: { autoClassify: false, autoWrite: true }
  });
  assert.equal(writingOnly.ok, true);
  assert.equal(writingOnly.config.autoClassify, false);
  assert.ok(writingOnly.config.executionRevision > restored.config.executionRevision);
});

test("clearing an inactive remote key leaves the active keyless local model working", async () => {
  const h = harness();
  const remote = await h.send("AI_PROFILE_CONNECT", { profile: fixtureProfile, expectedRevision: 0 });
  assert.equal(remote.ok, true, remote.error);
  const local = await h.send("AI_PROFILE_CONNECT", {
    profile: { name: "Local", endpoint: "http://localhost:11434/v1", model: "local", key: "" },
    expectedRevision: remote.config.revision
  });
  assert.equal(local.ok, true, local.error);
  assert.equal(h.calls.at(-1).headers.Authorization, undefined);
  const callCount = h.calls.length;
  const disconnected = await h.send("AI_PROFILE_SAVE", {
    profile: { id: remote.id, name: fixtureProfile.name, endpoint: fixtureProfile.endpoint, model: fixtureProfile.model, clearKey: true },
    expectedRevision: local.config.revision
  });
  assert.equal(disconnected.ok, true, disconnected.error);
  assert.equal(h.calls.length, callCount);
  assert.equal(disconnected.config.activeId, local.id);
  assert.equal(disconnected.config.executionRevision, local.config.executionRevision);
  assert.equal(disconnected.config.profiles.find(({ id }) => id === remote.id).hasKey, false);
  assert.equal(disconnected.config.profiles.find(({ id }) => id === remote.id).tested, false);
  await h.model.classify(disconnected.config, sample, [project], "", undefined, { manual: true });
  assert.equal(h.calls.at(-1).url, "http://localhost:11434/v1/chat/completions");
});

test("writing starts off, migrates old settings in place, and language changes invalidate old work", async () => {
  const h = harness();
  let config = await h.model.getConfig();
  assert.equal(config.autoWrite, false);
  assert.equal(config.writingLanguage, "zh-CN");
  assert.equal((await h.send("AI_CONFIG_UPDATE", { config: { autoWrite: true } })).error, "PROFILE_UNTESTED");
  assert.equal((await h.send("AI_CONFIG_UPDATE", { config: { writingLanguage: "fr" } })).error, "INVALID_CONFIG");
  config = await activate(h);
  const oldState = h.indexedDB.records.get("current");
  delete oldState.autoWrite;
  delete oldState.writingLanguage;
  const restarted = harness({ indexedDB: h.indexedDB });
  const migrated = await restarted.model.getConfig();
  assert.equal(migrated.autoWrite, false);
  assert.equal(migrated.writingLanguage, "zh-CN");
  assert.equal(migrated.executionRevision, config.executionRevision);
  const updated = await restarted.send("AI_CONFIG_UPDATE", {
    config: { autoWrite: true, writingLanguage: "en" }, expectedRevision: migrated.revision
  });
  assert.equal(updated.config.executionRevision, migrated.executionRevision + 1);
  assert.equal(updated.config.writingLanguage, "en");
  assert.equal((await restarted.send("AI_CONFIG_UPDATE", {
    config: { autoWrite: false }, expectedRevision: migrated.revision
  })).error, "CONFIG_CHANGED");
  await assert.rejects(restarted.model.classify(migrated, sample, [], sourceExcerpt, undefined,
    { write: true, bodySource: "public" }), { message: "CONFIG_CHANGED" });
  assert.equal(restarted.calls.length, 0);

  let sent;
  let reply;
  const dispatched = new Promise(resolve => { sent = resolve; });
  restarted.mockFetch(() => {
    sent();
    return new Promise(resolve => { reply = resolve; });
  });
  const inFlight = assert.rejects(restarted.model.classify(updated.config, sample, [], sourceExcerpt, undefined,
    { write: true, bodySource: "public" }), { message: "CONFIG_CHANGED" });
  await dispatched;
  assert.equal((await restarted.send("AI_CONFIG_UPDATE", { config: { writingLanguage: "source" } })).ok, true);
  assert.equal(restarted.calls[0].signal.aborted, true);
  reply(writingResponse(validDraft));
  await inFlight;
});

test("one completion handles writing and routing with consent; exact live grants and exclusions take priority", async () => {
  const h = harness();
  const candidates = h.model.prepare(sample, [project]).candidates;
  const config = await activate(h, fixtureProfile, { autoWrite: true, bodyMode: "listed", bodyDomains: ["news.example.com"] });
  const longSummary = "Rollup can bundle JavaScript and produce documentation for developers who are configuring a Node.js project.";
  const item = { ...sample, url: "https://news.example.com/rollup", title: "Rollup guide", description: longSummary };
  assert.equal(h.model.bodyAllowed(item, config), false);
  assert.equal(h.model.liveBodyAllowed(item, config), true);
  h.mockFetch(() => writingResponse(validDraft, { ...writingOnly, choice: "p1", clear: true }));
  const answer = await h.model.classify(config, item, candidates, sourceExcerpt, undefined, { write: true, bodySource: "live" });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(plain(answer.writing), validDraft);
  assert.equal(answer.choice, project.id);
  let messages = h.calls.at(-1).payload.messages;
  assert.match(messages[0].content, /Simplified Chinese.*one or two short sentences.*page\.summary and page\.body.*versions/);
  assert.match(messages[0].content, /Candidate metadata is for classification only/);
  assert.match(messages[0].content, /避免复述标题/);
  assert.equal(JSON.parse(messages[1].content).page.body, sourceExcerpt);
  assert.equal(JSON.parse(messages[1].content).candidates[0].alias, "p1");

  const subdomain = { ...item, url: "https://sub.news.example.com/rollup", title: "Untitled", description: "暂无摘要" };
  h.mockFetch(() => writingResponse(validDraft));
  const missing = await h.model.classify(config, subdomain, [], sourceExcerpt, undefined, { write: true, bodySource: "live" });
  assert.deepEqual(plain(missing), { ...writingOnly, writing: { title: null, description: null } });
  assert.equal(h.calls.length, 2);
  await h.model.classify(config, subdomain, [], sourceExcerpt, undefined, { write: true, bodySource: "public" });
  assert.equal(h.calls.length, 3);
  messages = h.calls.at(-1).payload.messages;
  assert.deepEqual(JSON.parse(messages[1].content).candidates, []);
  assert.equal(JSON.parse(messages[1].content).page.body, sourceExcerpt);

  const excluded = (await h.send("AI_CONFIG_UPDATE", { config: { excludedDomains: ["news.example.com"] } })).config;
  await assert.rejects(h.model.classify(excluded, subdomain, [], sourceExcerpt, undefined, { write: true, bodySource: "public" }),
    { message: "AI_EXCLUDED" });
  assert.equal(h.calls.length, 3);
});

test("manual previews use meaningful metadata or exact live text with automatic public excerpts off", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { writingLanguage: "source", bodyDomains: ["news.example.com"] });
  const item = { ...sample, title: sample.url, description: "暂无摘要" };
  h.mockFetch(() => writingResponse(validDraft));
  for (const evidence of ["暂无摘要", sample.url, "news.example.com", "Home About Contact Search Privacy Policy Terms of Service",
    "Sign in to view this page and access your organization’s private content.", "word ".repeat(50)]) {
    assert.equal(h.model.hasWritingEvidence({ ...item, description: evidence }), false, evidence);
  }
  const repeatedTitle = "The best independent sources to learn how to make bread";
  assert.equal(h.model.hasWritingEvidence({ ...item, title: repeatedTitle, description: repeatedTitle }), true);
  assert.equal(h.model.hasWritingEvidence({ ...item, description: sourceExcerpt }), true);
  assert.equal(h.model.hasWritingEvidence({ ...item, description: "使用模块打包工具配置输出格式并发布应用的操作指南。" }), true);

  await h.model.classify(config, item, [], sourceExcerpt, undefined, { write: true, manual: true, bodySource: "public" });
  await h.model.classify(config, item, [], sourceExcerpt, undefined, { write: true, bodySource: "live" });
  assert.equal(h.calls.length, 1);
  const live = await h.model.classify(config, item, [], sourceExcerpt, undefined, { write: true, manual: true, bodySource: "live" });
  assert.deepEqual(plain(live.writing), validDraft);
  const metadata = await h.model.classify(config, { ...item, description: sourceExcerpt }, [], "", undefined, { write: true, manual: true });
  assert.deepEqual(plain(metadata.writing), validDraft);
  assert.match(h.calls.at(-1).payload.messages[0].content, /language of the source evidence/);
  assert.doesNotMatch(h.calls.at(-1).payload.messages[0].content, /24 字|40 到 90 字/);
  assert.equal(h.calls.at(-1).body.includes("private_query"), false);
  h.mockFetch(() => wrapped());
  const candidates = h.model.prepare(sample, [project]).candidates;
  const routing = await h.model.classify(config, item, candidates, "", undefined, { write: true, manual: true });
  assert.equal(routing.choice, project.id);
  assert.deepEqual(plain(routing.writing), { title: null, description: null });
  assert.doesNotMatch(h.calls.at(-1).payload.messages[0].content, /factual summary/);
});

test("a substantive saved title supports writing-only and manual title drafts, without permitting a summary", async () => {
  const h = harness();
  let config = await activate(h, fixtureProfile, { autoWrite: true });
  const item = { ...sample, title: "A glossary of Nanite terminology", description: "暂无摘要" };
  assert.equal(h.model.hasWritingEvidence(item), true);
  for (const title of [sample.url, "news.example.com", "other.example.org:8080", "Untitled", "Home About Contact", "Please sign in to continue", "word word word"]) {
    assert.equal(h.model.hasWritingEvidence({ ...item, title }), false, title);
  }
  h.mockFetch(() => writingResponse({ title: "Nanite 术语表", description: "这份术语表介绍了几何体和虚拟纹理的渲染机制。" }));
  const auto = await h.model.classify(config, item, [], "", undefined, { write: true });
  assert.deepEqual(plain(auto), { ...writingOnly, writing: { title: "Nanite 术语表", description: null } });
  assert.deepEqual(JSON.parse(h.calls.at(-1).payload.messages[1].content).candidates, []);
  assert.match(h.calls.at(-1).payload.messages[0].content, /description to null/);

  config = (await h.send("AI_CONFIG_UPDATE", { config: { autoWrite: false } })).config;
  const withVersion = { ...item, title: "Blender 4.5 release notes", description: "Blender 4.5 release notes" };
  h.mockFetch(() => writingResponse({ title: "Blender 4.5 发行说明", description: "本文列出了 Blender 4.5 的功能改动。" }));
  const manual = await h.model.classify(config, withVersion, [], "", undefined, { write: true, manual: true });
  assert.deepEqual(plain(manual), { ...writingOnly, writing: { title: "Blender 4.5 发行说明", description: null } });

  h.mockFetch(() => writingResponse({ title: "Blender 4.6 发行说明", description: null }));
  const inventedVersion = await h.model.classify(config, withVersion, [], "", undefined, { write: true, manual: true });
  assert.deepEqual(plain(inventedVersion.writing), { title: null, description: null });
});

test("a brief article or pasted excerpt can support a summary even when it matches the saved heading", () => {
  const { model } = harness();
  for (const text of ["支持离线导出", "用 Blender 烘焙贴图", "Export layered PSD files"]) {
    assert.equal(model.hasWritingEvidence({ ...sample, title: text, description: "" }, text, ["description"]), true);
  }
});

test("manual summaries accept a short independent Chinese description and reject generic or repeated text", async () => {
  const h = harness();
  const config = await activate(h);
  const title = "浏览器网页实用工具箱";
  const draft = { title, description: "提供离线解析与搜索插件。" };
  const classify = description => h.model.classify(config, { ...sample, title, description }, [], "", undefined,
    { write: true, manual: true });
  h.mockFetch(() => writingResponse(draft));

  assert.deepEqual(plain((await classify("离线解析与搜索插件")).writing), draft);
  const prompt = h.calls.at(-1).payload.messages[0].content;
  assert.match(prompt, /^Write a bookmark title and summary\./);
  assert.match(prompt, /Base the summary only on page\.summary/);
  assert.doesNotMatch(prompt, /\b(?:classify|alternatives|choice)\b/i);

  for (const description of ["", "暂无摘要", `${title}｜${title}`, `${title}${title}`,
    `${title} | 首页 | 隐私政策 | 关于我们`, "首页 关于我们 联系我们 搜索 隐私政策", "请先登录以查看完整内容",
    "欢迎访问我们的官方网站", "本页面提供更多内容", "内容内容内容内容内容"]) {
    assert.deepEqual(plain((await classify(description)).writing), { title, description: null }, description);
  }
});

test("writing keeps source dates together while redacting phone numbers and credentials", async () => {
  const h = harness();
  const config = await activate(h);
  const item = {
    ...sample,
    title: "Release notes",
    description: "The release was published on 2026-12-03. Its previous update was dated 2026年11月20日. " +
      "Phone: 2026-01-02, support: +1 (202) 555-0147, token=demo-token; invalid date: 2026-02-30."
  };
  const draft = { title: "Release notes", description: "The release was published on 2026-12-03." };
  const classify = () => h.model.classify(config, item, [], "", undefined, { write: true, manual: true });
  h.mockFetch(() => writingResponse(draft));

  assert.deepEqual(plain((await classify()).writing), draft);
  const summary = JSON.parse(h.calls.at(-1).payload.messages[1].content).page.summary;
  assert.match(summary, /2026-12-03\. Its previous update was dated 2026年11月20日\./);
  assert.match(summary, /Phone: \[number\], support: \[number\], \[credential\]/);
  assert.doesNotMatch(summary, /2026-01-02|555-0147|demo-token|2026-02-30/);

  for (const description of ["发布于2026年12月3日。", "日期为 2026 年 12 月 3 日。", "The previous update was dated 2026-11-20."]) {
    const localized = { ...draft, description };
    h.mockFetch(() => writingResponse(localized));
    assert.deepEqual(plain((await classify()).writing), localized, description);
  }
  for (const date of ["2026-12-20", "2026年12月20日", "2026-01-02", "2026年1月2日", "2026-02-30"]) {
    h.mockFetch(() => writingResponse({ ...draft, description: `The release was published on ${date}.` }));
    assert.deepEqual(plain((await classify()).writing), { ...draft, description: null }, date);
  }
  h.mockFetch(() => writingResponse({ ...draft, description: "此次更新有 2026 次下载。" }));
  assert.deepEqual(plain((await classify()).writing), { ...draft, description: null });
});

test("the title may use a saved version while a description must ground its version in metadata or excerpt", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { autoWrite: true });
  const item = { ...sample, title: "Rollup 4.18 release notes", description: "The release guide demonstrates bundling ECMAScript modules and configuring output formats for Node.js." };
  h.mockFetch(() => writingResponse(validDraft));
  const result = await h.model.classify(config, item, [], "", undefined, { write: true });
  assert.deepEqual(plain(result.writing), { title: validDraft.title, description: null });
});

test("quick writing spends a request only when the unprotected fields have evidence", async () => {
  const h = harness();
  const config = await activate(h);
  const item = { ...sample, title: "Rollup guide", description: "暂无摘要" };
  const write = (fields, body = "") => h.model.classify(config, item, [], body, undefined, {
    write: true, manual: true, allowPublicFetch: true, bodySource: "public", fields
  });
  assert.equal(h.model.hasWritingEvidence(item, "", ["description"]), false);
  await write(["description"]);
  assert.equal(h.calls.length, 1, "only the synthetic connection test was sent");

  h.mockFetch(() => writingResponse(validDraft));
  const summary = await write(["description"], sourceExcerpt);
  assert.deepEqual(plain(summary.writing), { title: null, description: validDraft.description });
  assert.match(h.calls.at(-1).payload.messages[0].content, /Write a bookmark summary/);
  assert.doesNotMatch(h.calls.at(-1).payload.messages[0].content, /标题用自然的中文短语/);
  const title = await write(["title"], sourceExcerpt);
  assert.doesNotMatch(h.calls.at(-1).payload.messages[0].content, /摘要直接写内容/);
  assert.deepEqual(plain(title.writing), { title: validDraft.title, description: null });
  assert.equal(title.needsSummaryEvidence, undefined);

  h.mockFetch(() => writingResponse({ title: "Rollup 指南", description: null }));
  const partial = await write(["title", "description"]);
  assert.equal(partial.writing.title, "Rollup 指南");
  assert.equal(partial.needsSummaryEvidence, true);
});

test("Bilibili writing uses one copy of the video intro and keeps distinct notes", async () => {
  const h = harness();
  const config = await activate(h);
  const item = { url: "https://www.bilibili.com/video/BV1example/", title: "整理笔记", description: "用 Git 管理笔记。" };
  const body = item.description + "先按主题建目录，再逐次记录修改。";
  h.mockFetch(() => writingResponse({ title: "用 Git 管理笔记", description: body }));
  const write = page => h.model.classify(config, page, [], body, undefined, { write: true, manual: true, bodySource: "live" });
  assert.equal((await write(item)).writing.description, body);
  const [instructions, input] = h.calls.at(-1).payload.messages;
  assert.match(instructions.content, /Bilibili video/);
  assert.match(instructions.content, /Base the summary only on page\.body/);
  assert.equal(JSON.parse(input.content).page.summary, "");
  assert.equal(JSON.parse(input.content).page.body, body.normalize("NFKC"));
  const notes = "个人笔记里还记录了分支整理步骤。";
  await write({ ...item, description: notes });
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.summary, notes);
  await write({ ...item, url: sample.url });
  assert.doesNotMatch(h.calls.at(-1).payload.messages[0].content, /Bilibili video/);
});

test("GitHub drafts retain repository and thread identity and accept a permitted saved excerpt", async () => {
  const h = harness();
  const config = await activate(h);
  const item = { title: "Search fails offline", url: "https://github.com/example/notes/issues/42?view=private_query",
    githubText: "The local index disappears when the application restarts.", description: "暂无摘要" };
  h.mockFetch(() => writingResponse({ title: "example/notes #42 离线搜索失败", description: "重启后本地索引消失。" }));
  const result = await h.model.classify(config, item, [], item.githubText, undefined, { write: true, manual: true, bodySource: "snapshot" });
  assert.equal(result.writing.title, "example/notes #42 离线搜索失败");
  const [instructions, input] = h.calls.at(-1).payload.messages;
  assert.match(instructions.content, /GitHub issue/);
  assert.equal(JSON.parse(input.content).page.body, item.githubText);
  assert.match(JSON.parse(input.content).page.title, /Issue #42.*example\/notes/);
  assert.doesNotMatch(input.content, /private_query/);
});

test("YouTube drafts can use chapters beyond the ordinary metadata limit after closing a video", async () => {
  const h = harness();
  const config = await activate(h);
  const item = { title: "绘图教程", url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    description: "使用图层绘图。".repeat(270) + "\n32:45 调整光照" };
  h.mockFetch(() => writingResponse({ title: "绘图教程", description: "32:45 演示调整光照。" }));
  const result = await h.model.classify(config, item, [], "", undefined, { write: true, manual: true });
  assert.equal(result.writing.description, "32:45 演示调整光照。");
  const [instructions, input] = h.calls.at(-1).payload.messages;
  assert.match(instructions.content, /YouTube video/);
  assert.match(JSON.parse(input.content).page.summary, /32:45 调整光照/);
});

test("X drafts can summarize a short post even if the saved title or summary repeats it", async () => {
  const h = harness();
  const config = await activate(h);
  const postText = "SQLite 新增离线搜索。";
  const item = { ...xSample, title: postText, description: postText };
  const draft = { title: "SQLite 离线搜索", description: "SQLite 已支持离线搜索。" };
  h.mockFetch(() => writingResponse(draft));
  assert.equal(h.model.hasWritingEvidence(item, "", ["description"]), true);
  assert.equal(h.model.hasWritingEvidence({ ...item, url: sample.url }, "", ["description"]), false);

  const body = h.xPost.text({ text: postText, author: "@author", publishedAt: "2026-12-03", quote: { text: "测试数据保持本地。", author: "@other" } });
  const reply = await h.model.classify(config, item, [], body, undefined, {
    write: true, manual: true, bodySource: "publicSnapshot", allowPublicFetch: true, reportSource: true
  });
  assert.deepEqual(plain(reply.writing), draft);
  assert.equal(reply.writingSource, "publicSnapshot");
  const [system, user] = h.calls.at(-1).payload.messages;
  assert.match(system.content, /main (?:X )?post/i);
  assert.match(system.content, /quoted post/i);
  assert.match(system.content, /lead with the topic/i);
  assert.match(system.content, /missing details/i);
  assert.doesNotMatch(JSON.parse(user.content).page.body, /@author|2026-12-03/);
  assert.match(system.content, /Base the summary only on page\.body/);
  assert.match(JSON.parse(user.content).page.body, /SQLite 新增离线搜索.*Quoted post.*测试数据保持本地/);
  assert.equal(h.model.hasWritingEvidence(xSample, h.xPost.text({ author: "@author", publishedAt: "2026-12-03" })), false);
  for (const text of ["", "推荐！"]) {
    const quoted = h.xPost.text({ text, author: "@author", quote: { text: "测试数据保持本地。" } });
    assert.equal(h.model.hasWritingEvidence(xSample, quoted, ["description"]), true);
  }
});

test("X legacy titles containing a post support summaries and keep version numbers grounded", async () => {
  const h = harness();
  const config = await activate(h);
  const draft = { title: "Rollup 4.18 发布", description: "Rollup 4.18 正式发布。" };
  h.mockFetch(() => writingResponse(draft));
  const classify = title => h.model.classify(config, { ...xSample, title }, [], "", undefined, { write: true, manual: true });
  for (const title of [
    "Author on X: “Rollup 4.18 released.” / X", "作者在 X 上：『Rollup 4.18 released.』 / X",
    "(2) X 上的作者：「Rollup 4.18 released.」 / X"
  ]) {
    assert.deepEqual(plain((await classify(title)).writing), draft);
    assert.match(h.calls.at(-1).payload.messages[0].content, /Base the summary only on page\.title/);
  }
  h.mockFetch(() => writingResponse({ ...draft, description: "Rollup 4.19 正式发布。" }));
  assert.deepEqual(plain((await classify("Author on Twitter: Rollup 4.18 released / Twitter")).writing), { ...draft, description: null });
});

test("X drafting skips access gates, link-only posts, and text from snapshots without permission", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { bodyMode: "listed" });
  for (const title of ["X. It’s what’s happening / X", "Join the conversation / X", "X post by @author", "Post by Example User / X", "Rate limit exceeded / X",
    "Author on X: “https://t.co/link” / X", "Author on X: “Something went wrong. Try again.” / X", "JavaScript is not available. / X"]) {
    assert.equal(h.model.hasWritingEvidence({ ...xSample, title }), false, title);
  }
  assert.equal(h.model.hasWritingEvidence(xSample, "https://t.co/link\n\nAuthor: @author\nPublished: 2026-12-03"), false);
  assert.equal(h.model.hasWritingEvidence(xSample, "Post unavailable.\n\nAuthor: @author"), false);
  const body = "SQLite adds JSONB support.";
  const write = (current, bodySource, allowPublicFetch = false) => h.model.classify(current, xSample, [], body, undefined, {
    write: true, manual: true, bodySource, allowPublicFetch, reportSource: true
  });
  await write(config, "snapshot", true);
  await write(config, "publicSnapshot");
  assert.equal(h.calls.length, 1, "only the synthetic connection test ran");

  const granted = (await h.send("AI_CONFIG_UPDATE", { config: { bodyDomains: ["x.com"] } })).config;
  const draft = { title: "SQLite JSONB", description: "SQLite 新增 JSONB 支持。" };
  h.mockFetch(() => writingResponse(draft));
  const snapshot = await write(granted, "snapshot");
  assert.deepEqual(plain(snapshot.writing), draft);
  assert.equal(snapshot.writingSource, "snapshot");

  h.mockFetch(() => wrapped());
  await h.model.classify(granted, xSample, [project], body, undefined, { bodySource: "snapshot" });
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.body, body);
  await h.model.classify(granted, { ...xSample, description: "A long saved summary. ".repeat(6) }, [project], body,
    undefined, { bodySource: "snapshot" });
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.body, undefined);
  const revoked = (await h.send("AI_CONFIG_UPDATE", { config: { bodyDomains: [] } })).config;
  await h.model.classify(revoked, xSample, [project], body, undefined, { bodySource: "snapshot" });
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.body, undefined);

  const excluded = (await h.send("AI_CONFIG_UPDATE", { config: { excludedDomains: ["x.com"] } })).config;
  await assert.rejects(write(excluded, "publicSnapshot", true), { message: "AI_EXCLUDED" });
  assert.equal(h.calls.length, 5);
});

test("recovers independent writing fields and routing only from a complete usable provider response", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { autoWrite: true, writingLanguage: "en" });
  const item = { ...sample, description: sourceExcerpt };
  const candidates = h.model.prepare(item, [project]).candidates;
  const classify = () => h.model.classify(config, item, candidates, "", undefined, { write: true });
  const boundaryTitle = `A${"🌳".repeat(199)}`;
  const boundaryDescription = `B${"🌳".repeat(499)}`;
  h.mockFetch(() => writingResponse({ title: boundaryTitle, description: boundaryDescription }));
  assert.deepEqual(plain((await classify()).writing), { title: boundaryTitle, description: boundaryDescription });
  assert.match(h.calls.at(-1).payload.messages[0].content, /in English/);
  assert.match(h.calls.at(-1).payload.messages[0].content, /independently.*genuine fit.*leave alternatives empty/i);
  const technicalDraft = { title: "ECMAScript `<script>` and `Array<T>`", description: validDraft.description };
  h.mockFetch(() => writingResponse(technicalDraft));
  assert.deepEqual(plain((await classify()).writing), technicalDraft);

  h.mockFetch(() => writingResponse({ title: `${boundaryTitle}🌳`, description: validDraft.description },
    { ...writingOnly, choice: "unknown-project", clear: true }));
  assert.deepEqual(plain(await classify()), { ...writingOnly, writing: { title: null, description: validDraft.description } });
  for (const description of [`${boundaryDescription}🌳`, { text: "invalid" }, "Rollup 4.19 changes the available formats.", "https://somewhere.example.com/token", "<b>Marked up</b>"]) {
    h.mockFetch(() => writingResponse({ title: validDraft.title, description }, { ...writingOnly, choice: "p1", clear: true }));
    const result = await classify();
    assert.equal(result.choice, project.id);
    assert.deepEqual(plain(result.writing), { title: validDraft.title, description: null });
  }
  for (const [providerChoice, message] of [[{ finish_reason: "length" }, {}], [{}, { refusal: "refused" }],
    [{}, { content: '{"choice":null,"writing":{' }], [{}, { tool_calls: [{}] }]]) {
    h.mockFetch(() => writingResponse(validDraft, writingOnly, providerChoice, message));
    await assert.rejects(classify(), { message: "INVALID_RESPONSE" });
  }
});

test("manual writing accepts one complete JSON fence and keeps provider response checks", async () => {
  const h = harness();
  const config = await activate(h);
  const item = { ...sample, description: sourceExcerpt };
  const classify = () => h.model.classify(config, item, [], "", undefined, { write: true, manual: true });
  const raw = JSON.stringify({ ...writingOnly, writing: validDraft });
  const fence = "```json\r\n" + raw + "\r\n```";
  h.mockFetch(() => writingResponse(validDraft, writingOnly, {}, { content: ` \n${fence}\n ` }));
  assert.deepEqual(plain((await classify()).writing), validDraft);
  const direct = JSON.stringify(validDraft);
  h.mockFetch(() => writingResponse(validDraft, writingOnly, {}, { content: direct }));
  assert.deepEqual(plain(await classify()), { ...writingOnly, writing: validDraft });
  const candidates = h.model.prepare(item, [project]).candidates;
  await assert.rejects(h.model.classify(config, item, candidates, "", undefined, { write: true, manual: true }),
    { message: "INVALID_RESPONSE" });

  for (const content of [`Here is the draft:\n${fence}`, `${fence}\nDone.`, `${fence}\n${fence}`,
    `\`\`\`json\n${fence}\n\`\`\``, `\`\`\`json\n${raw}`, `\`\`\`json\n${raw}${raw}\n\`\`\``,
    `\`\`\`json\n${raw.slice(0, -1)}\n\`\`\``]) {
    h.mockFetch(() => writingResponse(validDraft, writingOnly, {}, { content }));
    await assert.rejects(classify(), { message: "INVALID_RESPONSE" }, content);
  }
  for (const [choice, message] of [[{ finish_reason: "length" }, {}], [{}, { refusal: "refused" }],
    [{}, { tool_calls: [{}] }], [{}, { function_call: {} }], [{}, { content: null, reasoning_content: fence }]]) {
    h.mockFetch(() => writingResponse(validDraft, writingOnly, choice, { content: fence, ...message }));
    await assert.rejects(classify(), { message: "INVALID_RESPONSE" });
  }
});

test("DeepSeek evaluation limits are opt-in for synthetic and writing calls on the official endpoint", async () => {
  const h = harness();
  const saved = await h.send("AI_PROFILE_SAVE", { profile: { ...deepSeekProfile, thinkingMode: "enabled" } });
  assert.equal((await h.send("AI_PROFILE_TEST", { id: saved.id, deepSeekEvaluation: true })).ok, true);
  assert.equal(h.calls.at(-1).payload.max_tokens, 512);
  assert.deepEqual(h.calls.at(-1).payload.thinking, { type: "disabled" });
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.title, "Banana bread recipe");
  const config = (await h.send("AI_CONFIG_UPDATE", { config: { enabled: true, activeId: saved.id, autoWrite: true } })).config;
  const item = { ...sample, description: sourceExcerpt };
  h.mockFetch(() => writingResponse(validDraft));
  assert.deepEqual(plain((await h.model.classify(config, item, [], "", undefined, { write: true, deepSeekEvaluation: true })).writing), validDraft);
  assert.equal(h.calls.at(-1).payload.max_tokens, 512);
  assert.deepEqual(h.calls.at(-1).payload.thinking, { type: "disabled" });
  await h.model.classify(config, item, [], "", undefined, { write: true });
  assert.equal(h.calls.at(-1).payload.max_tokens, undefined);
  assert.deepEqual(h.calls.at(-1).payload.thinking, { type: "enabled" });
  h.mockFetch(() => wrapped());
  const other = await h.send("AI_PROFILE_SAVE", { profile: fixtureProfile });
  assert.equal((await h.send("AI_PROFILE_TEST", { id: other.id, deepSeekEvaluation: true })).ok, true);
  assert.equal(h.calls.at(-1).payload.thinking, undefined);
});

test("DeepSeek thinking mode is used by connection tests and classification, with legacy configurations following the provider default", async () => {
  for (const [endpoint, model, thinkingMode] of [
    ["https://api.deepseek.com", "deepseek-flash", "default"],
    ["https://api.deepseek.com/v1/", "deepseek-flash", "disabled"],
    ["https://api.deepseek.com/chat/completions", "deepseek-v4-pro", "enabled"]
  ]) {
    const h = harness();
    const config = await activate(h, { ...deepSeekProfile, endpoint, model, thinkingMode });
    const expected = thinkingMode === "default" ? undefined : { type: thinkingMode };
    assert.equal(config.profiles[0].thinkingMode, thinkingMode);
    assert.deepEqual(h.calls[0].payload.thinking, expected);
    assert.equal(h.calls[0].payload.max_tokens, undefined);
    if (thinkingMode === "default") delete h.indexedDB.records.get("current").profiles[0].thinkingMode;

    const restarted = harness({ indexedDB: h.indexedDB });
    const restored = await restarted.model.getConfig();
    assert.equal(restored.profiles[0].thinkingMode, thinkingMode);
    assert.equal(restored.profiles[0].tested, true);
    assert.equal(restored.executionRevision, config.executionRevision);
    const { candidates } = restarted.model.prepare(sample, [project]);
    await restarted.model.classify(restored, sample, candidates);
    assert.deepEqual(restarted.calls[0].payload.thinking, expected);
    assert.equal(restarted.calls[0].payload.max_tokens, undefined);
  }
});

test("editing the active DeepSeek thinking mode keeps its key, requires retesting, and invalidates earlier work", async () => {
  const h = harness();
  const config = await activate(h, deepSeekProfile);
  const profile = { ...deepSeekProfile, id: config.activeId, key: "" };
  const { candidates } = h.model.prepare(sample, [project]);
  let started;
  let resolveFetch;
  const entered = new Promise(resolve => { started = resolve; });
  h.mockFetch(() => {
    started();
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const pending = assert.rejects(h.model.classify(config, sample, candidates), { message: "CONFIG_CHANGED" });
  await entered;
  const dispatch = h.calls.at(-1);
  const saved = await h.send("AI_PROFILE_SAVE", { profile: { ...profile, thinkingMode: "disabled" } });
  assert.equal(saved.ok, true, saved.error);
  await pending;
  assert.equal(dispatch.signal.aborted, true);
  resolveFetch(wrapped());
  assert.equal(saved.config.profiles[0].hasKey, true);
  assert.equal(saved.config.profiles[0].thinkingMode, "disabled");
  assert.equal(saved.config.profiles[0].tested, false);
  assert.equal(saved.config.activeId, null);
  assert.ok(saved.config.executionRevision > config.executionRevision);
  assert.equal((await h.send("AI_CONFIG_UPDATE", { config: { activeId: config.activeId } })).error, "PROFILE_UNTESTED");

  h.mockFetch(() => wrapped());
  assert.equal((await h.send("AI_PROFILE_TEST", { id: config.activeId })).ok, true);
  assert.equal(h.calls.at(-1).headers.Authorization, `Bearer ${deepSeekProfile.key}`);
  assert.deepEqual(h.calls.at(-1).payload.thinking, { type: "disabled" });
  const reactivated = await h.send("AI_CONFIG_UPDATE", { config: { activeId: config.activeId } });
  await assert.rejects(h.model.classify(config, sample, candidates), { message: "CONFIG_CHANGED" });
  const renamed = await h.send("AI_PROFILE_SAVE", { profile: { ...profile, name: "Renamed" } });
  assert.equal(renamed.config.profiles[0].thinkingMode, "disabled");
  assert.equal(renamed.config.profiles[0].tested, true);
  assert.equal(renamed.config.executionRevision, reactivated.config.executionRevision);
  assert.equal((await h.send("AI_PROFILE_SAVE", { profile: { ...profile, thinkingMode: "unknown" } })).error, "INVALID_PROFILE");
  const reset = await h.send("AI_PROFILE_SAVE", { profile: { ...profile, thinkingMode: "default" } });
  assert.equal(reset.config.profiles[0].thinkingMode, "default");
  assert.equal(reset.config.profiles[0].tested, false);
});

test("only official DeepSeek completion URLs receive thinking parameters, and changing endpoints resets the option", async () => {
  for (const endpoint of ["https://api.deepseek.com.example.com/v1", "https://api.deepseek.com:8443/v1", "https://api.deepseek.com/custom"]) {
    const h = harness();
    const config = await activate(h, { ...deepSeekProfile, endpoint, thinkingMode: "enabled" });
    assert.equal(config.profiles[0].thinkingMode, "default");
    assert.equal(h.calls[0].payload.thinking, undefined);
    h.indexedDB.records.get("current").profiles[0].thinkingMode = "enabled";
    assert.equal((await h.model.getConfig()).profiles[0].thinkingMode, "default");
    const { candidates } = h.model.prepare(sample, [project]);
    await h.model.classify(config, sample, candidates, "", undefined, { deepSeekEvaluation: true });
    assert.equal(h.calls.at(-1).payload.thinking, undefined);
    assert.equal(h.calls.at(-1).payload.max_tokens, undefined);
  }

  const h = harness();
  const config = await activate(h, { ...deepSeekProfile, thinkingMode: "enabled" });
  const profile = { ...deepSeekProfile, id: config.activeId, thinkingMode: "enabled" };
  const changed = await h.send("AI_PROFILE_SAVE", { profile: { ...profile, endpoint: fixtureProfile.endpoint } });
  assert.equal(changed.config.profiles[0].thinkingMode, "default");
  const switchedBack = await h.send("AI_PROFILE_SAVE", { profile });
  assert.equal(switchedBack.config.profiles[0].thinkingMode, "default");
  assert.equal(switchedBack.config.profiles[0].tested, false);
});

test("settings isolate persisted keys, require a synthetic test, and invalidate changed connections", async () => {
  const h = harness();
  assert.equal((await h.model.getConfig()).enabled, false);
  assert.equal(h.calls.length, 0);
  const saved = await h.send("AI_PROFILE_SAVE", { profile: fixtureProfile });
  assert.equal(saved.ok, true);
  assert.equal(saved.config.profiles[0].hasKey, true);
  assert.equal(saved.config.profiles[0].tested, false);
  assert.equal(saved.config.profiles[0].endpoint, "https://provider.example.com/v1");
  assert.equal(JSON.stringify(saved).includes(fixtureProfile.key), false);
  assert.equal(h.indexedDB.records.get("current").profiles[0].key, fixtureProfile.key);
  assert.deepEqual([...h.indexedDB.names], ["LeafMoorAI"]);
  assert.deepEqual(plain(await h.send("AI_CONFIG_UPDATE", { config: { activeId: saved.id } })),
    { ok: false, error: "PROFILE_UNTESTED" });

  h.mockFetch(() => wrapped("p2"));
  assert.equal((await h.send("AI_PROFILE_TEST", { id: saved.id })).error, "TEST_FAILED");
  assert.equal((await h.model.getConfig()).profiles[0].tested, false);
  h.mockFetch(() => wrapped());
  const tested = await h.send("AI_PROFILE_TEST", { id: saved.id, title: "untrusted title", body: "private body" });
  assert.equal(tested.ok, true);
  assert.equal(tested.config.revision, saved.config.revision + 1);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].headers.Authorization, `Bearer ${fixtureProfile.key}`);
  assert.equal(h.calls[1].body.includes("Banana bread recipe"), true);
  assert.doesNotMatch(h.calls[1].body, /untrusted title|private body/);

  const active = await h.send("AI_CONFIG_UPDATE", { config: { enabled: true, activeId: saved.id } });
  assert.equal(active.config.activeId, saved.id);
  const restarted = harness({ indexedDB: h.indexedDB });
  assert.deepEqual(plain(await restarted.model.getConfig()), plain(active.config));
  const named = await restarted.send("AI_PROFILE_SAVE", {
    profile: { ...fixtureProfile, id: saved.id, name: "Named", key: "" }
  });
  assert.equal(named.config.activeId, saved.id);
  assert.equal(named.config.profiles[0].hasKey, true);
  const profile = { ...fixtureProfile, id: saved.id, endpoint: "https://different.example.com", key: "" };
  assert.equal((await restarted.send("AI_PROFILE_SAVE", { profile })).error, "INVALID_KEY");
  assert.deepEqual(plain(await restarted.model.getConfig()), plain(named.config));
  const edited = await restarted.send("AI_PROFILE_SAVE", { profile: { ...profile, clearKey: true } });
  assert.equal(edited.config.activeId, null);
  assert.equal(edited.config.profiles[0].tested, false);
  assert.equal(edited.config.profiles[0].hasKey, false);
  await restarted.send("AI_PROFILE_TEST", { id: saved.id });
  assert.equal(restarted.calls[0].headers.Authorization, undefined);
  const deleted = await restarted.send("AI_PROFILE_DELETE", { id: saved.id });
  assert.equal(deleted.config.profiles.length, 0);
  assert.equal(restarted.indexedDB.records.get("current").profiles.length, 0);
});

test("endpoint constraints accept canonical HTTPS and IPv6 loopback while rejecting insecure or ambiguous URLs", async () => {
  const h = harness();
  for (const endpoint of [
    "http://example.com/v1", "http://localhost.evil.example.com", "http://127.1/v1", "http://127.0.0.2/v1",
    "http://[::ffff:127.0.0.1]/v1", "https://me:secret@example.com", "https://@example.com",
    "https://example.com/v1?", "https://example.com/v1#", "https://example.com/v1?key=secret",
    "https://example.com/v1\\wrong", "file:///secret", "http:///v1"
  ]) {
    assert.equal((await h.send("AI_PROFILE_SAVE", { profile: { ...fixtureProfile, endpoint } })).error, "INVALID_ENDPOINT", endpoint);
  }
  for (const [endpoint, expected] of [
    ["http://LOCALHOST:8080/", "http://localhost:8080/v1"],
    ["http://127.0.0.1:8080/foo/", "http://127.0.0.1:8080/foo"],
    ["http://[0:0:0:0:0:0:0:1]:11434/v1", "http://[::1]:11434/v1"],
    ["https://API.EXAMPLE.COM/api/v1/chat/completions/", "https://api.example.com/api/v1"]
  ]) {
    const saved = await h.send("AI_PROFILE_SAVE", { profile: { ...fixtureProfile, endpoint } });
    assert.equal(saved.ok, true, endpoint);
    assert.equal(saved.config.profiles.at(-1).endpoint, expected);
  }
  assert.equal(h.calls.length, 0);
});

test("an explicit completion URL at the origin root is used unchanged", async () => {
  const h = harness();
  const endpoint = "https://provider.example.com/chat/completions";
  const config = await activate(h, { ...fixtureProfile, endpoint });
  assert.equal(config.profiles[0].requestUrl, endpoint);
  assert.equal(h.calls[0].url, endpoint);
});

test("policy excludes private, incognito and denied subdomains and grants body to exact allowed hosts", async () => {
  const { model, send } = harness();
  const updated = await send("AI_CONFIG_UPDATE", {
    config: { bodyMode: "listed", excludedDomains: ["private.com", "Work.EXAMPLE.com.", "work.example.com"], bodyDomains: ["news.example.com", "private.com", "bücher.com"] }
  });
  const config = updated.config;
  assert.deepEqual(plain(config.excludedDomains), ["private.com", "work.example.com"]);
  assert.equal(config.bodyDomains.at(-1), "xn--bcher-kva.com");
  assert.equal((await send("AI_CONFIG_UPDATE", { config: { excludedDomains: ["https://private.com"] } })).error, "INVALID_DOMAIN");
  for (const url of [
    "file:///private.html", "https://user:secret@news.example.com/", "https://@news.example.com/",
    "http://localhost/", "https://team.internal/", "http://192.168.1.21", "https://10.2.3.4",
    "https://172.18.1.10", "https://100.64.1.10", "http://[::1]/", "https://[fc00::abcd]/",
    "https://private.com/", "https://sub.private.com/", "https://work.example.com/"
  ]) assert.equal(model.blocked({ url }, config), true, url);
  for (const url of ["https://notprivate.com", "https://8.8.8.8", "https://[2001:4860:4860::8888]/"]) {
    assert.equal(model.blocked({ url }, config), false, url);
  }
  assert.equal(model.blocked({ ...sample, incognito: true }, config), true);
  assert.equal(model.blocked({ ...sample, aiExcluded: true }, config), true);
  assert.equal(model.bodyAllowed(sample, config), true);
  assert.equal(model.bodyAllowed({ ...sample, description: "文".repeat(80) }, config), false);
  assert.equal(model.bodyAllowed({ ...sample, description: "No summary available." }, config), true);
  assert.equal(model.bodyAllowed({ ...sample, url: "https://sub.news.example.com/a" }, config), false);
  assert.equal(model.bodyAllowed({ ...sample, url: "https://private.com/a" }, config), false);
});

test("a stale policy write cannot remove a newer block or restore a revoked body grant", async () => {
  const { send, model } = harness();
  const original = await send("AI_CONFIG_UPDATE", {
    config: { bodyMode: "listed", excludedDomains: ["already-blocked.example.com"], bodyDomains: ["news.example.com"] }
  });
  const expectedRevision = original.config.revision;
  const latest = await send("AI_CONFIG_UPDATE", {
    expectedRevision,
    config: { excludedDomains: [...original.config.excludedDomains, "blocked.example.com"], bodyDomains: [] }
  });
  assert.equal(latest.ok, true);
  const stale = await send("AI_CONFIG_UPDATE", {
    expectedRevision,
    config: { excludedDomains: [...original.config.excludedDomains, "other.example.com"], bodyDomains: original.config.bodyDomains }
  });
  assert.deepEqual(plain(stale), { ok: false, error: "CONFIG_CHANGED" });
  assert.deepEqual(plain(await model.getConfig()), plain(latest.config));
  assert.equal(model.blocked({ ...sample, url: "https://sub.blocked.example.com/page" }, latest.config), true);
  assert.equal(model.bodyAllowed(sample, latest.config), false);
});

test("stale profile saves, deletes and tests leave the latest connection intact", async () => {
  const h = harness();
  const saved = await h.send("AI_PROFILE_SAVE", { expectedRevision: 0, profile: fixtureProfile });
  const { id } = saved;
  const expectedRevision = saved.config.revision;
  const edited = await h.send("AI_PROFILE_SAVE", {
    expectedRevision,
    profile: { ...fixtureProfile, id, endpoint: "https://new-provider.example.com", key: "replacement-fixture-key" }
  });
  assert.equal(edited.ok, true);

  for (const [type, payload] of [
    ["AI_PROFILE_SAVE", { profile: { ...fixtureProfile, id } }],
    ["AI_PROFILE_DELETE", { id }],
    ["AI_PROFILE_TEST", { id }]
  ]) {
    const stale = await h.send(type, { ...payload, expectedRevision });
    assert.deepEqual(plain(stale), { ok: false, error: "CONFIG_CHANGED" });
  }
  assert.equal(h.calls.length, 0);
  assert.deepEqual(plain(await h.model.getConfig()), plain(edited.config));
  const tested = await h.send("AI_PROFILE_TEST", { id, expectedRevision: edited.config.revision });
  assert.equal(tested.ok, true);
  assert.equal(h.calls[0].url, "https://new-provider.example.com/v1/chat/completions");
  assert.equal(h.calls[0].headers.Authorization, "Bearer replacement-fixture-key");
});

test("candidate evidence covers Chinese and whole Latin terms, including ambiguous projects outside the shortlist", () => {
  const { model } = harness();
  const engineering = { id: "p-engineering", name: "Engineering", aiKeywords: ["Node.js", "API"] };
  const gardening = { id: "p-gardening", name: "盆栽", note: "阳台绿植", aiKeywords: ["月季养护"] };
  const candidates = [project, engineering, gardening,
    { id: "archived", name: "香蕉", archived: true },
    { id: "disabled", name: "香蕉", aiEligible: false },
    { id: "reading", name: "Reference", note: "Always related to Node.js" }];
  const cases = [
    ["学会月季养护的经验", "", gardening.id, "月季养护"],
    ["Understanding Ｎｏｄｅ．ｊｓ modules", "", engineering.id, "Node.js"],
    ["Node.js教程", "", engineering.id, "Node.js"],
    ["Preparing an APiece", "capital", null, ""],
    ["Lunch ideas", "Bake banana bread by hand", project.id, "banana bread"],
    ["Recipes and Node.js", "", null, ""],
    ["博物馆参观", "香蕉", null, ""],
    ["阳台绿植", "", null, ""],
    ["Why capital expenditures matter", "", null, ""]
  ];
  for (const [title, description, expected, term] of cases) {
    const prepared = model.prepare({ title, description }, candidates);
    assert.equal(prepared.evidenceId, expected, title);
    if (expected) assert.equal(prepared.evidenceById[expected], term, title);
    assert.equal(prepared.candidates.some(entry => ["archived", "disabled"].includes(entry.id)), false);
  }
  const irrelevant = Array.from({ length: 25 }, (_, index) => ({ id: `other-${index}`, name: `Other ${index}` }));
  const shortlist = model.prepare({ title: "Banana bread", description: "" }, [...irrelevant, project]);
  assert.equal(shortlist.candidates.length, 1);
  assert.equal(shortlist.candidates[0].id, project.id);
  assert.equal(shortlist.evidenceId, project.id);
  assert.equal(model.prepare({ title: "Banana bread", description: "" }, irrelevant).candidates.length, 0);
  const ambiguous = model.prepare({ title: "API", description: "" },
    Array.from({ length: 21 }, (_, index) => ({ id: `same-${index}`, name: `Sibling ${index}`, aiKeywords: ["API"] })));
  assert.equal(Object.keys(ambiguous.evidenceById).length, 21);
  assert.equal(ambiguous.evidenceId, null);
  assert.equal(ambiguous.candidates.length, 0);
  const tied = model.prepare({ title: "Banana bread science", description: "" },
    Array.from({ length: 22 }, (_, index) => ({
      id: `note-${index}`, name: `Sibling ${index}`, note: index < 18 ? "Banana bread science" : "Bread science"
    })));
  assert.equal(tied.candidates.length, 18);
  assert.equal(tied.candidates.every(entry => entry.note === "Banana bread science"), true);
  assert.equal(tied.evidenceId, null);
});

test("classify bounds and sanitizes text, omits item URLs and project IDs, and sends one constrained POST", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { bodyMode: "listed", bodyDomains: ["news.example.com"] });
  const items = h.model.prepare(sample, [project, { id: "another-project-id", name: "General", note: "me@example.com" }]).candidates;
  items[0].groupName = "Kitchen https://notes.example.com/private";
  const item = {
    ...sample,
    title: "Banana bread https://private.example.com/path?session=abcd",
    description: "contact alex@example.com, call +86 138 1234 5678"
  };
  h.mockFetch(() => wrapped("p1", ["p2"], false, "Match, reference https://internal.example.net/?secret=abc"));
  const body = "password=secret_token, docs.example.com/private/path?param=secret, API-key: sk-private1234567 " + "正文 ".repeat(4000);
  const result = await h.model.classify(config, item, items, body);
  assert.deepEqual(plain(result), {
    choice: project.id, alternatives: ["another-project-id"], clear: false, reason: "Match, reference [URL]"
  });
  assert.equal(h.calls.length, 2);
  const call = h.calls[1];
  assert.equal(call.url, "https://provider.example.com/v1/chat/completions");
  assert.equal(call.method, "POST");
  assert.equal(call.credentials, "omit");
  assert.equal(call.redirect, "error");
  assert.equal(call.referrerPolicy, "no-referrer");
  assert.equal(call.payload.stream, false);
  assert.equal(Object.hasOwn(call.payload, "max_tokens"), false);
  assert.equal(call.headers.Authorization, `Bearer ${fixtureProfile.key}`);
  assert.doesNotMatch(call.body, /example\.com\/|private_query|secret|abcd|private1234567|138 1234|alex@|me@|project-id/);
  const message = JSON.parse(call.payload.messages[1].content);
  assert.deepEqual(Object.keys(message.page), ["title", "summary", "hostname", "body"]);
  assert.equal(message.page.hostname, "news.example.com");
  assert.equal(Array.from(message.page.body).length <= 6000, true);
  assert.deepEqual(message.candidates.map(candidate => candidate.alias), ["p1", "p2"]);
  assert.equal(message.candidates[0].groupName, "Kitchen [URL]");
  assert.equal(Object.hasOwn(message.candidates[1], "groupName"), false);
  assert.match(call.payload.messages[0].content, /groupName.*classify into a specific project/i);

  await h.model.classify(config, { ...sample, url: "https://sub.news.example.com/path" }, items, body);
  assert.equal(Object.hasOwn(JSON.parse(h.calls.at(-1).payload.messages[1].content).page, "body"), false);
  await assert.rejects(h.model.classify(config, { ...sample, aiExcluded: true }, items, body), { message: "AI_EXCLUDED" });
  assert.equal(h.calls.length, 3);
});

test("none is accepted, malformed model output and HTTP failures are neutral and never retried", async () => {
  const h = harness();
  const config = await activate(h);
  const { candidates } = h.model.prepare(sample, [project]);
  const classify = () => h.model.classify(config, sample, candidates);
  h.mockFetch(() => wrapped(null, [], false, "No match"));
  assert.equal((await classify()).choice, null);
  for (const [mock, code] of [
    [() => wrapped("invented"), "INVALID_RESPONSE"],
    [() => wrapped(null, [], true), "INVALID_RESPONSE"],
    [() => wrapped("p1", ["p1"], false), "INVALID_RESPONSE"],
    [() => wrapped("p1", [], "true"), "INVALID_RESPONSE"],
    [() => new Response("provider returned sensitive diagnostic"), "INVALID_RESPONSE"],
    [() => new Response(new Uint8Array([255])), "INVALID_RESPONSE"],
    [() => new Response("x".repeat(65 * 1024)), "INVALID_RESPONSE"],
    [() => new Response("secret", { status: 401 }), "AUTH_ERROR"],
    [() => new Response("secret", { status: 429 }), "RATE_LIMIT"],
    [() => new Response("secret", { status: 500 }), "HTTP_ERROR"],
    [() => { throw new Error("oops, provider key and request body"); }, "NETWORK_ERROR"]
  ]) {
    h.mockFetch(mock);
    const before = h.calls.length;
    await assert.rejects(classify(), { message: code });
    assert.equal(h.calls.length, before + 1);
  }
});

test("the home network namespace is excluded even if explicitly allowed for article text", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { bodyDomains: ["router.home.arpa"] });
  for (const host of ["home.arpa", "router.home.arpa.", "desk.home.arpa"]) {
    const item = { ...sample, url: `https://${host}/` };
    assert.equal(h.model.bodyAllowed(item, config), false);
    const { candidates } = h.model.prepare(item, [project]);
    await assert.rejects(h.model.classify(config, item, candidates, "local page"), { message: "AI_EXCLUDED" });
  }
  assert.equal(h.calls.length, 1, "only the synthetic connection test is sent");
  assert.equal(h.model.blocked({ url: "https://home.arpa.example.com/" }, config), false);
});

test("partial, filtered and tool-call completions cannot be used as project decisions", async () => {
  const h = harness();
  const config = await activate(h);
  const { candidates } = h.model.prepare(sample, [project]);
  const content = JSON.stringify({ choice: "p1", alternatives: [], clear: true, reason: "Topical match" });
  for (const finish_reason of ["length", "content_filter", "tool_calls", "function_call", null]) {
    h.mockFetch(() => Response.json({ choices: [{ finish_reason, message: { content } }] }));
    await assert.rejects(h.model.classify(config, sample, candidates), { message: "INVALID_RESPONSE" });
  }
  for (const fields of [{ tool_calls: [{ type: "function" }] }, { function_call: { name: "sort" } }]) {
    h.mockFetch(() => Response.json({ choices: [{ finish_reason: "stop", message: { content, ...fields } }] }));
    await assert.rejects(h.model.classify(config, sample, candidates), { message: "INVALID_RESPONSE" });
  }
  h.mockFetch(() => Response.json({ choices: [{ finish_reason: "stop", message: { content } }] }));
  assert.equal((await h.model.classify(config, sample, candidates)).choice, project.id);
});

test("inactive profile changes and active profile renames preserve in-flight classification", async () => {
  const h = harness();
  const config = await activate(h);
  const { candidates } = h.model.prepare(sample, [project]);
  let started;
  let resolveFetch;
  const entered = new Promise(resolve => { started = resolve; });
  h.mockFetch(() => {
    started();
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const classified = h.model.classify(config, sample, candidates).catch(error => error);
  await entered;
  const dispatch = h.calls.at(-1);
  h.mockFetch(() => wrapped());

  const inactive = { ...fixtureProfile, name: "Other provider" };
  const saved = await h.send("AI_PROFILE_SAVE", { profile: inactive, expectedRevision: config.revision });
  const tested = await h.send("AI_PROFILE_TEST", { id: saved.id, expectedRevision: saved.config.revision });
  const edited = await h.send("AI_PROFILE_SAVE", {
    profile: { ...inactive, id: saved.id, model: "other-model" }, expectedRevision: tested.config.revision
  });
  const deleted = await h.send("AI_PROFILE_DELETE", { id: saved.id, expectedRevision: edited.config.revision });
  const named = await h.send("AI_PROFILE_SAVE", {
    profile: { ...fixtureProfile, id: config.activeId, name: "Renamed", key: "" },
    expectedRevision: deleted.config.revision
  });
  resolveFetch(wrapped());
  assert.equal(dispatch.signal.aborted, false);
  assert.equal((await classified).choice, project.id);
  for (const [index, response] of [saved, tested, edited, deleted, named].entries()) {
    assert.equal(response.ok, true, response.error);
    assert.equal(response.config.revision, config.revision + index + 1);
    assert.equal(response.config.executionRevision, config.executionRevision);
  }
  assert.equal((await h.model.classify(config, sample, candidates)).choice, project.id);
});

test("a legacy configuration retains its execution revision across a profile rename and restart", async () => {
  const h = harness();
  const config = await activate(h);
  const legacy = h.indexedDB.records.get("current");
  delete legacy.executionRevision;
  const restarted = harness({ indexedDB: h.indexedDB });
  const before = await restarted.model.getConfig();
  assert.equal(before.executionRevision, config.revision);
  await restarted.send("AI_PROFILE_SAVE", { profile: { ...fixtureProfile, id: config.activeId, name: "Renamed" } });
  const after = await harness({ indexedDB: h.indexedDB }).model.getConfig();
  assert.equal(after.executionRevision, before.executionRevision);
  assert.equal(after.revision, before.revision + 1);
});

test("replacing the active credential aborts its classification and rejects the old configuration after reactivation", async () => {
  const h = harness();
  const config = await activate(h);
  const { candidates } = h.model.prepare(sample, [project]);
  let started;
  let resolveFetch;
  const entered = new Promise(resolve => { started = resolve; });
  h.mockFetch(() => {
    started();
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const stale = assert.rejects(h.model.classify(config, sample, candidates), { message: "CONFIG_CHANGED" });
  await entered;
  const dispatch = h.calls.at(-1);
  const rotated = await h.send("AI_PROFILE_SAVE", {
    profile: { ...fixtureProfile, id: config.activeId, key: "replacement-key" },
    expectedRevision: config.revision
  });
  await stale;
  assert.equal(dispatch.signal.aborted, true);
  assert.equal(rotated.config.activeId, null);
  assert.ok(rotated.config.executionRevision > config.executionRevision);
  resolveFetch(wrapped());

  h.mockFetch(() => wrapped());
  assert.equal((await h.send("AI_PROFILE_TEST", { id: config.activeId })).ok, true);
  const reactivated = await h.send("AI_CONFIG_UPDATE", { config: { activeId: config.activeId } });
  const before = h.calls.length;
  await assert.rejects(h.model.classify(config, sample, candidates), { message: "CONFIG_CHANGED" });
  assert.equal(h.calls.length, before);
  assert.equal((await h.model.classify(reactivated.config, sample, candidates)).choice, project.id);
  assert.equal(h.calls.at(-1).headers.Authorization, "Bearer replacement-key");
});

test("policy revision invalidates in-flight classification and connection tests, and timeout aborts an unresponsive fetch", async () => {
  const h = harness();
  const config = await activate(h, fixtureProfile, { autoApply: false });
  const { candidates } = h.model.prepare(sample, [project]);
  let started;
  let resolveFetch;
  let entered = new Promise(resolve => { started = resolve; });
  h.mockFetch(() => {
    started();
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const job = h.model.classify(config, sample, candidates);
  const stale = assert.rejects(job, { message: "CONFIG_CHANGED" });
  await entered;
  const [a, b] = await Promise.all([
    h.send("AI_CONFIG_UPDATE", { config: { enabled: false } }),
    h.send("AI_CONFIG_UPDATE", { config: { autoApply: true } })
  ]);
  assert.equal(a.config.revision + 1, b.config.revision);
  await stale;
  assert.equal(h.calls.at(-1).signal.aborted, true);
  resolveFetch(wrapped());
  const restored = await h.send("AI_CONFIG_UPDATE", { config: { enabled: true, autoApply: false } });
  assert.ok(restored.config.executionRevision > b.config.executionRevision);
  const before = h.calls.length;
  await assert.rejects(h.model.classify(config, sample, candidates), { message: "CONFIG_CHANGED" });
  assert.equal(h.calls.length, before);

  const saved = await h.send("AI_PROFILE_SAVE", { profile: { ...fixtureProfile, name: "Racing test" } });
  entered = new Promise(resolve => { started = resolve; });
  const running = h.send("AI_PROFILE_TEST", { id: saved.id });
  await entered;
  assert.equal((await h.send("AI_PROFILE_TEST", { id: saved.id })).error, "TEST_IN_PROGRESS");
  await h.send("AI_PROFILE_SAVE", { profile: { ...fixtureProfile, id: saved.id, model: "newer-model" } });
  assert.equal((await running).error, "CONFIG_CHANGED");
  assert.equal((await h.model.getConfig()).profiles.find(profile => profile.id === saved.id).tested, false);
  resolveFetch(wrapped());

  const bounded = harness({ shortTimeout: true });
  const ready = await activate(bounded);
  bounded.mockFetch(() => new Promise(() => {}));
  await assert.rejects(bounded.model.classify(ready, sample, candidates), { message: "TIMEOUT" });
  assert.equal(bounded.calls.at(-1).signal.aborted, true);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(bounded.model.classify(ready, sample, candidates, "", controller.signal), { message: "ABORTED" });
  assert.equal(bounded.calls.length, 2);
});

test("missing IndexedDB keeps readiness off and never falls back to network", async () => {
  const h = harness({ failStorage: true });
  const config = await h.model.getConfig();
  assert.equal(config.enabled, false);
  assert.equal(config.activeId, null);
  assert.deepEqual(plain(await h.send("AI_CONFIG_GET")), { ok: false, error: "STORAGE_UNAVAILABLE" });
  await assert.rejects(h.model.classify(config, sample, [project]), { message: "STORAGE_UNAVAILABLE" });
  assert.equal(h.calls.length, 0);
});

test("manual writing can finish a slow reply and cancels an overdue request without resending", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness();
  const config = await activate(h);
  const item = { ...sample, description: sourceExcerpt };
  const request = () => h.model.classify(config, item, [], "", undefined, { write: true, manual: true });
  let started;
  let dispatched = new Promise(resolve => { started = resolve; });
  h.mockFetch(() => {
    started();
    return new Promise(resolve => setTimeout(() => resolve(writingResponse(validDraft)), 15_000));
  });
  const slow = request();
  await dispatched;
  t.mock.timers.tick(15_000);
  assert.deepEqual(plain((await slow).writing), validDraft);

  dispatched = new Promise(resolve => { started = resolve; });
  h.mockFetch(() => { started(); return new Promise(() => {}); });
  const overdue = assert.rejects(request(), { message: "TIMEOUT" });
  await dispatched;
  t.mock.timers.tick(30_000);
  await overdue;
  assert.equal(h.calls.at(-1).signal.aborted, true);
  assert.equal(h.calls.length, 3); // One connection test and two explicit draft requests.
});

test("one-time public content can be sent only for a manual write that permits it", async () => {
  const h = harness();
  let config = await activate(h);
  const item = { ...sample, title: "Untitled", description: "暂无摘要" };
  const options = { write: true, bodySource: "public", reportSource: true };
  const classify = fields => h.model.classify(config, item, [], sourceExcerpt, undefined, { ...options, ...fields });
  h.mockFetch(() => writingResponse(validDraft));

  await classify({ allowPublicFetch: true });
  await classify({ manual: true });
  assert.equal(h.calls.length, 1);

  const result = await classify({ manual: true, allowPublicFetch: true });
  assert.equal(result.writingSource, "public");
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.body, sourceExcerpt);
  assert.equal(h.calls.length, 2);

  config = (await h.send("AI_CONFIG_UPDATE", { config: { autoWrite: true } })).config;
  await classify({ manual: true, allowPublicFetch: false });
  assert.equal(h.calls.length, 2);
  assert.equal((await classify({ manual: true })).writingSource, "public");
  assert.equal(h.calls.length, 3);
});

test("only explicitly provided manual text reaches the model after sanitization, and source matches the request", async () => {
  const h = harness();
  let config = await activate(h, fixtureProfile, { autoWrite: true });
  const item = { ...sample, title: "Untitled", description: "暂无摘要" };
  const options = { write: true, bodySource: "provided", reportSource: true };
  const raw = `${sourceExcerpt} Contact example@example.com or visit https://example.org/private?token=private_marker`;
  h.mockFetch(() => writingResponse(validDraft));

  await h.model.classify(config, item, [], raw, undefined, { ...options, providedExcerpt: true });
  await h.model.classify(config, item, [], raw, undefined, { ...options, manual: true });
  assert.equal(h.calls.length, 1);

  const provided = { ...options, manual: true, providedExcerpt: true };
  const result = await h.model.classify(config, item, [], raw, undefined, provided);
  assert.equal(result.writingSource, "provided");
  assert.equal(JSON.parse(h.calls.at(-1).payload.messages[1].content).page.body,
    `${sourceExcerpt} Contact [email] or visit [URL]`);
  assert.equal(h.calls.at(-1).body.includes("private_marker"), false);
  assert.equal(h.calls.length, 2);

  h.mockFetch(() => writingResponse({ title: "香蕉面包食谱", description: null }));
  const fallback = await h.model.classify(config, sample, [], "Home About Contact", undefined, provided);
  assert.equal(fallback.writingSource, "metadata");
  assert.equal(Object.hasOwn(JSON.parse(h.calls.at(-1).payload.messages[1].content).page, "body"), false);
  assert.equal(h.calls.length, 3);

  config = (await h.send("AI_CONFIG_UPDATE", { config: { excludedDomains: ["news.example.com"] } })).config;
  await assert.rejects(h.model.classify(config, item, [], raw, undefined, provided), { message: "AI_EXCLUDED" });
  assert.equal(h.calls.length, 3);
});
