// 将共享项目选择界面内联到设计预览页。
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const PICKER_UI = path.join(dir, "..", "picker-ui.js");
const TEMPLATE = path.join(dir, "picker-preview.template.html");
const OUTPUT = path.join(dir, "picker-preview.html");
const PLACEHOLDER = "<!--INLINE_OVERLAY_IMPLEMENTATION-->";

const uiSource = fs.readFileSync(PICKER_UI, "utf8");

const template = fs.readFileSync(TEMPLATE, "utf8");
if (!template.includes(PLACEHOLDER)) throw new Error(`模板里缺占位符 ${PLACEHOLDER}`);

const html = template.replace(
  PLACEHOLDER,
  `<script>\n${uiSource}\n</script>`
);
fs.writeFileSync(OUTPUT, html);

console.log(`已生成 ${path.relative(process.cwd(), OUTPUT)}`);
