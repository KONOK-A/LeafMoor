// node tests/project-navigation-browser-smoke.cjs <extension.zip> [chrome|msedge] [screenshot-directory]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, eventually, send } = require("./ai-browser-smoke.cjs");

async function exercise({ context, worker, id }, site, output) {
  const origin = "chrome-extension://" + id + "/";
  const errors = [];
  context.on("weberror", event => errors.push(event.error().message));
  const open = async url => {
    const page = await context.newPage();
    await page.goto(url);
    return page;
  };
  const groups = [
    { id: "games", name: "游戏创作", collapsed: true },
    { id: "dev", name: "开发与工具", collapsed: false },
    { id: "art", name: "视觉参考", collapsed: true }
  ];
  const projects = [
    ["ue", "UE 学习教程", "games"], ["assets", "游戏素材", "games"],
    ["animation", "角色动画", "games"], ["lighting", "场景光照", "games"],
    ["git", "Git 教程", "dev"], ["web", "网页构建工具", "dev"],
    ["design", "界面设计", "art"], ["notes", "个人空间"], ["old", "归档项目", "dev"]
  ].map(([id, name, groupId], i) => ({ id, name, groupId, createdAt: i + 1, archived: id === "old", pinned: id === "assets" }));
  const items = [
    ["a", "assets", "森林场景的远近层次"], ["b", "assets", "手绘风格的植被素材"],
    ["c", "git", "Git 分支与日常协作"], ["d", "web", "开发者工具使用笔记"]
  ].map(([id, projectId, title], i) => ({
    id, projectId, title, description: "整理学习过程中的参考资料和实用方法。",
    source: "Field Notes", url: site + "/" + id, status: "unread", savedAt: Date.now() - 3600000 * (i + 1)
  }));
  const settings = { language: "zh-CN", theme: "light", contextualTips: false, autoMarkRead: false,
    askFolderOnSingle: true, askFolderOnSingleOptIn: true, askFolderOnBatch: true };
  await worker.evaluate(async data => {
    await globalThis.LeafMoorStorage.ready();
    await chrome.storage.local.set(data);
  }, { leafMoorSettings: settings, leafMoorItems: items, leafMoorProjects: projects,
    leafMoorProjectGroups: groups, leafMoorActiveProject: "assets", leafMoorOnboardingSeen: true,
    leafMoorRecentProjectIds: ["git", "old", "design", "missing", "assets"] });
  const state = () => worker.evaluate(() => chrome.storage.local.get([
    "leafMoorItems", "leafMoorProjects", "leafMoorProjectGroups", "leafMoorRecentProjectIds"
  ]));
  const saved = async key => (await state()).leafMoorItems.find(item => item.id === key || item.url === site + "/" + key);
  const recent = async () => (await state()).leafMoorRecentProjectIds;
  const host = page => page.locator("#leafmoor-folder-picker");
  const option = (page, key) => host(page).locator(`.lon-folder[data-project="${key}"]`);
  const shortcut = (page, key) => host(page).locator(`.lon-recent-item[data-recent="${key}"]`);
  const group = (page, key) => host(page).locator(`.lon-group-toggle[data-group="${key}"]`);
  const search = page => host(page).locator('input[type="search"]');
  const choose = async (page, key, term) => {
    await search(page).fill(term);
    await option(page, key).click();
  };
  const fits = async page => {
    await host(page).locator(".lon-panel").waitFor();
    const size = await host(page).locator(".lon-panel").evaluate(async box => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(box.getAnimations().map(animation => animation.finished));
      const confirm = box.querySelector(".lon-primary");
      if (confirm?.getClientRects().length) {
        const action = confirm.getBoundingClientRect();
        if (action.bottom > box.getBoundingClientRect().bottom + 1 || action.top < box.getBoundingClientRect().top - 1) {
          throw Error("The confirmation button is clipped");
        }
      }
      const { left, right, top, bottom } = box.getBoundingClientRect();
      return { left, right, top, bottom, width: innerWidth, height: innerHeight, overflow: box.scrollWidth - box.clientWidth };
    });
    assert.ok(size.left >= -1 && size.right <= size.width + 1 && size.top >= -1 &&
      size.bottom <= size.height + 1 && size.overflow <= 1, "picker outside viewport " + JSON.stringify(size));
  };
  const shot = async (page, name, selector) => {
    if (!output) return;
    await page.mouse.move(1, 1);
    await page.waitForTimeout(200);
    const target = selector ? page.locator(selector) : page;
    await target.screenshot({ path: path.join(output, name + ".png") });
  };
  const openPopup = async (source, action) => {
    await source.bringToFront();
    const pending = context.waitForEvent("page", { predicate: async p => {
      await p.waitForURL(url => url.href.startsWith(origin + (action === "pack" ? "tab-pack.html#" : "batch-picker.html#")));
      return true;
    } });
    await worker.evaluate(async ({ url, action }) => {
      const tab = (await chrome.tabs.query({})).find(t => t.url === url);
      if (action === "pack") await LeafMoorTabPacks.open(tab.windowId);
      else await handleCommand(action, tab);
    }, { url: source.url(), action });
    return pending;
  };

  const library = await open(origin + "library.html");
  await library.setViewportSize({ width: 1440, height: 900 });
  const panel = await open(origin + "sidepanel.html");
  const source = await open(site + "/a");
  await source.bringToFront();
  await panel.reload();
  const switcher = panel.locator("#projectGroupSwitch");
  const divider = panel.locator("#projectNavigation .project-divider");
  const fold = panel.locator("#projectNavToggle");
  const strip = panel.locator("#projectFilters");
  const current = key => panel.locator(`#projectFilters .active[data-project="${key}"]`);
  await current("assets").waitFor();
  for (const width of [300, 360, 420, 520]) {
    await panel.setViewportSize({ width, height: 820 });
    const line = await divider.boundingBox();
    const button = await switcher.boundingBox();
    const rail = await strip.boundingBox();
    assert.ok(line && line.width > 0 && line.height > 0 &&
      line.x > button.x + button.width && line.x + line.width < rail.x,
      "the divider separates the fixed group button from the scrollable projects");
    await fold.click();
    assert.equal(await fold.getAttribute("aria-expanded"), "false");
    assert.ok(await switcher.isVisible() && await panel.locator("#projectInbox").isHidden());
    assert.ok(await switcher.locator(".project-name").isHidden());
    assert.ok((await switcher.boundingBox()).width >= 28 && (await fold.boundingBox()).width >= 24);
    assert.ok(await current("assets").isVisible());
    const wider = await strip.boundingBox();
    assert.ok(wider.width > rail.width + 50 && wider.x + wider.width <= width,
      "folding frees space without overflowing the panel");
    console.log("Rail width at", width, Math.round(rail.width), "->", Math.round(wider.width));
    if (width === 360) {
      await shot(panel, "folded", "#projectNavigation");
      await shot(panel, "panel-folded");
      await switcher.click();
      await fits(panel);
      await shot(panel, "compact-picker");
      await choose(panel, "web", "网页构建");
      await current("web").waitFor();
      assert.equal(await fold.getAttribute("aria-expanded"), "false", "switching groups keeps compact mode");
      await switcher.press("Enter");
      await choose(panel, "assets", "游戏素材");
      await current("assets").waitFor();
      await panel.reload();
      await current("assets").waitFor();
      assert.equal(await fold.getAttribute("aria-expanded"), "false", "the compact rail survives reopening");
    }
    await fold.press("Enter");
    assert.equal(await fold.getAttribute("aria-expanded"), "true");
    assert.ok(await switcher.isVisible() && await panel.locator("#projectInbox").isVisible());
    await switcher.click();
    await fits(panel);
    assert.equal(await host(panel).locator(".lon-recent-item:visible, .lon-create-toggle:visible").count(), 0);
    assert.equal(await option(panel, "old").count(), 0);
    if (width === 360) {
      await shot(panel, "navigation");
      const start = await search(panel).boundingBox();
      await group(panel, "dev").click();
      await fits(panel);
      assert.ok(Math.abs((await search(panel).boundingBox()).y - start.y) < 2, "opening a group keeps the search field anchored");
      await group(panel, "dev").click();
    }
    if (width === 300) await shot(panel, "narrow");
    await panel.keyboard.press("Escape");
    await host(panel).waitFor({ state: "detached" });
  }
  await panel.setViewportSize({ width: 360, height: 820 });
  await shot(panel, "panel");
  await shot(panel, "divider", "#projectNavigation");
  await fold.click();
  await strip.locator('[data-project="lighting"]').click();
  await current("lighting").waitFor();
  await fold.click();
  await eventually("the selected project remains visible when the rail narrows", () => strip.evaluate(el => {
    const active = el.querySelector(".active").getBoundingClientRect();
    const bounds = el.getBoundingClientRect();
    return active.left >= bounds.left - 1 && active.right <= bounds.right + 1;
  }));
  await switcher.click();
  await choose(panel, "assets", "游戏素材");
  await current("assets").waitFor();
  const fixed = await divider.boundingBox();
  await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  assert.deepEqual(await divider.boundingBox(), fixed, "the divider stays fixed when the project strip scrolls");
  const endOffset = await strip.evaluate(el => el.scrollLeft);
  await fold.click();
  assert.ok(await strip.evaluate(el => el.scrollLeft) < endOffset, "the wider rail clamps the scroll position");
  await fold.click();
  await strip.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await strip.evaluate(el => el.scrollLeft), endOffset, "a fold round trip preserves the browsed end of the list");
  // Reopen with an unsaved tab so following a reading tab does not intentionally reveal a different chip.
  await source.bringToFront();
  await source.goto(site + "/outside");
  await fold.click();
  await panel.reload();
  await current("assets").waitFor();
  await fold.click();
  assert.equal(await strip.evaluate(el => el.scrollLeft), endOffset, "the wider layout does not erase the saved offset");
  await fold.click();
  await strip.evaluate(el => { el.scrollLeft = 0; });
  await fold.click();
  assert.equal(await strip.evaluate(el => el.scrollLeft), 0, "scrolling in compact mode supersedes the old offset");
  await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await switcher.click();
  await choose(panel, "assets", "游戏素材");
  await eventually("selecting the same project reveals its chip", () => strip.evaluate(el => {
    const chip = el.querySelector(".active").getBoundingClientRect();
    const rail = el.getBoundingClientRect();
    return chip.left >= rail.left - 1 && chip.right <= rail.right + 1;
  }));
  await switcher.click();
  await fits(panel);
  const beforeSearch = await search(panel).boundingBox();
  await search(panel).fill("开发与工具");
  await fits(panel);
  const afterSearch = await search(panel).boundingBox();
  assert.ok(Math.abs(beforeSearch.y - afterSearch.y) < 2, "narrowing the list keeps the search field in place");
  await option(panel, "web").click();
  await current("web").waitFor();
  assert.equal(await panel.locator('#projectFilters [data-project="ue"]').count(), 0);
  await switcher.click();
  await host(panel).locator('.lon-group-jump[data-group="games"]').click();
  await current("assets").waitFor();
  await switcher.click();
  const jump = host(panel).locator('.lon-group-jump[data-group="dev"]');
  assert.match(await jump.getAttribute("aria-label"), /网页构建工具/, "shortcut identifies the remembered destination");
  await jump.click();
  await current("web").waitFor();
  assert.equal((await recent())[0], "git", "navigation does not affect recent destinations");
  assert.equal((await state()).leafMoorProjectGroups.find(g => g.id === "games").collapsed, true);
  await panel.locator("#projectInbox").click();
  await fold.click();
  assert.ok(await switcher.locator("img").isVisible());
  await shot(panel, "folded-inbox", "#projectNavigation");
  await source.bringToFront();
  await source.goto(site + "/c");
  await current("git").waitFor();
  assert.equal(await fold.getAttribute("aria-expanded"), "false", "following a reading tab respects compact mode");
  assert.ok(await switcher.locator(".project-group-mark").isVisible());
  await fold.click();
  await panel.locator("#saveCurrent.saved").click();
  await fits(panel);
  await shot(panel, "move");
  assert.equal(await host(panel).locator(".lon-create-toggle:visible").count(), 0);
  await choose(panel, "design", "视觉参考");
  await current("design").waitFor();
  assert.equal((await saved("c")).projectId, "design");
  assert.equal((await recent())[0], "design");
  console.log("PASS panel widths, group jump, cross-group search, current page and one-click move");

  const singleSource = await open(site + "/single");
  const single = await openPopup(singleSource, "quick-save");
  for (const [width, height] of [[380, 530], [490, 640]]) {
    await single.setViewportSize({ width, height });
    await fits(single);
    const row = await host(single).locator(".lon-recent-item").evaluateAll(buttons => buttons.map(button => {
      const { top, left, right } = button.getBoundingClientRect();
      return { top, left, right };
    }));
    assert.equal(row.length, 3);
    assert.ok(row.every((box, index) => box.top === row[0].top && box.left >= (row[index - 1]?.right || 0) && box.right <= width));
  }
  await shortcut(single, "design").waitFor();
  assert.equal(await shortcut(single, "old").count(), 0);
  await shot(single, "save");
  const original = await search(single).boundingBox();
  await search(single).fill("山野摄影");
  await search(single).press("Enter");
  await fits(single);
  assert.ok(Math.abs((await search(single).boundingBox()).y - original.y) < 2, "empty search keeps its position");
  assert.ok(await host(single).locator(".lon-primary").isDisabled());
  const suggestion = host(single).locator(".lon-create-toggle");
  assert.match(await suggestion.innerText(), /山野摄影/);
  await shot(single, "search");
  await suggestion.click();
  assert.equal(await host(single).locator(".lon-new-input").inputValue(), "山野摄影");
  await single.keyboard.press("Escape");
  assert.equal(await search(single).inputValue(), "山野摄影");
  assert.ok(await search(single).evaluate(el => el.getRootNode().activeElement === el));
  assert.equal((await state()).leafMoorProjects.some(p => p.name === "山野摄影"), false);
  await host(single).locator(".lon-clear-search").click();
  assert.equal(await search(single).inputValue(), "");
  assert.ok(await search(single).evaluate(el => el.getRootNode().activeElement === el));
  await shortcut(single, "design").waitFor();
  await choose(single, "web", "网页构建");
  assert.equal(await saved("single"), undefined);
  await host(single).locator(".lon-primary").click();
  await eventually("single save", async () => (await saved("single"))?.projectId === "web");
  const batchSource = await open(site + "/batch");
  const batch = await openPopup(batchSource, "save-all-tabs");
  await batch.setViewportSize({ width: 490, height: 640 });
  await fits(batch);
  await host(batch).locator(".lon-create-toggle").click();
  await host(batch).locator(".lon-new-input").fill("渲染笔记");
  const createGroup = host(batch).locator(".lon-create-group select");
  assert.equal(await createGroup.inputValue(), "dev", "new projects inherit the selected destination's group");
  await createGroup.selectOption("games");
  await fits(batch);
  await shot(batch, "create");
  await host(batch).locator(".lon-create-back").click();
  await host(batch).locator(".lon-create-toggle").click();
  await host(batch).locator(".lon-new-input").fill("渲染笔记");
  await createGroup.selectOption("games");
  await host(batch).locator(".lon-primary").click();
  await eventually("window save", async () => !!(await saved("batch"))?.projectId);
  const createdId = (await saved("batch")).projectId;
  assert.equal((await state()).leafMoorProjects.find(p => p.id === createdId).groupId, "games");
  assert.equal((await recent())[0], createdId);
  console.log("PASS single and whole-window save, explicit creation and group assignment");

  const pack = await openPopup(batchSource, "pack");
  await pack.setViewportSize({ width: 470, height: 620 });
  await pack.locator("#project").click();
  await fits(pack);
  assert.equal(await option(pack, "all").getAttribute("aria-checked"), "true");
  assert.ok(await group(pack, "games").evaluate(button => {
    const list = button.closest(".lon-folders").getBoundingClientRect();
    const row = button.getBoundingClientRect();
    return row.top >= list.top && row.bottom <= list.bottom;
  }), "the first group is visible below recent projects in the pack window");
  await shot(pack, "pack");
  await choose(pack, "notes", "个人空间");
  await pack.locator("#save").click();
  await eventually("pack destination", async () => (await state()).leafMoorItems.some(i => i.kind === "tabs" && i.projectId === "notes"));
  assert.equal((await recent())[0], "notes");
  assert.ok((await recent()).length <= 3);
  console.log("PASS tab pack date default, manual destination and recent order");

  await library.bringToFront();
  await library.locator('.project-nav[data-project="all"]').click();
  const groupRow = key => library.locator(`.project-group[data-group="${key}"]`);
  const openGroup = async key => {
    const toggle = groupRow(key).locator(".group-toggle");
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  };
  const selectProject = async (key, section) => {
    if (section != null) await openGroup(section);
    await library.locator(`.project-nav[data-project="${key}"]`).click();
  };
  const project = key => library.locator(`.card[data-id="${key}"] .project-select`);
  await groupRow("art").click({ button: "right" });
  await library.getByRole("menuitem", { name: "在组内新建项目" }).click();
  assert.equal(await library.locator(".new-project-group").inputValue(), "art");
  await shot(library, "new-project", ".lod-panel");
  await library.locator('.lod-fields [data-field="name"]').fill("色彩研究");
  await library.locator(".lod-ok").click();
  await eventually("create in group", async () =>
    (await state()).leafMoorProjects.some(p => p.name === "色彩研究" && p.groupId === "art"));

  await selectProject("assets", "games");
  await project("b").click();
  await fits(library);
  await shot(library, "library-move", "#leafmoor-folder-picker .lon-panel");
  await shortcut(library, "notes").click();
  await eventually("one click moves", async () => (await saved("b")).projectId === "notes");
  await project("a").click();
  await host(library).locator(".lon-create-toggle").click();
  assert.equal(await host(library).locator(".lon-create-group select").inputValue(), "games");
  await host(library).locator(".lon-new-input").fill("材质参考");
  await host(library).locator(".lon-primary").click();
  await eventually("create and move", async () => {
    const target = (await state()).leafMoorProjects.find(p => p.name === "材质参考");
    return target?.groupId === "games" && (await saved("a")).projectId === target.id;
  });

  await selectProject("notes", "");
  await library.locator("#selectMode").click();
  await library.locator("#bulkSelectAll").click();
  await library.locator("#bulkProject").click();
  await fits(library);
  await shot(library, "bulk", "#leafmoor-folder-picker .lon-panel");
  await choose(library, "git", "Git");
  assert.equal((await saved("b")).projectId, "notes", "bulk waits for confirmation");
  await send(library, "UPDATE_PROJECT", { id: "git", patch: { archived: true } });
  await eventually("stale project removed from open picker", async () => !await option(library, "git").count());
  assert.equal((await saved("b")).projectId, "notes");
  await choose(library, "web", "开发与工具");
  await host(library).locator(".lon-primary").click();
  await eventually("bulk applies one confirmed destination", async () => (await saved("b")).projectId === "web");
  assert.equal((await recent())[0], "web");
  console.log("PASS library creation, one-click move, live archive and confirmed bulk move");

  await worker.evaluate(settings => chrome.storage.local.set({
    leafMoorSettings: { ...settings, theme: "dark", language: "en" }
  }), settings);
  await source.bringToFront();
  await panel.reload();
  await switcher.waitFor();
  await fold.click();
  assert.match(await fold.getAttribute("aria-label"), /Expand Inbox and groups/);
  await shot(panel, "folded-night", "#projectNavigation");
  await fold.click();
  await switcher.click();
  await fits(panel);
  await shot(panel, "night");
  await shot(panel, "divider-night", "#projectNavigation");
  await search(panel).fill("视觉参考");
  await option(panel, "design").waitFor();
  await send(library, "PROJECT_GROUP", { operation: "rename", id: "art", name: "配色参考" });
  await eventually("live renamed group no longer matches old search", async () => !await option(panel, "design").isVisible());
  await search(panel).fill("配色参考");
  await option(panel, "design").click();
  await current("design").waitFor();
  await switcher.click();
  await group(panel, "dev").waitFor();
  await panel.keyboard.press("Escape");
  assert.deepEqual(errors, []);
  console.log("PASS dark theme, English and live group changes");
}

async function run() {
  const [, , archive, browser = "msedge", output] = process.argv;
  const root = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(root, "leafmoor-navigation-"));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<title>山谷里的光影</title><article>从清晨到傍晚，记录一天的光线变化。</article>");
  });
  let session;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const extension = path.join(temp, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension]);
    session = await launchBrowser(extension, path.join(temp, "profile"), browser);
    session.context.setDefaultTimeout(6500);
    await exercise(session, "http://127.0.0.1:" + server.address().port, output);
  } finally {
    server.close();
    server.closeAllConnections();
    await session?.close();
    const resolved = fs.realpathSync(temp);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("leafmoor-navigation-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
