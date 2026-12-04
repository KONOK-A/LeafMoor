// node tests/library-layout-browser-smoke.cjs <extension.zip> [chrome|msedge]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, eventually } = require("./ai-browser-smoke.cjs");

async function exerciseSidebarProjects({ context, worker }, panel, site, language, projectCount) {
  // 用普通网页作为当前标签，侧栏则在独立扩展页面中运行。
  const target = await context.newPage();
  const url = site + "/organize/" + language;
  await target.goto(url);
  await target.bringToFront();
  await panel.reload();
  const add = panel.locator("#saveCurrent");
  await panel.locator("#saveCurrent:enabled:not(.saved)").click();
  await panel.locator("#saveCurrent.saved:enabled").waitFor();
  const saved = () => worker.evaluate(async url =>
    (await chrome.storage.local.get("leafMoorItems")).leafMoorItems.filter(item => item.url === url), url);
  const [initial] = await saved();
  const row = panel.locator('.item[data-id="' + initial.id + '"]');
  const picker = panel.locator("#leafmoor-folder-picker");
  const search = picker.locator('input[type="search"]');
  const option = id => picker.locator('.lon-folder[data-project="' + id + '"]');
  await add.click();
  await search.fill("nonexistent project");
  await search.press("Enter");
  assert.equal(await picker.locator(".lon-folder:visible").count(), 0);
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get("leafMoorProjects")).leafMoorProjects.length), projectCount);
  await search.fill("Project 11");
  await search.press("Enter");
  await picker.waitFor({ state: "detached" });
  await panel.locator('.project-filter.active[data-project="p11"]').waitFor();
  const moved = await saved();
  assert.equal(moved.length, 1, "organizing does not save a duplicate");
  assert.equal(moved[0].projectId, "p11");
  assert.equal(moved[0].savedAt, initial.savedAt);
  assert.equal(moved[0].status, initial.status);
  assert.equal(await row.locator(".item-project").innerText(), "Project 11");

  await row.locator(".item-project").click();
  assert.equal(await option("p11").getAttribute("aria-checked"), "true");
  await option("").click();
  await panel.locator('.project-filter.active[data-project="unfiled"]').waitFor();
  assert.equal((await saved())[0].projectId, null);
  await row.locator(".open-item").click({ button: "right" });
  await panel.locator("#projectFilters").evaluate(el => el.dispatchEvent(new Event("scroll")));
  await panel.getByRole("menuitem", { name: language === "en" ? "Move to…" : "移动到…" }).click();
  await option("p1").waitFor();
  await panel.keyboard.press("Escape");
  assert.equal((await saved())[0].projectId, null, "cancel leaves the bookmark in Inbox");

  await add.click();
  await option("p1").waitFor();
  await target.goto(site + "/next/" + language);
  await picker.waitFor({ state: "detached" });
  await panel.locator("#saveCurrent:enabled:not(.saved)").waitFor();
  assert.equal((await saved())[0].projectId, null);
}

async function checkEditorFocus(page, card) {
  const panel = page.locator(".lod-root:not([hidden]) .lod-panel");
  const title = panel.locator('[data-field="title"]');
  for (let pass = 0; pass < 2; pass++) {
    await card.hover();
    await card.locator(".edit").click();
    await panel.waitFor();
    assert.ok(await panel.evaluate(el => document.activeElement === el && el.scrollTop === 0),
      "opening the editor starts at the top without focusing an input");
    const original = await title.inputValue();
    assert.ok(original && await title.evaluate(el => el.selectionStart === el.selectionEnd));
    await page.keyboard.type("x");
    assert.equal(await title.inputValue(), original, "typing before choosing a field leaves the title alone");
    await page.keyboard.press("Tab");
    assert.ok(await title.evaluate(el => document.activeElement === el));
    await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
  }
}

async function exerciseStaleReading(context, worker, origin, item) {
  // 模拟旧版退出时留下的 ID 和从侧栏打开的旧链接。没有对应原文标签。
  const page = await context.newPage();
  await worker.evaluate(id => chrome.storage.local.set({
    leafMoorCurrentItem: id, leafMoorReadingPositions: { [id]: 735 }
  }), item.id);
  await page.goto(origin + "library.html?from=sidepanel&project=p0&filter=all&focus=" + item.id);
  await page.locator(`.card[data-id="${item.id}"]`).waitFor();
  assert.ok(await page.locator("#readingSpot").isHidden());
  assert.equal(await page.locator(".card.is-current").count(), 0);
  await eventually("clear the stale marker but preserve reading progress", () => worker.evaluate(async id => {
    const saved = await chrome.storage.local.get(["leafMoorCurrentItem", "leafMoorReadingPositions"]);
    return saved.leafMoorCurrentItem === null && saved.leafMoorReadingPositions[id] === 735;
  }, item.id));
  await page.close();
}

async function landscape(locator, pseudo = "::after") {
  return locator.evaluate((node, pseudo) => {
    const image = getComputedStyle(node, pseudo).backgroundImage;
    const match = image.match(/library-shore\.svg(#[-a-z]+)?"/);
    if (!match) throw Error("Missing landscape on " + node.className);
    return match[1] || "";
  }, pseudo);
}

async function exerciseLandscapes(page, origin, theme) {
  const heading = page.locator("main > .collection-heading");
  const select = id => page.locator(`.project-nav[data-project="${id}"]`).click();
  const fragment = name => theme === "dark" ? "#night-" + name : "#" + name;
  assert.equal(await landscape(heading), theme === "dark" ? "#night" : "", "overview retains the paper boat");
  await select("unfiled");
  assert.equal(await landscape(heading), fragment("beacon"));
  await page.locator("#openArchive").click();
  assert.equal(await landscape(heading), fragment("peaks"));
  const projects = [];
  for (let i = 0; i < 6; i++) {
    await select("p" + i);
    projects.push(await landscape(heading));
  }
  assert.deepEqual(new Set(projects), new Set(["beacon", "peaks", "cabin", "viaduct", "balloons", "sails"].map(fragment)));
  await select("p0");
  assert.equal(await landscape(heading), projects[0], "returning to the same project keeps its illustration");
  await select("all");
  const settings = await page.context().newPage();
  try {
    await settings.setViewportSize({ width: 1280, height: 800 });
    for (const [file, scene] of [["settings", "viaduct"], ["ai-settings", "balloons"]]) {
      await settings.goto(origin + file + ".html");
      await eventually(file + " landscape", async () =>
        await landscape(settings.locator(".settings-title")) === fragment(scene));
    }
  } finally {
    await settings.close();
    await page.bringToFront();
  }
}

async function exerciseSingleInboxItem(page, worker, items) {
  const inbox = { ...items[0], id: "inbox-only", projectId: null, url: items[0].url + "/inbox" };
  await page.locator('.project-nav[data-project="unfiled"]').click();
  await page.locator('.nav-item[data-filter="unread"]').click();
  const source = await page.context().newPage();
  await source.goto(inbox.url);
  await worker.evaluate(leafMoorItems => chrome.storage.local.set({ leafMoorItems }), [inbox, ...items]);
  await page.bringToFront();
  await page.locator('#readingSpot[data-id="inbox-only"]').waitFor();
  const cards = page.locator("#cardGrid .card:visible");
  assert.equal(await cards.count(), 1, "the only inbox bookmark stays in the list under the reading banner");
  assert.equal(await cards.first().getAttribute("data-id"), inbox.id);
  await cards.locator("h2").click();
  assert.equal(await page.locator("#itemDetails[open] #detailTitle").innerText(), inbox.title);
  await page.keyboard.press("Escape");
  await page.locator('.nav-item[data-filter="done"]').click();
  assert.equal(await cards.count(), 0);
  assert.ok(await page.locator("#readingSpot").isHidden());
  await page.locator('.nav-item[data-filter="all"]').click();
  assert.equal(await cards.count(), 1);
  await source.close();
  await page.locator("#readingSpot").waitFor({ state: "hidden" });
  assert.ok(await cards.first().isVisible(), "closing the original keeps the bookmark");
  await worker.evaluate(leafMoorItems => chrome.storage.local.set({ leafMoorItems }), items);
  await page.locator("#readingSpot").waitFor({ state: "hidden" });
  await page.locator('.project-nav[data-project="all"]').click();
}

async function exerciseReadingSpot(page, worker, items, language) {
  const context = page.context();
  const spot = page.locator("#readingSpot");
  const title = page.locator("#readingTitle");
  const currentCard = page.locator('.card[data-id="s2"]');
  const project = page.locator('.project-nav[data-project="p0"]');
  assert.ok(await spot.isHidden());
  const source = await context.newPage();
  await source.goto(items[2].url);
  await page.bringToFront();
  // 上轮打开的原生侧栏可能跟随网页切到所属项目。显式回到本断言要检查的总览。
  await page.locator('.project-nav[data-project="all"]').click();
  await page.locator('.board-card[data-project="p0"]').waitFor();
  await spot.waitFor();
  assert.equal(await title.innerText(), items[2].title);
  assert.ok(await spot.locator(".reading-art").isHidden(), "overview uses an illustration");
  const backdrop = await landscape(spot, "::before");
  assert.match(backdrop, /^#(night-)?(beacon|peaks|cabin|viaduct|balloons|sails)$/);
  assert.equal(await spot.locator(".reading-open").innerText(), language === "en" ? "Continue reading" : "继续阅读");
  await project.click();
  await spot.locator(".reading-art").waitFor();
  assert.equal(await spot.evaluate(el => getComputedStyle(el, "::before").display), "none",
    "a real cover takes precedence over the fallback landscape");
  assert.ok(await currentCard.isVisible(), "the banner never removes the original card");
  const order = () => page.locator("#cardGrid .card:visible").evaluateAll(cards => cards.map(card => card.dataset.id));
  assert.deepEqual(await order(), items.map(item => item.id), "the banner preserves the complete sorted list");
  await spot.locator(".reading-details").click();
  assert.equal(await page.locator("#detailTitle").innerText(), items[2].title);
  await page.keyboard.press("Escape");

  for (const width of [320, 620, 760, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => {
      const root = document.documentElement;
      const spot = document.querySelector("#readingSpot");
      return root.scrollWidth <= innerWidth && spot.scrollWidth <= spot.clientWidth &&
        [...spot.querySelectorAll("button:not([hidden])")].every(button => {
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.right <= spot.getBoundingClientRect().right + 1;
        });
    }), "reading actions fit at " + width);
  }

  await page.locator("#selectMode").click();
  assert.ok(await currentCard.isVisible());
  await page.locator("#bulkSelectAll").click();
  assert.equal(await page.locator(".card .select-check:checked").count(), items.length);
  assert.ok(await currentCard.locator(".select-check").isChecked());
  await page.locator("#bulkDone").click();
  assert.ok(await currentCard.isVisible());
  await spot.locator(".reading-more").click();
  await page.getByRole("menuitem", { name: language === "en" ? "Collapse reading preview" : "收起正在读" }).click();
  assert.ok(await spot.isHidden() && await currentCard.isVisible());
  await page.locator("#restoreReading").click();
  assert.ok(await spot.isVisible() && await currentCard.isVisible());

  await page.locator("#searchInput").fill(items[2].title);
  await spot.waitFor({ state: "hidden" });
  assert.ok(await currentCard.isVisible(), "search keeps the matching card in its normal position");
  await page.locator("#searchInput").fill("");
  await spot.waitFor();
  await page.locator('.nav-item[data-filter="done"]').click();
  assert.ok(await spot.isHidden());
  await page.locator('.nav-item[data-filter="all"]').click();
  await spot.waitFor();
  await page.locator('.project-nav[data-project="p1"]').click();
  assert.ok(await spot.isHidden(), "another project never inherits the banner");
  await project.click();
  // 从横幅拖向左栏，原条目要移动到目标项目，当前范围随即收起横幅。
  await title.dragTo(page.locator('.project-nav[data-project="p1"]'));
  await eventually("move the current page", () => worker.evaluate(async () =>
    (await chrome.storage.local.get("leafMoorItems")).leafMoorItems.find(item => item.id === "s2")?.projectId === "p1"));
  await spot.waitFor({ state: "hidden" });
  await page.locator('.project-nav[data-project="p1"]').click();
  await title.dragTo(project);
  await spot.waitFor({ state: "hidden" });
  await project.click();
  await spot.waitFor();

  await source.bringToFront();
  await source.goto(items[4].url);
  await page.bringToFront();
  await eventually("switch the current page", async () => await title.innerText() === items[4].title);
  assert.ok(await currentCard.isVisible() && await spot.locator(".reading-art").isHidden());
  const duplicate = await context.newPage();
  await duplicate.goto(items[4].url + "?utm_source=second");
  await page.bringToFront();
  await source.close();
  await page.reload();
  await spot.waitFor();
  assert.equal(await title.innerText(), items[4].title, "a duplicate in the background still counts");
  await project.click();
  await page.locator('.card.is-current[data-id="s4"]').waitFor();
  await duplicate.evaluate(() => history.pushState({}, "", "/no-longer-reading"));
  await spot.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".card.is-current").count(), 0);
  await duplicate.close();
  assert.equal(await page.locator(".card:visible").count(), items.length);
  await page.locator('.project-nav[data-project="all"]').click();
}

async function exercise({ context, worker, id }, site, language, theme) {
  const errors = [];
  const onError = event => errors.push(event.error().stack || event.error().message);
  context.on("weberror", onError);
  const projects = Array.from({ length: 12 }, (_, i) => ({
    id: "p" + i, name: i ? "Project " + i : "山间设计笔记 / Field notes ".repeat(10)
  }));
  const items = Array.from({ length: 28 }, (_, i) => ({
    id: "s" + i, projectId: "p0", title: "Field notes " + i,
    image: i < 3 ? "chrome-extension://" + id + "/icon128.png" : "",
    url: site + "/notes/" + language + "/" + i, source: "Example",
    description: "An illustrated guide. ".repeat(80), savedAt: Date.now() - i * 60000, status: "unread"
  }));
  await worker.evaluate(async data => {
    await globalThis.LeafMoorStorage.ready();
    await chrome.storage.local.set(data);
  }, {
    leafMoorProjects: projects, leafMoorItems: items, leafMoorCurrentItem: null, leafMoorOrder: {}, leafMoorActiveProject: "all",
    leafMoorFilter: "all", leafMoorFilterChosen: true, leafMoorOnboardingSeen: true,
    leafMoorSettings: { language, theme, contextualTips: false, autoMarkRead: false }
  });
  const origin = "chrome-extension://" + id + "/";
  const existing = new Set(context.pages());
  await exerciseStaleReading(context, worker, origin, items[6]);
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(origin + "library.html");
  const board = page.locator('.board-card[data-project="p0"]');
  const create = page.locator(".collection-bar .board-create");
  await create.waitFor();
  const photos = board.locator(".board-img");
  assert.equal(await photos.count(), 3);
  await photos.evaluateAll(images => Promise.all(images.map(image => image.decode())));
  const front = await board.locator(".board-cover").evaluate(cover => {
    const box = cover.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return top === cover.querySelector(".board-img");
  });
  assert.ok(front, "the first photo stays in front");
  await exerciseLandscapes(page, origin, theme);
  await exerciseSingleInboxItem(page, worker, items);
  await exerciseReadingSpot(page, worker, items, language);
  await board.locator(".board-open").click();
  assert.ok(await create.isHidden());
  const heading = page.locator("#collectionTitle");
  assert.equal(await heading.textContent(), projects[0].name);
  assert.equal(await page.locator("html").getAttribute("data-theme") || "light", theme);
  const art = await page.locator(".collection-heading").evaluate(el => getComputedStyle(el, "::after").backgroundImage);
  assert.ok(art.includes("library-shore.svg"));
  assert.equal(art.includes("#night"), theme === "dark");
  const prints = await page.locator(".cover-placeholder").evaluateAll(nodes =>
    [...new Set(nodes.map(node => getComputedStyle(node).backgroundImage))]);
  assert.equal(prints.length, 5, "the fixture exercises all five cover illustrations");
  for (const image of prints) {
    assert.ok(image.includes("library-prints.svg#"));
    assert.equal(image.includes("#night-"), theme === "dark");
  }
  const print = page.locator('.card[data-id="s4"] .cover-placeholder');
  const initialPrint = await print.getAttribute("data-print");
  const selected = page.locator(".project-row .project-nav.active");
  assert.ok(await selected.evaluate((el, dark) => {
    const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).reduce((sum, n, i) => {
      const v = n / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    }, 0);
    const readable = style => {
      const bg = luminance(style.backgroundColor);
      const fg = luminance(style.color);
      return (bg > fg) === !dark && (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05) >= 4.5;
    };
    const style = getComputedStyle(el);
    const action = getComputedStyle(document.querySelector(".detail-open"));
    const bg = luminance(action.backgroundColor), fg = luminance(action.color);
    return readable(style) && style.boxShadow.includes("inset") &&
      (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05) >= 4.5;
  }, theme === "dark"), "the selected paper row has an edge marker and both it and the primary action stay legible");
  assert.equal(await page.locator(".card").first().locator(".project-field .folder-symbol").count(), 1);
  assert.ok(await page.locator(".card").first().locator(".project-field .chevron").isVisible());
  assert.ok(await page.locator("#selectMode svg").isVisible(), "translation preserves the selection icon");
  assert.ok(await page.locator(".sort-control svg").isVisible());
  for (const width of [320, 620, 760, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok(await page.locator('.nav-item[data-filter="done"]').isVisible());
    const layout = await page.evaluate(() => {
      const root = document.documentElement;
      const card = document.querySelector(".card");
      const del = card.querySelector(".delete").getBoundingClientRect();
      return {
        overflow: root.scrollWidth - root.clientWidth,
        controlsFit: del.right <= card.getBoundingClientRect().right,
        columns: getComputedStyle(document.querySelector("#cardGrid")).gridTemplateColumns.split(" ").length
      };
    });
    assert.ok(layout.overflow <= 1 && layout.controlsFit, width + "px " + JSON.stringify(layout));
    if (width === 1920) assert.equal(layout.columns, 6);
  }
  // 同一帧内切换位置再打开菜单，延后到达的旧 scroll 事件不能关闭新菜单。
  const pendingScroll = await page.evaluate(async () => {
    scrollTo(0, 180);
    document.querySelector('.project-row[data-project="p1"] .project-more').click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return scrollY > 0 && !!document.querySelector(".folder-menu");
  });
  assert.ok(pendingScroll, "a queued scroll must not dismiss a newly opened menu");
  // 上一帧的 resize 也可能晚到，只有真正改变尺寸才收起菜单。
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  assert.ok(await page.locator(".folder-menu").isVisible(), "a queued resize at the same dimensions keeps the menu open");
  await page.setViewportSize({ width: 1910, height: 820 });
  await page.locator(".folder-menu").waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1920, height: 820 });
  await page.evaluate(() => document.querySelector('.project-row[data-project="p1"] .project-more').click());
  await page.locator(".folder-menu").waitFor();
  await page.evaluate(() => scrollTo(0, 240));
  await page.locator(".folder-menu").waitFor({ state: "detached" });

  // 长列表中切换项目不继承旧滚动位置。键盘打开菜单可以逐项移动并返回触发按钮。
  await page.evaluate(() => window.scrollTo(0, 800));
  assert.ok(await page.evaluate(() => scrollY > 0));
  const nextProject = page.locator('.project-nav[data-project="p1"]');
  await nextProject.press("Enter");
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.ok(await nextProject.evaluate(el => document.activeElement === el));
  const more = page.locator('.project-row[data-project="p1"] .project-more');
  await more.press("Enter");
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.locator(".folder-menu-item").nth(1).evaluate(el => document.activeElement === el));
  await page.keyboard.press("Escape");
  assert.ok(await more.evaluate(el => document.activeElement === el));
  await page.locator('.project-nav[data-project="p0"]').click();

  const card = page.locator('.card[data-id="s0"]');
  await checkEditorFocus(page, card);
  await page.locator("#selectMode").click();
  await card.locator(".select-check").press("Space");
  assert.ok(await card.locator(".select-check").isChecked());
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".select-check").nth(1).evaluate(el => document.activeElement === el));
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#selectMode").evaluate(el => document.activeElement === el));
  assert.equal(await card.locator(".card-body").evaluate(el => el.inert), false);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const top = (await card.boundingBox()).y;
  await card.hover();
  await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
  assert.equal((await card.boundingBox()).y, top);
  // 原生拖放中，指针停住后让位的卡片会经过指针下方。直接松手仍应保存排序。
  const second = page.locator('.card[data-id="s1"]');
  const from = await card.locator("h2").boundingBox();
  const to = await second.boundingBox();
  const dragY = from.y + from.height / 2;
  await page.mouse.move(from.x + 15, dragY);
  await page.mouse.down();
  await page.mouse.move(from.x + 45, dragY, { steps: 5 });
  await page.mouse.move(to.x + to.width * .85, dragY, { steps: 8 });
  await page.locator(".card.dragging").waitFor({ state: "attached" });
  await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
  await page.mouse.up();
  await eventually("persist adjacent swap", () => worker.evaluate(async () =>
    (await chrome.storage.local.get("leafMoorOrder")).leafMoorOrder?.p0?.[0] === "s1"));
  await page.reload();
  await page.locator('.project-nav[data-project="p0"]').click();
  await page.locator(".card").first().waitFor();
  assert.equal(await print.getAttribute("data-print"), initialPrint, "reordering and reloading preserve the illustration");
  await page.locator('.card[data-id="s4"] h2').click();
  const fallbackHeading = page.locator("#itemDetails[open] .detail-heading");
  assert.equal(await fallbackHeading.getAttribute("data-print"), initialPrint);
  assert.ok(await fallbackHeading.locator(".detail-cover").isHidden());
  assert.ok(await fallbackHeading.evaluate(el => getComputedStyle(el, "::after").backgroundImage.includes("library-prints.svg")));
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".card").first().getAttribute("data-id"), "s1");
  assert.equal(await page.locator(".card.dragging, .drag-home-frame").count(), 0);
  await card.locator("h2").click();
  const dialog = page.locator("#itemDetails[open]");
  assert.equal(await dialog.locator(".detail-sheet").evaluate(el => getComputedStyle(el).transform), "none");
  const rect = await dialog.boundingBox();
  assert.ok(Math.abs(rect.x + rect.width / 2 - 960) <= 12 && Math.abs(rect.y + rect.height / 2 - 410) <= 2);
  assert.equal(await dialog.locator(".detail-summary").textContent().then(s => s.trim()), items[0].description.trim());
  assert.equal(await dialog.locator(".detail-label").innerText(), language === "en" ? "Overview" : "网页简介");
  assert.ok(await dialog.locator(".detail-cover").isVisible());
  await page.setViewportSize({ width: 360, height: 600 });
  const fits = await dialog.evaluate(el => {
    const reading = el.querySelector(".detail-reading");
    reading.scrollTop = reading.scrollHeight;
    const button = el.querySelector(".detail-open").getBoundingClientRect();
    const close = el.querySelector(".detail-close").getBoundingClientRect();
    return reading.scrollTop > 0 && reading.scrollWidth <= reading.clientWidth &&
      button.bottom <= innerHeight && close.top >= 0 && el.scrollWidth <= el.clientWidth;
  });
  assert.ok(fits, "long summaries scroll without pushing actions outside the narrow dialog");
  await page.setViewportSize({ width: 1920, height: 820 });
  assert.ok(!context.pages().some(tab => tab.url() === items[0].url));
  await page.keyboard.press("Escape");
  await card.locator(".read-toggle").click();
  await page.locator('.card.is-read[data-id="s0"]').waitFor();
  await card.locator("h2").dblclick();
  const opened = url => eventually("open " + url, async () => {
    const tab = context.pages().find(candidate => candidate.url() === url);
    return tab && await tab.title() === "Field notes";
  });
  await opened(items[0].url);

  // 无论普通打开是否复用了收藏库标签，都从新开的总览验证两个入口。
  const overview = await context.newPage();
  await overview.goto(origin + "library.html");
  const original = context.pages().find(tab => tab.url() === items[0].url);
  for (const action of ["continue", "double-click"]) {
    await overview.bringToFront();
    if (action === "continue") await overview.locator(".reading-open").click();
    else await overview.locator("#readingTitle").dblclick();
    await eventually("activate existing page via " + action, () => worker.evaluate(async url =>
      (await chrome.tabs.query({ active: true })).some(tab => tab.url === url), items[0].url));
    assert.equal(context.pages().filter(tab => tab.url() === items[0].url).length, 1);
    assert.ok(!original.isClosed() && overview.url().startsWith(origin));
  }
  // 窄窗口横排项目，滚轮浏览不切项目，拖拽按横向位置保存顺序。
  await overview.bringToFront();
  await overview.setViewportSize({ width: 600, height: 840 });
  const projectsRail = overview.locator("#projectList");
  await projectsRail.hover();
  await overview.mouse.wheel(0, 180);
  await eventually("scroll compact project navigation", () => projectsRail.evaluate(el => el.scrollLeft > 0));
  assert.ok(await overview.locator('.project-nav[data-project="all"].active').isVisible());
  await projectsRail.evaluate(el => { el.scrollLeft = 0; });
  const first = overview.locator('.project-row[data-project="p0"]');
  const secondProject = overview.locator('.project-row[data-project="p1"]');
  const bounds = await secondProject.boundingBox();
  await first.locator(".project-name").dragTo(secondProject, {
    targetPosition: { x: bounds.width * .82, y: bounds.height / 2 }
  });
  await eventually("persist horizontal project order", () => worker.evaluate(async () =>
    (await chrome.storage.local.get("leafMoorProjects")).leafMoorProjects[0].id === "p1"));
  await overview.close();

  const panel = await context.newPage();
  await panel.goto(origin + "sidepanel.html");
  const rail = panel.locator("#projectFilters");
  await rail.locator(".project-filter").first().waitFor();
  assert.equal(await landscape(panel.locator("header"), "::before"), theme === "dark" ? "#night-sails" : "#sails");
  for (const width of [520, 420, 360, 300, 285]) {
    await panel.setViewportSize({ width, height: 800 });
    assert.ok(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(await panel.locator("header").evaluate(header => {
      const artWidth = parseFloat(getComputedStyle(header, "::before").width);
      return header.querySelector(".brand").getBoundingClientRect().right <= header.clientWidth - artWidth;
    }), "the illustration leaves the wordmark clear at " + width);
  }
  const active = rail.locator(".project-filter.active");
  const prior = await active.getAttribute("data-project");
  const box = await rail.boundingBox();
  const y = box.y + box.height / 2;
  await rail.evaluate(el => { el.scrollLeft = 0; });
  await panel.mouse.move(box.x + 220, y);
  await panel.mouse.down();
  await panel.mouse.move(box.x + 35, y, { steps: 12 });
  await panel.mouse.up();
  assert.ok(await rail.evaluate(el => el.scrollLeft > 50));
  assert.equal(await active.getAttribute("data-project"), prior);
  await rail.locator('[data-project="p0"]').click();
  const row = panel.locator('.item[data-id="s1"]');
  const editState = () => row.locator(".edit").evaluate(el => {
    const style = getComputedStyle(el);
    return [style.opacity, style.pointerEvents];
  });
  await panel.mouse.move(5, 5);
  await row.waitFor();
  assert.deepEqual(await editState(), ["0", "none"]);
  await row.hover();
  assert.deepEqual(await editState(), ["1", "auto"]);
  await panel.mouse.move(5, 5);
  assert.deepEqual(await editState(), ["0", "none"]);
  await checkEditorFocus(panel, row);
  await row.locator(".open-item").click();
  await opened(items[1].url);
  await exerciseSidebarProjects({ context, worker }, panel, site, language, projects.length);
  assert.deepEqual(errors, []);
  context.off("weberror", onError);
  for (const tab of context.pages()) if (!existing.has(tab)) await tab.close();
}

async function run() {
  const [, , archive, browser = "msedge"] = process.argv;
  const root = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(root, "leafmoor-layout-"));
  // 浏览器新建标签的首个导航可能早于 Playwright 接管页面，使用本地原文站点。
  const server = http.createServer((_, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<title>Field notes</title>");
  });
  let session;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const site = "http://127.0.0.1:" + server.address().port;
    const extension = path.join(temp, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension]);
    session = await launchBrowser(extension, path.join(temp, "profile"), browser);
    session.context.setDefaultTimeout(6000);
    for (const [language, theme] of [["zh-CN", "light"], ["en", "dark"]]) {
      await exercise(session, site, language, theme);
      console.log("PASS", browser, language, theme, "library layout, details, opening, read state and sidebar drag");
    }
  } finally {
    server.close();
    server.closeAllConnections();
    await session?.close();
    const resolved = fs.realpathSync(temp);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("leafmoor-layout-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
