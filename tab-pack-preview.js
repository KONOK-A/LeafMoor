// Build the member list when a pack is opened, so closed cards cost one button.
globalThis.LeafMoorTabPackPreview = {
  open(item, trigger) {
    const t = (key, vars) => window.LeafMoorI18n.t(key, vars);
    const tabs = Array.isArray(item.tabs) ? item.tabs : [];
    const dialog = document.createElement("dialog");
    dialog.className = "tab-pack-preview";
    dialog.setAttribute("aria-labelledby", "tab-pack-preview-title");
    const heading = document.createElement("h2");
    heading.id = "tab-pack-preview-title";
    heading.textContent = item.title || t("tabPack");
    const count = document.createElement("p");
    count.textContent = t("tabPackCardCount", { n: tabs.length });
    const list = document.createElement("ol");
    for (const tab of tabs) {
      const li = document.createElement("li");
      const url = URL.canParse(tab?.url) ? new URL(tab.url) : null;
      const link = document.createElement(url && ["http:", "https:"].includes(url.protocol) ? "a" : "span");
      if (link.tagName === "A") {
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      link.textContent = tab?.title || tab?.url || "—";
      li.append(link);
      if (tab?.url && tab.url !== link.textContent) {
        const address = document.createElement("small");
        address.textContent = tab.url;
        li.append(address);
      }
      list.append(li);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.autofocus = true;
    close.textContent = t("previewClose");
    close.addEventListener("click", () => dialog.close());
    const outside = (event) => {
      if (event.target !== dialog) return false;
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
    };
    let pressedBackdrop = false;
    dialog.addEventListener("pointerdown", (event) => { pressedBackdrop = outside(event); });
    dialog.addEventListener("click", (event) => {
      if (pressedBackdrop && outside(event)) dialog.close();
      pressedBackdrop = false;
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      // 原生弹窗通常会恢复焦点。仅在浏览器没能恢复时补一下。
      if (document.activeElement === document.body && trigger?.isConnected) trigger.focus({ preventScroll: true });
    }, { once: true });
    dialog.append(heading, count, list, close);
    document.body.append(dialog);
    dialog.showModal();
  }
};
