const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "../picker-ui.js"), "utf8");
const groups = [{ id: "art", name: "Design" }, { id: "dev", name: "Development" }];
const folders = [
  { id: "", name: "Inbox", count: 0 },
  { id: "patterns", name: "Patterns", count: 3, groupId: "dev" },
  { id: "research", name: "Research", count: 4, groupId: "art" },
  { id: "sketches", name: "Sketches", count: 2, groupId: "art", pinned: true },
  { id: "notes", name: "Notes", count: 6 }
];

function setup(t, options = {}) {
  const { window } = new JSDOM("<!doctype html><html lang='en'><body><button id='anchor'>Open</button></body></html>", {
    url: "https://test.example/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  t.after(() => window.close());
  window.chrome = { runtime: { getURL: name => "chrome-extension://leafmoor/" + name } };
  window.eval(source);
  const { document } = window;
  const anchor = document.querySelector("#anchor");
  anchor.focus();
  const common = {
    groups, folders, selected: "research", recentProjectIds: ["patterns", "sketches", "deleted", "notes", "research"],
    pickerScope: "save", ...options
  };
  const open = extra => window.openFolderPicker({ ...common, ...extra });
  const picker = open();
  const shadow = () => document.querySelector("#leafmoor-folder-picker")?.shadowRoot;
  const query = selector => shadow()?.querySelector(selector);
  const queryAll = selector => [...shadow().querySelectorAll(selector)];
  const visibleProjects = () => queryAll(".lon-folder").filter(row => !row.closest("[hidden]")).map(row => row.dataset.project);
  const input = (selector, value) => {
    const field = query(selector);
    field.value = value;
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    return field;
  };
  const key = (target, key) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true }));
  const tick = () => new Promise(resolve => setImmediate(resolve));
  return { window, anchor, open, picker, shadow, query, queryAll, visibleProjects, input, key, tick };
}

test("project and group search crosses folded sections without duplicating recently used projects", t => {
  const { open, picker, query, queryAll, visibleProjects, input, key } = setup(t);
  assert.deepEqual(visibleProjects(), ["", "sketches", "research"]);
  assert.deepEqual(queryAll(".lon-recent-item").map(row => row.dataset.recent), ["patterns", "sketches", "notes"]);
  assert.equal(query('.lon-recent-item[data-recent="patterns"] .lon-folder-context').textContent, "Development");
  const group = () => query('.lon-group-toggle[data-group="dev"]');
  group().click();
  group().click();
  assert.equal(group().getAttribute("aria-expanded"), "false");
  const research = query('.lon-folder[data-project="research"]');
  const field = input(".lon-search input", "Development");
  picker.setFolderCovers(new Map([["research", "https://example.test/cover.png"]]));
  assert.equal(group().getAttribute("aria-expanded"), "true");
  assert.equal(query(".lon-recent").hidden, true);
  assert.deepEqual(visibleProjects(), ["patterns"]);
  key(field, "ArrowDown");
  assert.equal(query(".lon-folder.is-selected").dataset.project, "patterns");
  field.focus();
  key(field, "Escape");
  assert.equal(field.value, "");
  assert.equal(query('.lon-folder[data-project="research"]'), research, "typing reuses the project row");
  assert.equal(research.querySelector("img").src, "https://example.test/cover.png", "late covers survive filtering");
  assert.equal(group().getAttribute("aria-expanded"), "false");
  assert.deepEqual(visibleProjects(), ["", "sketches", "research"]);
  picker.close();

  open({ pickerScope: "move", selected: "patterns", theme: "dark" });
  assert.equal(query(".lon-root").dataset.dark, "1");
  assert.equal(query(".lon-group-icon").src, "chrome-extension://leafmoor/group-mark.svg#night");
  assert.equal(group().getAttribute("aria-expanded"), "true");
});

test("quick search submits a single result once, and navigation can open a folded group", async t => {
  const picked = [];
  const { anchor, open, picker, shadow, query, input, key, tick } = setup(t);
  picker.close();
  open({ anchor, pickerScope: "navigate", quickMove: true, onPick: async id => { picked.push(id); },
    onPickGroup: async id => { picked.push("group:" + id); } });
  assert.equal(query(".lon-recent").hidden, true);
  assert.equal(query(".lon-create-toggle").hidden, true);
  key(input(".lon-search input", "patterns"), "Enter");
  await tick();
  assert.deepEqual(picked, ["patterns"]);
  assert.equal(shadow(), undefined);

  open({ anchor, pickerScope: "navigate", quickMove: true, onPickGroup: async id => { picked.push("group:" + id); } });
  query('.lon-group-jump[data-group="dev"]').click();
  await tick();
  assert.deepEqual(picked, ["patterns", "group:dev"]);
  assert.equal(shadow(), undefined);
});

test("recent double click saves once, while new projects honor the selected group and detect conflicts", async t => {
  const picked = [];
  const created = [];
  const { window, open, picker, shadow, query, input, tick } = setup(t, { onPick: async id => { picked.push(id); } });
  const recent = query('.lon-recent-item[data-recent="patterns"]');
  recent.click();
  recent.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  await tick();
  assert.deepEqual(picked, ["patterns"]);
  assert.equal(shadow(), undefined);
  picker.close();

  open({
    defaultGroupId: "art",
    onPick: async id => { picked.push(id); },
    onCreateProject: async (name, groupId) => {
      created.push([name, groupId]);
      return { id: "new", name, groupId: "dev" };
    }
  });
  query('.lon-recent-item[data-recent="patterns"]').click();
  query(".lon-create-toggle").click();
  const group = query(".lon-create-group select");
  assert.equal(group.value, "dev");
  input(".lon-new-input", "New project");
  group.value = "art";
  group.dispatchEvent(new window.Event("change"));
  query(".lon-primary").click();
  await tick();
  assert.match(query(".lon-summary").textContent, /another group/);
  assert.deepEqual(picked, ["patterns"]);
  group.value = "dev";
  group.dispatchEvent(new window.Event("change"));
  query(".lon-primary").click();
  await tick();
  assert.deepEqual(created, [["New project", "art"], ["New project", "dev"]]);
  assert.deepEqual(picked, ["patterns", "new"]);
  assert.equal(shadow(), undefined);
});

test("live updates keep the filter and focus, and the removed selection cannot fall back to Inbox", async t => {
  const picked = [];
  const { picker, shadow, query, input, key, tick } = setup(t, { onPick: async id => { picked.push(id); } });
  const field = input(".lon-search input", "Research");
  field.focus();
  picker.updateProjects({ folders: folders.map(folder => ({ ...folder, count: 8 })) });
  assert.equal(shadow().activeElement, field);
  const research = query('.lon-folder[data-project="research"]');
  research.focus();
  picker.updateProjects({ groups: groups.map(group => ({ ...group, name: group.name + " updated" })) });
  assert.equal(shadow().activeElement, research, "renaming a group preserves keyboard focus on a reused row");
  picker.updateProjects({ folders: folders.map(folder => ({ ...folder, count: 9 })) });
  assert.equal(shadow().activeElement, query('.lon-folder[data-project="research"]'));
  picker.updateProjects({ folders: folders.filter(folder => folder.id !== "research") });
  assert.equal(field.value, "Research");
  assert.equal(shadow().activeElement, field);
  assert.equal(query(".lon-primary").disabled, true);
  assert.match(query(".lon-summary").textContent, /isn’t available anymore/);
  key(field, "Enter");
  await tick();
  assert.deepEqual(picked, []);
});

test("the library and side panel remember their move chooser folds separately", t => {
  const { window, open, picker, query } = setup(t, { pickerScope: "move" });
  const dev = () => query('.lon-group-toggle[data-group="dev"]');
  dev().click();
  assert.equal(dev().getAttribute("aria-expanded"), "true");
  picker.close();
  window.history.replaceState(null, "", "/sidepanel.html");
  const panel = open();
  assert.equal(dev().getAttribute("aria-expanded"), "false");
  panel.close();
  window.history.replaceState(null, "", "/");
  open();
  assert.equal(dev().getAttribute("aria-expanded"), "true");
});

test("an unmatched search becomes an editable name only after explicit creation", async t => {
  const created = [];
  const { input, key, query, tick } = setup(t, {
    onCreateProject: async (name, groupId) => {
      created.push([name, groupId]);
      return { id: "new", name, groupId };
    }
  });
  const field = input(".lon-search input", "  My new ideas  ");
  key(field, "Enter");
  assert.deepEqual(created, []);
  query(".lon-create-toggle").click();
  assert.equal(query(".lon-new-input").value, "My new ideas");
  assert.equal(query(".lon-create-group select").value, "art");
  query(".lon-create-back").click();
  assert.equal(field.value.trim(), "My new ideas");
  assert.deepEqual(created, []);
  query(".lon-create-toggle").click();
  query(".lon-primary").click();
  await tick();
  assert.deepEqual(created, [["My new ideas", "art"]]);
});

test("opening a group suggests it for creation, and explicitly selecting a project takes priority", t => {
  const { query } = setup(t);
  query('.lon-group-toggle[data-group="dev"]').click();
  query(".lon-create-toggle").click();
  assert.equal(query(".lon-create-group select").value, "dev");
  query(".lon-create-back").click();
  query('.lon-folder[data-project="research"]').click();
  query(".lon-create-toggle").click();
  assert.equal(query(".lon-create-group select").value, "art");
});

test("returning restores the list position and a long search never creates a truncated name", t => {
  const { input, query, shadow } = setup(t);
  const scroll = query(".lon-folders");
  scroll.scrollTop = 78;
  query(".lon-create-toggle").click();
  scroll.scrollTop = 0;
  query(".lon-create-back").click();
  assert.equal(scroll.scrollTop, 78);

  const field = input(".lon-search input", "A".repeat(40));
  query(".lon-create-toggle").click();
  assert.equal(query(".lon-new-input").value, "");
  assert.equal(query(".lon-primary").disabled, true);
  query(".lon-create-back").click();
  assert.equal(field.value.length, 40);
  query(".lon-clear-search").click();
  assert.equal(field.value, "");
  assert.equal(shadow().activeElement, field);
  assert.equal(query(".lon-clear-search").hidden, true);
  assert.equal(query(".lon-recent").hidden, false);
});
