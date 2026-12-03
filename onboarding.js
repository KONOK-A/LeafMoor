// Both views share completion. Replaying from Settings never resets contextual tips.
(() => {
  "use strict";
  const store = globalThis.LeafMoorStorage.local;
  const seenKey = "leafMoorOnboardingSeen";
  const savedTip = "leafMoorTipSaved";
  const t = (key, vars) => window.LeafMoorI18n.t("guide" + key, vars);
  const steps = ["Welcome", "Save", "Read", "AI"];
  let active = null;

  const paths = {
    left: "M19 12H5m6-6-6 6 6 6", right: "M5 12h14m-6-6 6 6-6 6",
    close: "m6 6 12 12M18 6 6 18", check: "m4 12 5 5L20 6",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
    folder: "M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
    search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Zm-2 5 5 5",
    spark: "M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 3v5m-2.5-2.5h5",
    external: "M8 5H5v14h14v-3M14 4h6v6m0-6L10 14",
    cursor: "m4 3 15 9-7 1 4 7-3 1-4-7-5 5Z"
  };
  const icon = name => `<svg class="lg-icon lg-${name}" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
  const photo = '<img class="lg-photo" src="onboarding-landscape.svg" alt="">';

  // Separate paper layers rotate around their shared lower corner on the welcome page.
  function welcomeArt() {
    return `<div class="lg-emblem"><svg viewBox="0 0 128 128" aria-hidden="true">
      <defs>
        <linearGradient id="lg-blue" x2=".4" y2="1"><stop stop-color="#5144b0"/><stop offset="1" stop-color="#211959"/></linearGradient>
        <linearGradient id="lg-red" x2=".2" y2="1"><stop stop-color="#ff6330"/><stop offset="1" stop-color="#df2713"/></linearGradient>
        <linearGradient id="lg-gold" x2=".3" y2="1"><stop stop-color="#ffc538"/><stop offset="1" stop-color="#ff8c09"/></linearGradient>
      </defs>
      <path class="lg-paper lg-indigo" fill="url(#lg-blue)" d="M31 110 10.6 41.3Q8.1 32.7 16.7 30.2L46 21.6 57 87Z"/>
      <g class="lg-paper lg-red">
        <path fill="url(#lg-red)" d="M31 108.2 43.2 20.9Q44.6 11 54.5 12.4L80 16Q89.4 17.3 88 27L75 90.8 35.6 111.5Q30.4 114.2 31 108.2Z"/>
        <path fill="#bd250f" d="M31.5 106Q39 77 64 38L74 90 35.6 111.5Q30.4 114.2 31.5 106Z"/>
      </g>
      <path class="lg-paper lg-amber" fill="url(#lg-gold)" d="M45.1 101.1 66.1 28.6Q68.9 19 78.4 21.8L112 31.5Q121.4 34.2 118.7 43.6L98.3 113.9Q97 118.4 94.4 114.8L78.1 92Q76.6 89.9 74.4 91.1L48.6 104.7Q43.7 107.3 45.1 101.1Z"/>
    </svg></div>`;
  }

  function saveArt() {
    return `<div class="lg-save-demo" aria-hidden="true">
      <div class="lg-browser">
        <div class="lg-window-bar"><i></i><i></i><i></i><span>studio.example</span></div>
        ${photo}<strong>${t("ExampleTitle")}</strong>
      </div>
      <div class="lg-saved"><img src="icon48.png" alt=""><div><strong>LeafMoor</strong>
        <span>${icon("check")}${t("Saved")}</span></div></div>
    </div>
    <div class="lg-shortcuts">
      <span>${t("Single")} <kbd data-command="quick-save"></kbd></span>
      <span>${t("Window")} <kbd data-command="save-all-tabs"></kbd></span>
    </div>`;
  }

  function readArt() {
    return `<div class="lg-library">
      <div class="lg-projects"><b>${t("Projects")}</b><span>${icon("folder")}${t("Inbox")}</span>
        <span class="lg-target">${icon("folder")}${t("ExampleProject")}${icon("check")}</span>
        <span>${icon("folder")}${t("ExampleSecond")}</span></div>
      <div class="lg-search-field">${icon("search")}${t("Search")}</div>
      <div class="lg-card-slot">
        <div class="lg-moving-card">${photo}<strong>${t("ExampleTitle")}</strong></div>
        ${icon("cursor")}
      </div>
    </div>`;
  }

  function aiArt() {
    return `<div class="lg-example">
      <div class="lg-compare" role="group" aria-label="${t("Compare")}">
        <button type="button" data-draft="before">${t("Before")}</button>
        <button type="button" data-draft="after">${icon("spark")}${t("After")}</button>
      </div>
      <div class="lg-result" aria-live="polite" aria-atomic="true">
        ${photo}
        <div class="lg-result-copy" data-copy="before">
          <span>${t("Inbox")}</span><strong>${t("RawTitle")}</strong><p>${t("RawSummary")}</p>
        </div>
        <div class="lg-result-copy" data-copy="after" aria-hidden="true">
          <span>${t("ExampleProject")}</span><strong>${t("ExampleDraft")}</strong><p>${t("ExampleSummary")}</p>
        </div>
      </div>
    </div>`;
  }

  function page(name, art) {
    return `<section class="lg-page" data-page="${name}" inert>
      <div class="lg-scene lg-scene-${name}" ${name === "Read" || name === "Welcome" ? 'aria-hidden="true"' : ""}>${art}</div>
      <div class="lg-copy">
        <h2 id="lg-title-${name}">${t(name + "Title")}</h2>
        <p id="lg-body-${name}">${t(name + "Body")}</p>
        <p class="lg-hint" id="lg-hint-${name}">${t(name + "Hint")}</p>
      </div>
    </section>`;
  }

  async function loadShortcuts(dialog) {
    const fallback = { "quick-save": "Alt+1", "save-all-tabs": "Alt+Shift+1" };
    const update = commands => {
      for (const key of dialog.querySelectorAll("[data-command]")) {
        key.textContent = (commands[key.dataset.command] || t("Unbound")).replaceAll("+", " + ");
      }
    };
    update(fallback);
    try {
      const current = await chrome.commands.getAll();
      update(Object.fromEntries(current.map(command => [command.name, command.shortcut])));
    } catch { /* The manifest defaults are still useful if shortcuts cannot be queried. */ }
  }

  async function openSettings() {
    const url = chrome.runtime.getURL("ai-settings.html");
    const tabs = await chrome.tabs.query({}).catch(() => []);
    const existing = tabs.find(tab => tab.id != null && (tab.pendingUrl || tab.url)?.split(/[?#]/, 1)[0] === url);
    if (existing && await window.LeafMoorTabs?.activate(existing)) return;
    await chrome.tabs.create({ url });
  }

  function markSeen() {
    return store.set({ [seenKey]: true }).catch(() => {});
  }

  function open({ replay = false } = {}) {
    if (active?.dialog.open) return;
    const dialog = document.createElement("dialog");
    dialog.className = "lon-guide";
    dialog.innerHTML = `
      <div class="lg-shell" tabindex="-1" autofocus>
        <div class="lg-top">
          <div class="lg-steps" role="group" aria-label="${t("Steps")}">
            ${steps.map((name, i) => `<button type="button" data-step="${i}" aria-label="${t("Step", { n: i + 1, title: t(name + "Title") })}"></button>`).join("")}
          </div>
          <span class="lg-count" aria-hidden="true"></span>
          <button type="button" class="lon-guide-skip"></button>
        </div>
        <div class="lg-pages">${[welcomeArt(), saveArt(), readArt(), aiArt()].map((art, i) => page(steps[i], art)).join("")}</div>
        <p class="lg-error" role="alert" hidden></p>
        <div class="lg-bottom">
          <span class="lg-duration">${icon("clock")}${t("Duration")}</span>
          <button type="button" class="lg-back" aria-label="${t("Back")}">${icon("left")}<span>${t("Back")}</span></button>
          <button type="button" class="lg-configure" aria-label="${t("Configure")}" hidden><span>${t("Configure")}</span><span class="lg-short-label" aria-hidden="true">AI</span>${icon("external")}</button>
          <button type="button" class="lon-guide-next">
            <span>${t("Next")}${icon("right")}</span><span>${t("Finish")}</span>
          </button>
        </div>
        <span class="lg-announcement" role="status" aria-atomic="true"></span>
      </div>`;
    const find = selector => dialog.querySelector(selector);
    const pages = [...dialog.querySelectorAll(".lg-page")];
    const dots = [...dialog.querySelectorAll("[data-step]")];
    const next = find(".lon-guide-next");
    const back = find(".lg-back");
    const skip = find(".lon-guide-skip");
    const configure = find(".lg-configure");
    const error = find(".lg-error");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let index = -1;
    let connecting = false;
    const previousFocus = document.activeElement;

    function close(persist = true) {
      if (!dialog.isConnected) return;
      if (persist) void markSeen();
      if (dialog.open) dialog.close();
      dialog.remove();
      active = null;
      if (previousFocus?.isConnected && previousFocus !== document.body) previousFocus.focus({ preventScroll: true });
      document.dispatchEvent(new Event("leafmoor-guide-close"));
    }

    function draft(after) {
      for (const button of dialog.querySelectorAll("[data-draft]")) {
        button.setAttribute("aria-pressed", String((button.dataset.draft === "after") === after));
      }
      const result = find(".lg-result");
      for (const copy of result.querySelectorAll("[data-copy]")) {
        copy.setAttribute("aria-hidden", String((copy.dataset.copy === "after") !== after));
      }
    }

    function go(to, animate = false) {
      if (to < 0 || to >= steps.length || to === index) return;
      index = to;
      const name = steps[index];
      const last = index === steps.length - 1;
      dialog.classList.toggle("lg-motion", animate && !reduced.matches);
      for (const [i, section] of pages.entries()) {
        section.inert = i !== index;
        section.classList.toggle("is-current", i === index);
        if (i === index) dots[i].setAttribute("aria-current", "step");
        else dots[i].removeAttribute("aria-current");
      }
      dialog.setAttribute("aria-labelledby", "lg-title-" + name);
      dialog.setAttribute("aria-describedby", "lg-body-" + name + " lg-hint-" + name);
      const position = t("Step", { n: index + 1, title: t(name + "Title") });
      find(".lg-count").textContent = (index + 1) + " / " + steps.length;
      find(".lg-announcement").textContent = position;
      find(".lg-duration").hidden = index !== 0;
      back.hidden = index === 0;
      configure.hidden = !last;
      error.hidden = true;
      skip.innerHTML = last ? icon("close") : t("Skip");
      skip.setAttribute("aria-label", t(last ? "Close" : "Skip"));
      next.firstElementChild.setAttribute("aria-hidden", String(last));
      next.lastElementChild.setAttribute("aria-hidden", String(!last));
      if (dialog.open) {
        if (!dialog.contains(document.activeElement) || document.activeElement.closest("[inert], [hidden]")) {
          next.focus({ preventScroll: true });
        }
        find(".lg-pages").scrollTop = 0;
      }
    }

    dots.forEach((button, i) => button.addEventListener("click", event => go(i, event.detail > 0)));
    for (const button of dialog.querySelectorAll("[data-draft]")) {
      button.addEventListener("click", () => draft(button.dataset.draft === "after"));
    }
    next.addEventListener("click", event => index === steps.length - 1 ? close() : go(index + 1, event.detail > 0));
    back.addEventListener("click", event => go(index - 1, event.detail > 0));
    skip.addEventListener("click", () => close());
    configure.addEventListener("click", async () => {
      if (connecting) return;
      connecting = true;
      try {
        await openSettings();
        close();
      } catch {
        error.textContent = t("Error");
        error.hidden = false;
      } finally { connecting = false; }
    });
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    dialog.addEventListener("close", () => close());
    dialog.addEventListener("click", event => { if (event.target === dialog) close(); });
    dialog.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
      if (event.key === "Enter" && event.target.classList.contains("lg-shell")) {
        event.preventDefault();
        go(index + 1);
        next.focus({ preventScroll: true });
      }
      if (event.key === "Tab") {
        const controls = [...dialog.querySelectorAll("button")].filter(button => !button.hidden && !button.closest("[inert]"));
        const first = controls[0], last = controls.at(-1);
        const wrap = event.shiftKey ? event.target === first || event.target.classList.contains("lg-shell") : event.target === last;
        if (wrap) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        go(index + (event.key === "ArrowRight" ? 1 : -1));
        next.focus({ preventScroll: true });
      }
    });
    // Leave the example in the reader's chosen state when revisiting the page.
    draft(true);
    go(0);
    void loadShortcuts(dialog);
    document.body.append(dialog);
    active = { dialog, close, replay };
    dialog.showModal();
    document.dispatchEvent(new Event("leafmoor-guide-open"));
  }

  async function init() {
    await window.LeafMoorI18n.ready;
    const url = new URL(location.href);
    const replay = url.searchParams.get("guide") === "1";
    if (replay) {
      url.searchParams.delete("guide");
      history.replaceState(history.state, "", url);
    }
    const panel = url.pathname.endsWith("/sidepanel.html");
    const seen = await store.get(panel ? [seenKey, savedTip] : seenKey);
    if (panel && !seen[savedTip]) void store.set({ [savedTip]: true }).catch(() => {});
    if (replay || !seen[seenKey]) open({ replay });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[seenKey]?.newValue && active && !active.replay) active.close(false);
  });
  const loaded = document.readyState === "loading"
    ? new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }))
    : Promise.resolve();
  window.LeafMoorOnboarding = { open, markSeen, ready: loaded.then(init).catch(() => {}) };
})();
