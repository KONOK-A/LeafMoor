(() => {
  const settingsKey = "leafMoorSettings";
  const hints = {
    library: {
      key: "leafMoorTipLibrary",
      zh: "单击卡片查看详情，双击打开原网页。",
      en: "Click a card for details. Double-click to open the page."
    },
    bulk: {
      key: "leafMoorTipBulk",
      zh: "继续勾选网页，就能一起移动、标为已读或刷新收藏信息。",
      en: "Select more pages to move, mark as read, or refresh together."
    },
    video: {
      key: "leafMoorTipVideo",
      zh: "已找到可用字幕。深入总结可提取视频要点和跳转时间点。",
      en: "Captions are available. Summarize in depth for highlights with clickable timestamps."
    }
  };
  const store = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
  const seen = new Set();
  const slots = new Map();
  let enabled = false;
  let initialized = false;
  let settingsChanged = false;

  const keys = [settingsKey, ...Object.values(hints).map(hint => hint.key)];
  const settingsReady = store.get(keys).then(values => {
    if (!settingsChanged) enabled = values[settingsKey]?.contextualTips !== false;
    for (const { key } of Object.values(hints)) if (values[key]) seen.add(key);
  }).catch(() => {});
  const domReady = document.readyState === "loading"
    ? new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }))
    : Promise.resolve();
  void Promise.all([settingsReady, domReady.then(() => window.LeafMoorOnboarding?.ready)]).then(() => {
    initialized = true;
    render();
  });

  function markSeen(key) {
    if (seen.has(key)) return;
    seen.add(key);
    void store.set({ [key]: true }).catch(() => {});
  }

  function hide(slot) {
    slot.observer?.disconnect();
    slot.observer = null;
    slot.notice?.remove();
    slot.notice = null;
    slot.host.hidden = true;
  }

  function expose(slot, key) {
    if (typeof IntersectionObserver === "undefined") { markSeen(key); return; }
    const observer = new IntersectionObserver(entries => {
      if (slot.observer !== observer || document.hidden ||
          !entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5) ||
          getComputedStyle(slot.notice).visibility === "hidden") return;
      slot.exposed = true;
      markSeen(key);
      observer.disconnect();
      slot.observer = null;
    }, { threshold: 0.5 });
    slot.observer = observer;
    observer.observe(slot.notice);
  }

  function render() {
    if (!initialized) return;
    const guideOpen = document.querySelector("dialog.lon-guide[open]");
    const english = document.documentElement.lang.startsWith("en");
    for (const [name, slot] of slots) {
      const hint = hints[name];
      if (!enabled || guideOpen || !slot.host.isConnected) { hide(slot); continue; }
      if (slot.notice || seen.has(hint.key)) continue;
      const notice = document.createElement("div");
      notice.className = "leafmoor-context-tip";
      const text = document.createElement("p");
      text.setAttribute("role", "status");
      text.textContent = hint[english ? "en" : "zh"];
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.textContent = english ? "Got it" : "知道了";
      dismiss.addEventListener("click", () => {
        if (document.activeElement === dismiss) slot.focusAfterDismiss?.()?.focus({ preventScroll: true });
        complete(name);
      });
      notice.append(text, dismiss);
      slot.host.append(notice);
      slot.host.hidden = false;
      slot.notice = notice;
      slot.exposed = false;
      expose(slot, hint.key);
    }
  }

  function show(name, host, focusAfterDismiss) {
    if (!host || !hints[name]) return;
    if (slots.get(name)?.host !== host) {
      clear(name);
      slots.set(name, { host, focusAfterDismiss });
    }
    render();
  }

  function clear(name) {
    const slot = slots.get(name);
    if (!slot) return;
    hide(slot);
    slots.delete(name);
  }

  function complete(name) {
    if (!hints[name]) return;
    markSeen(hints[name].key);
    clear(name);
  }

  async function wants(name) {
    await settingsReady;
    return enabled && Boolean(hints[name]) && !seen.has(hints[name].key);
  }

  document.addEventListener("leafmoor-guide-open", render);
  document.addEventListener("leafmoor-guide-close", render);
  function observePending() {
    if (document.hidden) return;
    for (const [name, slot] of slots) {
      if (!slot.notice || seen.has(hints[name].key)) continue;
      slot.observer?.disconnect();
      expose(slot, hints[name].key);
    }
  }
  document.addEventListener("visibilitychange", observePending);
  document.addEventListener("close", observePending, true);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[settingsKey]) {
      settingsChanged = true;
      enabled = changes[settingsKey].newValue?.contextualTips !== false;
    }
    for (const [name, { key }] of Object.entries(hints)) {
      if (!changes[key]?.newValue) continue;
      const slot = slots.get(name);
      if (slot && !slot.exposed && !seen.has(key)) hide(slot);
      seen.add(key);
    }
    if (changes[settingsKey]) render();
  });

  window.LeafMoorContextHints = { show, clear, complete, wants };
})();
