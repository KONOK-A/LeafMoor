// Run node scripts/build-icons.cjs [msedge|chrome] after changing icon.svg.
// Uses the same Playwright installation as the extension browser tests.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.LEAFMOOR_PLAYWRIGHT || "playwright");
const root = path.resolve(__dirname, "..");
const manifest = require(path.join(root, "manifest.json"));

async function build() {
  const source = fs.readFileSync(path.join(root, "icon.svg"), "base64");
  const sizes = Object.keys(manifest.icons).map(Number);
  const browser = await chromium.launch({ channel: process.argv[2] || "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const icons = await page.evaluate(async ({ source, sizes }) => {
      const image = new Image();
      image.src = "data:image/svg+xml;base64," + source;
      await image.decode();
      // Render large first so the curved edges stay smooth at toolbar sizes.
      const master = document.createElement("canvas");
      master.width = master.height = 1024;
      master.getContext("2d").drawImage(image, 0, 0, 1024, 1024);
      return sizes.map(size => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(master, 0, 0, size, size);
        return canvas.toDataURL("image/png").split(",")[1];
      });
    }, { source, sizes });
    sizes.forEach((size, i) => {
      const file = manifest.icons[size];
      if (file !== `icon${size}.png` || manifest.action.default_icon[size] !== file) {
        throw new Error(`Unexpected icon mapping for ${size}px`);
      }
      fs.writeFileSync(path.join(root, file), Buffer.from(icons[i], "base64"));
    });
    console.log("Built LeafMoor icons:", sizes.join(", "));
  } finally {
    await browser.close();
  }
}

build().catch(error => { console.error(error); process.exitCode = 1; });
