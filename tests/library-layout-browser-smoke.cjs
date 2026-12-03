// node tests/library-layout-browser-smoke.cjs <extension.zip> [chrome|msedge]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, eventually } = require("./ai-browser-smoke.cjs");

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
    leafMoorProjects: projects, leafMoorItems: items, leafMoorOrder: {}, leafMoorActiveProject: "all",
    leafMoorFilter: "all", leafMoorFilterChosen: true, leafMoorOnboardingSeen: true,
    leafMoorSettings: { language, theme, contextualTips: false, autoMarkRead: false }
  });
  const origin = "chrome-extension://" + id + "/";
  const existing = new Set(context.pages());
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

  const panel = await context.newPage();
  await panel.goto(origin + "sidepanel.html");
  const rail = panel.locator("#projectFilters");
  await rail.locator(".project-filter").first().waitFor();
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
  await row.locator(".open-item").click();
  await opened(items[1].url);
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
