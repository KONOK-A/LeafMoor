const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const source = fs.readFileSync(path.join(__dirname, "..", "sidepanel.js"), "utf8");
const start = source.indexOf("function ensureActiveProjectVisible() {");
const end = source.indexOf("function saveProjectScrollPosition", start);
let buttonLeft = 600;
let capturedPointer = null;
const classes = new Set();
const container = Object.assign(new EventTarget(), {
  clientWidth: 320,
  scrollWidth: 1200,
  scrollLeft: 0,
  setPointerCapture: (pointerId) => { capturedPointer = pointerId; },
  classList: {
    add: (name) => classes.add(name),
    remove: (name) => classes.delete(name),
    contains: (name) => classes.has(name)
  },
  getBoundingClientRect: () => ({ left: 100 }),
  querySelector: () => ({
    getBoundingClientRect: () => ({ left: 100 + buttonLeft - container.scrollLeft, right: 200 + buttonLeft - container.scrollLeft })
  })
});
const context = vm.createContext({
  projectFilters: container,
  saveProjectScrollPosition() {},
  WheelEvent: { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 }
});
vm.runInContext(source.slice(start, end), context);
const reveal = () => vm.runInContext("ensureActiveProjectVisible()", context);

reveal();
assert.strictEqual(container.scrollLeft, 490, "右侧屏外的当前项目应滚到横栏中间");
container.scrollLeft = 425;
reveal();
assert.strictEqual(container.scrollLeft, 425, "已经完整可见时保留原位置");
buttonLeft = 320;
reveal();
assert.strictEqual(container.scrollLeft, 210, "左侧屏外的当前项目应滚到横栏中间");
buttonLeft = 1100;
reveal();
assert.strictEqual(container.scrollLeft, 880, "靠近末尾的项目最多滚到横栏右端");
buttonLeft = 0;
reveal();
assert.strictEqual(container.scrollLeft, 0, "等待整理位于最左侧，滚动不能越界");
container.clientWidth = 0;
reveal();
assert.strictEqual(container.scrollLeft, 0, "尚未布局时不滚动");
console.log("PASS 侧栏当前项目自动居中、可见时保持位置及边界处理");

function wheel(deltaY, options) {
  const event = new Event("wheel", { cancelable: true });
  Object.assign(event, { deltaMode: 0, deltaX: 0, deltaY, ...options });
  container.dispatchEvent(event);
  return event.defaultPrevented;
}

container.clientWidth = 320;
assert(wheel(120), "鼠标滚轮应在项目栏可移动时接管滚动");
assert.strictEqual(container.scrollLeft, 120, "向下滚轮应向右浏览项目");
assert(wheel(-2, { deltaMode: 1 }));
assert.strictEqual(container.scrollLeft, 88, "向上滚轮应向左浏览项目");
assert(wheel(1, { deltaMode: 2 }));
assert.strictEqual(container.scrollLeft, 408, "按页滚动应使用项目栏的可见宽度");

assert(!wheel(40, { deltaX: 80 }), "保留触控板的原生横向滚动");
assert(!wheel(40, { shiftKey: true }), "保留浏览器的 Shift + 滚轮行为");
assert(!wheel(40, { ctrlKey: true }), "保留浏览器的滚轮缩放");
assert.strictEqual(container.scrollLeft, 408);

assert(wheel(2_000));
assert.strictEqual(container.scrollLeft, 880, "项目栏右端不能越界");
assert(!wheel(40), "到达右端后应允许收藏列表竖向滚动");
assert(wheel(-2_000));
assert.strictEqual(container.scrollLeft, 0, "项目栏左端不能越界");
assert(!wheel(-40), "到达左端后应允许收藏列表竖向滚动");
container.scrollWidth = container.clientWidth;
assert(!wheel(40), "项目栏没有溢出时应保留竖向滚动");
console.log("PASS 侧栏项目栏支持鼠标滚轮横向滚动");

function pointer(type, x, options) {
  const event = new Event(type);
  Object.assign(event, { pointerType: "mouse", pointerId: 1, button: 0, buttons: 1, clientX: x, ...options });
  container.dispatchEvent(event);
}

container.scrollWidth = 1200;
pointer("pointerdown", 200);
pointer("pointermove", 197);
assert.strictEqual(container.scrollLeft, 0, "点击时轻微抖动不应滚动项目栏");
assert.strictEqual(capturedPointer, null, "普通点击继续交给项目按钮");
pointer("pointerup", 197, { buttons: 0 });

pointer("pointerdown", 200);
pointer("pointermove", 140);
assert.strictEqual(container.scrollLeft, 60, "向左拖动应显示右侧项目");
assert.strictEqual(capturedPointer, 1, "拖动后由项目栏接收松手事件");
assert(classes.has("is-dragging"));
buttonLeft = 600;
reveal();
assert.strictEqual(container.scrollLeft, 60, "拖动中不能被自动定位拉回当前项目");
pointer("pointermove", 180);
assert.strictEqual(container.scrollLeft, 20, "向右拖回时应显示左侧项目");
pointer("pointerup", 180, { buttons: 0 });
assert(!classes.has("is-dragging"));
pointer("pointermove", 100, { buttons: 0 });
assert.strictEqual(container.scrollLeft, 20, "松手后鼠标移动不再滚动");

pointer("pointerdown", 200);
pointer("pointermove", 140);
pointer("pointercancel", 140, { buttons: 0 });
assert(!classes.has("is-dragging"), "取消时应结束拖动");
pointer("pointerdown", 200, { button: 2, buttons: 2 });
pointer("pointermove", 100, { buttons: 2 });
assert.strictEqual(container.scrollLeft, 80, "右键不会启动拖动");
console.log("PASS 侧栏项目栏支持左键拖动并区分点击");
