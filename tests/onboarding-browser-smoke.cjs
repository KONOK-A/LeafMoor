// node tests/onboarding-browser-smoke.cjs <release.zip> [chrome|msedge] [screenshot directory]
// Exercises the packaged guide with synthetic data. No AI profile or external service is needed.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, eventually } = require("./ai-browser-smoke.cjs");

const [, , archive, channel = "msedge", output] = process.argv;
const shot = async (locator, name) => {
  if (!output) return;
  fs.mkdirSync(output, { recursive: true });
  await locator.screenshot({ path: path.join(output, channel + "-" + name + ".png"), animations: "disabled" });
};

async function exercise({ context, worker, id }) {
  const origin = "chrome-extension://" + id + "/";
  const errors = [];
  context.setDefaultTimeout(6000);
  context.on("weberror", event => errors.push(event.error().message));
  const open = async file => {
    const page = await context.newPage();
    await page.goto(origin + file);
    return page;
  };
  const stored = key => worker.evaluate(async key => (await chrome.storage.local.get(key))[key], key);
  const write = values => worker.evaluate(values => chrome.storage.local.set(values), values);
  const guide = page => page.locator("dialog.lon-guide[open]");
  const current = page => guide(page).locator(".lg-page.is-current").getAttribute("data-page");
  await worker.evaluate(() => LeafMoorStorage.ready());
  const library = await open("library.html");
  const modal = guide(library);
  await modal.waitFor();
  assert.equal(await current(library), "Welcome");
  assert.match(await modal.innerText(), /默认保留/);
  assert.equal(await modal.locator("[aria-current=step]").count(), 1);
  await library.keyboard.press("Enter");
  assert.equal(await current(library), "Save");
  const commands = await worker.evaluate(() => chrome.commands.getAll());
  for (const command of commands.filter(c => ["quick-save", "save-all-tabs"].includes(c.name))) {
    const displayed = await modal.locator('[data-command="' + command.name + '"]').textContent();
    assert.equal(displayed.replace(/ /g, ""), command.shortcut.replace(/ /g, "") || "未设置");
  }
  await library.keyboard.press("ArrowRight");
  assert.equal(await current(library), "Read");
  await modal.locator(".lg-back").click();
  assert.equal(await current(library), "Save");
  await modal.locator('[data-step="3"]').click();
  assert.equal(await modal.locator('[data-draft="after"]').getAttribute("aria-pressed"), "true",
    "the example opens on its result without a timed text change");
  await modal.locator('[data-draft="before"]').click();
  assert.match(await modal.locator(".lg-result").innerText(), /山间随记/);
  await modal.locator('[data-step="2"]').click();
  await modal.locator('[data-step="3"]').click();
  assert.equal(await modal.locator('[data-draft="before"]').getAttribute("aria-pressed"), "true",
    "returning to the example preserves the reader's choice");
  await modal.locator('[data-draft="after"]').click();
  assert.match(await modal.locator(".lg-result").innerText(), /逆光/);
  await library.keyboard.press("ArrowLeft");
  assert.equal(await current(library), "Read");
  await library.keyboard.press("ArrowRight");
  await library.keyboard.press("Tab");
  assert.equal(await library.evaluate(() => document.activeElement.dataset.step), "0");
  await library.keyboard.press("Shift+Tab");
  assert.equal(await library.evaluate(() => document.activeElement.className), "lon-guide-next");
  await library.keyboard.press("Enter");
  await modal.waitFor({ state: "hidden" });
  await eventually("completion saved", () => stored("leafMoorOnboardingSeen"));
  assert.equal((await stored("leafMoorItems") || []).length, 0);
  await library.reload();
  await library.evaluate(() => LeafMoorOnboarding.ready);
  assert.equal(await modal.count(), 0);

  const source = await context.newPage();
  await source.route("https://guide.example.org/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<title>山间摄影笔记</title><meta name="description" content="拍摄日落时如何选择测光位置。"><main><h1>山间摄影笔记</h1></main>'
  }));
  await source.goto("https://guide.example.org/first");
  const saveCurrent = () => worker.evaluate(() => handleCommand("quick-save"));
  await saveCurrent();
  const savedTip = source.locator(".leafmoor-pill.is-guide");
  await savedTip.waitFor();
  assert.match(await savedTip.innerText(), /工具栏.*侧栏/);
  await shot(savedTip, "first-save");
  await savedTip.getByRole("button").click();
  await source.goto("https://guide.example.org/second");
  await saveCurrent();
  assert.equal(await savedTip.count(), 0);
  assert.equal((await stored("leafMoorItems")).length, 2);
  assert.equal(await stored("leafMoorTipSaved"), true);
  await source.close();
  await worker.evaluate(() => chrome.storage.local.remove("leafMoorTipSaved"));
  const panel = await open("sidepanel.html");
  await panel.evaluate(() => LeafMoorOnboarding.ready);
  assert.equal(await guide(panel).count(), 0);
  assert.equal(await stored("leafMoorTipSaved"), true);
  console.log("PASS four steps, active shortcuts, keyboard, local example and shared completion");

  const settings = await open("settings.html");
  const toggle = settings.locator('[data-setting="contextualTips"]');
  assert.equal(await toggle.isChecked(), true);
  await toggle.locator("..").click();
  await eventually("context tips disabled", async () => (await stored("leafMoorSettings"))?.contextualTips === false);
  await settings.reload();
  await settings.waitForFunction(() => document.querySelector('[data-setting="theme"] .active'));
  assert.equal(await toggle.isChecked(), false);
  await settings.locator("#replayOnboarding").click();
  await guide(settings).waitFor();
  assert.equal(new URL(settings.url()).searchParams.has("guide"), false);
  await settings.keyboard.press("Escape");
  await guide(settings).waitFor({ state: "hidden" });
  await settings.reload();
  await settings.evaluate(() => LeafMoorOnboarding.ready);
  assert.equal(await guide(settings).count(), 0);
  await settings.evaluate(() => document.querySelector("#searchInput").focus());
  await settings.evaluate(() => LeafMoorOnboarding.open());
  await guide(settings).evaluate(dialog => {
    for (const index of [1, 2, 3, 0, 2, 1, 3, 0]) {
      dialog.querySelector('[data-step="' + index + '"]').dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    }
  });
  assert.equal(await current(settings), "Welcome");
  await guide(settings).locator(".lon-guide-skip").click();
  assert.equal(await settings.evaluate(() => document.activeElement.id), "searchInput");

  // A real click on the optional setup action opens settings but never sends a model request.
  await panel.goto(origin + "sidepanel.html?guide=1");
  await guide(panel).locator('[data-step="3"]').click();
  const aiPage = context.waitForEvent("page");
  await guide(panel).locator(".lg-configure").click();
  const ai = await aiPage;
  await ai.waitForURL(origin + "ai-settings.html");
  await guide(panel).waitFor({ state: "hidden" });
  await library.bringToFront();
  await library.goto(origin + "library.html?guide=1");
  await guide(library).locator('[data-step="3"]').click();
  await guide(library).locator(".lg-configure").click();
  await guide(library).waitFor({ state: "hidden" });
  assert.equal(context.pages().filter(page => page.url() === ai.url()).length, 1);
  assert.equal((await worker.evaluate(async () => (await LeafMoorAIModel.getConfig()).enabled)), false);
  console.log("PASS replay, Escape, focus restoration, tip preference and optional AI settings reuse");

  for (const [language, theme] of [["zh-CN", "light"], ["en", "dark"]]) {
    await write({ leafMoorSettings: { language, theme } });
    for (const width of [1440, 520, 360, 300, 240]) {
      const page = width > 600 ? library : panel;
      await page.bringToFront();
      await page.setViewportSize({ width, height: width === 240 ? 400 : 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(origin + (width > 600 ? "library" : "sidepanel") + ".html?guide=1&keep=1");
      const view = guide(page);
      await view.waitFor();
      assert.equal(new URL(page.url()).searchParams.get("keep"), "1");
      assert.equal(await page.locator("html").getAttribute("lang"), language);
      let anchors;
      for (let i = 0; i < 4; i++) {
        await view.locator('[data-step="' + i + '"]').click();
        const metrics = await view.evaluate(dialog => {
          const pane = dialog.querySelector(".lg-pages");
          const rect = dialog.querySelector(".lon-guide-next").getBoundingClientRect();
          const top = selector => Math.round(dialog.querySelector(".is-current " + selector).getBoundingClientRect().top);
          return {
            anchors: [top("h2"), top(".lg-copy p"), top(".lg-hint"), Math.round(rect.x), Math.round(rect.y)],
            clipped: pane.scrollWidth > pane.clientWidth + 1 || dialog.scrollWidth > dialog.clientWidth + 1,
            footer: rect.bottom <= innerHeight && rect.right <= innerWidth,
            animations: dialog.getAnimations({ subtree: true }).length
          };
        });
        anchors ??= metrics.anchors;
        assert.deepEqual(metrics, { anchors, clipped: false, footer: true, animations: 0 }, language + " " + width + " step " + i);
        if (width !== 240) await shot(view, theme + "-" + width + "-" + (i + 1));
      }
      assert.equal(await view.locator('[data-draft="after"]').getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Escape");
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS both languages, light/dark, 240–1440 px layouts and reduced motion");
}

async function run() {
  if (!archive) throw Error("Expected a release ZIP");
  const root = fs.realpathSync(os.tmpdir());
  const work = fs.mkdtempSync(path.join(root, "leafmoor-guide-"));
  let session;
  try {
    const extension = path.join(work, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension]);
    session = await launchBrowser(extension, path.join(work, "profile"), channel);
    await exercise(session);
  } finally {
    await session?.close();
    const resolved = fs.realpathSync(work);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("leafmoor-guide-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
