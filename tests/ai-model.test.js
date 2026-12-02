const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "..", "ai-model.js"), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));
const sample = { url: "https://news.example.com/article?private_query=secret#anchor", title: "Banana bread", description: "Recipe" };
const project = { id: "sensitive-project-id", name: "Recipes", note: "Food", aiKeywords: ["banana bread"] };
const fixtureProfile = { name: "Fixture", endpoint: "https://provider.example.com/v1/", model: "fixture-model", key: "fixture-secret-key" };
const wrapped = (choice = "p1", alternatives = [], clear = true, reason = "Topical match") =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ choice, alternatives, clear, reason }) } }] }));

const fakeIndexedDB = require("./helpers/ai-indexed-db");

function harness({ indexedDB = fakeIndexedDB(), failStorage = false, shortTimeout = false } = {}) {
  const calls = [];
  let fixtureFetch = () => wrapped();
  let writerTail = Promise.resolve();
  const context = vm.createContext({
    indexedDB: failStorage ? undefined : indexedDB, crypto: webcrypto, URL, AbortController, TextDecoder, clearTimeout,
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
  vm.runInContext(source, context);
  const model = context.LaterOnAIModel;
  const send = (type, payload) => model.handleSettings({ type, ...payload });
  return { model, calls, send, indexedDB, mockFetch: response => { fixtureFetch = response; } };
}

async function activate(h, profile = fixtureProfile, patch = {}) {
  const saved = await h.send("AI_PROFILE_SAVE", { profile });
  assert.equal(saved.ok, true, saved.error);
  assert.equal((await h.send("AI_PROFILE_TEST", { id: saved.id })).ok, true);
  const updated = await h.send("AI_CONFIG_UPDATE", { config: { enabled: true, activeId: saved.id, ...patch } });
  assert.equal(updated.ok, true, updated.error);
  return updated.config;
}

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
  assert.deepEqual([...h.indexedDB.names], ["LaterOnAI"]);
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
    config: { excludedDomains: ["private.com", "Work.EXAMPLE.com.", "work.example.com"], bodyDomains: ["news.example.com", "private.com", "bücher.com"] }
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
    config: { excludedDomains: ["already-blocked.example.com"], bodyDomains: ["news.example.com"] }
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
  const config = await activate(h, fixtureProfile, { bodyDomains: ["news.example.com"] });
  const items = h.model.prepare(sample, [project, { id: "another-project-id", name: "General", note: "me@example.com" }]).candidates;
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
  const config = await activate(h);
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
