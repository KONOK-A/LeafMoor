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
  const url = `chrome-extension://leafmoor/${page}.html`;
  const { window } = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => window.close());
  const requests = [];
  const listeners = [];
  const current = sharedConfig || {
    enabled: false, autoApply: false, activeId: null, revision: 0,
    excludedDomains: [], bodyDomains: [], profiles: [], ...clone(config)
  };
  const state = {
    requests, current, store: { ...store, leafMoorSettings: { language } },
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
      getURL: (file) => `chrome-extension://leafmoor/${file}`,
      async sendMessage(payload) {
        const message = clone(payload);
        requests.push(message);
        if (message.type === "AI_CONFIG_GET" && state.readError) return { ok: false, error: state.readError };
        if (message.type === "AI_SETTINGS_STATUS") {
          const active = current.profiles.find(({ id, tested }) => id === current.activeId && tested);
          return { ok: true, enabled: current.enabled, autoApply: current.autoApply, autoWrite: current.autoWrite,
            autoOnSave: current.autoOnSave, autoClassify: current.autoClassify, ready: !!active, activeName: active?.name };
        }
        if (message.expectedRevision !== undefined && message.expectedRevision !== current.revision) {
          return { ok: false, error: "CONFIG_CHANGED" };
        }
        const before = JSON.stringify(current);
        const response = { ok: true };
        if (message.type === "AI_CONFIG_UPDATE") Object.assign(current, message.config);
        if (message.type === "AI_PROFILE_CONNECT" || message.type === "AI_PROFILE_SAVE") {
          const connecting = message.type === "AI_PROFILE_CONNECT";
          if (connecting && state.testError) return { ok: false, error: state.testError };
          const { id, name, model, endpoint, key, clearKey, thinkingMode = "default" } = message.profile;
          const index = current.profiles.findIndex((entry) => entry.id === id);
          const previous = current.profiles[index];
          const record = { id: id || `profile-${current.profiles.length + 1}`, name, model, endpoint, thinkingMode,
            hasKey: clearKey ? false : !!(key || previous?.hasKey), tested: connecting || (!clearKey && !!previous?.tested) };
          if (connecting && !current.profiles.length && !current.enabled && !current.autoWrite && !current.autoApply) {
            current.autoOnSave = current.autoWrite = current.autoApply = message.autoOnSave === true;
          }
          if (index < 0) current.profiles.push(record);
          else current.profiles[index] = record;
          if (connecting) {
            current.activeId = record.id;
            current.enabled = true;
          } else if (clearKey && current.activeId === record.id) {
            current.activeId = null;
          }
          response.id = record.id;
        }
        if (message.type === "AI_PROFILE_TEST") {
          if (state.testError) return { ok: false, error: state.testError };
          current.profiles.find(({ id }) => id === message.id).tested = true;
        }
        if (message.type === "AI_PROFILE_TEST_VISION") {
          if (state.testError) return { ok: false, error: state.testError };
          let profile = current.profiles.find(({ id }) => id === message.id);
          if (message.profile) {
            const { name, model, endpoint, key } = message.profile;
            profile = { id: `profile-${current.profiles.length + 1}`, name, model, endpoint, hasKey: Boolean(key), tested: false };
            current.profiles.push(profile);
          }
          profile.visionTested = true;
          if (message.select) current.visionProfileId = profile.id;
          response.id = profile.id;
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
  window.LeafMoorDialog = { confirm: async () => state.confirm };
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
  assert.equal(marked?.leafMoorPage, "/settings.html");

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

test("first visit opens a provider-and-key form and can retry a failed connection without enabling AI", async (t) => {
  const { $, state, submit, window } = await open(t);
  assert.equal($("aiProfileForm").hidden, false);
  assert.equal($("aiProviderTemplate").value, "deepseek");
  assert.equal($("aiProfileDetails").open, false);
  assert.equal($("aiConnectAuto").checked, false);
  assert.equal($("aiProfileKey").required, true);
  assert.equal(window.document.querySelector("#aiProfileForm button[type=submit]").textContent, "Connect and enable");
  assert.deepEqual(state.requests.map(({ type }) => type), ["AI_CONFIG_GET"]);

  $("aiProfileKey").value = "fixture-key";
  state.testError = "AUTH_ERROR";
  await submit("aiProfileForm");
  assert.equal($("aiProfileForm").hidden, false);
  assert.equal(state.current.enabled, false);
  assert.equal(state.current.profiles.length, 0);
  assert.match($("aiProfileNotice").textContent, /rejected authorization/);

  state.testError = null;
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_CONNECT");
  assert.equal(state.requests.at(-1).autoOnSave, false);
  assert.equal(state.current.enabled, true);
  assert.equal($("aiProfileForm").hidden, true);
  assert.equal($("aiProfileKey").value, "");
  assert.equal($("aiMode").textContent, "On demand");
  assert.equal($("aiAutoOnSave").checked, false);
});

test("provider templates fill an editable draft without requests and keep credentials separate", async (t) => {
  const { $, state, window, click, submit, button } = await open(t, { language: "zh-CN" });
  const templates = $("aiProviderTemplate");
  const choose = (id) => {
    templates.value = id;
    templates.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  const expected = {
    deepseek: ["https://api.deepseek.com/v1", "deepseek-flash"],
    qwen: ["https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus"],
    kimi: ["https://api.moonshot.cn/v1", "kimi-k3.1-pro"],
    openai: ["https://api.openai.com/v1", "gpt-4.1-mini"],
    gemini: ["https://generativelanguage.googleapis.com/v1beta/openai", "gemini-flash-latest"],
    openrouter: ["https://openrouter.ai/api/v1", "openai/gpt-4.1-mini"],
    ollama: ["http://localhost:11434/v1", "qwen3:8b"]
  };
  for (const [id, [endpoint, model]] of Object.entries(expected)) {
    $("aiProfileKey").value = "unsaved-fixture-key";
    choose(id);
    assert.equal($("aiProfileEndpoint").value, endpoint);
    assert.equal($("aiProfileModel").value, model);
    assert.equal($("aiProfileKey").value, "");
    assert.equal($("aiThinkingRow").hidden, id !== "deepseek");
    assert.equal(new URL($("aiProviderDocs").href).protocol, "https:");
  }
  assert.match($("aiProviderHint").textContent, /ollama list/);
  choose("");
  assert.equal($("aiProfileEndpoint").value, "");
  assert.equal($("aiProfileModel").value, "");
  assert.equal($("aiProviderDocs").hidden, true);
  assert.deepEqual(state.requests.map(message => message.type), ["AI_CONFIG_GET"]);

  choose("deepseek");
  $("aiProfileName").value = "我的 DeepSeek";
  $("aiThinkingMode").value = "enabled";
  $("aiProfileKey").value = "deepseek-fixture-key";
  await submit("aiProfileForm");
  assert.deepEqual(state.requests.at(-1).profile, {
    name: "我的 DeepSeek", model: "deepseek-flash", endpoint: expected.deepseek[0],
    thinkingMode: "enabled", key: "deepseek-fixture-key"
  });
  await click(button("profile-1", "edit"));
  assert.equal($("aiProviderRow").hidden, true);
  assert.equal($("aiThinkingMode").value, "enabled");
  assert.equal($("aiProfileKey").value, "");
  $("aiProfileKey").value = "another-draft-key";
  $("aiProfileEndpoint").value = "https://example.org/v1";
  $("aiProfileEndpoint").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("aiProfileKey").value, "");
  assert.equal($("aiThinkingRow").hidden, true);
  assert.equal($("aiThinkingMode").value, "default");
  await click($("aiCancelEdit"));
  await click($("aiAddProfile"));
  assert.equal(templates.value, "");
  assert.equal($("aiProviderRow").hidden, false);
});

test("connects multiple profiles and can switch back to an already tested model without another test", async (t) => {
  const { $, state, button, click, submit, window } = await open(t);
  assert.equal($("aiMode").textContent, "Off");
  assert.equal($("aiEnabled").disabled, true);
  assert.equal($("aiAutoApply").disabled, true);
  assert.match($("aiExcludedDomainsHint").textContent, /skips these sites, their subdomains.*private windows/);

  async function addProfile(name, endpoint, key = "") {
    if ($("aiProfileForm").hidden) {
      await click($("aiAddProfile"));
      assert.equal(window.document.activeElement, $("aiProviderTemplate"));
    }
    const template = $("aiProviderTemplate");
    template.value = "";
    template.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal($("aiProfileDetails").open, true);
    $("aiProfileName").value = name;
    $("aiProfileEndpoint").value = endpoint;
    $("aiProfileModel").value = "model";
    $("aiProfileKey").value = key;
    await submit("aiProfileForm");
  }

  await addProfile("Local", "http://127.0.0.1:11434/v1");
  await addProfile("Remote", "https://api.example.org/v1", "test-secret");
  assert.equal($("aiProfiles").children.length, 2);
  assert.equal($("aiProfileKey").value, "");
  assert.equal(window.document.body.innerHTML.includes("test-secret"), false);
  assert.equal(button("profile-2", "activate"), null);
  assert.deepEqual(state.requests.map(({ type }) => type), ["AI_CONFIG_GET", "AI_PROFILE_CONNECT", "AI_PROFILE_CONNECT"]);
  assert.equal(Object.hasOwn(state.requests.at(-1), "autoOnSave"), false);

  state.testError = "AUTH_ERROR";
  await click(button("profile-2", "test"));
  assert.match($("aiProfileNotice").textContent, /rejected authorization/);
  assert.equal(state.current.activeId, "profile-2");
  state.testError = null;

  await click(button("profile-1", "activate"));
  assert.deepEqual(state.requests.at(-1), { type: "AI_CONFIG_UPDATE", expectedRevision: 2,
    config: { activeId: "profile-1", enabled: true } });
  assert.match($("aiDestination").textContent, /http:\/\/127\.0\.0\.1:11434\/v1/);
  assert.equal($("aiMode").textContent, "On demand");
  assert.equal($("aiEnabled").checked, true);
});

test("an existing untested profile can be tested and enabled with its saved key", async (t) => {
  const profile = { id: "existing", name: "Existing", endpoint: "https://api.example.org/v1",
    model: "older", tested: false, hasKey: true, thinkingMode: "default" };
  const { $, state, button, click } = await open(t, { config: { profiles: [profile] } });
  assert.equal($("aiProfileForm").hidden, true);
  assert.equal(button(profile.id, "test").textContent, "Test and enable");
  assert.equal(button(profile.id, "activate"), null);
  await click(button(profile.id, "test"));
  assert.deepEqual(state.requests.at(-1), {
    type: "AI_PROFILE_CONNECT", expectedRevision: 0,
    profile: { id: profile.id, name: profile.name, endpoint: profile.endpoint, model: profile.model, thinkingMode: profile.thinkingMode }
  });
  assert.equal(state.current.enabled, true);
  assert.equal(state.current.activeId, profile.id);
  assert.equal(state.current.profiles[0].hasKey, true);
});

test("the optional vision picker verifies once and adds a separate model using the existing form", async (t) => {
  const profile = { id: "text", name: "Text", endpoint: "https://api.example.org/v1",
    model: "text-model", tested: true, hasKey: true, thinkingMode: "default" };
  const { $, state, submit, window } = await open(t, { config: { enabled: true, activeId: profile.id, profiles: [profile] } });
  const selector = $("aiVisionProfile");
  const choose = async value => {
    selector.value = value;
    selector.dispatchEvent(new window.Event("change", { bubbles: true }));
    await settle();
  };
  assert.equal(selector.value, "");
  assert.match(selector.options[1].textContent, /text model/);
  await choose(profile.id);
  assert.deepEqual(state.requests.at(-1), { type: "AI_PROFILE_TEST_VISION", id: profile.id, select: true, expectedRevision: 0 });
  assert.equal(selector.value, profile.id);
  await choose("");
  assert.deepEqual(state.requests.at(-1).config, { visionProfileId: null });
  await choose(profile.id);
  assert.equal(state.requests.at(-1).type, "AI_CONFIG_UPDATE");
  await choose("add");
  assert.equal($("aiProfileForm").hidden, false);
  assert.equal($("aiEditHeading").textContent, "Vision model profile");
  $("aiProfileName").value = "Separate image model";
  $("aiProfileModel").value = "image-fixture";
  $("aiProfileEndpoint").value = "https://vision.example.org/v1";
  $("aiProfileKey").value = "synthetic-test-key";
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_TEST_VISION");
  assert.equal(selector.value, "profile-2");
  assert.equal(state.current.activeId, profile.id);
});

test("automation is explicit during setup and the on-demand switch preserves advanced choices", async (t) => {
  const { $, state, submit, click } = await open(t, { language: "zh-CN" });
  assert.match($("aiConnectAutoHint").textContent, /所选模型.*网页内容.*计费/);
  await click($("aiConnectAuto"));
  $("aiProfileKey").value = "fixture-key";
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).autoOnSave, true);
  assert.equal($("aiAutoOnSave").checked, true);
  assert.equal($("aiSaveMode").value, "smart");
  assert.equal($("aiAutoApply").checked, true);
  await click($("aiAutoOnSave"));
  assert.equal($("aiMode").textContent, "仅手动使用");
  assert.equal($("aiSaveMode").value, "smart");
  assert.equal($("aiAutoApply").checked, true);
  assert.equal($("aiSaveMode").disabled, true);
  assert.equal($("aiAutoApply").disabled, false);
  assert.equal($("aiSaveModeRow").hidden, true);
  assert.equal($("aiAutoApply").closest(".ai-row").hidden, false);
  await click($("aiAutoApply"));
  assert.equal(state.current.autoApply, false);
  assert.equal(state.current.autoWrite, true);
  await click($("aiAutoOnSave"));
  assert.equal($("aiAutoOnSave").checked, true);
  assert.equal($("aiSaveMode").disabled, false);
  assert.equal($("aiAutoApply").disabled, false);
  assert.equal($("aiSaveModeRow").hidden, false);
  assert.equal($("aiAutoApply").closest(".ai-row").hidden, false);
  assert.match($("aiMode").textContent, /仅建议.*自动生成标题和摘要/);
});

test("resuming automatic mode preserves an existing independent writing-only preference", async (t) => {
  const profile = { id: "chosen", name: "Local", endpoint: "https://api.example.com/v1", model: "fixture", tested: true };
  const { $, state, click } = await open(t, {
    config: { enabled: true, autoOnSave: true, autoClassify: false, autoWrite: true, autoApply: false,
      activeId: profile.id, profiles: [profile] }
  });
  await click($("aiAutoOnSave"));
  await click($("aiAutoOnSave"));
  assert.equal(state.current.autoOnSave, true);
  assert.equal(state.current.autoWrite, true);
  assert.equal(state.current.autoClassify, false);
  assert.equal(state.current.autoApply, false);
  assert.equal($("aiSaveMode").value, "write");
});

test("automatic processing uses a single mode choice and keeps draft language in Advanced settings", async (t) => {
  const profile = { id: "chosen", name: "Local", endpoint: "https://api.example.com/v1", model: "fixture", tested: true };
  const { $, click, state, window } = await open(t, { config: { activeId: profile.id, profiles: [profile] } });
  const mode = $("aiSaveMode");
  const language = $("aiWritingLanguage");
  assert.equal(mode.value, "classify");
  assert.equal(mode.disabled, true);
  assert.equal(mode.getAttribute("aria-describedby"), "aiSaveModeHint");
  assert.match($("aiSaveModeHint").textContent, /drafts titles and summaries.*keeps your edits/);
  assert.equal(language.closest("details").id, "aiAdvanced");
  assert.deepEqual(Array.from(language.options, ({ value, textContent }) => [value, textContent]),
    [["zh-CN", "Simplified Chinese"], ["source", "Source language"], ["en", "English"]]);
  assert.equal(language.value, "zh-CN");
  await click($("aiEnabled"));
  assert.equal(mode.disabled, false);
  mode.value = "write";
  mode.dispatchEvent(new window.Event("change"));
  await settle();
  assert.deepEqual(state.requests.at(-1), {
    type: "AI_CONFIG_UPDATE", config: { autoWrite: true, autoClassify: false }, expectedRevision: 1
  });
  assert.equal(mode.value, "write");
  assert.equal($("aiAutoApply").checked, false);
  language.value = "source";
  language.dispatchEvent(new window.Event("change"));
  await settle();
  assert.deepEqual(state.requests.at(-1), { type: "AI_CONFIG_UPDATE", config: { writingLanguage: "source" }, expectedRevision: 2 });
  assert.equal(language.value, "source");
  await click($("aiEnabled"));
  assert.equal(state.current.autoWrite, true);
  assert.equal(state.current.autoClassify, false);
  assert.equal(mode.disabled, true);
});

test("an old settings tab refreshes its writing controls after a conflicting language change", async (t) => {
  const profile = { id: "chosen", name: "Local", endpoint: "https://api.example.com/v1", model: "fixture", tested: true };
  const older = await open(t, { language: "zh-CN", config: { enabled: true, activeId: profile.id, profiles: [profile] } });
  const newer = await open(t, { sharedConfig: older.state.current });
  assert.match(older.$("aiSaveModeHint").textContent, /拟写标题和摘要.*手写内容会保留/);
  newer.$("aiSaveMode").value = "smart";
  newer.$("aiSaveMode").dispatchEvent(new newer.window.Event("change"));
  await settle();
  const language = older.$("aiWritingLanguage");
  language.value = "en";
  language.dispatchEvent(new older.window.Event("change"));
  await settle();
  assert.deepEqual(older.state.requests.at(-2), { type: "AI_CONFIG_UPDATE", config: { writingLanguage: "en" }, expectedRevision: 0 });
  assert.equal(older.state.requests.at(-1).type, "AI_CONFIG_GET");
  assert.equal(language.value, "zh-CN");
  assert.equal(older.$("aiSaveMode").value, "smart");
  assert.match(older.$("aiModeNotice").textContent, /其他标签页更改/);
});

test("reports settings failures in Chinese, supports retry, and saves both privacy lists together", async (t) => {
  const { $, click, submit, state, window } = await open(t, {
    language: "zh-CN",
    fixture(state) { state.readError = "STORAGE_UNAVAILABLE"; }
  });
  assert.equal(window.document.documentElement.lang, "zh-CN");
  assert.match($("aiExcludedDomainsHint").textContent, /跳过.*子域名.*隐身窗口/);
  assert.equal($("aiControls").hidden, true);
  assert.match($("aiLoadError").textContent, /无法读取/);
  state.readError = null;
  await click($("aiRetryLoad"));
  assert.equal($("aiControls").hidden, false);
  $("aiExcludedDomains").value = " example.com \n\n private.example.org ";
  assert.equal($("aiLimitBodySites").checked, false);
  assert.equal($("aiBodySites").hidden, true);
  await click($("aiLimitBodySites"));
  assert.equal($("aiBodySites").hidden, false);
  $("aiBodyDomains").value = "example.com\nexample.org";
  await submit("aiSitesForm");
  assert.deepEqual(state.requests.at(-1), {
    type: "AI_CONFIG_UPDATE",
    expectedRevision: 0,
    config: { excludedDomains: ["example.com", "private.example.org"], bodyMode: "listed", bodyDomains: ["example.com", "example.org"] }
  });
  assert.equal($("aiExcludedDomains").value, "example.com\nprivate.example.org");
  assert.match($("aiSitesNotice").textContent, /已保存/);
  await click($("aiLimitBodySites"));
  await submit("aiSitesForm");
  assert.equal(state.current.bodyMode, "all");
  assert.equal($("aiBodySites").hidden, true);
  assert.deepEqual(state.current.bodyDomains, ["example.com", "example.org"]);
  assert.deepEqual(state.current.excludedDomains, ["example.com", "private.example.org"]);
});

test("ordinary edits omit saved keys and require an explicit action to remove the key or profile", async (t) => {
  const profile = { id: "remote", name: "Personal", endpoint: "https://api.example.org/v1", model: "rainbow", tested: true, hasKey: true };
  const { $, state, button, click, submit } = await open(t, { config: { enabled: true, profiles: [profile], activeId: profile.id } });
  await click(button("remote", "edit"));
  assert.equal($("aiProfileKey").value, "");
  assert.equal($("aiProfileKey").type, "password");
  $("aiProfileName").value = "Renamed";
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_SAVE");
  assert.deepEqual(state.requests.at(-1).profile, { id: "remote", name: "Renamed", endpoint: profile.endpoint, model: profile.model });
  assert.equal(state.current.profiles[0].hasKey, true);
  await click(button("remote", "edit"));
  const primary = $("aiProfileForm").querySelector("button[type=submit]");
  $("aiProfileEndpoint").value = "";
  state.testError = "AUTH_ERROR";
  await click($("aiClearKey"));
  assert.equal(primary.textContent, "Clear key and disconnect");
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_SAVE");
  assert.deepEqual(state.requests.at(-1).profile, {
    id: profile.id, name: "Renamed", endpoint: profile.endpoint, model: profile.model, clearKey: true, thinkingMode: "default"
  });
  assert.equal(state.current.profiles[0].hasKey, false);
  assert.equal(state.current.profiles[0].tested, false);
  assert.equal(state.current.activeId, null);
  assert.match($("aiProfileNotice").textContent, /Key cleared/);

  state.confirm = false;
  await click(button("remote", "delete"));
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_SAVE");
  state.confirm = true;
  await click(button("remote", "delete"));
  assert.deepEqual(state.requests.at(-1), { type: "AI_PROFILE_DELETE", id: "remote", expectedRevision: 2 });
  assert.equal($("aiMode").textContent, "Model required");
  assert.equal($("aiDestination").textContent, "Select a model to see where requests will go.");
});

test("renaming a tested profile saves locally while AI is off, and only the explicit selection enables it", async (t) => {
  const profile = { id: "chosen", name: "Local", endpoint: "http://127.0.0.1:11434/v1", model: "fixture", tested: true };
  const { $, state, button, click, submit, window } = await open(t, { config: {
    enabled: false, autoWrite: true, autoApply: true, activeId: profile.id, profiles: [profile]
  } });
  await click(button(profile.id, "edit"));
  const primary = $("aiProfileForm").querySelector("button[type=submit]");
  assert.equal(primary.textContent, "Save name");
  $("aiProfileModel").value = "fixture-v2";
  $("aiProfileModel").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(primary.textContent, "Connect and enable");
  $("aiProfileModel").value = profile.model;
  $("aiProfileModel").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(primary.textContent, "Save name");
  $("aiProfileName").value = "Renamed";
  state.testError = "AUTH_ERROR";
  await submit("aiProfileForm");
  assert.equal(state.requests.at(-1).type, "AI_PROFILE_SAVE");
  assert.equal(state.current.enabled, false);
  assert.equal(state.current.activeId, profile.id);
  assert.equal(state.current.profiles[0].tested, true);
  assert.equal(state.current.profiles[0].name, "Renamed");
  await click(button(profile.id, "activate"));
  assert.equal(state.requests.at(-1).type, "AI_CONFIG_UPDATE");
  assert.equal(state.current.enabled, true);
  assert.equal(state.current.autoWrite, true);
  assert.equal(state.current.autoApply, true);
});

test("a stale settings tab cannot undo another tab's exclusion or restore a revoked body grant", async (t) => {
  const older = await open(t, {
    config: { excludedDomains: ["existing.example.com"], bodyMode: "listed", bodyDomains: ["revoked.example.com"], revision: 12 }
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
      leafMoorItems: [{ id: "a", aiRevision: 7, aiExcluded: true }, { id: "b", kind: "tabs" }],
      leafMoorProjects: [{ id: "p", aiEligible: true, aiKeywords: ["plants"] }],
      leafMoorAIJobs: { body: "transient contents" },
      leafMoorAIConfig: { key: secret }
    },
    fixture(state, window) {
      window.Blob = globalThis.Blob;
      window.URL.createObjectURL = (blob) => {
        backup = blob;
        return "blob:chrome-extension://leafmoor/mock";
      };
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = () => {};
    }
  });
  assert.equal($("openAiSettings").getAttribute("href"), "ai-settings.html");
  assert.equal($("aiSettingsHeading").textContent, "AI assistant");
  assert.match($("aiSettingsHeading").closest("section").textContent, /open pages, saved GitHub or X text, or public pages.*exclude sites/);
  assert.equal($("aiSettingsSummary").textContent, "Off. “Local” is ready");
  assert.deepEqual(state.requests, [{ type: "AI_SETTINGS_STATUS" }]);
  await click($("exportBtn"));
  const payload = JSON.parse(await backup.text());
  assert.equal(payload.version, 6);
  assert.deepEqual(payload.items, [{ id: "a", aiExcluded: true }, { id: "b", kind: "tabs" }]);
  assert.deepEqual(payload.projects, [{ id: "p", aiEligible: true, aiKeywords: ["plants"] }]);
  assert.equal(Object.hasOwn(payload, "leafMoorAIJobs"), false);
  assert.equal(JSON.stringify(payload).includes(secret), false);
});

test("collection export includes the valid last AI undo without runtime fingerprints", { timeout: 3000 }, async (t) => {
  let exportBlob;
  const exported = new Promise(resolve => { exportBlob = resolve; });
  const { $, state, window } = await open(t, {
    page: "settings",
    fixture(_state, window) {
      window.eval(read("ai-writing.js"));
      Object.defineProperty(window, "crypto", { value: require("node:crypto").webcrypto });
      window.TextEncoder = TextEncoder;
      window.Blob = globalThis.Blob;
      window.URL.createObjectURL = blob => {
        exportBlob(blob);
        return "blob:chrome-extension://leafmoor/mock";
      };
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = () => {};
    }
  });
  const before = { id: "page", url: "https://example.com/post", title: "Handwritten title", titleEdited: true };
  const writer = window.LeafMoorWriting;
  const item = writer.apply(before, { title: "AI title" }, writer.snapshot(before), { manual: true });
  await writer.recordAIWrite(before, item, 7, "latest-op", ["title"]);
  item.projectId = "target";
  const appliedAt = item.aiWriting.title.quickWrite.appliedAt;
  item.aiWriting.projectMove = { jobId: "job", batchId: "latest-op", generation: 7, previousId: null, targetId: "target", appliedAt };
  state.store.leafMoorCollectionGeneration = 7;
  state.store.leafMoorItems = [item, { ...item, id: "unrelated", projectId: "other" }];
  state.store.leafMoorProjects = [{ id: "target", name: "Target" }, { id: "other", name: "Other" }];
  $("exportBtn").click();
  const payload = JSON.parse(await (await exported).text());
  assert.deepEqual(payload.items[0].aiUndo, {
    fields: { title: { operationId: "latest-op", appliedAt, previous: { value: "Handwritten title", source: "manual", edited: true } } },
    project: { operationId: "latest-op", previousId: null, targetId: "target", appliedAt }
  });
  assert.equal(payload.items[0].aiWriting.title.quickWrite, undefined);
  assert.equal(payload.items[1].aiUndo, undefined);
  assert.equal(JSON.stringify(payload).includes("fingerprint"), false);
});
