// node tests/library-rail-browser-smoke.cjs <extension.zip> [chrome|msedge]
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { launchBrowser, eventually } = require("./ai-browser-smoke.cjs");

async function checkSidebarWidth({ context, worker, id }) {
  const projects = [{ id: "rail-project", name: "Project sidebar resize" }];
  const items = Array.from({ length: 300 }, (_, i) => ({
    id: `rail-item-${i}`, title: `Project reference ${i}`, url: `https://example.test/${i}`,
    projectId: projects[0].id, description: "A page inside the current project.", status: "unread", savedAt: i + 1
  }));

  await worker.evaluate(async ({ projects, items }) => {
    await globalThis.LeafMoorStorage.ready();
    await chrome.storage.local.set({
      leafMoorProjects: projects, leafMoorItems: items, leafMoorActiveProject: projects[0].id,
      leafMoorFilter: "all", leafMoorFilterChosen: true, leafMoorOnboardingSeen: true,
      leafMoorSettings: { language: "en", contextualTips: false }
    });
  }, { projects, items });

  const page = await context.newPage();
  await page.setViewportSize({ width: 1920, height: 820 });
  const url = `chrome-extension://${id}/library.html?from=sidepanel&project=rail-project&filter=all`;
  await page.goto(url);

  const divider = page.getByRole("separator", { name: "Resize project sidebar" });
  const card = page.locator(".card").first();
  const width = () => divider.getAttribute("aria-valuenow").then(Number);
  const savedWidth = () => page.evaluate(() => localStorage.getItem("leafMoorLibraryRailWidth"));
  const waitWidth = expected => eventually(`sidebar width ${expected}`, async () => (await width()) === expected);
  const point = async () => {
    const handle = await divider.boundingBox();
    assert.ok(handle);
    return { x: Math.round(handle.x + handle.width / 2), y: 420 };
  };
  const verifyAlignment = () => divider.evaluate(handle => {
    const boundary = handle.getBoundingClientRect().left + handle.offsetWidth / 2;
    const sidebar = document.querySelector("#projectSidebar").getBoundingClientRect();
    const header = document.querySelector(".library-tools").getBoundingClientRect();
    assertAligned(Math.abs(sidebar.right - boundary) < 1 && sidebar.right === header.right);
    assertAligned(sidebar.width === Number(handle.getAttribute("aria-valuenow")));
    assertAligned(document.documentElement.scrollWidth <= innerWidth);

    function assertAligned(ok) {
      if (!ok) throw new Error("The divider, project sidebar and header must share the same grid line");
    }
  });
  const startDrag = async () => {
    const start = await point();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    return start;
  };

  await divider.waitFor();
  await card.waitFor();
  await waitWidth(248);
  await verifyAlignment();
  const edge = await point();
  assert.ok(await divider.evaluate((handle, x) => document.elementFromPoint(x, 32) === handle, edge.x),
    "the divider can also be grabbed beside the library header");
  assert.equal(await divider.getAttribute("aria-controls"), "projectSidebar");
  await card.evaluate(node => { globalThis.railTestCard = node; });

  let start = await startDrag();
  await page.mouse.move(start.x + 95, start.y, { steps: 8 });
  await waitWidth(343);
  assert.equal(await savedWidth(), null, "pointer moves do not write storage before release");
  await page.mouse.up();
  assert.equal(await savedWidth(), "343");
  await verifyAlignment();
  assert.ok(await card.evaluate(node => node === globalThis.railTestCard), "resizing keeps existing cards");

  await page.reload();
  await divider.waitFor();
  await waitWidth(343);
  start = await startDrag();
  await page.mouse.move(start.x + 48, start.y, { steps: 6 });
  await waitWidth(391);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await waitWidth(343);
  assert.equal(await savedWidth(), "343");
  assert.ok(!await divider.evaluate(node => node.hasPointerCapture(1) || node.classList.contains("is-resizing")));

  await divider.press("ArrowLeft");
  await waitWidth(327);
  await divider.press("Shift+ArrowRight");
  await waitWidth(375);
  await divider.press("Home");
  await waitWidth(200);
  await divider.press("End");
  await waitWidth(448);
  await verifyAlignment();

  await page.setViewportSize({ width: 680, height: 820 });
  await eventually("width clamped to fit the main pane", async () => {
    const current = await width();
    return current > 200 && current <= 280;
  });
  await verifyAlignment();
  assert.equal(await savedWidth(), "448");
  await page.setViewportSize({ width: 620, height: 820 });
  await divider.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1280, height: 820 });
  await divider.waitFor();
  await waitWidth(448);

  const resetPoint = await point();
  await page.mouse.dblclick(resetPoint.x, resetPoint.y);
  await waitWidth(248);
  assert.equal(await savedWidth(), null);
  await page.setViewportSize({ width: 900, height: 820 });
  await waitWidth(208);
  await verifyAlignment();
  await divider.press("End");
  await divider.press("Enter");
  await waitWidth(208);
  assert.equal(await savedWidth(), null);

  // 触屏指针和鼠标使用同一套捕获、宽度换算与持久化逻辑。
  const client = await context.newCDPSession(page);
  const touchPoint = await point();
  try {
    const touch = (type, touchPoints) => client.send("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", [touchPoint]);
    await touch("touchMove", [{ x: touchPoint.x + 50, y: touchPoint.y }]);
    await waitWidth(258);
    await touch("touchEnd", []);
    assert.equal(await savedWidth(), "258");
  } finally {
    await client.detach();
  }
}

async function run() {
  const [, , archive, browser = "msedge"] = process.argv;
  const root = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(root, "leafmoor-rail-"));
  let session;
  try {
    const extension = path.join(temp, "extension");
    execFileSync(process.env.PYTHON || "python", ["-m", "zipfile", "-e", path.resolve(archive), extension]);
    session = await launchBrowser(extension, path.join(temp, "profile"), browser);
    session.context.setDefaultTimeout(5000);
    await checkSidebarWidth(session);
    console.log(`PASS ${browser} sidebar resize, alignment, persistence, keyboard, cancellation and touch`);
  } finally {
    await session?.close();
    const resolved = fs.realpathSync(temp);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("leafmoor-rail-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
