// node tests/project-groups-browser-smoke.cjs <extension.zip> [chrome|msedge] [screenshot-directory]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, eventually } = require("./ai-browser-smoke.cjs");

async function exercise({ worker, context, id }, output) {
  const names = ["AI 平台", "AI 使用学习", "网页构建工具", "个人空间", "Git 教程", "UE 学习教程",
    "AI 杂项与 Bug 修复", "提示词工程", "游戏素材", "计算机编程", "AI 设计", "设计灵感"];
  const projects = names.map((name, index) => ({ id: "p" + index, name, createdAt: index + 1 }));
  const items = projects.map(({ id, name }, i) => ({
    id: "item" + i, projectId: id, title: name + "笔记", url: "https://example.invalid/" + i,
    source: "Notes", savedAt: 100 + i, status: "unread"
  }));
  await worker.evaluate(async data => {
    await globalThis.LeafMoorStorage.ready();
    await chrome.storage.local.set(data);
  }, { leafMoorProjects: projects, leafMoorItems: items, leafMoorOnboardingSeen: true,
    leafMoorSettings: { language: "zh-CN", theme: "light", contextualTips: false } });
  const url = "chrome-extension://" + id + "/library.html";
  const errors = [];
  context.on("weberror", event => errors.push(event.error().message));
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(url);
  const find = selector => page.locator(selector);
  const row = id => find(`.project-row[data-id="${id}"]`);
  const header = name => find(".project-group").filter({ has: page.getByText(name, { exact: true }) });
  const toggle = name => header(name).locator(".group-toggle");
  const menu = name => page.getByRole("menuitem", { name, exact: true }).click();
  const state = () => worker.evaluate(() => chrome.storage.local.get(["leafMoorProjectGroups", "leafMoorProjects", "leafMoorItems"]));
  const storedGroup = async projectId => (await state()).leafMoorProjects.find(p => p.id === projectId).groupId;
  const shot = async (selector, name) => {
    if (!output) return;
    await page.mouse.move(2, 2);
    await page.waitForTimeout(180);
    await find(selector).screenshot({ path: path.join(output, name + ".png") });
  };
  const save = async () => {
    await find(".lod-ok").click();
    await find(".lod-root").waitFor({ state: "hidden" });
  };
  const create = async (name, ids) => {
    await find("#newGroup").click();
    await find('.lod-fields [data-field="name"]').fill(name);
    for (const id of ids) await find(`.group-member input[value="${id}"]`).check();
    await save();
    await toggle(name).waitFor();
  };
  await row("p0").waitFor();
  assert.equal(await find(".project-group").count(), 0, "existing libraries start flat");
  await create("人工智能", ["p0", "p1", "p7"]);
  await create("开发与工具", ["p2", "p4", "p9"]);
  await create("游戏创作", ["p5", "p8"]);
  const [ai, dev, game] = (await state()).leafMoorProjectGroups;
  assert.equal(await storedGroup("p7"), ai.id);
  await header("人工智能").click({ button: "right" });
  await menu("编辑分组");
  await find(".group-member-search").waitFor();
  assert.ok(await find(".lod-panel").evaluate(el => document.activeElement === el),
    "editing membership does not select the group name");
  await find(".group-member-search").fill("教程");
  // Measure after the dialog's entrance scale has settled.
  await find(".lod-panel").evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  const dialogHeight = (await find(".lod-panel").boundingBox()).height;
  await find(".group-select-visible").click();
  assert.ok(await find('.group-member input[value="p4"]').isChecked());
  assert.ok(await find('.group-member input[value="p5"]').isChecked());
  assert.match(await find(".group-selection-summary").innerText(), /2 个.*移入/);
  await find(".group-select-visible").click();
  assert.ok(!await find('.group-member input[value="p4"]').isChecked());
  assert.ok(await find('.group-member input[value="p0"]').isChecked(), "filtered deselection keeps other choices");
  await find(".group-member-search").fill("杂项");
  assert.equal((await find(".lod-panel").boundingBox()).height, dialogHeight, "filtering does not move the footer");
  await find(".group-member-search").press("Enter");
  assert.ok(await find('.group-member input[value="p6"]').evaluate(el => el === document.activeElement),
    "Enter in the member search focuses the first match without saving the dialog");
  await page.keyboard.press("Space");
  assert.ok(await find('.group-member input[value="p6"]').isChecked());
  await find(".group-member-search").press("Escape");
  assert.equal(await find(".group-member-search").inputValue(), "");
  assert.ok(await find(".lod-panel").isVisible());
  await shot(".lod-panel", "edit");
  await save();
  assert.equal(await storedGroup("p6"), ai.id);
  const retained = await row("p0").elementHandle();
  await toggle("开发与工具").click();
  await row("p2").waitFor({ state: "hidden" });
  assert.ok(await retained.evaluate(el => el.isConnected), "folding another group reuses the visible project row");
  await retained.dispose();
  await row("p8").locator(".project-nav").click();
  await shot(".library-rail", "rail");
  await shot(".workspace", "library");
  await find("#toggleGroups").click();
  await row("p8").waitFor({ state: "hidden" });
  assert.equal(await header("游戏创作").locator(".group-current").innerText(), "游戏素材");
  assert.equal(await find(".project-row").count(), 0);
  await shot(".library-rail", "collapsed");
  await find("#toggleGroups").click();
  await row("p8").waitFor();
  await toggle("开发与工具").click();
  await row("p4").waitFor({ state: "hidden" });
  await page.reload();
  await toggle("开发与工具").waitFor();
  assert.equal(await toggle("开发与工具").getAttribute("aria-expanded"), "false");
  const originScroll = await find("#projectList").evaluate(el => { el.scrollTop = 48; return el.scrollTop; });
  await find("#findProject").click();
  await find("#projectSearch").fill("Git");
  assert.equal(await find(".project-row").count(), 1);
  await find("#projectSearch").press("Escape");
  assert.equal(await find("#projectList").evaluate(el => el.scrollTop), originScroll);
  await find("#projectList").evaluate(el => { el.scrollTop = 0; });
  assert.equal(await toggle("开发与工具").getAttribute("aria-expanded"), "false");
  await find("#findProject").click();
  await find("#projectSearch").fill("Git");
  await find("#projectSearch").press("ArrowDown");
  assert.ok(await row("p4").locator(".project-nav").evaluate(el => el === document.activeElement));
  await page.keyboard.press("ArrowUp");
  assert.ok(await find("#projectSearch").evaluate(el => el === document.activeElement));
  await find("#projectSearch").press("Enter");
  await row("p4").locator(".project-nav.active").waitFor();
  await toggle("开发与工具").click();
  await row("p4").waitFor({ state: "hidden" });
  await row("p6").dragTo(toggle("开发与工具"));
  await eventually("drop onto collapsed group", async () => await storedGroup("p6") === dev.id);
  await row("p6").waitFor();
  await row("p6").locator(".project-nav").click({ button: "right" });
  await menu("移到分组");
  await menu("游戏创作");
  await eventually("move via menu", async () => await storedGroup("p6") === game.id);
  await row("p6").locator(".project-nav").click({ button: "right" });
  await menu("移到分组");
  await menu("移出分组");
  await eventually("return to ungrouped", async () => !await storedGroup("p6"));
  // Keep both ends visible before starting the drag. Playwright scrolls the target before moving the pointer.
  await find("#projectList").evaluate(el => { el.scrollTop = 0; });
  await header("游戏创作").dragTo(header("人工智能"), { targetPosition: { x: 24, y: 4 } });
  await eventually("reorder sections", async () => (await state()).leafMoorProjectGroups[0].id === game.id);
  await row("p8").dragTo(row("p5"), { targetPosition: { x: 30, y: 5 } });
  await eventually("reorder within group", async () => {
    const members = (await state()).leafMoorProjects.filter(p => p.groupId === game.id);
    return members[0].id === "p8";
  });
  assert.deepEqual((await state()).leafMoorItems, items, "group edits never move or modify bookmarks");
  await row("p8").locator(".project-nav").click();
  await find('.card[data-id="item8"]').dragTo(row("p5"));
  await eventually("bookmark drag still assigns a project", async () =>
    (await state()).leafMoorItems.find(i => i.id === "item8").projectId === "p5");
  await header("游戏创作").click({ button: "right" });
  await menu("解散分组");
  await save();
  await header("游戏创作").waitFor({ state: "hidden" });
  const after = await state();
  assert.equal(after.leafMoorProjects.length, projects.length);
  assert.equal(after.leafMoorItems.length, items.length);
  assert.ok(!await storedGroup("p5") && !await storedGroup("p8"));
  // A second library can change membership while the first has a dialog open.
  await create("临时分组", []);
  const temp = (await state()).leafMoorProjectGroups.at(-1);
  const other = await context.newPage();
  await other.goto(url);
  await other.locator(`.project-group[data-group="${temp.id}"]`).waitFor();
  await page.bringToFront();
  await header("临时分组").click({ button: "right" });
  await menu("编辑分组");
  await find('.group-member input[value="p3"]').check();
  await other.evaluate(groupId => chrome.runtime.sendMessage({
    type: "PROJECT_GROUP", operation: "move", projectId: "p3", groupId
  }), ai.id);
  await find(".lod-ok").click();
  await find(".lod-extra [role=alert]").waitFor();
  assert.equal(await storedGroup("p3"), ai.id, "a stale checklist cannot steal a project back");
  await find(".lod-cancel").click();
  await row("p3").locator(".project-nav").click({ button: "right" });
  await menu("移到分组");
  await menu("临时分组");
  await other.locator(`.project-row[data-id="p3"][data-group="${temp.id}"]`).waitFor();
  await header("临时分组").click({ button: "right" });
  await menu("编辑分组");
  await find('.lod-fields [data-field="name"]').fill("个人收藏");
  await save();
  await toggle("个人收藏").waitFor();
  await other.getByText("个人收藏", { exact: true }).waitFor();
  await other.close();
  await worker.evaluate(() => chrome.storage.local.set({
    leafMoorSettings: { language: "en", theme: "dark", contextualTips: false }
  }));
  await page.reload();
  await find("#newGroup").waitFor();
  assert.equal(await find("#newGroup").getAttribute("aria-label"), "New group");
  await shot(".library-rail", "dark");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 540 });
  await header("人工智能").click({ button: "right" });
  await menu("Edit group");
  await find(".group-member-list").waitFor();
  assert.ok(await find(".lod-ok").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot(".lod-panel", "compact-editor");
  await find(".lod-cancel").click();
  await page.setViewportSize({ width: 390, height: 820 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await toggle("人工智能").focus();
  await page.keyboard.press("Enter");
  await row("p0").waitFor({ state: "hidden" });
  assert.equal(await toggle("人工智能").evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  await shot(".library-rail", "narrow");
  await toggle("人工智能").click();
  await row("p0").waitFor();
  await header("人工智能").click({ button: "right" });
  await menu("Move group down");
  await eventually("keyboard-equivalent group ordering", async () =>
    (await state()).leafMoorProjectGroups[0].id === dev.id);
  assert.deepEqual(errors, []);
}

async function run() {
  const [, , archive, browser = "msedge", output] = process.argv;
  const root = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(root, "leafmoor-groups-"));
  let session;
  try {
    const extension = path.join(temp, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension]);
    session = await launchBrowser(extension, path.join(temp, "profile"), browser);
    session.context.setDefaultTimeout(6500);
    await exercise(session, output);
    console.log("PASS", browser, "project groups, search, drag, persistence and bookmark preservation");
  } finally {
    await session?.close();
    const resolved = fs.realpathSync(temp);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("leafmoor-groups-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
