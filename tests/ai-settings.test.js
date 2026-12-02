const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { setImmediate: settle } = require("node:timers/promises");
const { JSDOM } = require("jsdom");

const read = (file) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const clone = (value) => JSON.parse(JSON.stringify(value));

async function open(t, { page = "ai-settings", language = "en", config = {}, sharedConfig, store = {}, fixture } = {}) {
  const html = read(`${page}.html`);
  const url = `chrome-extension://lateron/${page}.html`;
  const { window } = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => window.close());
  const requests = [];
  const listeners = [];
  const current = sharedConfig || {
    enabled: false, autoApply: false, activeId: null, revision: 0,
    excludedDomains: [], bodyDomains: [], profiles: [], ...clone(config)
  };
  const state = {
    requests, current, store: { ...store, laterOnSettings: { language } },
    testError: null, readError: null, confirm: true
  };
  window.chrome = {
    storage: {
      local: {
        async get(keys) {
          return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, state.store[key]]));
        }
      },
      onChanged: { addListener(listener) { listeners.push(listener); } }
    },
    commands: { async getAll() { return []; } },
    tabs: { async getCurrent() { return { id: 1 }; } },
    runtime: {
      getURL: (file) => `chrome-extension://lateron/${file}`,
      async sendMessage(payload) {
        const message = clone(payload);
        requests.push(message);
        if (message.type === "AI_CONFIG_GET" && state.readError) return { ok: false, error: state.readError };
        if (message.type === "AI_SETTINGS_STATUS") {
          const active = current.profiles.find(({ id, tested }) => id === current.activeId && tested);
          return { ok: true, enabled: current.enabled, autoApply: current.autoApply, ready: !!active, activeName: active?.name };
        }
        if (message.expectedRevision !== undefined && message.expectedRevision !== current.revision) {
          return { ok: false, error: "CONFIG_CHANGED" };
        }
        const before = JSON.stringify(current);
        const response = { ok: true };
        if (message.type === "AI_CONFIG_UPDATE") Object.assign(current, message.config);
        if (message.type === "AI_PROFILE_SAVE") {
          const { id, name, model, endpoint, key, clearKey } = message.profile;
          const index = current.profiles.findIndex((entry) => entry.id === id);
          const previous = current.profiles[index];
          const record = { id: id || `profile-${current.profiles.length + 1}`, name, model, endpoint,
            hasKey: clearKey ? false : !!(key || previous?.hasKey), tested: !!previous?.tested };
          if (index < 0) current.profiles.push(record);
          else current.profiles[index] = record;
          response.id = record.id;
        }
        if (message.type === "AI_PROFILE_TEST") {
          if (state.testError) return { ok: false, error: state.testError };
          current.profiles.find(({ id }) => id === message.id).tested = true;
        }
        if (message.type === "AI_PROFILE_DELETE") {
          current.profiles = current.profiles.filter(({ id }) => id !== message.id);
          if (current.activeId === message.id) current.activeId = null;
        }
        if (JSON.stringify(current) !== before) current.revision++;
        return { ...response, config: clone(current) };
      }
    }
  };
  window.LaterOnDialog = { confirm: async () => state.confirm };
  fixture?.(state, window);
  window.eval(read("theme.js"));
  window.eval(read("i18n.js"));
  window.eval(read("tab-navigation.js"));
  if (page === "settings") window.eval(read("settings.js"));
  window.eval(read("ai-settings.js"));
  await settle();
  const $ = (id) => window.document.getElementById(id);
  return {
    $, state, listeners, window,
    button: (id, action) => window.document.querySelector(`[data-profile-id="${id}"] [data-action="${action}"]`),
    click: async (button) => { button.click(); await settle(); },
    submit: async (id) => { $(id).requestSubmit(); await settle(); }
  };
}

test("AI settings returns to the original general settings entry without its referrer or history URL", async (t) => {
  let marked;
  const general = await open(t, {
    page: "settings",
    fixture(state, window) {
      window.navigation = {
        currentEntry: { getState: () => undefined },
        updateCurrentEntry({ state }) { marked = state; }
      };
    }
  });
  const openAi = general.$("openAiSettings");
  openAi.addEventListener("click", (event) => event.preventDefault());
  openAi.dispatchEvent(new general.window.MouseEvent("click", { button: 0, ctrlKey: true, cancelable: true }));
  assert.equal(marked, undefined);
  openAi.click();
  assert.equal(marked?.laterOnPage, "/settings.html");

  const current = { index: 1 };
  let previous = { url: null, getState: () => marked };
  let backCalls = 0;
  const { $, window } = await open(t, {
    fixture(state, window) {
      window.navigation = {
        currentEntry: current,
        entries: () => previous ? [previous, current] : [current],
        back() {
          backCalls += 1;
          return { committed: Promise.resolve() };
        }
      };
    }
  });
  assert.equal(window.document.referrer, "");
  const back = $("aiBackToSettings");
  assert.equal(back.getAttribute("href"), "settings.html");
  let intercepted;
  back.addEventListener("click", (event) => {
    intercepted = event.defaultPrevented;
    event.preventDefault();
  });
  back.click();
  assert.equal(intercepted, true);
  assert.equal(backCalls, 1);

  back.dispatchEvent(new window.MouseEvent("click", { button: 0, shiftKey: true, cancelable: true }));
  assert.equal(intercepted, false);
  assert.equal(backCalls, 1);

  previous = undefined;
  current.index = 0;
  back.click();
  assert.equal(intercepted, false);
  assert.equal(backCalls, 1);
});

test("saves multiple profiles, tests and selects a model before turning AI on, and opts into automatic moves separately", async (t) => {
  const { $, state, button, click, submit, window } = await open(t);
  assert.equal($("aiMode").textContent, "Off");
  assert.equal($("aiEnabled").disabled, true);
  assert.equal($("aiAutoApply").disabled, true);
  assert.match($("aiEmptyProfiles").textContent, /No model profiles/);
  assert.match($("aiExcludedDomainsHint").textContent, /1\.68.*incognito.*selecting them manually.*add the domains/);

  async function addProfile(name, endpoint, key = "") {
    await click($("aiAddProfile"));
    assert.equal(window.document.activeElement, $("aiProfileName"));
    $("aiProfileName").value = name;
    $("aiProfileEndpoint").value = endpoint;
    $("aiProfileModel").value = "model";
    $("aiProfileKey").value = key;
    await submit("aiProfileForm");
  }

  await addProfile("Local", "http://127.0.0.1:11434/v1");
  await addProfile("Remote", "https://api.example.org/v1", "test-secret");
  assert.equal($("aiEmptyProfiles").hidden, true);
  assert.equal($("aiProfiles").children.length, 2);
  assert.equal($("aiProfileKey").value, "");
  assert.equal(window.document.body.innerHTML.includes("test-secret"), false);
  assert.equal(button("profile-2", "activate").disabled, true);
  assert.deepEqual(state.requests.map(({ type }) => type), ["AI_CONFIG_GET", "AI_PROFILE_SAVE", "AI_PROFILE_SAVE"]);

  state.testError = "AUTH_ERROR";
  await click(button("profile-2", "test"));
  assert.match($("aiProfileNotice").textContent, /rejected authorization/);
  assert.equal(button("profile-2", "activate").disabled, true);
  state.testError = null;
  await click(button("profile-2", "test"));
  assert.equal(button("profile-2", "activate").disabled, false);
  assert.deepEqual(state.requests.at(-1), { type: "AI_PROFILE_TEST", id: "profile-2", expectedRevision: 2 });
  assert.equal($("aiEnabled").disabled, true);

  await click(button("profile-2", "activate"));
  assert.match($("aiDestination").textContent, /https:\/\/api\.example\.org\/v1/);
  assert.equal($("aiMode").textContent, "Off");
  assert.equal($("aiEnabled").checked, false);
  await click($("aiEnabled"));
  assert.equal($("aiMode").textContent, "Suggestions only");
  assert.equal($("aiAutoApply").checked, false);
  await click($("aiAutoApply"));
  assert.equal($("aiMode").textContent, "Automatic moves");
  assert.equal(state.current.autoApply, true);
});

test("reports settings failures in Chinese, supports retry, and saves both privacy lists together", async (t) => {
  const { $, click, submit, state, window } = await open(t, {
    language: "zh-CN",
    fixture(state) { state.readError = "STORAGE_UNAVAILABLE"; }
  });
  assert.equal(window.document.documentElement.lang, "zh-CN");
  assert.match($("aiExcludedDomainsHint").textContent, /1\.68.*隐身窗口.*手动选择.*域名/);
  assert.equal($("aiControls").hidden, true);
  assert.match($("aiLoadError").textContent, /无法读取/);
  state.readError = null;
  await click($("aiRetryLoad"));
  assert.equal($("aiControls").hidden, false);
  $("aiExcludedDomains").value = " example.com \n\n private.example.org ";
  $("aiBodyDomains").value = "example.com\nexample.org";
  await submit("aiSitesForm");
  assert.deepEqual(state.requests.at(-1), {
    type: "AI_CONFIG_UPDATE",
    expectedRevision: 0,
    config: { excludedDomains: ["example.com", "private.example.org"], bodyDomains: ["example.com", "example.org"] }
  });
  assert.equal($("aiExcludedDomains").value, "example.com\nprivate.example.org");
  assert.match($("aiSitesNotice").textContent, /已保存/);
});

test("ordinary edits omit saved keys and require an explicit action to remove the key or profile", async (t) => {
  const profile = { id: "remote", name: "Personal", endpoint: "https://api.example.org/v1", model: "rainbow", tested: true, hasKey: true };
  const { $, state, button, click, submit } = await open(t, { config: { enabled: true, profiles: [profile], activeId: profile.id } });
  await click(button("remote", "edit"));
  assert.equal($("aiProfileKey").value, "");
  assert.equal($("aiProfileKey").type, "password");
  $("aiProfileName").value = "Renamed";
  await submit("aiProfileForm");
  assert.deepEqual(state.requests.at(-1).profile, { id: "remote", name: "Renamed", endpoint: profile.endpoint, model: profile.model });
  assert.equal(state.current.profiles[0].hasKey, true);
  await click(button("remote", "edit"));
  await click($("aiClearKey"));
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).profile.clearKey, true);
  assert.equal(state.current.profiles[0].hasKey, false);

  state.confirm = false;
  await click(button("remote", "delete"));
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_SAVE");
  state.confirm = true;
  await click(button("remote", "delete"));
  assert.deepEqual(state.requests.at(-1), { type: "AI_PROFILE_DELETE", id: "remote", expectedRevision: 2 });
  assert.equal($("aiMode").textContent, "Model required");
  assert.equal($("aiDestination").textContent, "Select a model to see where requests will go.");
});

test("a stale settings tab cannot undo another tab's exclusion or restore a revoked body grant", async (t) => {
  const older = await open(t, {
    config: { excludedDomains: ["existing.example.com"], bodyDomains: ["revoked.example.com"], revision: 12 }
  });
  const newer = await open(t, { sharedConfig: older.state.current });
  older.$("aiExcludedDomains").value += "\nfrom-older.example.com";
  newer.$("aiExcludedDomains").value += "\nblocked.example.com";
  newer.$("aiBodyDomains").value = "";
  await newer.submit("aiSitesForm");
  await older.submit("aiSitesForm");

  assert.equal(older.state.requests.at(-2).expectedRevision, 12);
  assert.equal(older.state.requests.at(-1).type, "AI_CONFIG_GET");
  assert.deepEqual(older.state.current.excludedDomains, ["existing.example.com", "blocked.example.com"]);
  assert.deepEqual(older.state.current.bodyDomains, []);
  assert.equal(older.$("aiExcludedDomains").value, "existing.example.com\nblocked.example.com");
  assert.equal(older.$("aiBodyDomains").value, "");
  assert.match(older.$("aiSitesNotice").textContent, /unsaved edits were cleared/i);

  older.$("aiExcludedDomains").value += "\nfrom-older.example.com";
  await older.submit("aiSitesForm");
  assert.equal(older.state.requests.at(-1).expectedRevision, 13);
  assert.deepEqual(older.state.current.excludedDomains, ["existing.example.com", "blocked.example.com", "from-older.example.com"]);
  assert.deepEqual(older.state.current.bodyDomains, []);
});

test("a profile conflict clears a drafted key and blocks edits until the latest settings can load", async (t) => {
  const profile = { id: "local", name: "Local", endpoint: "http://localhost:11434/v1", model: "original", tested: true, hasKey: true };
  const older = await open(t, { config: { profiles: [profile], revision: 5 } });
  const newer = await open(t, { sharedConfig: older.state.current });
  await older.click(older.button("local", "edit"));
  older.$("aiProfileKey").value = "unsaved-draft-key";
  await newer.click(newer.button("local", "edit"));
  newer.$("aiProfileModel").value = "newer";
  await newer.submit("aiProfileForm");

  older.state.readError = "STORAGE_UNAVAILABLE";
  await older.submit("aiProfileForm");
  assert.equal(older.$("aiControls").hidden, true);
  assert.equal(older.$("aiProfileKey").value, "");
  assert.match(older.$("aiLoadMessage").textContent, /changed in another tab/);
  older.state.readError = null;
  await older.click(older.$("aiRetryLoad"));
  assert.equal(older.$("aiControls").hidden, false);
  assert.match(older.$("aiProfiles").textContent, /Model newer/);
  assert.match(older.$("aiProfileNotice").textContent, /unsaved edits were cleared/i);
});

test("general settings shows readiness and opens AI settings, and export excludes internal AI data", async (t) => {
  const secret = "secret-fixture-key";
  let backup;
  const { $, state, click } = await open(t, {
    page: "settings",
    config: { activeId: "chosen", profiles: [{ id: "chosen", name: "Local", tested: true }] },
    store: {
      laterOnItems: [{ id: "a", aiRevision: 7, aiExcluded: true }, { id: "b", kind: "tabs" }],
      laterOnProjects: [{ id: "p", aiEligible: true, aiKeywords: ["plants"] }],
      laterOnAIJobs: { body: "transient contents" },
      laterOnAIConfig: { key: secret }
    },
    fixture(state, window) {
      window.Blob = globalThis.Blob;
      window.URL.createObjectURL = (blob) => {
        backup = blob;
        return "blob:chrome-extension://lateron/mock";
      };
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = () => {};
    }
  });
  assert.equal($("openAiSettings").getAttribute("href"), "ai-settings.html");
  assert.equal($("aiSettingsSummary").textContent, "Off. “Local” is ready");
  assert.deepEqual(state.requests, [{ type: "AI_SETTINGS_STATUS" }]);
  await click($("exportBtn"));
  const payload = JSON.parse(await backup.text());
  assert.equal(payload.version, 4);
  assert.deepEqual(payload.items, [{ id: "a", aiExcluded: true }, { id: "b", kind: "tabs" }]);
  assert.deepEqual(payload.projects, [{ id: "p", aiEligible: true, aiKeywords: ["plants"] }]);
  assert.equal(Object.hasOwn(payload, "laterOnAIJobs"), false);
  assert.equal(JSON.stringify(payload).includes(secret), false);
});
