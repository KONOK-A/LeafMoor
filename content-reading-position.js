// 注入到“已收藏网页”的轻量脚本：记住 scrollY，并在再次打开时询问是否继续。
// 重复注入是安全的；SPA 切换到另一篇收藏时由 INIT 消息更新目标。
(function () {
  const previous = globalThis.__leafMoorReadingPosition;
  // 同一文档的再次注入要保留待写位置。扩展重载后才替换失效实例。
  try {
    if (previous?.isLive?.()) return location.href;
    previous?.dispose?.();
  } catch {}

  const runtime = chrome.runtime;
  const state = {
    itemId: null,
    url: "",
    collectionGeneration: null,
    savedY: 0,
    armed: false,
    saveTimer: null,
    prompt: null,
    promptTimer: null,
    generation: 0,
    disposed: false,
    dispose,
    isLive: () => !state.disposed && !!runtime.id
  };
  globalThis.__leafMoorReadingPosition = state;

  function removePrompt() {
    clearTimeout(state.promptTimer);
    state.prompt?.remove();
    state.prompt = null;
  }

  function isContextInvalidError(error) {
    return /extension context invalidated|context invalidated/i.test(String(error?.message || error || ""));
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    state.armed = false;
    clearTimeout(state.saveTimer);
    clearTimeout(state.promptTimer);
    removePrompt();
    window.removeEventListener("scroll", scheduleSave);
    window.removeEventListener("wheel", userStartedReading);
    window.removeEventListener("touchstart", userStartedReading);
    window.removeEventListener("pointerdown", userStartedReading);
    window.removeEventListener("keydown", onReadingKeyDown);
    window.removeEventListener("pagehide", finishPendingSave);
    try { runtime.onMessage.removeListener(handleInit); } catch {}
  }

  // `chrome.runtime.sendMessage(...).catch(...)` 只处理 Promise 拒绝；扩展上下文失效时
  // sendMessage 本身会在返回 Promise 之前同步 throw。必须把调用也放进 try/catch。
  function safeSendMessage(message) {
    if (state.disposed) return Promise.resolve(null);
    try {
      const pending = runtime.sendMessage(message);
      return Promise.resolve(pending).catch((error) => {
        if (isContextInvalidError(error)) dispose();
        return null;
      });
    } catch (error) {
      // 同步抛错在内容脚本里基本只会发生于扩展更新 / 重载；直接停掉旧实例，
      // 之后新版本再次注入时会建立一套干净监听。
      dispose();
      return Promise.resolve(null);
    }
  }

  function safeRuntimeUrl(path) {
    if (state.disposed) return "";
    try { return runtime.getURL(path); }
    catch { dispose(); return ""; }
  }

  function canTrack() {
    return !state.disposed && state.itemId && state.url === location.href;
  }

  function sendPosition() {
    if (!state.armed || !canTrack()) return;
    const y = Math.max(0, Math.round(window.scrollY || window.pageYOffset || 0));
    const message = { type: "SAVE_READING_POSITION", itemId: state.itemId, y };
    if (state.collectionGeneration !== null) message.collectionGeneration = state.collectionGeneration;
    safeSendMessage(message);
  }

  function finishPendingSave() {
    clearTimeout(state.saveTimer);
    sendPosition();
  }

  function scheduleSave() {
    if (!state.armed || !canTrack()) return;
    clearTimeout(state.saveTimer);
    const generation = state.generation;
    const itemId = state.itemId;
    state.saveTimer = setTimeout(() => {
      if (state.generation === generation && state.itemId === itemId) sendPosition();
    }, 500);
  }

  function userStartedReading(event) {
    if (!canTrack()) return;
    if (state.prompt && event?.composedPath?.().includes(state.prompt)) return;
    state.armed = true;
    removePrompt();
    scheduleSave();
  }

  function onReadingKeyDown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target?.closest?.("input, textarea, select, button, [contenteditable]:not([contenteditable='false'])")) return;
    const scrollKeys = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "];
    if (scrollKeys.includes(event.key)) userStartedReading(event);
  }

  function continueFromSavedPosition() {
    if (!canTrack()) { removePrompt(); return; }
    const target = state.savedY;
    const generation = state.generation;
    removePrompt();
    window.scrollTo({ top: target, behavior: "smooth" });
    // 图片和异步正文可能继续撑高页面；短暂复查两次，仍只恢复同一个 scrollY。
    setTimeout(() => {
      if (state.generation === generation && canTrack()) window.scrollTo({ top: target, behavior: "auto" });
    }, 450);
    setTimeout(() => {
      if (state.generation !== generation || !canTrack()) return;
      window.scrollTo({ top: target, behavior: "auto" });
      state.armed = true;
      sendPosition();
    }, 1100);
  }

  function showPrompt(language) {
    if (state.disposed) return;
    removePrompt();
    const host = document.createElement("div");
    host.id = "leafmoor-reading-position";
    const shadow = host.attachShadow({ mode: "open" });
    const en = language === "en";
    const iconUrl = safeRuntimeUrl("icon128.png");
    if (!iconUrl) return;
    shadow.innerHTML = `
      <style>
        :host{all:initial;position:fixed;right:28px;top:50%;transform:translateY(-50%);z-index:2147483647;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
        .box{box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:10px 12px 10px 10px;border:1px solid rgb(255 255 255 / 14%);border-radius:999px;background:#292723;box-shadow:0 12px 30px rgb(43 34 24 / 25%);color:#fff;animation:leafmoor-in .2s cubic-bezier(.23,1,.32,1) both}
        .mark{display:block;flex:none;width:36px;height:36px;border-radius:23%;object-fit:contain}
        button{all:unset;box-sizing:border-box;cursor:pointer}
        button:focus-visible{outline:2px solid #ff9c73;outline-offset:2px}
        .resume{padding:12px 20px;border-radius:999px;font:inherit;font-size:14px;font-weight:650;line-height:1.35;letter-spacing:.01em;white-space:nowrap}
        .resume:hover{background:rgba(255,255,255,.11)}
        .close{display:grid;place-items:center;flex:none;width:34px;height:34px;margin-left:2px;border-radius:50%;color:#d2cdc4}
        .close svg{display:block;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
        .close:hover{background:rgba(255,255,255,.1);color:#fff}
        @keyframes leafmoor-in{from{opacity:0;transform:translateX(8px)}to{opacity:1;transform:none}}
        @media(prefers-reduced-motion:reduce){.box{animation:none}}
        @media(max-width:520px){:host{right:12px}.box{max-width:calc(100vw - 24px)}.resume{min-width:0;white-space:normal;overflow-wrap:anywhere}}
      </style>
      <div class="box" role="status">
        <img class="mark" src="${iconUrl}" alt="" />
        <button class="resume" type="button">${en ? "Pick up where you left off" : "回到上次阅读位置"}</button>
        <button class="close" type="button" aria-label="${en ? "Dismiss" : "关闭"}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9-9 9"/></svg></button>
      </div>`;
    shadow.querySelector(".resume").addEventListener("click", continueFromSavedPosition);
    shadow.querySelector(".close").addEventListener("click", removePrompt);
    (document.documentElement || document.body).appendChild(host);
    state.prompt = host;
    state.promptTimer = setTimeout(() => {
      if (document.activeElement !== host) removePrompt();
    }, 12000);
  }

  function handleInit(message) {
    if (state.disposed) return;
    if (message?.type !== "LEAFMOOR_READING_POSITION_INIT") return;
    if (message.url && message.url !== location.href) return;
    const itemId = message.itemId || null;
    const collectionGeneration = message.collectionGeneration ?? null;
    state.url = location.href;
    if (state.itemId === itemId && state.collectionGeneration === collectionGeneration) return;
    clearTimeout(state.saveTimer);
    removePrompt();
    state.generation += 1;
    state.itemId = itemId;
    state.collectionGeneration = collectionGeneration;
    state.savedY = Math.max(0, Number(message.y) || 0);
    state.armed = false;
    if (!state.itemId) return;

    const currentY = Math.max(0, window.scrollY || window.pageYOffset || 0);
    if (state.savedY >= 160 && Math.abs(currentY - state.savedY) >= 120) {
      showPrompt(message.language);
    } else {
      state.armed = true;
    }
  }

  try {
    runtime.onMessage.addListener(handleInit);
    window.addEventListener("scroll", scheduleSave, { passive: true });
    window.addEventListener("wheel", userStartedReading, { passive: true });
    window.addEventListener("touchstart", userStartedReading, { passive: true });
    window.addEventListener("pointerdown", userStartedReading, { passive: true });
    window.addEventListener("keydown", onReadingKeyDown, { passive: true });
    window.addEventListener("pagehide", finishPendingSave);
    return location.href;
  } catch {
    dispose();
  }
})();
