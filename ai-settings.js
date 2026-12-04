(function () {
  const copy = {
    title: ["AI 助手", "AI assistant"],
    entryLabel: ["标题、摘要与分类", "Titles, summaries, and classification"],
    openSettings: ["打开 AI 设置", "Open AI settings"],
    backToSettings: ["返回设置", "Back to settings"],
    intro: ["连接自己的模型，为收藏拟写标题、摘要并推荐项目。", "Connect your own model to draft titles and summaries and suggest projects for saved pages."],
    loading: ["正在读取 AI 设置…", "Loading AI settings…"],
    loadError: ["无法读取 AI 设置，请重试。", "AI settings couldn’t be loaded. Try again."],
    conflictLoadError: ["设置已在其他标签页更改，暂时无法读取最新设置。请重试，查看后重新修改。", "Settings changed in another tab and couldn’t be refreshed. Retry to see the latest settings before making your changes again."],
    retry: ["重试", "Retry"],
    modeHeading: ["AI 功能", "AI features"],
    enableLabel: ["启用 AI", "Enable AI"],
    enableHint: ["连接并选用模型后即可使用 AI。", "Connect and select a model to use AI."],
    enabledProfileHint: ["可在收藏卡片上拟写，也可多选后批量处理。", "Draft from a bookmark card or select several pages to work on together."],
    autoOnSaveLabel: ["收藏时自动整理", "Organize automatically when saving"],
    autoOnSaveHint: ["开启后按所选方式处理新收藏。模型服务可能计费。", "Process new saves using the selected mode. Your provider may charge for requests."],
    autoApplyLabel: ["明确分类时自动移入项目", "Move clear matches into a project"],
    autoApplyHint: ["适用于等待整理的网页，手动选择的项目优先。关闭后只提供建议。", "Applies to Inbox pages and keeps your own project choices. Turn it off for suggestions only."],
    saveModeLabel: ["处理方式", "Processing mode"],
    saveModeHint: ["智能整理会拟写标题和摘要，并为等待整理的网页分类。手写内容会保留。", "Smart organize drafts titles and summaries and classifies Inbox pages. It keeps your edits."],
    saveModeSmart: ["智能整理", "Smart organize"],
    saveModeWrite: ["仅拟写", "Draft only"],
    saveModeClassify: ["仅分类", "Classify only"],
    advancedHeading: ["高级设置", "Advanced settings"],
    advancedSummary: ["拟写语言和网站规则", "Draft language and site rules"],
    writingLanguageLabel: ["生成标题和摘要的语言", "Title and summary language"],
    writingChinese: ["简体中文", "Simplified Chinese"],
    writingSource: ["原文语言", "Source language"],
    visionModel: ["视觉模型", "Vision model"],
    visionOff: ["未启用", "Off"],
    visionHint: ["图片有助于理解收藏时自动使用。首次选用会发送一张合成图片测试连接。", "Used when images help explain a bookmark. Selecting an untested model sends one synthetic image to verify support."],
    visionCurrent: ["{name}（文本模型）", "{name} (text model)"],
    visionAdd: ["新增视觉模型…", "Add a vision model…"],
    visionEditor: ["视觉模型配置", "Vision model profile"],
    visionConnect: ["测试并选用视觉模型", "Test and select vision model"],
    visionVerified: ["图片已验证", "Image support verified"],
    visionConnected: ["已选用「{name}」处理图片。", "“{name}” will process images."],
    visionDisabled: ["已关闭图片分析。", "Image analysis is off."],
    writingEnglish: ["英语", "English"],
    off: ["已关闭", "Off"],
    modelRequired: ["需要选用模型", "Model required"],
    onDemand: ["仅手动使用", "On demand"],
    suggest: ["仅建议", "Suggestions only"],
    automatic: ["自动移动", "Automatic moves"],
    withWriting: ["{classification} · 自动生成标题和摘要", "{classification} · Automatic titles and summaries"],
    destination: ["请求目标为 {endpoint}", "Requests go to {endpoint}"],
    noDestination: ["选用模型后，这里会显示请求目标。", "Select a model to see where requests will go."],
    sentFields: ["AI 使用所选收藏的标题、摘要和正文。分类时也会参考候选项目。", "AI uses the title, summary and text of the bookmarks being processed. Classification also uses candidate project details."],
    writingDisclosure: ["正文可来自打开的网页、已保存的 GitHub 或 X 原文、公开页面。可在网站规则中排除域名。", "Text can come from open pages, saved GitHub or X text, or public pages. You can exclude sites in the site rules."],
    profilesHeading: ["模型配置", "Model profiles"],
    addProfile: ["添加配置", "Add profile"],
    profilesHint: ["连接时会向服务商发送合成样例。测试通过后自动选用模型并启用 AI。", "Connecting sends a synthetic example to your provider. If the test passes, LeafMoor selects the model and enables AI."],
    newProfile: ["新模型配置", "New model profile"],
    profileDetails: ["模型、API 地址和高级选项", "Model, API endpoint, and advanced options"],
    providerTemplate: ["服务商模板", "Provider template"],
    customTemplate: ["自定义（手动填写）", "Custom (enter manually)"],
    providerDocs: ["官方配置文档", "Provider documentation"],
    templateHint: ["选择模板可填入示例模型和地址，也可直接填写下方字段。", "Choose a template to fill in an example model and endpoint, or enter your own below."],
    qwenBeijing: ["阿里云百炼（北京）", "Alibaba Cloud Model Studio (Beijing)"],
    kimiChina: ["Kimi（中国内地）", "Kimi (China mainland)"],
    ollamaLocal: ["Ollama（本机）", "Ollama (local)"],
    qwenHint: ["预填北京地域按量付费地址。使用业务空间专属地址或其他地域时，请填入与密钥配套的 Base URL。", "The example uses the Beijing pay-as-you-go endpoint. For a dedicated workspace or another region, enter the base URL paired with your key."],
    kimiHint: ["使用与中国内地接口配套的 Kimi 开放平台密钥。", "Use a Kimi platform key for the China mainland endpoint."],
    geminiHint: ["填写 Gemini Developer API 密钥。", "Enter a Gemini Developer API key."],
    ollamaHint: ["本机 Ollama 默认免密钥，可运行 ollama list 查看已安装的模型 ID。", "Local Ollama normally accepts an empty key. Run ollama list to find an installed model ID."],
    thinkingMode: ["DeepSeek 思考模式", "DeepSeek thinking mode"],
    thinkingDefault: ["跟随服务商默认", "Use provider default"],
    thinkingOn: ["开启思考", "Enable thinking"],
    thinkingOff: ["关闭思考", "Disable thinking"],
    thinkingHint: ["连接测试和日常收藏使用同一模式。开启思考可能增加耗时和 token 用量。", "Connection tests and saved pages use the same mode. Thinking can increase latency and token usage."],
    editProfile: ["编辑模型配置", "Edit model profile"],
    profileName: ["配置名称", "Profile name"],
    profileModel: ["模型 ID", "Model ID"],
    profileEndpoint: ["API 地址", "API endpoint"],
    endpointHint: ["使用兼容 Chat Completions 的服务地址，例如以 /v1 结尾。远程地址需要 HTTPS，回环地址可用 HTTP。", "Use a Chat Completions-compatible base URL, such as one ending in /v1. Remote endpoints require HTTPS. Loopback addresses can use HTTP."],
    profileKey: ["API 密钥", "API key"],
    keyMissing: ["如果该服务允许免密钥访问，可以留空。", "Leave blank if your service accepts requests without a key."],
    keySaved: ["留空可沿用已存密钥。更换地址或模型 ID 时请重新填写密钥。", "Leave blank to keep the saved key. Enter a key again if you change the endpoint or model ID."],
    keyStorage: ["密钥仅保存在此浏览器配置文件中，不随收藏备份导出。", "Keys stay in this browser profile and are excluded from collection backups."],
    clearKey: ["清除已保存的密钥", "Clear saved key"],
    keyConfigured: ["已保存密钥", "Key saved"],
    keyNotConfigured: ["未设置密钥", "No key saved"],
    connectProfile: ["连接并启用", "Connect and enable"],
    renameProfile: ["保存名称", "Save name"],
    disconnectProfile: ["清除密钥并断开", "Clear key and disconnect"],
    connectAuto: ["新收藏自动拟写并归类", "Automatically draft and organize new saves"],
    connectAutoHint: ["AI 会拟写标题和摘要，并把明确匹配的网页移入项目。处理时会向所选模型发送网页内容，服务商可能计费。", "AI drafts titles and summaries and moves clear matches into projects. It sends page content to your model, and your provider may charge for requests."],
    cancel: ["取消", "Cancel"],
    test: ["测试连接", "Test connection"],
    testAndEnable: ["测试并启用", "Test and enable"],
    activate: ["选用", "Use model"],
    activateAndEnable: ["选用并启用", "Use and enable"],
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
    profileConnected: ["连接成功，已启用「{name}」。", "Connected and enabled “{name}”."],
    profileRenamed: ["配置名称已保存。", "Profile name saved."],
    profileDisconnected: ["「{name}」的密钥已清除，配置已断开。", "Key cleared and profile “{name}” disconnected."],
    connectionPassed: ["「{name}」的连接测试通过。", "“{name}” passed the connection test."],
    modelActivated: ["已选用「{name}」。", "“{name}” is selected."],
    profileDeleted: ["已删除「{name}」。", "“{name}” was deleted."],
    modeSaved: ["AI 设置已保存。", "AI settings saved."],
    writingSaved: ["标题和摘要设置已保存。", "Title and summary settings saved."],
    excludedDomains: ["排除的网站", "Excluded sites"],
    excludedHint: ["AI 会跳过这些网站及其子域名，也会跳过隐身窗口中新收藏的网页。", "AI skips these sites, their subdomains and new bookmarks saved in private windows."],
    limitBodySites: ["仅对指定网站使用已打开页面或本地快照", "Limit open page text and local snapshots to specific sites"],
    bodyDomains: ["使用本地正文的网站", "Sites that can supply local text"],
    bodyHint: ["按完整域名匹配。其他网站仍可使用公开正文和已有标题、摘要。", "Match exact hostnames. Other sites can still use public text and saved titles and summaries."],
    domainsFormat: ["每行一个域名，例如 example.com。", "Enter one hostname per line, such as example.com."],
    saveSites: ["保存网站规则", "Save site rules"],
    sitesSaved: ["网站规则已保存。", "Site rules saved."],
    entryOff: ["AI 助手已关闭", "AI assistant is off"],
    entryReady: ["已关闭，可启用「{name}」", "Off. “{name}” is ready"],
    entryMode: ["{mode} · {name}", "{mode} · {name}"],
    errorGeneric: ["操作未完成，请重试。", "This action couldn’t be completed. Try again."],
    STORAGE_UNAVAILABLE: ["无法访问 AI 设置存储，请重试。", "AI settings storage is unavailable. Try again."],
    INVALID_PROFILE: ["请检查配置名称和模型 ID。", "Check the profile name and model ID."],
    VISION_UNTESTED: ["请先验证这个模型能读取图片。", "Verify that this model can read images first."],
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
    INVALID_RESPONSE: ["服务返回了无法使用的结果。请检查模型是否兼容 Chat Completions。", "The service returned a result LeafMoor couldn’t use. Check that the model is compatible with Chat Completions."]
  };

  const $ = (id) => document.getElementById(id);
  const providerTemplates = {
    deepseek: { name: "DeepSeek", endpoint: "https://api.deepseek.com/v1", model: "deepseek-flash", docs: "https://api-docs.deepseek.com/" },
    qwen: { nameKey: "qwenBeijing", endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", hint: "qwenHint", docs: "https://help.aliyun.com/zh/model-studio/base-url" },
    kimi: { nameKey: "kimiChina", endpoint: "https://api.moonshot.cn/v1", model: "kimi-k3.1-pro", hint: "kimiHint", docs: "https://platform.moonshot.cn/docs/guide/start-using-kimi-api" },
    openai: { name: "OpenAI", endpoint: "https://api.openai.com/v1", model: "gpt-4.1-mini", docs: "https://developers.openai.com/api/docs/models/gpt-4.1-mini" },
    gemini: { name: "Google Gemini", endpoint: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-flash-latest", hint: "geminiHint", docs: "https://ai.google.dev/gemini-api/docs/openai" },
    openrouter: { name: "OpenRouter", endpoint: "https://openrouter.ai/api/v1", model: "openai/gpt-4.1-mini", docs: "https://openrouter.ai/docs/quickstart" },
    ollama: { nameKey: "ollamaLocal", endpoint: "http://localhost:11434/v1", model: "qwen3:8b", hint: "ollamaHint", docs: "https://docs.ollama.com/api/openai-compatibility" }
  };
  const back = $("aiBackToSettings");
  if (back) window.LeafMoorTabs?.bindBackLink(back);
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
    return onSaveMode(config);
  }

  function onSaveMode(config) {
    if (config.autoOnSave === false) return t("onDemand");
    if (config.autoClassify === false) return t("saveModeWrite");
    const classification = t(config.autoApply ? "automatic" : "suggest");
    return config.autoWrite ? t("withWriting", { classification }) : classification;
  }

  async function setupEntry(summary) {
    summary.textContent = t("loading");
    try {
      const status = await chrome.runtime.sendMessage({ type: "AI_SETTINGS_STATUS" });
      if (!status?.ok) throw new Error("STORAGE_UNAVAILABLE");
      const name = status.activeName;
      summary.textContent = status.enabled
        ? (status.ready ? t("entryMode", { mode: onSaveMode(status), name }) : t("modelRequired"))
        : (status.ready ? t("entryReady", { name }) : t("entryOff"));
    } catch {
      summary.textContent = t("loadError");
    }
  }

  function setupPage() {
    document.title = `LeafMoor · ${t("title")}`;
    const enabled = $("aiEnabled");
    const autoApply = $("aiAutoApply");
    const saveMode = $("aiSaveMode");
    const modeValue = () => config.autoClassify === false ? "write" : config.autoWrite ? "smart" : "classify";
    const autoOnSave = $("aiAutoOnSave");
    const writingLanguage = $("aiWritingLanguage");
    const visionProfile = $("aiVisionProfile");
    const profiles = $("aiProfiles");
    const profileForm = $("aiProfileForm");
    const profileSubmit = profileForm.querySelector("button[type=submit]");
    const details = $("aiProfileDetails");
    const connectAuto = $("aiConnectAuto");
    const template = $("aiProviderTemplate");
    const thinking = $("aiThinkingMode");
    for (const [id, provider] of Object.entries(providerTemplates)) {
      template.add(new Option(provider.name || t(provider.nameKey), id));
    }
    template.add(new Option(t("customTemplate"), ""));
    const addProfile = $("aiAddProfile");
    const name = $("aiProfileName");
    const model = $("aiProfileModel");
    const endpoint = $("aiProfileEndpoint");
    const key = $("aiProfileKey");
    const clearKey = $("aiClearKey");
    const excluded = $("aiExcludedDomains");
    const body = $("aiBodyDomains");
    const limitSites = $("aiLimitBodySites");
    const bodySites = $("aiBodySites");
    limitSites.addEventListener("change", () => { bodySites.hidden = !limitSites.checked; });
    const profileNotice = $("aiProfileNotice");
    const siteNotice = $("aiSitesNotice");
    const modeNotice = $("aiModeNotice");
    let config;
    let editorId;
    let visionEditor = false;
    let lastEndpoint;
    let busy = false;
    let conflictNotice;

    function showNotice(el, message = "", error = false) {
      el.textContent = message;
      el.dataset.error = String(error);
    }

    function renderAvailability() {
      const active = activeProfile(config);
      const paused = config.autoOnSave === false;
      enabled.disabled = !active && !config.enabled;
      autoOnSave.disabled = !config.enabled || !active;
      autoApply.disabled = !config.enabled || !active;
      saveMode.disabled = busy || paused || !config.enabled || !active;
      writingLanguage.disabled = busy;
      visionProfile.disabled = busy;
      for (const control of $("aiControls").querySelectorAll("button, input[role='switch']")) {
        control.setAttribute("aria-disabled", String(busy || control.disabled));
      }
      for (const field of [name, model, endpoint, key, excluded, body]) field.readOnly = busy;
      limitSites.disabled = busy;
      clearKey.disabled = busy;
      connectAuto.disabled = busy;
      template.disabled = busy;
      thinking.disabled = busy;
    }

    function renderMode() {
      enabled.checked = !!config.enabled;
      autoOnSave.checked = config.autoOnSave !== false && !!activeProfile(config);
      autoApply.checked = !!config.autoApply;
      saveMode.value = modeValue();
      $("aiSaveModeRow").hidden = !autoOnSave.checked;
      writingLanguage.value = config.writingLanguage || "zh-CN";
      $("aiVisionRow").hidden = !config.profiles.length;
      visionProfile.replaceChildren(new Option(t("visionOff"), ""));
      for (const profile of config.profiles) {
        const label = profile.id === config.activeId ? t("visionCurrent", profile) : profile.name;
        visionProfile.add(new Option(label, profile.id));
      }
      visionProfile.add(new Option(t("visionAdd"), "add"));
      visionProfile.value = config.visionProfileId || "";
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
      limitSites.checked = config.bodyMode === "listed";
      bodySites.hidden = !limitSites.checked;
      body.value = config.bodyDomains.join("\n");
    }

    function textElement(tag, text, className = "") {
      const el = document.createElement(tag);
      el.textContent = text;
      el.className = className;
      return el;
    }

    function profileButton(profile, action) {
      let labelKey = action;
      if (action === "test" && !profile.tested) labelKey = "testAndEnable";
      if (action === "activate" && !config.enabled) labelKey = "activateAndEnable";
      const label = t(labelKey);
      const btn = textElement("button", label, action === "delete" ? "setting-action ai-delete" : "setting-action");
      btn.type = "button";
      btn.dataset.action = action;
      btn.setAttribute("aria-label", t("profileAction", { action: label, name: profile.name }));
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
        if (profile.visionTested) state.push(t("visionVerified"));
        header.append(textElement("h3", profile.name), textElement("p", state.join(" · "), "ai-note"));
        const actions = document.createElement("div");
        actions.className = "ai-actions";
        actions.append(profileButton(profile, "test"));
        if (profile.tested && (!selected || !config.enabled)) actions.append(profileButton(profile, "activate"));
        actions.append(profileButton(profile, "edit"), profileButton(profile, "delete"));
        row.append(header, textElement("p", t("modelDetails", { model: profile.model }), "ai-note ai-profile-meta"),
          textElement("p", profile.endpoint, "ai-note"), actions);
        return row;
      });
      profiles.replaceChildren(...entries);
      addProfile.hidden = !entries.length;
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
        if (!config.profiles.length) openEditor(undefined, false);
        if (conflictNotice) {
          showNotice(conflictNotice, t("configRefreshed"), true);
          if (conflictNotice === profileNotice) (profileForm.hidden ? addProfile : template).focus();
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

    function deepSeekRoute(value) {
      try {
        const url = new URL(value);
        if (url.origin !== "https://api.deepseek.com" || url.username || url.password || url.search || url.hash) return "";
        const path = url.pathname.replace(/\/+$/, "");
        if (path === "/chat/completions") return path;
        if (!path || path === "/v1" || path === "/v1/chat/completions") return "/v1/chat/completions";
      } catch { /* An endpoint can be incomplete while typing. */ }
      return "";
    }

    function syncThinking() {
      const route = deepSeekRoute(endpoint.value);
      const saved = editingProfile();
      const available = route && (!saved || route === deepSeekRoute(saved.endpoint));
      $("aiThinkingRow").hidden = !available;
      if (!available) thinking.value = "default";
    }

    function editingProfile() {
      return config.profiles.find(profile => profile.id === editorId);
    }

    function profileSubmitAction(saved) {
      if (saved?.hasKey && clearKey.checked) return "disconnectProfile";
      if (saved && saved.endpoint === endpoint.value.trim() && saved.model === model.value.trim() &&
          (saved.thinkingMode || "default") === thinking.value && !key.value.trim()) return "renameProfile";
      return "connectProfile";
    }

    function syncProfileSubmit() {
      const action = profileSubmitAction(editingProfile());
      profileSubmit.textContent = t(visionEditor && action === "connectProfile" ? "visionConnect" : action);
      profileForm.noValidate = action === "disconnectProfile";
    }

    function showTemplateHint(provider) {
      const hint = $("aiProviderHint");
      hint.textContent = provider ? (provider.hint ? t(provider.hint) : "") : t("templateHint");
      hint.hidden = !hint.textContent;
      const docs = $("aiProviderDocs");
      if (provider) docs.href = provider.docs;
      else docs.removeAttribute("href");
      docs.hidden = !provider;
    }

    function applyTemplate() {
      const provider = providerTemplates[template.value];
      name.value = provider ? template.selectedOptions[0].textContent : "";
      model.value = provider?.model || "";
      endpoint.value = provider?.endpoint || "";
      lastEndpoint = endpoint.value;
      key.value = "";
      key.required = !!provider && template.value !== "ollama";
      $("aiProfileKeyHint").textContent = key.required ? "" : t("keyMissing");
      thinking.value = "default";
      details.open = !provider || template.value === "ollama";
      showTemplateHint(provider);
      syncThinking();
      syncProfileSubmit();
    }

    template.addEventListener("change", applyTemplate);

    endpoint.addEventListener("input", () => {
      if (lastEndpoint !== endpoint.value.trim()) {
        key.value = "";
        clearKey.checked = false;
        lastEndpoint = endpoint.value.trim();
      }
      const preset = providerTemplates[template.value];
      if (preset && preset.endpoint !== endpoint.value.trim().replace(/\/+$/, "")) {
        template.value = "";
        key.required = false;
        $("aiProfileKeyHint").textContent = t("keyMissing");
        showTemplateHint();
      }
      syncThinking();
      syncProfileSubmit();
    });

    function openEditor(profile, focus = true, forVision = profile?.visionTested === true && !profile.tested) {
      editorId = profile?.id;
      visionEditor = forVision;
      profileForm.reset();
      const firstProfile = !config.profiles.length;
      if (profile) {
        name.value = profile.name;
        model.value = profile.model;
        endpoint.value = profile.endpoint;
        lastEndpoint = endpoint.value;
        template.value = "";
        key.required = false;
        details.open = true;
        thinking.value = profile.thinkingMode || "default";
        $("aiProfileKeyHint").textContent = t(profile.hasKey ? "keySaved" : "keyMissing");
        showTemplateHint();
        syncThinking();
      } else {
        template.value = firstProfile ? "deepseek" : "";
        applyTemplate();
      }
      $("aiProviderRow").hidden = !!profile;
      $("aiEditHeading").textContent = t(visionEditor ? "visionEditor" : profile ? "editProfile" : "newProfile");
      $("aiEditHeading").hidden = firstProfile;
      $("aiClearKeyRow").hidden = !profile?.hasKey;
      $("aiConnectAutoRow").hidden = !firstProfile || config.enabled || config.autoPreferencesSet === true;
      $("aiCancelEdit").hidden = firstProfile;
      syncProfileSubmit();
      profileForm.hidden = false;
      addProfile.setAttribute("aria-expanded", "true");
      showNotice(profileNotice);
      if (focus) (profile ? name : template).focus();
    }

    function closeEditor() {
      editorId = undefined;
      visionEditor = false;
      profileForm.reset();
      profileForm.hidden = true;
      addProfile.setAttribute("aria-expanded", "false");
    }

    visionProfile.addEventListener("change", () => {
      if (busy) return;
      const id = visionProfile.value;
      if (id === "add") {
        visionProfile.value = config.visionProfileId || "";
        openEditor(undefined, true, true);
        return;
      }
      const picked = config.profiles.find(profile => profile.id === id);
      if (picked && !picked.visionTested) {
        change("AI_PROFILE_TEST_VISION", { id, select: true }, modeNotice, "testing", t("visionConnected", picked));
      } else {
        change("AI_CONFIG_UPDATE", { config: { visionProfileId: id || null } }, modeNotice,
          "saving", t(picked ? "visionConnected" : "visionDisabled", picked));
      }
    });

    for (const [toggle, field] of [[enabled, "enabled"], [autoApply, "autoApply"]]) {
      toggle.addEventListener("change", () => {
        const checked = toggle.checked;
        toggle.checked = !!config[field];
        if (!toggle.disabled) change("AI_CONFIG_UPDATE", { config: { [field]: checked } },
          modeNotice, "saving", t("modeSaved"),
          field === "enabled" ? () => renderProfiles() : undefined);
      });
    }
    autoOnSave.addEventListener("change", () => {
      const checked = autoOnSave.checked;
      autoOnSave.checked = config.autoOnSave !== false;
      if (!autoOnSave.disabled) change("AI_CONFIG_UPDATE", { config: { autoOnSave: checked } }, modeNotice, "saving", t("modeSaved"));
    });
    saveMode.addEventListener("change", () => {
      const value = saveMode.value;
      saveMode.value = modeValue();
      if (!saveMode.disabled && ["smart", "write", "classify"].includes(value)) {
        change("AI_CONFIG_UPDATE", { config: { autoWrite: value !== "classify", autoClassify: value !== "write" } },
          modeNotice, "saving", t("modeSaved"));
      }
    });
    writingLanguage.addEventListener("change", () => {
      change("AI_CONFIG_UPDATE", { config: { writingLanguage: writingLanguage.value } }, modeNotice, "saving", t("writingSaved"));
    });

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
      syncProfileSubmit();
    });
    key.addEventListener("input", () => {
      if (key.value.trim()) clearKey.checked = false;
      syncProfileSubmit();
    });
    model.addEventListener("input", syncProfileSubmit);
    thinking.addEventListener("change", syncProfileSubmit);

    profileForm.addEventListener("invalid", (event) => {
      if (details.contains(event.target)) details.open = true;
    }, true);

    profileForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy || profileForm.hidden) return;
      const saved = editingProfile();
      const action = profileSubmitAction(saved);
      const finish = (response) => {
        closeEditor();
        renderProfiles(response.id, "edit");
      };
      if (action !== "connectProfile") {
        const { id, endpoint, model, thinkingMode } = saved;
        const profile = { id, endpoint, model, thinkingMode, name: saved.name };
        const disconnect = action === "disconnectProfile";
        if (disconnect) profile.clearKey = true;
        else profile.name = name.value.trim();
        change("AI_PROFILE_SAVE", { profile }, profileNotice, "saving",
          t(disconnect ? "profileDisconnected" : "profileRenamed", profile), finish);
        return;
      }
      const profile = { name: name.value.trim(), model: model.value.trim(), endpoint: endpoint.value.trim() };
      if (editorId) profile.id = editorId;
      if (!$("aiThinkingRow").hidden) profile.thinkingMode = thinking.value;
      if (key.value.trim()) profile.key = key.value.trim();
      const optIn = $("aiConnectAutoRow").hidden ? {} : { autoOnSave: connectAuto.checked };
      if (visionEditor) {
        change("AI_PROFILE_TEST_VISION", { profile, select: true }, profileNotice, "testing", t("visionConnected", profile), finish);
      } else {
        change("AI_PROFILE_CONNECT", { profile, ...optIn }, profileNotice, "testing", t("profileConnected", profile), finish);
      }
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
          if (profile.tested) {
            change("AI_PROFILE_TEST", { id }, profileNotice, "testing", t("connectionPassed", values), () => renderProfiles(id, "test"));
          } else {
            const { name, endpoint, model, thinkingMode } = profile;
            change("AI_PROFILE_CONNECT", { profile: { id, name, endpoint, model, thinkingMode } }, profileNotice,
              "testing", t("profileConnected", values), () => renderProfiles(id, "edit"));
          }
          break;
        case "activate":
          change("AI_CONFIG_UPDATE", { config: { activeId: id, enabled: true } }, profileNotice, "saving", t("modelActivated", values),
            () => renderProfiles(id, "edit"));
          break;
        case "delete": {
          const expectedRevision = config.revision;
          if (await window.LeafMoorDialog.confirm({
            tone: "danger", title: t("deleteQuestion", values), message: t("deleteMessage"),
            confirmText: t("delete"), cancelText: t("cancel")
          })) {
            change("AI_PROFILE_DELETE", { id, expectedRevision }, profileNotice, "deleting", t("profileDeleted", values), () => {
              if (editorId === id) closeEditor();
              renderProfiles();
              if (config.profiles.length) addProfile.focus();
              else openEditor();
            });
          }
          break;
        }
      }
    });

    $("aiSitesForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const domains = (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const sites = {
        excludedDomains: domains(excluded.value),
        bodyMode: limitSites.checked ? "listed" : "all",
        bodyDomains: limitSites.checked ? domains(body.value) : config.bodyDomains
      };
      change("AI_CONFIG_UPDATE", { config: sites }, siteNotice, "saving", t("sitesSaved"), renderSites);
    });
    $("aiRetryLoad").addEventListener("click", load);
    load();
  }

  async function init() {
    await window.LeafMoorI18n?.ready;
    document.querySelectorAll("[data-ai-copy]").forEach((el) => { el.textContent = t(el.dataset.aiCopy); });
    const summary = $("aiSettingsSummary");
    if ($("aiSettings")) setupPage();
    else if (summary) {
      setupEntry(summary);
      window.addEventListener("pageshow", (event) => { if (event.persisted) setupEntry(summary); });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.leafMoorAIRevision) setupEntry(summary);
      });
    }
  }

  init();
})();
