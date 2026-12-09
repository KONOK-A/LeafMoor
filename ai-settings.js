(function () {
  const copy = {
    title: ["AI 助手", "AI assistant"],
    entryLabel: ["标题、摘要与分类", "Titles, summaries & sorting"],
    openSettings: ["打开 AI 设置", "Open AI settings"],
    backToSettings: ["返回设置", "Back to settings"],
    intro: ["接入自己的模型，为收藏拟写标题和摘要，并推荐合适的项目。", "Connect your own model to draft titles and summaries and suggest projects."],
    loading: ["正在加载 AI 设置…", "Loading AI settings…"],
    loadError: ["读不到 AI 设置，请重试。", "Couldn’t load AI settings. Try again."],
    conflictLoadError: ["其他标签页改过设置，暂时没拉到最新内容。请重试后再修改。", "Settings changed in another tab and couldn’t be reloaded. Retry before editing again."],
    retry: ["重试", "Retry"],
    modeHeading: ["AI 功能", "AI features"],
    enableLabel: ["启用 AI", "Enable AI"],
    enableHint: ["连好并选定模型后即可使用。", "Connect and pick a model to get started."],
    enabledProfileHint: ["可在卡片上单篇拟写，也能多选后批量处理。", "Draft from any card, or select multiple pages to organize in bulk."],
    autoOnSaveLabel: ["收藏时自动整理", "Auto-organize on save"],
    autoOnSaveHint: ["开启后按下方方式自动处理新收藏（服务商可能计费）。", "Runs the selected mode on new saves. Provider charges may apply."],
    autoApplyLabel: ["匹配明确时自动移入项目", "Auto-move clear matches"],
    autoApplyHint: ["只对「等待整理」里的网页生效，你手动选的项目始终优先；关闭后仅给建议。", "Only applies to Inbox pages — your manual choices always win. Turn off for suggestions only."],
    saveModeLabel: ["处理方式", "When saving"],
    saveModeHint: ["智能整理会拟写标题和摘要，并为待整理网页归类，始终保留你的手写内容。", "Smart organize drafts titles and summaries and sorts Inbox pages, while keeping your own edits."],
    saveModeSmart: ["智能整理", "Smart organize"],
    saveModeWrite: ["只拟写", "Draft only"],
    saveModeClassify: ["只分类", "Sort only"],
    advancedHeading: ["高级设置", "Advanced"],
    advancedSummary: ["生成语言与网站规则", "Output language & site rules"],
    writingLanguageLabel: ["标题和摘要语言", "Draft language"],
    writingChinese: ["简体中文", "Simplified Chinese"],
    writingSource: ["跟随原文", "Match source"],
    visionModel: ["视觉模型", "Vision model"],
    visionOff: ["关闭", "Off"],
    visionHint: ["需要看图理解网页时自动调用。首次选用会发一张测试图验证支持情况。", "Used automatically when images help explain a page. First selection sends a sample image to verify support."],
    visionCurrent: ["{name}（当前文本模型）", "{name} (current text model)"],
    visionAdd: ["添加视觉模型…", "Add vision model…"],
    visionEditor: ["视觉模型配置", "Vision model"],
    visionConnect: ["验证并选用", "Verify & select"],
    visionVerified: ["已支持识图", "Vision verified"],
    visionConnected: ["已选用「{name}」识别图片。", "“{name}” will handle images."],
    visionDisabled: ["已关闭图片分析。", "Image analysis turned off."],
    writingEnglish: ["English", "English"],
    off: ["已关闭", "Off"],
    modelRequired: ["请先选模型", "Select a model"],
    onDemand: ["仅手动触发", "Manual only"],
    suggest: ["仅建议", "Suggestions only"],
    automatic: ["自动归类", "Auto-move"],
    withWriting: ["{classification} · 自动拟写", "{classification} · Auto-draft"],
    destination: ["请求发往 {endpoint}", "Requests go to {endpoint}"],
    noDestination: ["选好模型后，这里会显示请求地址。", "Pick a model to see where requests are sent."],
    sentFields: ["处理时会发送网页的标题、摘要和正文；分类时还会附带候选项目信息。", "Sends each page’s title, summary, and text; sorting also includes candidate projects."],
    writingDisclosure: ["AI 可读取已打开的网页、本地保存的 GitHub / X 原文或公开页面；不想发送的网站可在网站规则中排除。", "Reads from open tabs, saved GitHub/X posts, or public pages. Exclude sensitive domains in site rules."],
    profilesHeading: ["模型配置", "Models"],
    addProfile: ["添加模型", "Add model"],
    profilesHint: ["连接时会发一条测试样例给服务商，通过后自动选用并开启 AI。", "Runs a quick test with your provider, then selects the model and turns AI on."],
    newProfile: ["添加模型配置", "New model"],
    profileDetails: ["模型、接口地址与更多选项", "Model, endpoint & options"],
    providerTemplate: ["服务商模板", "Provider"],
    customTemplate: ["自定义（手动填写）", "Custom"],
    providerDocs: ["查看官方文档", "Provider docs"],
    templateHint: ["选模板会自动填好示例模型和地址，也可以直接改下面的字段。", "Pick a preset to fill in defaults, or edit the fields below."],
    qwenBeijing: ["阿里云百炼（北京）", "Alibaba Cloud Model Studio (Beijing)"],
    kimiChina: ["Kimi（中国内地）", "Kimi (China mainland)"],
    ollamaLocal: ["Ollama（本机）", "Ollama (local)"],
    qwenHint: ["默认填北京地域按量付费地址；若用其他地域或专属空间，请换为对应密钥的 Base URL。", "Defaults to Beijing pay-as-you-go. For another region or workspace, enter the matching base URL."],
    kimiHint: ["请填与中国内地接口对应的 Kimi 开放平台密钥。", "Use a Kimi API key for the China mainland endpoint."],
    geminiHint: ["填写你的 Gemini Developer API 密钥。", "Enter your Gemini Developer API key."],
    ollamaHint: ["本机 Ollama 通常无需密钥，运行 ollama list 可查看已装好的模型 ID。", "Local Ollama usually needs no key. Run ollama list to see installed model IDs."],
    thinkingMode: ["DeepSeek 思考模式", "DeepSeek thinking mode"],
    thinkingDefault: ["跟随服务商默认", "Provider default"],
    thinkingOn: ["开启思考", "On"],
    thinkingOff: ["关闭思考", "Off"],
    thinkingHint: ["测试连接和日常整理共用这个设置；开启思考会变慢并消耗更多 token。", "Applies to both tests and regular runs. Turning it on increases latency and token usage."],
    editProfile: ["编辑模型配置", "Edit model"],
    profileName: ["名称", "Name"],
    profileModel: ["模型 ID", "Model ID"],
    profileEndpoint: ["API 地址", "API endpoint"],
    endpointHint: ["填写兼容 Chat Completions 的地址（通常以 /v1 结尾）；远程用 HTTPS，本机地址可用 HTTP。", "Chat Completions-compatible base URL (usually ending in /v1). Remote requires HTTPS; localhost can use HTTP."],
    profileKey: ["API 密钥", "API key"],
    keyMissing: ["免密钥服务可直接留空。", "Leave blank if your endpoint doesn’t require a key."],
    keySaved: ["留空则沿用已存密钥；如果换了地址或模型 ID，请重新填写。", "Leave blank to keep the saved key. Re-enter if you change the endpoint or model ID."],
    keyStorage: ["密钥只存在本机浏览器里，导出收藏备份时不会带上。", "Stored locally in this browser profile only — never included in backups."],
    clearKey: ["清除已存密钥", "Clear saved key"],
    keyConfigured: ["已存密钥", "Key saved"],
    keyNotConfigured: ["未填密钥", "No key"],
    connectProfile: ["连接并启用", "Connect & enable"],
    renameProfile: ["保存名称", "Save name"],
    disconnectProfile: ["清密钥并断开", "Clear key & disconnect"],
    connectAuto: ["新收藏自动拟写并归类", "Auto-draft & sort new saves"],
    connectAutoHint: ["AI 会为新收藏拟写标题和摘要，并把匹配明确的移入项目。发送网页内容给模型可能产生费用。", "Drafts titles and summaries and moves clear matches automatically. Sends page content to your model (charges may apply)."],
    cancel: ["取消", "Cancel"],
    test: ["测连接", "Test"],
    testAndEnable: ["测试并启用", "Test & enable"],
    activate: ["选用", "Use"],
    activateAndEnable: ["选用并启用", "Use & enable"],
    edit: ["编辑", "Edit"],
    delete: ["删除", "Delete"],
    active: ["当前使用", "Active"],
    testPassed: ["已连通", "Verified"],
    testNeeded: ["待测试", "Untested"],
    deleteQuestion: ["删除「{name}」？", "Delete “{name}”?"],
    deleteMessage: ["会一并移除这条配置和里面保存的 API 密钥。", "Removes this model profile and its saved API key."],
    modelDetails: ["模型 {model}", "Model: {model}"],
    profileAction: ["{action}「{name}」", "{action} “{name}”"],
    saving: ["保存中…", "Saving…"],
    testing: ["正在测试连接…", "Testing connection…"],
    deleting: ["删除中…", "Deleting…"],
    profileConnected: ["已连上并启用「{name}」。", "Connected and enabled “{name}”."],
    profileRenamed: ["名称已保存。", "Name saved."],
    profileDisconnected: ["已清除「{name}」的密钥并断开连接。", "Cleared key and disconnected “{name}”."],
    connectionPassed: ["「{name}」连接测试通过。", "“{name}” connected successfully."],
    modelActivated: ["已切换到「{name}」。", "Now using “{name}”."],
    profileDeleted: ["已删除「{name}」。", "Deleted “{name}”."],
    modeSaved: ["AI 设置已保存。", "AI settings saved."],
    writingSaved: ["生成设置已保存。", "Draft settings saved."],
    excludedDomains: ["排除网站", "Excluded sites"],
    excludedHint: ["AI 会跳过这些网站及其子域名，也会自动跳过隐身窗口中新收藏的网页。", "AI skips these sites, their subdomains, and any pages saved in private windows."],
    limitBodySites: ["只允许指定网站读取已打开页面或本地快照", "Only read open tabs or local snapshots on listed sites"],
    bodyDomains: ["允许读取本地正文的网站", "Allowed local-text sites"],
    bodyHint: ["按完整域名匹配；未列出的网站仍可使用公开网页和已有标题、摘要。", "Matches exact hostnames. Unlisted sites can still use public pages and saved metadata."],
    domainsFormat: ["每行写一个域名，比如 example.com。", "One domain per line, e.g. example.com."],
    saveSites: ["保存网站规则", "Save rules"],
    sitesSaved: ["网站规则已保存。", "Site rules saved."],
    entryOff: ["未开启", "Off"],
    entryReady: ["未开启 · 已就绪「{name}」", "Off · “{name}” ready"],
    entryMode: ["{mode} · {name}", "{mode} · {name}"],
    errorGeneric: ["操作没完成，请重试。", "Couldn’t finish that. Try again."],
    STORAGE_UNAVAILABLE: ["暂时读不到 AI 设置存储，请重试。", "AI settings storage is unavailable. Try again."],
    INVALID_PROFILE: ["请检查名称和模型 ID 是否填对。", "Check the name and model ID."],
    VISION_UNTESTED: ["请先验证这个模型支持看图。", "Verify image support for this model first."],
    INVALID_ENDPOINT: ["请填有效的 HTTPS 地址，或本机 HTTP 地址（不要带账号、查询参数或 # 锚点）。", "Enter a valid HTTPS URL (or HTTP for localhost) without credentials, query params, or fragments."],
    INVALID_KEY: ["请重新输入 API 密钥，或勾选清除已存密钥。", "Re-enter the API key or choose to clear the saved one."],
    PROFILE_NOT_FOUND: ["找不到这条配置，刷新页面后再试。", "Profile not found. Reload and try again."],
    PROFILE_LIMIT: ["模型配置数量已满，先删掉一条再添加。", "Profile limit reached. Delete one to add another."],
    PROFILE_UNTESTED: ["先通过连接测试，才能选用这个模型。", "Test the connection before selecting this model."],
    INVALID_CONFIG: ["没保存成功，请检查模型配置后重试。", "Couldn’t save. Check your model settings and try again."],
    INVALID_DOMAIN: ["请填写有效域名，每行一个，每份最多 100 条。", "Enter valid domains, one per line (up to 100 per list)."],
    configRefreshed: ["其他标签页改过设置，已刷新为最新内容并清空未保存的改动，核对后再改吧。", "Settings changed in another tab. Reloaded the latest version and cleared unsaved edits — review before editing again."],
    TEST_IN_PROGRESS: ["正在测试这条配置，稍等一下。", "Already testing this profile. Hang on."],
    TEST_FAILED: ["连接测试没通过，检查下模型配置再试。", "Test failed. Check your model settings and try again."],
    ABORTED: ["连接测试已取消，请重试。", "Connection test canceled. Try again."],
    TIMEOUT: ["连接超时了，确认服务已启动后再试。", "Connection timed out. Make sure the service is running and try again."],
    NETWORK_ERROR: ["连不上服务，请检查接口地址和网络。", "Couldn’t reach the service. Check the endpoint and your network."],
    AUTH_ERROR: ["API 密钥验证失败，请检查密钥和模型权限。", "Authorization failed. Check your API key and model access."],
    RATE_LIMIT: ["触发限流了，查下配额后稍后再试。", "Rate limit reached. Check your quota and try again later."],
    HTTP_ERROR: ["服务报错了，请检查 API 地址和模型 ID。", "The service returned an error. Check the endpoint and model ID."],
    INVALID_RESPONSE: ["返回格式不支持，请确认模型兼容 Chat Completions 接口。", "Unexpected reply. Make sure the model supports the Chat Completions API."]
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
