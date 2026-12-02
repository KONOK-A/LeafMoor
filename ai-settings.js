(function () {
  const copy = {
    title: ["AI 分类", "AI classification"],
    entryLabel: ["模型与隐私", "Models and privacy"],
    openSettings: ["打开 AI 设置", "Open AI settings"],
    backToSettings: ["返回设置", "Back to settings"],
    intro: ["让模型为新收藏推荐项目。请先测试并选用自己的模型。", "Get project suggestions for new saves. Start by testing and selecting your own model."],
    loading: ["正在读取 AI 设置…", "Loading AI settings…"],
    loadError: ["无法读取 AI 设置，请重试。", "AI settings couldn’t be loaded. Try again."],
    conflictLoadError: ["设置已在其他标签页更改，暂时无法读取最新设置。请重试，查看后重新修改。", "Settings changed in another tab and couldn’t be refreshed. Retry to see the latest settings before making your changes again."],
    retry: ["重试", "Retry"],
    modeHeading: ["分类方式", "Classification mode"],
    enableLabel: ["启用 AI 分类", "Enable AI classification"],
    enableHint: ["测试并选用一个模型配置后，即可开启 AI 分类。", "Test and select a model profile to enable AI classification."],
    enabledProfileHint: ["为新收藏提供项目建议。", "Get project suggestions for new saves."],
    autoApplyLabel: ["自动移动", "Move automatically"],
    autoApplyHint: ["模型与唯一匹配的项目名称或关键词一致时，可将符合条件的新收藏从收件箱移入项目。保存时手动选的位置优先。", "Eligible new saves can move from Inbox when the model agrees with a single project name or keyword match. Your choice of location when saving takes priority."],
    off: ["已关闭", "Off"],
    modelRequired: ["需要选用模型", "Model required"],
    suggest: ["仅建议", "Suggestions only"],
    automatic: ["自动移动", "Automatic moves"],
    destination: ["请求目标为 {endpoint}", "Requests go to {endpoint}"],
    noDestination: ["选用模型后，这里会显示请求目标。", "Select a model to see where requests will go."],
    sentFields: ["分类请求会发送网页标题、站点域名、现有摘要，以及候选项目的临时编号、名称、备注和关键词。只有下方允许的站点可能附带正文片段。", "Classification sends the page title, hostname, and existing summary, plus a temporary label, name, note, and keywords for each candidate project. Pages can include an excerpt when their hostname is allowed below."],
    profilesHeading: ["模型配置", "Model profiles"],
    addProfile: ["添加配置", "Add profile"],
    profilesHint: ["连接测试会向该配置的 API 地址发送合成样例。测试通过后可选用该配置。", "A connection test sends a synthetic example to the profile’s API endpoint. Select the profile after it passes."],
    emptyProfiles: ["还没有模型配置。添加一个 OpenAI 兼容的服务开始。", "No model profiles yet. Add an OpenAI-compatible service to get started."],
    newProfile: ["新模型配置", "New model profile"],
    editProfile: ["编辑模型配置", "Edit model profile"],
    profileName: ["配置名称", "Profile name"],
    profileModel: ["模型 ID", "Model ID"],
    profileEndpoint: ["API 地址", "API endpoint"],
    endpointHint: ["使用兼容 Chat Completions 的服务地址，例如以 /v1 结尾。远程地址需要 HTTPS，回环地址可用 HTTP。", "Use a Chat Completions-compatible base URL, such as one ending in /v1. Remote endpoints require HTTPS. Loopback addresses can use HTTP."],
    profileKey: ["API 密钥", "API key"],
    keyMissing: ["如果该服务允许免密钥访问，可以留空。", "Leave blank if your service accepts requests without a key."],
    keySaved: ["已保存密钥。只修改名称时可留空。修改地址或模型时，请输入密钥或选择删除。", "A key is saved. Leave blank to keep it when renaming. When changing the endpoint or model, enter a key or choose to remove it."],
    keyStorage: ["密钥仅保存在此浏览器配置文件中，不随收藏备份导出。请求 API 时使用该配置的密钥进行身份验证。", "Keys are stored in this browser profile and stay out of collection backups. The API uses this profile’s key to authenticate requests."],
    clearKey: ["删除已保存的密钥", "Remove saved key"],
    keyConfigured: ["已保存密钥", "Key saved"],
    keyNotConfigured: ["未设置密钥", "No key saved"],
    saveProfile: ["保存配置", "Save profile"],
    cancel: ["取消", "Cancel"],
    test: ["测试连接", "Test connection"],
    activate: ["选用", "Use model"],
    edit: ["编辑", "Edit"],
    delete: ["删除", "Delete"],
    active: ["已选用", "Selected"],
    testPassed: ["测试通过", "Test passed"],
    testNeeded: ["待测试", "Test required"],
    deleteQuestion: ["删除「{name}」？", "Delete “{name}”?"],
    deleteMessage: ["这将移除此模型配置及其保存的 API 密钥。", "This removes the model profile and its saved API key."],
    modelDetails: ["模型 {model}", "Model {model}"],
    profileAction: ["{action}「{name}」", "{action} for “{name}”"],
    saving: ["正在保存…", "Saving…"],
    testing: ["正在发送合成样例并测试连接…", "Testing the connection with a synthetic example…"],
    deleting: ["正在删除配置…", "Deleting profile…"],
    profileSaved: ["配置已保存。", "Profile saved."],
    connectionPassed: ["「{name}」的连接测试通过。", "“{name}” passed the connection test."],
    modelActivated: ["已选用「{name}」。", "“{name}” is selected."],
    profileDeleted: ["已删除「{name}」。", "“{name}” was deleted."],
    modeSaved: ["分类方式已保存。", "Classification mode saved."],
    privacyHeading: ["网站隐私", "Site privacy"],
    excludedDomains: ["排除的网站", "Excluded sites"],
    excludedHint: [
      "这些域名及其子域名跳过 AI 分类。排除优先于正文许可。从 1.68 起，在隐身窗口新收藏的网页会标记为排除。旧收藏没有隐身来源记录，只能手动选择后整理。选择前，请将私密网址的域名加入排除列表。",
      "These hostnames and their subdomains skip AI classification. Exclusions take precedence over permission to share excerpts. Starting in 1.68, new saves from incognito windows are marked as excluded. Older saves lack this record and can only be organized by selecting them manually. Before selecting, add the domains of private URLs to the exclusion list."
    ],
    bodyDomains: ["允许提供正文的网站", "Sites allowed to share excerpts"],
    bodyHint: ["摘要不足 80 个字符或缺失时，可从已打开且经过核对的网页发送最多 6,000 个字符的正文。许可仅适用于列出的域名。", "When the summary is missing or under 80 characters, LaterOn can send up to 6,000 characters of text from a verified open page. Permission applies only to the exact hostnames listed."],
    domainsFormat: ["每行填一个域名，例如 example.com。", "Enter one hostname per line, such as example.com."],
    saveSites: ["保存网站规则", "Save site rules"],
    sitesSaved: ["网站规则已保存。", "Site rules saved."],
    entryOff: ["AI 分类已关闭", "AI classification is off"],
    entryReady: ["已关闭，可启用「{name}」", "Off. “{name}” is ready"],
    entryMode: ["{mode} · {name}", "{mode} · {name}"],
    errorGeneric: ["操作未完成，请重试。", "This action couldn’t be completed. Try again."],
    STORAGE_UNAVAILABLE: ["无法访问 AI 设置存储，请重试。", "AI settings storage is unavailable. Try again."],
    INVALID_PROFILE: ["请检查配置名称和模型 ID。", "Check the profile name and model ID."],
    INVALID_ENDPOINT: ["请输入有效的 HTTPS 地址或 HTTP 回环地址。请移除地址中的登录信息、查询参数和片段。", "Enter a valid HTTPS or HTTP loopback address. Remove login details, query parameters, and fragments from the URL."],
    INVALID_KEY: ["请重新输入 API 密钥，或选择删除已保存的密钥。", "Re-enter the API key or choose to remove the saved key."],
    PROFILE_NOT_FOUND: ["找不到此配置。请刷新设置后重试。", "This profile is unavailable. Reload settings and try again."],
    PROFILE_LIMIT: ["已达到配置数量上限。删除一个配置后可继续添加。", "The profile limit has been reached. Delete a profile to add another."],
    PROFILE_UNTESTED: ["请先通过连接测试，再选用此配置。", "Pass the connection test before selecting this profile."],
    INVALID_CONFIG: ["设置未保存。请检查模型配置后重试。", "Settings weren’t saved. Check the model profile and try again."],
    INVALID_DOMAIN: ["请填写有效域名。每行一个，每份名单最多 100 个。", "Enter valid hostnames, one per line, up to 100 per list."],
    configRefreshed: ["设置已在其他标签页更改。已显示最新设置，并清除未保存的修改。请查看后重新修改。", "Settings changed in another tab. The latest settings are shown and unsaved edits were cleared. Review them before making your changes again."],
    TEST_IN_PROGRESS: ["此配置正在测试，请等待测试完成。", "This profile is already being tested. Wait for the test to finish."],
    TEST_FAILED: ["合成样例测试未通过。请检查模型配置后重试。", "The synthetic test failed. Check the model settings and try again."],
    ABORTED: ["连接测试已中止，请重试。", "The connection test stopped. Try again."],
    TIMEOUT: ["连接测试超时。请确认服务已启动，再重试。", "The connection test timed out. Check that your service is running and try again."],
    NETWORK_ERROR: ["无法连接服务。请检查 API 地址和网络连接。", "The service couldn’t be reached. Check the API endpoint and your connection."],
    AUTH_ERROR: ["服务拒绝授权。请检查 API 密钥及其模型访问权限。", "The service rejected authorization. Check the API key and its model access."],
    RATE_LIMIT: ["服务已限流。请检查用量配额，稍后重试。", "The service rate limit was reached. Check your usage and try again later."],
    HTTP_ERROR: ["服务返回错误。请检查 API 地址与模型 ID。", "The service returned an error. Check the API endpoint and model ID."],
    INVALID_RESPONSE: ["服务返回了无法使用的结果。请检查模型是否兼容 Chat Completions。", "The service returned a result LaterOn couldn’t use. Check that the model is compatible with Chat Completions."]
  };

  const $ = (id) => document.getElementById(id);
  const back = $("aiBackToSettings");
  if (back) window.LaterOnTabs?.bindBackLink(back);
  const t = (key, values) => copy[key][document.documentElement.lang === "en" ? 1 : 0]
    .replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? "");

  async function request(type, payload = {}) {
    const response = await chrome.runtime.sendMessage({ type, ...payload });
    if (!response?.ok || !Array.isArray(response.config?.profiles) || !Number.isSafeInteger(response.config.revision)) {
      throw new Error(response?.error || "STORAGE_UNAVAILABLE");
    }
    return response;
  }

  function activeProfile(config) {
    return config.profiles.find((profile) => profile.tested && profile.id === config.activeId);
  }

  function mode(config) {
    if (!config.enabled) return t("off");
    if (!activeProfile(config)) return t("modelRequired");
    return t(config.autoApply ? "automatic" : "suggest");
  }

  async function setupEntry(summary) {
    summary.textContent = t("loading");
    try {
      const status = await chrome.runtime.sendMessage({ type: "AI_SETTINGS_STATUS" });
      if (!status?.ok) throw new Error("STORAGE_UNAVAILABLE");
      const name = status.activeName;
      summary.textContent = status.enabled
        ? (status.ready ? t("entryMode", { mode: t(status.autoApply ? "automatic" : "suggest"), name }) : t("modelRequired"))
        : (status.ready ? t("entryReady", { name }) : t("entryOff"));
    } catch {
      summary.textContent = t("loadError");
    }
  }

  function setupPage() {
    document.title = `LaterOn · ${t("title")}`;
    const enabled = $("aiEnabled");
    const autoApply = $("aiAutoApply");
    const profiles = $("aiProfiles");
    const profileForm = $("aiProfileForm");
    const addProfile = $("aiAddProfile");
    const name = $("aiProfileName");
    const model = $("aiProfileModel");
    const endpoint = $("aiProfileEndpoint");
    const key = $("aiProfileKey");
    const clearKey = $("aiClearKey");
    const excluded = $("aiExcludedDomains");
    const body = $("aiBodyDomains");
    const profileNotice = $("aiProfileNotice");
    const siteNotice = $("aiSitesNotice");
    const modeNotice = $("aiModeNotice");
    let config;
    let editorId;
    let busy = false;
    let conflictNotice;

    function showNotice(el, message = "", error = false) {
      el.textContent = message;
      el.dataset.error = String(error);
    }

    function renderAvailability() {
      const active = activeProfile(config);
      enabled.disabled = !active && !config.enabled;
      autoApply.disabled = !config.enabled || !active;
      for (const control of $("aiControls").querySelectorAll("button, input[role='switch']")) {
        control.setAttribute("aria-disabled", String(busy || control.disabled));
      }
      for (const field of [name, model, endpoint, key, excluded, body]) field.readOnly = busy;
      clearKey.disabled = busy;
    }

    function renderMode() {
      enabled.checked = !!config.enabled;
      autoApply.checked = !!config.autoApply;
      const modeLabel = $("aiMode");
      modeLabel.textContent = mode(config);
      modeLabel.dataset.enabled = String(config.enabled && !!activeProfile(config));
      const active = activeProfile(config);
      $("aiEnabledHint").textContent = t(active ? "enabledProfileHint" : "enableHint");
      $("aiDestination").textContent = active
        ? t("destination", { endpoint: active.requestUrl || active.endpoint })
        : t("noDestination");
      renderAvailability();
    }

    function renderSites() {
      excluded.value = config.excludedDomains.join("\n");
      body.value = config.bodyDomains.join("\n");
    }

    function textElement(tag, text, className = "") {
      const el = document.createElement(tag);
      el.textContent = text;
      el.className = className;
      return el;
    }

    function profileButton(profile, action, disabled = false) {
      const btn = textElement("button", t(action), action === "delete" ? "setting-action ai-delete" : "setting-action");
      btn.type = "button";
      btn.disabled = disabled;
      btn.dataset.action = action;
      btn.setAttribute("aria-label", t("profileAction", { action: t(action), name: profile.name }));
      return btn;
    }

    function renderProfiles(focusId, focusAction) {
      const entries = config.profiles.map((profile) => {
        const row = document.createElement("li");
        row.className = "ai-profile";
        row.dataset.profileId = profile.id;
        const header = document.createElement("div");
        header.className = "ai-profile-header";
        const selected = profile.id === config.activeId && profile.tested;
        const state = [t(selected ? "active" : profile.tested ? "testPassed" : "testNeeded"), t(profile.hasKey ? "keyConfigured" : "keyNotConfigured")];
        header.append(textElement("h3", profile.name), textElement("p", state.join(" · "), "ai-note"));
        const actions = document.createElement("div");
        actions.className = "ai-actions";
        actions.append(profileButton(profile, "test"));
        if (!selected) actions.append(profileButton(profile, "activate", !profile.tested));
        actions.append(profileButton(profile, "edit"), profileButton(profile, "delete"));
        row.append(header, textElement("p", t("modelDetails", { model: profile.model }), "ai-note ai-profile-meta"),
          textElement("p", profile.endpoint, "ai-note"), actions);
        return row;
      });
      profiles.replaceChildren(...entries);
      $("aiEmptyProfiles").hidden = config.profiles.length > 0;
      if (focusId) {
        const row = entries.find((entry) => entry.dataset.profileId === focusId);
        (row?.querySelector(`[data-action="${focusAction}"]:not(:disabled)`) || addProfile).focus();
      }
    }

    async function load() {
      $("aiLoadError").hidden = true;
      $("aiLoading").hidden = false;
      try {
        ({ config } = await request("AI_CONFIG_GET"));
        renderProfiles();
        renderSites();
        renderMode();
        $("aiControls").hidden = false;
        if (conflictNotice) {
          showNotice(conflictNotice, t("configRefreshed"), true);
          if (conflictNotice === profileNotice) addProfile.focus();
          conflictNotice = undefined;
        }
      } catch {
        $("aiControls").hidden = true;
        $("aiLoadMessage").textContent = t(conflictNotice ? "conflictLoadError" : "loadError");
        $("aiLoadError").hidden = false;
        if (conflictNotice) $("aiRetryLoad").focus();
      } finally {
        $("aiLoading").hidden = true;
      }
    }

    async function change(type, payload, notice, waiting, complete, onSuccess) {
      if (busy) return;
      busy = true;
      renderAvailability();
      showNotice(notice, t(waiting));
      try {
        const response = await request(type, { expectedRevision: config.revision, ...payload });
        config = response.config;
        onSuccess?.(response);
        showNotice(notice, complete);
      } catch (error) {
        if (error.message === "CONFIG_CHANGED") {
          closeEditor();
          for (const sectionNotice of [modeNotice, profileNotice, siteNotice]) showNotice(sectionNotice);
          conflictNotice = notice;
          await load();
        } else {
          showNotice(notice, t(Object.hasOwn(copy, error.message) ? error.message : "errorGeneric"), true);
        }
      } finally {
        busy = false;
        renderMode();
      }
    }

    function openEditor(profile) {
      editorId = profile?.id;
      profileForm.reset();
      name.value = profile?.name || "";
      model.value = profile?.model || "";
      endpoint.value = profile?.endpoint || "";
      $("aiEditHeading").textContent = t(profile ? "editProfile" : "newProfile");
      $("aiProfileKeyHint").textContent = t(profile?.hasKey ? "keySaved" : "keyMissing");
      $("aiClearKeyRow").hidden = !profile?.hasKey;
      profileForm.hidden = false;
      addProfile.setAttribute("aria-expanded", "true");
      showNotice(profileNotice);
      name.focus();
    }

    function closeEditor() {
      editorId = undefined;
      profileForm.reset();
      profileForm.hidden = true;
      addProfile.setAttribute("aria-expanded", "false");
    }

    function updateMode(event) {
      const toggle = event.currentTarget;
      const field = toggle === enabled ? "enabled" : "autoApply";
      const checked = toggle.checked;
      toggle.checked = !!config[field];
      if (!toggle.disabled) change("AI_CONFIG_UPDATE", { config: { [field]: checked } }, modeNotice, "saving", t("modeSaved"));
    }

    enabled.addEventListener("change", updateMode);
    autoApply.addEventListener("change", updateMode);
    addProfile.addEventListener("click", () => { if (!busy) openEditor(); });
    $("aiCancelEdit").addEventListener("click", () => {
      if (busy) return;
      const row = Array.from(profiles.children).find((el) => el.dataset.profileId === editorId);
      closeEditor();
      showNotice(profileNotice);
      (row?.querySelector('[data-action="edit"]') || addProfile).focus();
    });
    clearKey.addEventListener("change", () => {
      if (clearKey.checked) key.value = "";
    });
    key.addEventListener("input", () => {
      if (key.value.trim()) clearKey.checked = false;
    });

    profileForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const profile = { name: name.value.trim(), model: model.value.trim(), endpoint: endpoint.value.trim() };
      if (editorId) profile.id = editorId;
      if (clearKey.checked) profile.clearKey = true;
      else if (key.value.trim()) profile.key = key.value.trim();
      change("AI_PROFILE_SAVE", { profile }, profileNotice, "saving", t("profileSaved"), (response) => {
        closeEditor();
        renderProfiles(response.id || profile.id, "test");
      });
    });

    profiles.addEventListener("click", async (event) => {
      const btn = event.target.closest("button[data-action]");
      if (!btn || busy) return;
      const id = btn.closest("[data-profile-id]").dataset.profileId;
      const profile = config.profiles.find((entry) => entry.id === id);
      if (!profile) return;
      const values = { name: profile.name };
      switch (btn.dataset.action) {
        case "edit":
          openEditor(profile);
          break;
        case "test":
          change("AI_PROFILE_TEST", { id }, profileNotice, "testing", t("connectionPassed", values), () => renderProfiles(id, "test"));
          break;
        case "activate":
          change("AI_CONFIG_UPDATE", { config: { activeId: id } }, profileNotice, "saving", t("modelActivated", values), () => renderProfiles(id, "edit"));
          break;
        case "delete": {
          const expectedRevision = config.revision;
          if (await window.LaterOnDialog.confirm({
            tone: "danger", title: t("deleteQuestion", values), message: t("deleteMessage"),
            confirmText: t("delete"), cancelText: t("cancel")
          })) {
            change("AI_PROFILE_DELETE", { id, expectedRevision }, profileNotice, "deleting", t("profileDeleted", values), () => {
              if (editorId === id) closeEditor();
              renderProfiles();
              addProfile.focus();
            });
          }
          break;
        }
      }
    });

    $("aiSitesForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const domains = (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      change("AI_CONFIG_UPDATE", { config: { excludedDomains: domains(excluded.value), bodyDomains: domains(body.value) } },
        siteNotice, "saving", t("sitesSaved"), renderSites);
    });
    $("aiRetryLoad").addEventListener("click", load);
    load();
  }

  async function init() {
    await window.LaterOnI18n?.ready;
    document.querySelectorAll("[data-ai-copy]").forEach((el) => { el.textContent = t(el.dataset.aiCopy); });
    const summary = $("aiSettingsSummary");
    if ($("aiSettings")) setupPage();
    else if (summary) {
      setupEntry(summary);
      window.addEventListener("pageshow", (event) => { if (event.persisted) setupEntry(summary); });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.laterOnAIRevision) setupEntry(summary);
      });
    }
  }

  init();
})();
