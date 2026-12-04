const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM, VirtualConsole } = require("jsdom");

function mount(t, { savedViews = [], fixture = {} } = {}) {
  const root = path.join(__dirname, "..");
  const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
  const errors = [];
  const console = new VirtualConsole();
  console.on("jsdomError", error => errors.push(error.message));
  const dom = new JSDOM(read("sidepanel.html"), {
    pretendToBeVisual: true,
    runScripts: "outside-only",
    url: "https://leafmoor.test/sidepanel.html",
    virtualConsole: console
  });
  t.after(() => {
    dom.window.close();
    assert.deepEqual(errors, []);
  });
  const { window } = dom;
  const { document } = window;
  const query = (selector) => document.querySelector(selector);
  window.scrollTo = () => {};
  const memory = window.localStorage;
  for (const [key, value] of savedViews) memory.setItem(key, value);
  const projects = [
    { id: "design", name: "Design", groupId: "work" },
    { id: "research", name: "Research", groupId: "work", pinned: true },
    { id: "trip", name: "Trip", groupId: "home" },
    { id: "garden", name: "Garden", groupId: "home" },
    { id: "notes", name: "Notes" },
    { id: "old", name: "Old", groupId: "home", archived: true }
  ];
  const items = [
    { id: "site", title: "Reading", url: "https://example.test/reading", projectId: "research", status: "unread" },
    { id: "tabs", title: "Tabs", url: "", kind: "tabs", tabs: [{ title: "Tab", url: "https://example.test/tab" }], projectId: "design" }
  ].map(item => ({ ...item, savedAt: 1700000000000 }));
  const store = {
    leafMoorProjectGroups: [{ id: "work", name: "Work" }, { id: "home", name: "Home" }],
    leafMoorProjects: projects,
    leafMoorActiveProject: "design",
    leafMoorRecentProjectIds: ["research", "notes"],
    leafMoorItems: items,
    leafMoorSettings: { language: "en" },
    ...fixture
  };
  let tab = { id: 7, windowId: 2, active: true, url: "https://example.test/unsaved" };
  let activateTab;
  let pickerInstance;
  const messages = [];
  const listeners = [];
  const writes = [];
  const set = async (patch) => {
    const changes = {};
    for (const [key, value] of Object.entries(patch)) {
      if (JSON.stringify(store[key]) === JSON.stringify(value)) continue;
      changes[key] = { oldValue: store[key], newValue: value };
      store[key] = value;
    }
    if (Object.keys(changes).length) listeners.forEach(listener => listener(changes, "local"));
  };
  window.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, store[key]])),
        set: async (patch) => { writes.push(patch); await set(patch); }
      },
      onChanged: { addListener: listener => listeners.push(listener) }
    },
    windows: { getCurrent: async () => ({ id: 2 }) },
    tabs: {
      query: async () => [tab],
      onActivated: { addListener: fn => { activateTab = fn; } },
      onUpdated: { addListener() {} }
    },
    runtime: {
      getURL: name => "chrome-extension://leafmoor/" + name,
      onMessage: { addListener() {} },
      async sendMessage(message) {
        messages.push(message);
        if (message.type === "MUTATE_ITEMS") {
          await set({
            leafMoorItems: store.leafMoorItems.map(item => message.ids.includes(item.id)
              ? { ...item, ...message.patch } : item)
          });
          return { ok: true, affected: 1 };
        }
        return { ok: false };
      }
    }
  };
  window.openFolderPicker = (options) => {
    pickerInstance?.close();
    pickerInstance = {
      options,
      lastUpdate: null,
      updateProjects(value) { this.lastUpdate = value; },
      close() { options.onClose?.(); pickerInstance = null; }
    };
    return pickerInstance;
  };
  window.eval(read("i18n.js"));
  window.eval(read("sidepanel.js"));
  const strip = query("#projectFilters");
  Object.defineProperties(strip, {
    clientWidth: { configurable: true, value: 180 },
    scrollWidth: { configurable: true, value: 400 }
  });
  strip.getBoundingClientRect = () => ({ left: 0, right: 180 });

  const waitFor = async (condition) => {
    for (let elapsed = 0; elapsed < 1000; elapsed += 5) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(condition(), "expected navigation state did not arrive");
  };
  return {
    window, query, strip, store, projects, items, writes, messages, set, waitFor,
    groupButton: query("#projectGroupSwitch"),
    inbox: query("#projectInbox"),
    groupName: () => query("#projectGroupSwitch .project-name").textContent,
    chips: () => Array.from(strip.children, button => button.dataset.project),
    openNavigation: () => { query("#projectGroupSwitch").click(); return pickerInstance; },
    picker: () => pickerInstance,
    showTab(url) {
      tab = { ...tab, url, id: tab.id + 1 };
      activateTab({ tabId: tab.id, windowId: tab.windowId });
    }
  };
}

test("group navigation narrows the rail and restores each group's queue position and last project", async (t) => {
  const panel = mount(t);
  await panel.waitFor(() => panel.groupName() === "Work");
  assert.deepEqual(panel.chips(), ["research", "design"]);
  assert.equal(panel.inbox.hidden, false);
  panel.query('[data-project="research"]').click();
  panel.strip.scrollLeft = 108;
  panel.strip.dispatchEvent(new panel.window.Event("scrollend"));

  const nav = panel.openNavigation();
  assert.equal(nav.options.pickerScope, "navigate");
  assert.equal(nav.options.quickMove, true);
  assert.equal(nav.options.selected, "research");
  assert.ok(!nav.options.folders.some(project => project.id === "old"));
  assert.equal(nav.options.folders.find(project => project.id === "notes").groupId, "");
  nav.options.onPick("trip");
  assert.deepEqual(panel.chips(), ["trip", "garden"]);
  assert.equal(panel.strip.scrollLeft, 0);
  panel.query('[data-project="garden"]').click();
  panel.strip.scrollLeft = 25;
  panel.window.dispatchEvent(new panel.window.Event("pagehide"));

  nav.options.onPickGroup("work");
  assert.equal(panel.store.leafMoorActiveProject, "research");
  assert.equal(panel.strip.scrollLeft, 108);
  nav.options.onPickGroup("home");
  assert.equal(panel.store.leafMoorActiveProject, "garden");
  assert.equal(panel.strip.scrollLeft, 25);
  assert.equal(panel.store.leafMoorPanelProjectScrollLeft, undefined);

  nav.close();
  assert.equal(panel.groupButton.getAttribute("aria-expanded"), "false");
  panel.inbox.click();
  assert.equal(panel.inbox.getAttribute("aria-pressed"), "true");
  assert.equal(panel.groupName(), "Home");
  assert.deepEqual(panel.chips(), ["trip", "garden"]);
});

test("folding the fixed controls keeps the project, reflects Inbox and survives reopening", async t => {
  const panel = mount(t);
  await panel.waitFor(() => panel.groupName() === "Work");
  const toggle = panel.query("#projectNavToggle");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(panel.inbox.hidden, true);
  assert.equal(panel.groupButton.hidden, false);
  assert.deepEqual(panel.chips(), ["research", "design"]);
  assert.equal(panel.store.leafMoorActiveProject, "design");
  assert.match(panel.groupButton.title, /Work/);
  await panel.set({ leafMoorItems: [...panel.items, { ...panel.items[0], id: "inbox-note", projectId: null }] });
  assert.ok(panel.groupButton.hasAttribute("data-has-items"));
  assert.match(panel.groupButton.title, /Inbox · 1/);
  await panel.set({ leafMoorItems: panel.items });
  assert.ok(!panel.groupButton.hasAttribute("data-has-items"));
  const nav = panel.openNavigation();
  assert.equal(nav.options.anchor, panel.groupButton);
  nav.options.onPick("trip");
  nav.close();
  assert.equal(panel.store.leafMoorActiveProject, "trip");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(panel.inbox.hidden, true);
  assert.match(panel.groupButton.title, /Home/);

  const reopened = mount(t, { savedViews: Object.entries(panel.window.localStorage) });
  await reopened.waitFor(() => reopened.groupName() === "Work");
  const button = reopened.query("#projectNavToggle");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(reopened.groupButton.hidden, false);
  button.click();
  reopened.inbox.click();
  button.click();
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(reopened.groupButton.classList.contains("is-inbox"), true);
  assert.match(reopened.groupButton.title, /Inbox/);
  reopened.query('[data-project="research"]').click();
  assert.equal(reopened.groupButton.classList.contains("is-inbox"), false);
  assert.equal(reopened.groupButton.hidden, false);
  await reopened.set({ leafMoorProjectGroups: [] });
  assert.equal(button.hidden, true);
  assert.equal(reopened.chips()[0], "unfiled");
  await reopened.set({ leafMoorProjectGroups: [{ id: "work", name: "Studio" }] });
  assert.equal(button.hidden, false);
  assert.equal(reopened.groupButton.hidden, false);
  assert.match(reopened.groupButton.title, /Studio/);
  button.click();
  assert.equal(reopened.inbox.hidden, false);
  assert.equal(reopened.groupButton.hidden, false);
});

test("group navigation stays valid after edits, archiving, and focus following", async (t) => {
  const panel = mount(t, {
    savedViews: [
      ["leafMoorPanelGroupView:work", JSON.stringify({ projectId: "research", scrollLeft: 75 })],
      ["leafMoorPanelGroupView:home", JSON.stringify({ projectId: "trip", scrollLeft: 28 })]
    ],
    fixture: { leafMoorActiveProject: "trip" }
  });
  await panel.waitFor(() => panel.groupName() === "Home");
  assert.equal(panel.strip.scrollLeft, 28);
  const nav = panel.openNavigation();
  await panel.set({
    leafMoorProjectGroups: [{ id: "work", name: "Studio" }, { id: "home", name: "Home" }],
    leafMoorRecentProjectIds: ["garden"]
  });
  assert.equal(nav.lastUpdate.groups[0].name, "Studio");
  assert.deepEqual(Array.from(nav.lastUpdate.recentProjectIds), ["garden"]);

  nav.close();
  panel.showTab("https://example.test/reading");
  await panel.waitFor(() => panel.groupName() === "Studio" && panel.store.leafMoorActiveProject === "research");
  assert.deepEqual(panel.chips(), ["research", "design"]);
  assert.equal(panel.strip.scrollLeft, 75);
  const archived = panel.projects.map(project => project.id === "research" ? { ...project, archived: true } : project);
  await panel.set({ leafMoorProjects: archived });
  assert.equal(panel.inbox.getAttribute("aria-pressed"), "true");
  const open = panel.openNavigation();
  open.options.onPickGroup("work");
  assert.equal(panel.store.leafMoorActiveProject, "design");
  open.close();

  await panel.set({ leafMoorProjectGroups: [] });
  assert.equal(panel.groupButton.hidden, true);
  assert.equal(panel.inbox.hidden, true);
  assert.deepEqual(panel.chips(), ["unfiled", "design", "trip", "garden", "notes"]);
});

test("moving a tag pack in a grouped collection uses the same project picker", async (t) => {
  const panel = mount(t);
  const anchor = ".item[data-id='tabs'] .tab-pack-group-project";
  await panel.waitFor(() => panel.query(anchor)?.hidden === false);
  assert.equal(panel.query(".item[data-id='tabs'] select").hidden, true);
  panel.query(anchor).click();
  const picker = panel.picker();
  assert.equal(picker.options.pickerScope, "move");
  assert.equal(picker.options.selected, "design");
  assert.equal(picker.options.onCreateProject, undefined);
  await picker.options.onPick("garden", "Garden");
  assert.equal(panel.store.leafMoorItems.find(item => item.id === "tabs").projectId, "garden");
  assert.equal(panel.store.leafMoorActiveProject, "design");
});
