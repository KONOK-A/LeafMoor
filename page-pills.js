(() => {
  async function firstSaveGuide(generation) {
    const stored = await workerStore.get([SETTINGS_KEY, COLLECTION_GENERATION_KEY, "leafMoorTipSaved"]);
    const settings = stored[SETTINGS_KEY];
    if (stored.leafMoorTipSaved || settings?.contextualTips === false ||
        (stored[COLLECTION_GENERATION_KEY] ?? 0) !== generation) return;
    return settings?.language === "en"
      ? { text: "Click the LeafMoor icon in your browser toolbar to open the side panel.", dismiss: "Dismiss tip" }
      : { text: "点击浏览器工具栏里的 LeafMoor 图标，即可打开侧栏查看收藏。", dismiss: "关闭提示" };
  }

  // Serialized by chrome.scripting. Keep it independent of the worker's scope.
  function render(items, extra, overflowText, expectedUrl) {
    if (expectedUrl && location.href !== expectedUrl) return false;
    const hostId = "leafmoor-pill-stack";
    let host = document.getElementById(hostId);
    if (!host) {
      host = document.createElement("div");
      host.id = hostId;
      document.documentElement.appendChild(host);
    }
    const all = extra > 0 ? [...items, { text: overflowText, kind: "" }] : items;
    all.forEach((item, index) => {
      const pill = document.createElement("div");
      pill.className = "leafmoor-pill";
      if (item.kind) pill.classList.add(`is-${item.kind}`);
      pill.textContent = item.text;
      host.appendChild(pill);
      while (host.childElementCount > 6) host.firstElementChild.remove();

      const remove = () => {
        pill.remove();
        if (!host.childElementCount) host.remove();
      };
      if (item.guide) {
        pill.classList.add("is-guide", "is-in");
        const message = document.createElement("div");
        message.setAttribute("role", "status");
        message.textContent = item.text;
        const note = document.createElement("div");
        note.className = "leafmoor-pill-note";
        note.textContent = item.guide.text;
        message.appendChild(note);
        const close = document.createElement("button");
        close.type = "button";
        close.className = "leafmoor-pill-close";
        close.setAttribute("aria-label", item.guide.dismiss);
        close.textContent = "×";
        pill.replaceChildren(message, close);

        let timer;
        let hovered = false;
        const stop = () => window.clearTimeout(timer);
        const resume = () => {
          stop();
          if (pill.isConnected && !hovered && document.activeElement !== close) timer = window.setTimeout(remove, 9000);
        };
        const dismiss = () => { stop(); remove(); };
        close.addEventListener("click", (event) => {
          event.stopPropagation();
          dismiss();
        });
        close.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            dismiss();
          }
        });
        close.addEventListener("focus", stop);
        close.addEventListener("blur", () => window.setTimeout(resume, 0));
        pill.addEventListener("pointerenter", () => { hovered = true; stop(); });
        pill.addEventListener("pointerleave", () => { hovered = false; resume(); });
        resume();
        return;
      }

      const delay = index * 90;
      window.setTimeout(() => pill.classList.add("is-in"), 30 + delay);
      window.setTimeout(() => {
        pill.classList.add("is-out");
        window.setTimeout(remove, 260);
      }, 2800 + delay);
    });
    return true;
  }

  globalThis.LeafMoorPagePills = { firstSaveGuide, render };
})();
