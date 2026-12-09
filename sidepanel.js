const panelStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
const STORAGE_KEY = "leafMoorItems";
const COLLECTION_GENERATION_KEY = "leafMoorCollectionGeneration";
const PROJECTS_KEY = "leafMoorProjects";
const PROJECT_GROUPS_KEY = "leafMoorProjectGroups";
const RECENT_PROJECTS_KEY = "leafMoorRecentProjectIds";
const ACTIVE_PROJECT_KEY = "leafMoorActiveProject";
const PROJECT_SCROLL_KEY = "leafMoorPanelProjectScrollLeft";
// 阅读导航偏好只属于浏览器侧栏，按分组独立保存。
const PROJECT_GROUP_VIEW_PREFIX = "leafMoorPanelGroupView:";
const PROJECT_NAV_FOLDED_KEY = "leafMoorPanelNavFolded";
const LAST_PROJECT_GROUP_KEY = "leafMoorPanelLastGroup";
const SETTINGS_KEY = "leafMoorSettings";
const tr = (key, vars) => window.LeafMoorI18n?.t(key, vars) || key;
// 与全屏界面共享的「当前筛到哪一档」（全部 / 未读 / 已读）：一边切，另一边跟着切。
const FILTER_KEY = "leafMoorFilter";
const FILTER_CHOSEN_KEY = "leafMoorFilterChosen";
const DEFAULT_FILTER = "unread";
// 与全屏界面共享的「自定义顺序」：全屏拖出来的阅读顺序，侧栏照着排。
const ORDER_KEY = "leafMoorOrder";
// 用户自己上传的封面（体积大）：单独放一个键，不和收藏列表混在一个数组里。
// 否则每次读写列表都要「连图一起搬」，数据攒多了侧栏打开就会卡很久。
const COVERS_KEY = "leafMoorCovers";
// 侧栏「秒开」缓存：把上一回的收藏列表快照存进本页的 localStorage（同步可读）。
// 打开侧栏时先画缓存，再去 chrome.storage 拿最新数据核对——就算存储读取慢，
// 界面也不会白屏干等。
const CACHE_KEY = "leafMoorPanelCache";
// 本机 localStorage 是不是本身就慢（第一次读就超过 0.4 秒即判定）。
// 慢的话就彻底不再碰它：秒开快照靠不住，反复读写反而一次比一次拖。
let localStorageSlow = false;
let cacheSaveTimer = null;
let sidePanelWindowId = null;
let sidePanelReady = false;

// 侧栏自己所在窗口的 id 是异步取的（`chrome.windows.getCurrent()`），
// 而完整界面的握手请求可能比它先到。把这次查询存成 Promise，
// 收到握手时等它就绪再回答，避免完整界面白白等到超时。
const windowIdReady = chrome.windows.getCurrent().then(
  (windowInfo) => { sidePanelWindowId = windowInfo.id; return windowInfo.id; },
  () => null
);

// 完整界面会等待这个握手完成，再将当前标签页跳转到文章。
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type !== "PING_SIDEPANEL") return;
  windowIdReady.then((id) => sendResponse({ ready: sidePanelReady && id === message.windowId }));
  return true;   // 异步应答
});

let items = [];
let collectionRevision = 0;
let collectionGeneration = 0;
let projects = [];
let projectsById = new Map();
let projectGroups = [];
let groupsById = new Map();
let recentProjectIds = [];
let projectPicker = null;
let navigationPicker = null;
let visibleProjectGroup = null;
let lastProjectGroup = null;
let projectNavFolded;
let railBeforeFold = null;
const projectGroupViews = new Map();
let countedItems;
let projectCounts = new Map();
let currentSavedItem = null;
let currentProjectPicker = null;
let moveNoticeTimer = 0;
let archivedProjectIds = new Set();
let currentItem = null;
let filter = DEFAULT_FILTER;
let query = "";
let activeProject = "unfiled";
let savedProjectScrollLeft;
let autoMarkRead = true;   // 点开文章是否自动标记为「在读」（与设置页同步）
let sortMode = "newest";   // 与全屏共享排序方式。
let orders = {};           // 用户拖出来的自定义顺序（与全屏共享：{ 范围: [收藏 id] }）
let covers = {};           // 用户上传的封面：{ 收藏 id: dataURL }（与 COVERS_KEY 对应）
let loadGeneration = 0;
let nextLoadGeneration = 0;
let currentPreview = null;
const itemMap = new Map();
const itemCardContent = new WeakMap();
const searchableContent = new WeakMap();
let highlightedArticle = null;
let currentItemId = null;     // 侧栏只跟随本窗口的当前标签。
// 收藏一多（几百上千条），一次性把卡片全画出来会把主线程占住好几秒——
// 界面在这期间是一点不动的白屏。所以分批画：先快速画出第一屏，
// 剩下的排在浏览器空闲时继续。（放在文件靠前的位置：init() 会立刻用到它们）
// 侧栏一屏通常只看得到 4–6 张。首批画 8 张已经覆盖一屏，继续同步创建 30 张
// 只会把“第一眼能点”推迟；剩余卡片交给空闲时段补齐。
const FIRST_BATCH = 8;
// 秒开缓存只为第一屏服务，不是第二份完整数据库。存得越大，localStorage 冷读和
// JSON.parse 越慢；真实完整列表随后仍会由 chrome.storage.local 校准。
const CACHE_PREVIEW_LIMIT = 12;
let renderToken = 0;
// 「正在读」那一篇的定位任务：列表是分批画的，卡片可能还没画出来，
// 就算画出来了，列表没铺完时量到的坐标也是不准的。所以要等列表铺完再定位，并事后复查一次。
let pendingLocate = false;    // 有一个定位任务在等（可能被列表没画完卡着）
let renderComplete = false;   // 当前这一轮渲染是不是已经把整张列表画完了
let locateTimer = null;       // 滚动动画结束后复查用的定时器
let locatingSmoothly = false;
// 顶部吸顶标题栏的窄栏兜底高度。实际定位会实时量 header：
// 侧栏拖宽后它会变成 64px，再写死 58px 就会让卡片上沿藏在吸顶栏下面。
const TOPBAR_FALLBACK_H = 58;
const LOCATE_EDGE_GAP = 10;
const nextFrame = (fn) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(fn) : setTimeout(fn, 16));
const nowMs = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
let searchTimer = null;
let itemContextMenu = null;
let itemContextTrigger = null;
let restoringTabPack = false;
// 侧栏卡片拖拽：只在拖动开始时记录一次布局，过程中用 transform 预览位置，
// 不反复挪 DOM，避免卡片在鼠标下方来回跳动。
let cardDrag = null;
let cardDragPreview = null;
let suppressCardClickUntil = 0;

// 三档：未读 / 在读 / 已读（已完成）。点「标为已读」按钮 = 标记完成，再点取消；
// 「在读」由点开文章自动进入——这样「点过但没读完」不再被算作已读。
function nextStatus(status) {
  return status === "done" ? "unread" : "done";
}

function isTabPack(item) {
  return item.kind === "tabs";
}

function tabPackTabs(item) {
  return Array.isArray(item.tabs) ? item.tabs : [];
}
// 标记按钮上的文字：已完成时提示「标为未读」，其余提示「标为已读」。
function readToggleLabel(status) {
  return status === "done" ? tr("unreadButton") : tr("readButton");
}

// 筛选只认这三档。第一次打开还没有偏好，或存入了异常值时，默认展示「未读」；
// 用户手动切换后会写进 FILTER_KEY，以后恢复上次选择。
const FILTER_VALUES = new Set(["all", "unread", "done"]);
function normalizeFilter(value) {
  return FILTER_VALUES.has(value) ? value : DEFAULT_FILTER;
}
// 把三个筛选按钮的高亮同步成当前的 filter（全屏那边改了筛选，这边也要亮对按钮）。
function syncFilterButtons() {
  document.querySelectorAll(".filters .filter").forEach((button) => {
    const selected = button.dataset.filter === filter;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}
// 切换筛选：本地先生效，再写进共享存储，让全屏界面跟着切。
async function setFilter(value) {
  const next = normalizeFilter(value);
  if (next === filter) { syncFilterButtons(); return; }
  cancelCurrentLocate();
  filter = next;
  syncFilterButtons();
  render();
  try { await panelStore.set({ [FILTER_KEY]: filter, [FILTER_CHOSEN_KEY]: true }); } catch { /* 存不下就算了，本地筛选照常用 */ }
}

const list = document.querySelector("#items");
const empty = document.querySelector("#emptyState");
const template = document.querySelector("#itemTemplate");
const saveButton = document.querySelector("#saveCurrent");
const status = document.querySelector("#status");
const projectFilters = document.querySelector("#projectFilters");
const projectNavigation = document.querySelector("#projectNavigation");
const projectInbox = document.querySelector("#projectInbox");
const projectGroupSwitch = document.querySelector("#projectGroupSwitch");
const projectNavToggle = document.querySelector("#projectNavToggle");
const aiReview = window.LeafMoorAIReview;
const aiCurrentReview = document.querySelector("#aiCurrentReview");
const aiCurrentContent = document.querySelector("#aiCurrentReviewContent");
const aiCurrentStatus = document.querySelector("#aiCurrentReviewStatus");
const aiWritingActivity = document.querySelector("#aiWritingActivity");
const aiWritingProgress = document.querySelector("#aiWritingProgress");
const aiWritingMessage = document.querySelector("#aiWritingMessage");
const aiWritingEntry = document.querySelector("#openAIWriting");
const itemActivity = document.querySelector("#itemActivity");
const itemActivityClose = document.querySelector("#closeItemActivity");
const itemActivityStatus = document.querySelector("#itemActivityStatus");
const itemActivityContent = document.querySelector("#itemActivityContent");
let activityItemId = null;
let activityRequest = 0;
let panelItemStates = new Map();
let panelCanClassify = false;
const panelCallbacks = {
  singleOnly: true,
  get canClassify() { return panelCanClassify; },
  openSettings: () => chrome.tabs.create({ url: chrome.runtime.getURL("ai-settings.html") }),
  openRecord: openItemActivity,
  details: openItemActivity,
  retry: (jobId, itemId) => runCurrentAIAction("AI_RETRY", { jobId, itemId }),
  undo: (batchId, itemId, jobId) => itemId
    ? runCurrentAIAction("AI_UNDO_QUICK_WRITE", { batchId, itemId, jobId })
    : openFullActivity()
};
const aiWritingNotice = aiReview?.writingNotice(aiWritingActivity, aiWritingProgress, aiWritingMessage, aiWritingEntry, panelCallbacks);
let aiCurrentItemId = null;
let aiCurrentState = null;
let aiCurrentRefresh = null;
let aiCurrentAction = null;
let aiWritingState = null;
let aiWritingRefresh = false;
let aiWritingRefreshPending = false;

// 先让浏览器完成一帧绘制骨架屏，再启动数据读取和真实列表渲染。
// 如果这里直接同步 init()，首屏缓存很快时骨架会在第一次 paint 前就被移除，
// 用户只会看到“突然出现的正式内容”，看不到正在加载的反馈。
if (typeof requestAnimationFrame === "function") {
  requestAnimationFrame(() => requestAnimationFrame(() => init()));
} else {
  setTimeout(() => init(), 16);
}

// 页面里加载最慢的几个文件（CSS / JS）。慢在「读页面」还是「读数据」，看这个就知道。
function slowestResources() {
  try {
    const entries = (typeof performance !== "undefined" && performance.getEntriesByType)
      ? performance.getEntriesByType("resource")
      : [];
    return entries
      .filter((entry) => typeof entry.duration === "number" && entry.duration > 150)
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 3)
      .map((entry) => ({
        name: String(entry.name).split("/").pop() || String(entry.name),
        ms: Math.round(entry.duration)
      }));
  } catch {
    return [];
  }
}

// 各段的中文名：横幅 / 诊断里都用它，顺序就是显示顺序。
const bootSegments = () => [
  ["page", tr("segPage")], ["cache", tr("segCache")], ["paint", tr("segPaint")],
  ["data", tr("segData")], ["migrate", tr("segMigrate")], ["other", tr("segOther")]
];

// 慢在哪一段 → 一句话结论（写给人看，不写术语）。
function slowConclusion(seg) {
  const worst = bootSegments()
    .filter(([key]) => (seg[key] || 0) > 0)
    .sort((a, b) => (seg[b[0]] || 0) - (seg[a[0]] || 0))[0];
  if (!worst) return "";
  const [key, label] = worst;
  const ms = seg[key];
  if (document.documentElement.lang === "en") {
    if (key === "page") return "Most time went to opening the side panel and loading its files — not the number of saves.";
    if (key === "cache") return `Reading the local cache took ${ms} ms, so it’ll be skipped for the rest of this session.`;
    if (key === "data") return `Reading storage took ${ms} ms (the cached screen stayed visible meanwhile).`;
    if (key === "paint") return `Rendering the first screen took ${ms} ms — the remaining cards load in batches.`;
    if (key === "migrate") return `Migrating old covers took ${ms} ms (one-time after an upgrade).`;
    return `Finishing up took ${ms} ms.`;
  }
  if (key === "page") return "主要耗时在打开侧栏和加载页面文件，和收藏数量无关。";
  if (key === "cache") return `读取秒开缓存花了 ${ms} 毫秒，本次会话会先跳过它，不再反复拖慢。`;
  if (key === "data") return `读取本地数据花了 ${ms} 毫秒（期间已先用缓存画出列表）。`;
  if (key === "paint") return `首屏渲染花了 ${ms} 毫秒，其余卡片会分批继续画出。`;
  if (key === "migrate") return `迁移旧封面花了 ${ms} 毫秒，升级后只会出现这一次。`;
  return `收尾花了 ${ms} 毫秒。`;
}

// 把「慢在哪一步」直接写在侧栏顶部：不用去设置页翻，也不用盯着转瞬即逝的提示。
function showSlowBanner({ total, firstPaint, seg, slow }) {
  const banner = document.querySelector("#slowBanner");
  if (!banner) return;
  // 只列出真正花掉时间的段（<80 毫秒的不值一提），免得横幅又长又没重点。
  const english = document.documentElement.lang === "en";
  const parts = bootSegments()
    .filter(([key]) => (seg[key] || 0) > 80)
    .map(([key, label]) => `${label} ${seg[key]} ${english ? "ms" : "毫秒"}`);
  const headline = firstPaint < total
    ? (english ? `First paint ${(firstPaint / 1000).toFixed(1)} s · full sync ${(total / 1000).toFixed(1)} s` : `首屏 ${(firstPaint / 1000).toFixed(1)} 秒可见，数据同步共 ${(total / 1000).toFixed(1)} 秒`)
    : (english ? `Opened in ${(total / 1000).toFixed(1)} s` : `本次打开耗时 ${(total / 1000).toFixed(1)} 秒`);
  const lines = [`${headline}${english ? ": " : "："}${parts.length ? parts.join(" · ") : (english ? "all stages under 80 ms" : "各阶段均低于 80 毫秒")}`];
  if (slow.length) lines.push(english ? `Slowest files: ${slow.map((entry) => `${entry.name} ${entry.ms} ms`).join(", ")}` : `较慢文件：${slow.map((entry) => `${entry.name} ${entry.ms} 毫秒`).join("、")}`);
  const conclusion = slowConclusion(seg);
  if (conclusion) lines.push(conclusion);
  // 数据体积异常大单独说一句：这是「读数据慢」最常见的原因。
  if ((seg.bytes || 0) > 300000) {
    lines.push(english
      ? `Storage is ${Math.round(seg.bytes / 1024)} KB (usually tens of KB) — large embedded images may be slowing reads.`
      : `收藏数据偏大（${Math.round(seg.bytes / 1024)} KB，正常仅几十 KB），建议清理带大图的旧收藏。`);
  }
  banner.textContent = lines.join("\n");
  banner.hidden = false;
}

// 到底慢在「读存储」还是慢在别的地方，一眼能看出来，不用猜。
function reportOpenSpeed(seg, bootStart, cacheHit) {
  const total = Math.round(nowMs() - bootStart);
  // 命中快照时，用户在真实存储返回前就已经能操作；把“首屏可见”和“后台校准完成”
  // 分开记录，避免一个 6 秒的冷存储读数让人误以为界面也白等了 6 秒。
  const firstPaint = cacheHit ? seg.page + seg.cache + seg.paint : total;
  // 「其余」= 总耗时里没被任何一段认领的部分（比如等待浏览器调度、脚本解析）。
  const other = Math.max(0, total - (seg.page + seg.cache + seg.paint + seg.data + seg.migrate));
  const full = { ...seg, other };
  // 数据超过 300 KB 就值得一说：正常只有几十 KB，大说明里面混进了图片之类的大块内容。
  const fatData = (seg.bytes || 0) > 300000;
  const slow = slowestResources();
  try { console.info(`[LeafMoor] 打开耗时 总 ${total} 毫秒`, full, slow); } catch {}
  // 本地快照读起来比预期的慢很多 → 说明这台机器上 localStorage 本身就是慢的，
  // 那就别再一遍遍去读它了（每次 render 都会写一次，慢起来是叠加的）。
  if (seg.cache > 400) localStorageSlow = true;
  // 存一份到存储里：设置页「自检信息 → 侧栏打开耗时」也能看到。
  saveOpenDiag({
    at: Date.now(),
    page: seg.page,
    cache: seg.cache,
    paint: seg.paint,
    data: seg.data,
    migrate: seg.migrate,
    other,
    bytes: seg.bytes || 0,
    total,
    firstPaint,
    cacheHit,
    items: items.length,
    localStorageSlow,
    localStorageOk: probeLocalStorage(),
    slow
  });
  // 只有「真的等住了」才在界面上说话：1 秒以内是正常水平（冷启动时读一次存储
  // 本来就要几百毫秒，而列表早已先用秒开缓存画出来了），弹横幅反而像在报错。
  // 数据照样每次都存进诊断，去设置页「自检信息 → 侧栏打开耗时」随时能翻。
  if (total > 2000) showSlowBanner({ total, firstPaint, seg: full, slow });
}

// localStorage 到底能不能用？用不上「秒开缓存」的话会明显拖慢打开速度，这里记一笔。
function probeLocalStorage() {
  try {
    localStorage.setItem("leafMoorProbe", "1");
    localStorage.removeItem("leafMoorProbe");
    return true;
  } catch {
    return false;
  }
}

// 写诊断记录：失败了就算了，绝不影响界面。
function saveOpenDiag(record) {
  try { panelStore.set({ leafMoorPanelDiag: record }); } catch {}
}

async function init() {
  // 计时起点：boot.js 在页面 <head> 里记的那一刻（比侧栏脚本更早），
  // 这样「页面加载」和「读数据」花的时间能分别算出来。
  const bootStart = window.LeafMoorBoot?.t0 ?? nowMs();
  // 语言设置是独立的存储读取，不能阻塞首屏，也不能把它算进「准备页面」。
  // 先启动请求，下面继续读缓存 / 收藏；完成后再把静态文字切换到用户语言。
  const languagePromise = Promise.resolve(
    window.LeafMoorI18n?.ready || window.LeafMoorI18n?.getLanguage?.()
  ).catch(() => null);
  const scriptReady = nowMs();   // = 页面 + 脚本就绪时刻（差值 = 浏览器准备页面用了多久）
  // 每一段都单独计时：之前只记了「读数据」，结果总耗时比各段加起来大好几秒，
  // 那几秒花在哪完全看不出来。现在一段都不放过。
  const seg = { page: Math.round(scriptReady - bootStart), cache: 0, paint: 0, data: 0, migrate: 0 };

  // 语言读取完成后再应用翻译；此时如果首屏已经画出来，只重画一次文字和当前列表。
  // 不等待它，避免一次冷 storage 读取把侧栏首屏拖到几秒之后。
  languagePromise.then(() => {
    window.LeafMoorI18n?.applyStatic();
    const refreshActivity = document.querySelector("#refreshActivity");
    if (refreshActivity && window.LeafMoorRefreshUI) nextIdle(() => window.LeafMoorRefreshUI.attach(refreshActivity, () => items));
    if (currentItem) syncSaveButtonState(currentSavedItem);
    if (sidePanelReady || cacheHit) {
      render();
      renderProjectFilters();
    }
  });

  // ① 先把「读存储」发出去，但**不等它**。存储冷的时候这一次读取要好几秒，
  //    早点发出去，它就能和后面的「读本地缓存」「画第一屏」同时跑；
  //    排成一队的话，谁慢整条链就卡在谁后面（这正是之前白等十几秒的原因）。
  const storageStart = nowMs();
  // 封面（COVERS_KEY）故意不在这批里：它可能比整个列表还大，
  // 排在首屏之后单独读，列表才能最快出来。
  const storedPromise = panelStore
    .get([STORAGE_KEY, COLLECTION_GENERATION_KEY, PROJECTS_KEY, PROJECT_GROUPS_KEY, RECENT_PROJECTS_KEY,
      ACTIVE_PROJECT_KEY, PROJECT_SCROLL_KEY, SETTINGS_KEY, FILTER_KEY, FILTER_CHOSEN_KEY, ORDER_KEY])
    .catch((error) => ({ __leafMoorLoadError: String(error?.message || error || "读取失败") }));

  // ② 读「秒开缓存」并立刻画第一屏：上一回的列表快照就在本页 localStorage 里，
  //    同步读、立刻画，不用等 chrome.storage 返回。
  let cacheHit = false;
  const cacheStart = nowMs();
  const cached = readSlimCache();
  seg.cache = Math.round(nowMs() - cacheStart);
  if (cached?.length) {
    cacheHit = true;
    items = normalizeItems(cached);
    const paintStart = nowMs();
    render();
    renderProjectFilters();
    seg.paint = Math.round(nowMs() - paintStart);
  }
  if (typeof window.LeafMoorBoot?.stage === "function") window.LeafMoorBoot.stage(tr("readingSaves"));

  // ③ 现在才等存储结果（它从 ① 就开始跑了）。
  const stored = await storedPromise;
  seg.data = Math.round(nowMs() - storageStart);
  // 读取失败和“存储里确实没有收藏”不是一回事。以前两者都落成 {}，随后会把
  // 秒开缓存覆盖成空数组；一次偶发 I/O 错误就可能让下一次也失去可见内容。
  if (stored.__leafMoorLoadError) {
    seg.error = stored.__leafMoorLoadError;
    if (!cacheHit) {
      render();
      renderProjectFilters();
    }
    reportOpenSpeed(seg, bootStart, cacheHit);
    sidePanelReady = true;
    // 当前页预览独立加载；保留关于收藏数据读取失败的提示。
    loadCurrentPage();
    status.textContent = cacheHit
      ? tr("noRefreshShowingCache")
      : tr("loadFailedRetry");
    return;
  }
  const migrateStart = nowMs();
  const migrated = await migrateLegacyCovers(stored[STORAGE_KEY]);
  seg.migrate = Math.round(nowMs() - migrateStart);
  // 读回来的这批数据有多大？体积是「读数据慢」最常见的解释——
  // 早期版本把封面 base64 直接塞在条目里，能塞到好几兆，读完必然慢。
  try { seg.bytes = JSON.stringify(stored[STORAGE_KEY] || []).length; } catch { /* 量不出来就不量 */ }
  collectionGeneration = stored[COLLECTION_GENERATION_KEY] ?? 0;
  items = normalizeItems(migrated || stored[STORAGE_KEY]);
  setPanelProjects(stored[PROJECTS_KEY] || []);
  setPanelGroups(stored[PROJECT_GROUPS_KEY]);
  recentProjectIds = stored[RECENT_PROJECTS_KEY] || [];
  if (projectGroups.length && !localStorageSlow) {
    try { lastProjectGroup = localStorage.getItem(LAST_PROJECT_GROUP_KEY); } catch {}
  }
  activeProject = normalizeProject(stored[ACTIVE_PROJECT_KEY]);
  const scrollLeft = stored[PROJECT_SCROLL_KEY];
  savedProjectScrollLeft = Number.isFinite(scrollLeft) && scrollLeft >= 0 ? scrollLeft : null;
  autoMarkRead = (stored[SETTINGS_KEY] || {}).autoMarkRead !== false;
  sortMode = (stored[SETTINGS_KEY] || {}).defaultSort || "newest";
  orders = stored[ORDER_KEY] || {};
  // 全屏那边可能已经切过筛选了，打开侧栏时接着用同一档。
  filter = stored[FILTER_CHOSEN_KEY] ? normalizeFilter(stored[FILTER_KEY]) : DEFAULT_FILTER;
  syncFilterButtons();
  const paintStart2 = nowMs();
  render();
  renderProjectFilters({
    scrollLeft: savedProjectScrollLeft ?? 0,
    revealActive: savedProjectScrollLeft === null,
    restorePosition: true
  });
  // 没用上缓存时，这一次才是「第一屏」，它才是用户真正等的那一刻。
  if (!cacheHit) seg.paint = Math.round(nowMs() - paintStart2);
  // 把这次打开的分段耗时记下来并（慢的时候）直接显示在界面上。
  // 异步写存储，绝不等它返回。
  reportOpenSpeed(seg, bootStart, cacheHit);
  // 封面留到最后单独读：它大，但缺了它也只是晚几毫秒显示缩略图，不影响列表先出来。
  loadCovers();
  sidePanelReady = true;
  void refreshAIWritingSummary();
  // 顶部「当前网页」那一栏不再拖住打开流程：它要唤醒后台抓页面信息，
  // 冷启动可能几秒，让它在后台自己补，列表早就画完了。
  loadCurrentPage();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const groupsChanged = changes[PROJECT_GROUPS_KEY] && setPanelGroups(changes[PROJECT_GROUPS_KEY].newValue);
  if (changes[RECENT_PROJECTS_KEY]) recentProjectIds = changes[RECENT_PROJECTS_KEY].newValue || [];
  if (changes[COLLECTION_GENERATION_KEY]) {
    collectionGeneration = changes[COLLECTION_GENERATION_KEY].newValue ?? 0;
  }
  if (changes[STORAGE_KEY] || changes[COVERS_KEY] || changes[PROJECTS_KEY] || changes[COLLECTION_GENERATION_KEY] || groupsChanged) {
    collectionRevision++;
    if (changes[STORAGE_KEY]) items = normalizeItems(changes[STORAGE_KEY].newValue || []);
    if (changes[COVERS_KEY]) covers = changes[COVERS_KEY].newValue || {};
    let projectRemoved = false;
    if (changes[PROJECTS_KEY]) {
      setPanelProjects(changes[PROJECTS_KEY].newValue || []);
      projectRemoved = activeProject !== "unfiled" && !projectsById.has(activeProject);
      if (projectRemoved) activeProject = "unfiled";
    }
    render();
    if (changes[STORAGE_KEY] || changes[PROJECTS_KEY] || groupsChanged) {
      renderProjectFilters({ revealActive: projectRemoved });
    }
    // Passive data refresh preserves the current project.
    if ((changes[STORAGE_KEY] || changes[PROJECTS_KEY]) && currentItem?.url) syncCurrentTabItem(currentItem.url, { followProject: false });
  }
  if (changes[ACTIVE_PROJECT_KEY]) {
    const next = normalizeProject(changes[ACTIVE_PROJECT_KEY].newValue);
    changeProjectScope(next);
  }
  if (changes[SETTINGS_KEY]) {
    const s = changes[SETTINGS_KEY].newValue || {};
    if (typeof s.autoMarkRead === "boolean") autoMarkRead = s.autoMarkRead;
    const nextSort = s.defaultSort || "newest";
    if (nextSort !== sortMode) { sortMode = nextSort; render(); }
  }
  if (changes[ORDER_KEY]) {
    orders = changes[ORDER_KEY].newValue || {};
    render();
  }
  if (changes[FILTER_KEY]) {
    // 全屏那边切了筛选 → 这边跟着切（反过来同理）。自己写的值不会变，被这个判断挡掉。
    const next = normalizeFilter(changes[FILTER_KEY].newValue);
    if (next !== filter) { filter = next; syncFilterButtons(); render(); }
  }
  if (projectPicker && (groupsChanged || changes[RECENT_PROJECTS_KEY] ||
      changes[STORAGE_KEY] || changes[PROJECTS_KEY] || changes[COVERS_KEY])) {
    projectPicker.updateProjects?.(projectPickerData());
  }
  if (!aiReview) return;
  const changed = aiReview.updateKeys.some(key => changes[key]);
  if (changed || changes[STORAGE_KEY] || changes[PROJECTS_KEY] || groupsChanged) {
    void refreshCurrentAI();
    void refreshItemActivity();
  }
  if (changed) void refreshAIWritingSummary();
});

async function refreshAIWritingSummary() {
  if (!aiReview) return;
  aiWritingRefreshPending = true;
  if (aiWritingRefresh) return;
  aiWritingRefresh = true;
  try {
    do {
      aiWritingRefreshPending = false;
      const next = await aiReview.send("AI_REVIEW_STATE", { summaryOnly: true });
      if (!next?.success) continue;
      const readyChanged = aiWritingState?.ready !== next.ready;
      aiWritingState = next;
      const previous = panelItemStates;
      panelItemStates = new Map((next.itemStates || []).map(state => [state.itemId, state]));
      const ids = readyChanged ? itemMap.keys() : new Set([...previous.keys(), ...panelItemStates.keys()]);
      for (const id of ids) {
        if (!readyChanged && JSON.stringify(previous.get(id)) === JSON.stringify(panelItemStates.get(id))) continue;
        const card = itemMap.get(id);
        const item = card && itemCardContent.get(card)?.item;
        if (item) updateQuickWritingActions(card, item);
      }

      syncActivityLink();
      aiWritingNotice?.update(next.latestWritingBatch);
      aiWritingNotice?.updateItems?.(panelItemStates, next.activeBatchIds);
    } while (aiWritingRefreshPending);
  } finally {
    aiWritingRefresh = false;
  }
}

async function reportQuickWriting(type, result, target) {
  aiWritingNotice?.report(type, result, target);
  await refreshAIWritingSummary();
}

function updateQuickWritingActions(card, item) {
  window.LeafMoorWritingUI?.updateQuickActions(card, item, !!(aiWritingState?.ready && safeTarget(item.url)), panelItemStates.get(item.id), panelCallbacks);
}

function setCurrentAIItem(id) {
  if (!aiReview || aiCurrentItemId === id) return;
  aiCurrentItemId = id;
  aiCurrentState = null;
  syncActivityLink();
  aiCurrentRefresh = null;
  aiCurrentAction = null;
  renderCurrentAI();
  void refreshCurrentAI();
}

async function refreshCurrentAI() {
  if (!aiReview || !aiCurrentItemId) return;
  if (aiCurrentRefresh) {
    aiCurrentRefresh.pending = true;
    return;
  }
  const itemId = aiCurrentItemId;
  const refresh = { pending: false };
  aiCurrentRefresh = refresh;
  try {
    do {
      refresh.pending = false;
      const next = await aiReview.send("AI_REVIEW_STATE", { itemId });
      if (aiCurrentRefresh !== refresh) return;
      if (next?.success) {
        aiCurrentState = next;
        syncActivityLink();
      }
      renderCurrentAI();
    } while (refresh.pending);
  } finally {
    if (aiCurrentRefresh === refresh) aiCurrentRefresh = null;
  }
}

function hasCurrentActivity() {
  return Boolean(aiCurrentItemId && (panelItemStates.has(aiCurrentItemId) || aiCurrentState?.jobs?.length || aiCurrentState?.deepJobs?.length));
}

function syncActivityLink() {
  const single = hasCurrentActivity();
  aiWritingEntry.hidden = !(single || aiWritingState?.enabled || aiWritingState?.hasHistory || aiWritingState?.latestWritingBatch);
  setText(aiWritingEntry, tr(single ? "aiRecordItem" : "aiRecords"));
  aiWritingEntry.href = single ? "library.html?aiRecords=1&item=" + encodeURIComponent(aiCurrentItemId) : "library.html?aiRecords=1";
  if (single) aiWritingEntry.setAttribute("aria-haspopup", "dialog");
  else aiWritingEntry.removeAttribute("aria-haspopup");
}

aiWritingEntry.addEventListener("click", event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !hasCurrentActivity()) return;
  event.preventDefault();
  void openItemActivity(aiCurrentItemId);
});

function openFullActivity(itemId) {
  const url = new URL(chrome.runtime.getURL("library.html"));
  url.searchParams.set("aiRecords", "1");
  if (itemId) url.searchParams.set("item", itemId);
  return chrome.tabs.create({ url: url.href });
}

function closeItemActivity() {
  if (itemActivity.open) itemActivity.close();
  activityItemId = null;
}

async function openItemActivity(itemId) {
  if (!itemId) return openFullActivity();
  activityItemId = itemId;
  itemActivityStatus.textContent = tr("loading");
  itemActivityContent.replaceChildren();
  if (!itemActivity.open) itemActivity.showModal();
  itemActivity.scrollTop = 0;
  await refreshItemActivity();
}

function panelJobOptions(item, compact) {
  return {
    item, compact, projectFor: id => projectsById.get(id),
    groupNameFor: project => groupsById.get(project?.groupId)?.name,
    writingReady: aiWritingState?.ready,
    disabled: Boolean(aiCurrentAction),
    onAction: runCurrentAIAction,
    onEdit(entry, openWriting) {
      closeItemActivity();
      void editItem(entry, { openWriting });
    },
    onManualMove() {
      closeItemActivity();
      const anchor = currentSavedItem?.id === item.id ? saveButton : itemMap.get(item.id)?.querySelector(".item-project");
      if (anchor) openProjectPicker(item, anchor);
    }
  };
}

async function refreshItemActivity() {
  if (!activityItemId || !itemActivity.open) return;
  const id = activityItemId;
  const request = ++activityRequest;
  const state = await aiReview.send("AI_REVIEW_STATE", { itemId: id });
  if (request !== activityRequest || id !== activityItemId || !itemActivity.open) return;
  const item = items.find(entry => entry.id === id);
  if (!item || !state?.success) {
    itemActivityContent.replaceChildren();
    itemActivityStatus.textContent = tr("aiActivityUnavailable");
    return;
  }
  const jobs = [...(state.jobs || []), ...(state.deepJobs || []).map(job => ({ ...job, video: true }))]
    .filter(job => job.itemId === id).sort((a, b) => b.updatedAt - a.updatedAt);
  const nodes = jobs.map(job => job.video
    ? aiReview.renderVideo(job, item, () => { closeItemActivity(); void editItem(item); }, runCurrentAIAction, !!aiCurrentAction)
    : aiReview.renderJob(job, panelJobOptions(item, false)));
  if (!nodes.length) nodes.push(aiReview.element("p", "ai-review-intro", tr("aiActivityEmpty")));
  if (itemActivityStatus.textContent === tr("loading")) itemActivityStatus.textContent = "";
  aiReview.replaceContent(itemActivityContent, nodes, itemActivityClose);
}

itemActivityClose.addEventListener("click", closeItemActivity);
itemActivity.addEventListener("close", () => {
  if (itemActivity.open) return;
  activityItemId = null;
  itemActivityContent.replaceChildren();
  itemActivityStatus.textContent = "";
});
document.querySelector("#itemFullActivity").addEventListener("click", () => openFullActivity(activityItemId));

function renderCurrentAI() {
  if (!aiCurrentReview) return;
  aiCurrentContent.setAttribute("aria-busy", String(Boolean(aiCurrentAction)));
  const job = aiCurrentState?.jobs?.find(row => row.itemId === aiCurrentItemId &&
    (aiReview.isRunning(row) || aiReview.needsAttention(row)));
  const item = currentSavedItem?.id === aiCurrentItemId ? currentSavedItem : null;
  aiCurrentReview.hidden = !(item && aiCurrentState?.enabled && job);
  if (aiCurrentReview.hidden) {
    aiCurrentContent.replaceChildren();
    aiCurrentStatus.textContent = "";
    return;
  }
  const previousChoice = aiCurrentContent.querySelector("select");
  const selectedProjectId = previousChoice?.closest("[data-ai-job]")?.dataset.aiJob === job?.id ? previousChoice?.value : undefined;
  const nodes = [aiReview.renderJob(job, { ...panelJobOptions(item, true), selectedProjectId })];
  aiReview.replaceContent(aiCurrentContent, nodes, aiCurrentStatus);
  aiCurrentStatus.textContent = "";
}

async function runCurrentAIAction(type, payload) {
  if (aiCurrentAction) return;
  const itemId = payload.itemId || activityItemId || aiCurrentItemId;
  if (!itemId) return;
  if (type === "AI_RETRY" && !await aiReview.confirmRetry(panelItemStates.get(itemId))) return;
  const action = {};
  aiCurrentAction = action;
  aiCurrentStatus.textContent = "";
  aiCurrentContent.setAttribute("aria-busy", "true");
  const result = await aiReview.send(type, { ...payload, itemId });
  if (aiCurrentAction !== action) return result;
  aiCurrentAction = null;
  const message = type === "AI_UNDO_QUICK_WRITE" ? aiReview.writingMessage(type, result)
    : type.startsWith("AI_DEEP_") ? ((result?.success || result?.ok)
      ? tr(type === "AI_DEEP_UNDO" ? "aiQuickUndone" : "aiCanceled") : tr("aiActivityUnavailable"))
    : aiReview.actionMessage(type, result);
  if (activityItemId === itemId && itemActivity.open) itemActivityStatus.textContent = message;
  else aiWritingNotice?.show(message);
  renderCurrentAI();
  await Promise.all([refreshCurrentAI(), refreshItemActivity(), refreshAIWritingSummary()]);
  return result;
}

// 封面本体（用户上传的图，可能几百 KB）单独读，读完补画图。
async function loadCovers() {
  try {
    const stored = await panelStore.get(COVERS_KEY);
    covers = stored[COVERS_KEY] || {};
    render();
    projectPicker?.updateProjects?.(projectPickerData());
  } catch { /* 封面读不到就先不显示图 */ }
}

// 当前网页这一栏也分两段：先用标签页自带的信息（浏览器本地就有）立刻显示、
// 收藏按钮立刻能点；封面 / 摘要交给后台慢慢补。
// 后台（service worker）空闲时会被 Chrome 回收，唤醒一次可能好几秒，
// 不能让它把整个侧栏拖住——所以这里加了超时，超时就维持基础信息。
const CURRENT_PAGE_TIMEOUT_MS = 4000;

// 编辑弹窗不是首屏能力：侧栏打开时不加载 27KB 的 dialog.js 和对应 CSS，
// 用户第一次点击编辑时再按需加载，避免冷启动把非必要资源也排进就绪链路。
let dialogLoadPromise = null;
function ensureDialogLoaded() {
  if (window.LeafMoorDialog) return Promise.resolve(window.LeafMoorDialog);
  if (dialogLoadPromise) return dialogLoadPromise;
  dialogLoadPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leafmoor-dialog-style]')) {
      const style = document.createElement("link");
      style.rel = "stylesheet";
      style.href = "dialog.css";
      style.dataset.leafmoorDialogStyle = "";
      document.head.append(style);
    }
    const script = document.createElement("script");
    script.src = "dialog.js";
    script.onload = () => window.LeafMoorDialog ? resolve(window.LeafMoorDialog) : reject(new Error("弹窗脚本未就绪"));
    script.onerror = () => reject(new Error("弹窗脚本加载失败"));
    document.head.append(script);
  });
  return dialogLoadPromise;
}

// 给 Promise 加超时：到点就返回兜底值，绝不让界面无限期等下去。
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), ms);
    promise.then((value) => finish(value), () => finish(fallback));
  });
}

async function loadCurrentPage({ tabId, activated = false } = {}) {
  // 启动时由 init 在项目和收藏就绪后查询当前标签，避免用不完整的快照定位。
  if (!sidePanelReady) return;
  const generation = ++nextLoadGeneration;
  try {
    const windowId = await windowIdReady;
    const scope = windowId == null ? { currentWindow: true } : { windowId };
    const [tab] = await chrome.tabs.query({ active: true, ...scope });
    if (generation < loadGeneration || (tabId != null && tab?.id !== tabId)) return;
    loadGeneration = generation;
    if (!tab?.id) throw new Error(tr("noCurrentPage"));
    if (!/^https?:/i.test(tab.url || "")) {
      const scheme = String(tab.url || "").split(":", 1)[0].toLowerCase();
      throw new Error(scheme === "file"
        ? tr("localFileUnsupported")
        : tr("browserPageUnsupported"));
    }
    const fallback = fallbackMetadata(tab);
    if (currentPreview?.tabId !== tab.id || currentPreview.url !== tab.url) {
      resetCurrentPage();
      currentPreview = { tabId: tab.id, url: tab.url, windowId: tab.windowId, request: null, applied: false };
      applyCurrentPage({ ...fallback, url: tab.url }, generation);
    } else if (activated) {
      syncCurrentTabItem(tab.url);
    }
    // 加载完成之前先用标签页提供的信息。完成事件会补齐预览。
    if (tab.status === "loading" || (tab.pendingUrl && tab.pendingUrl !== tab.url)) return;
    const preview = currentPreview;
    if (preview.applied) return;
    if (!preview.request) {
      preview.request = withTimeout(
        chrome.runtime.sendMessage({ type: "EXTRACT_METADATA", tabId: tab.id, url: tab.url }),
        CURRENT_PAGE_TIMEOUT_MS,
        null
      );
    }
    const response = await preview.request;
    if (generation !== loadGeneration) return;
    if (response?.ok && response.metadata?.url === tab.url) {
      preview.applied = true;
      // 延迟返回的摘要/封面只补资料，不再次切换用户已选择的项目。
      applyCurrentPage({ ...fallback, ...response.metadata }, generation, { followProject: false });
    } else {
      preview.request = null;
    }
  } catch (error) {
    if (generation < loadGeneration) return;
    loadGeneration = generation;
    currentPreview = null;
    currentItemId = null;
    cancelCurrentLocate();
    syncCurrentHighlight();
    resetCurrentPage();
    document.querySelector("#currentTitle").textContent = error.message;
  }
}

function applyCurrentPage(result, generation, options) {
  if (generation !== loadGeneration) return;
  currentItem = { ...result, title: result.title || result.url };
  syncCurrentTabItem(currentItem.url, options);
  document.querySelector("#currentTitle").textContent = currentItem.title;
  document.querySelector("#currentSource").textContent = currentItem.source;
  if (currentItem.image) setCurrentThumb(currentItem.image);
}

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  const panelWindowId = await windowIdReady;
  if (panelWindowId == null || windowId === panelWindowId) loadCurrentPage({ tabId, activated: true });
});
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const loading = changeInfo.status === "loading";
  if (!tab.active || !(loading || changeInfo.status === "complete" || changeInfo.url)) return;
  const panelWindowId = await windowIdReady;
  if (panelWindowId != null && tab.windowId !== panelWindowId) return;
  if (loading && currentPreview?.tabId === tabId) currentPreview = null;
  loadCurrentPage({ tabId });
});

function resetCurrentPage() {
  if (currentItem) status.textContent = "";
  currentItem = null;
  setCurrentAIItem(null);
  syncSaveButtonState(null);
  document.querySelector("#currentTitle").textContent = tr("currentLoading");
  document.querySelector("#currentSource").textContent = "";
  resetCurrentThumb();
}

function setOverflowTitle(element, value) {
  if (!element) return;
  const text = value == null ? "" : String(value);
  if (element.dataset.overflowTitle !== text) {
    element.dataset.overflowTitle = text;
    if (element.hasAttribute("title")) element.removeAttribute("title");
  }
}

document.addEventListener("pointerover", (event) => {
  const el = event.target?.closest?.("[data-overflow-title]");
  if (!el) return;
  const text = el.dataset.overflowTitle || "";
  const clipped = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  if (clipped && text) {
    if (el.title !== text) el.title = text;
  } else if (el.hasAttribute("title")) {
    el.removeAttribute("title");
  }
});

// 当前页按钮始终绑定实际网址匹配的收藏。
function syncSaveButtonState(saved, awaitingStorage = false) {
  if (currentSavedItem?.id !== saved?.id) currentProjectPicker?.close();
  currentSavedItem = saved || null;
  const isSaved = !!saved || awaitingStorage;
  const canMove = !!saved && !archivedProjectIds.has(saved.projectId);
  saveButton.classList.remove("done");
  saveButton.classList.toggle("saved", isSaved);
  saveButton.disabled = !currentItem || (isSaved && !canMove);
  saveButton.querySelector("span").textContent = isSaved ? "✓" : "＋";
  if (isSaved && status.textContent === tr("pickerOpened")) status.textContent = "";
  const label = tr(isSaved ? "currentAdded" : "saveCurrent");
  saveButton.querySelector(".save-label").textContent = label;
  saveButton.title = canMove
    ? tr("organizeSavedPage", { name: projectName(saved.projectId) })
    : (isSaved ? label : tr("saveCurrentHint"));
  saveButton.setAttribute("aria-label", saveButton.title);
  if (canMove) saveButton.setAttribute("aria-haspopup", "dialog");
  else saveButton.removeAttribute("aria-haspopup");
}

function setPanelProjects(all) {
  archivedProjectIds = new Set(all.filter(project => project.archived).map(project => project.id));
  projects = all.filter(project => !project.archived);
  projectsById = new Map(projects.map(project => [project.id, project]));
  panelCanClassify = projects.some(project => project.aiEligible !== false);
}

function setPanelGroups(groups) {
  const next = Array.isArray(groups) ? groups.map(({ id, name }) => ({ id, name })) : [];
  if (next.length === projectGroups.length && next.every(({ id, name }, index) =>
    projectGroups[index].id === id && projectGroups[index].name === name)) return false;
  projectGroups = next;
  groupsById = new Map(projectGroups.map(group => [group.id, group]));
  return true;
}

function projectName(id) {
  return projectsById.get(id)?.name || tr("inbox");
}

function projectGroupId(project) {
  return groupsById.has(project?.groupId) ? project.groupId : "";
}

// 只在打开选择器时汇总数量和封面，不为每张卡片复制整份项目列表。
function projectChoices() {
  const inbox = { id: "", name: tr("inbox"), count: 0 };
  const choices = new Map([["", inbox]]);
  for (const project of projects) {
    const { id, name, cover, pinned } = project;
    choices.set(id, { id, name, cover, pinned, groupId: projectGroupId(project), count: 0 });
  }
  for (const entry of items) {
    const choice = choices.get(entry.projectId || "");
    if (!choice) continue;
    choice.count++;
    if (!choice.cover && !isTabPack(entry)) choice.cover = resolveImage(entry);
  }
  return [...choices.values()];
}

function projectPickerData() {
  return { folders: projectChoices(), groups: projectGroups, recentProjectIds };
}

function openPanelProjectPicker(options) {
  if (!window.openFolderPicker) return null;
  const picker = window.openFolderPicker({
    ...projectPickerData(),
    theme: document.documentElement.dataset.theme || "light",
    quickMove: true,
    ...options,
    onClose() {
      options.onClose?.();
      if (projectPicker === picker) projectPicker = null;
    }
  });
  projectPicker = picker;
  return picker;
}

function openProjectPicker(item, anchor) {
  const generation = collectionGeneration;
  const forCurrentPage = !anchor.closest(".item");
  const picker = openPanelProjectPicker({
    anchor,
    onClose: () => { if (forCurrentPage) currentProjectPicker = null; },
    selected: item.projectId || "",
    pickerScope: "move",
    onPick: async (projectId, name) => {
      const latest = items.find(entry => entry.id === item.id);
      if (generation !== collectionGeneration || !latest || latest.url !== item.url ||
          (forCurrentPage && currentSavedItem?.id !== item.id)) {
        return { ok: false, error: tr("operationFailed") };
      }
      if ((latest.projectId || null) === projectId) return;
      const result = await commitItemMutation("update", [item.id], { projectId }, undefined, {
        generation, projects: [item.projectId || null]
      });
      if (!result?.affected) return { ok: false, error: result?.error || tr("operationFailed") };
      const notice = document.querySelector("#moveNotice");
      notice.textContent = projectId ? tr("movedTo", { name }) : tr("movedToInbox");
      clearTimeout(moveNoticeTimer);
      moveNoticeTimer = setTimeout(() => { notice.textContent = ""; }, 2200);
      // 正在看的网页跟随新项目；整理列表里的其他网页时，留在原项目便于继续整理。
      if (currentSavedItem?.id === item.id && !query) {
        followCurrentProject(projectId);
        applyCurrentAndLocate();
      }
    }
  });
  if (forCurrentPage) currentProjectPicker = picker;
}

function changeProjectScope(target, restorePosition = false) {
  if (target === activeProject) return false;
  activeProject = target;
  renderProjectFilters({ revealActive: !restorePosition, restorePosition });
  render();
  return true;
}

function selectPanelProject(projectId, { restorePosition = false } = {}) {
  cancelCurrentLocate();
  const target = normalizeProject(projectId || "unfiled");
  if (changeProjectScope(target, restorePosition)) {
    panelStore.set({ [ACTIVE_PROJECT_KEY]: target }).catch(() => {});
  } else if (!restorePosition) {
    railBeforeFold = null;
    nextFrame(ensureActiveProjectVisible);
  }
}

function followCurrentProject(projectId) {
  const target = normalizeProject(projectId || "unfiled");
  if (changeProjectScope(target)) {
    panelStore.set({ [ACTIVE_PROJECT_KEY]: target }).catch(() => {});
  } else {
    nextFrame(ensureActiveProjectVisible);
  }
}

function fallbackMetadata(tab) {
  let source = tr("webPage");
  try { source = new URL(tab.url).hostname.replace(/^www\./, ""); } catch {}
  return {
    title: tab.title || tab.url,
    description: tr("noDescription"),
    image: "",
    favicon: tab.favIconUrl || "",
    source
  };
}

// 当前标签页和收藏条目使用与保存相同的网址匹配规则。
function syncCurrentTabItem(url, { followProject = true } = {}) {
  const normalize = globalThis.LeafMoorUrl?.normalize || ((value) => String(value || "").trim().toLowerCase());
  const normalized = normalize(url);
  const matched = normalized
    ? items.find((item) => !isTabPack(item) && normalize(item.url) === normalized)
    : null;
  const nextId = matched?.id || null;
  currentItemId = nextId;
  syncSaveButtonState(matched);
  setCurrentAIItem(matched && !archivedProjectIds.has(matched.projectId) ? nextId : null);

  if (matched) {
    if (followProject) followCurrentProject(matched.projectId);
    // render() 之后由 applyCurrentAndLocate 负责高亮与定位；
    // 项目没变时则直接复用已经画好的卡片。
    if (followProject) applyCurrentAndLocate();
    else syncCurrentHighlight();
    return;
  }

  // 当前页面从未收藏过：取消旧的“正在阅读”高亮并回到侧栏顶部，方便直接收藏。
  cancelCurrentLocate();
  syncCurrentHighlight();
  if (followProject) window.scrollTo({ top: 0, behavior: "auto" });
}

saveButton.addEventListener("click", async () => {
  const preview = currentPreview;
  if (!currentItem || !preview) return;
  if (currentSavedItem) { openProjectPicker(currentSavedItem, saveButton); return; }
  saveButton.disabled = true;
  const response = await chrome.runtime.sendMessage({
    type: "QUICK_SAVE_TAB", source: "panel", tabId: preview.tabId, url: preview.url, windowId: preview.windowId
  }).catch(() => null);
  if (currentPreview !== preview) return;
  if (response?.ok && response.pending) {
    saveButton.disabled = false;
    status.textContent = tr("pickerOpened");
    return;
  }
  if (response?.ok) {
    syncSaveButtonState(currentSavedItem, true);
    status.textContent = "";
  } else {
    saveButton.disabled = false;
    status.textContent = response?.error || tr("saveFailed");
  }
});

document.querySelector("#openLibrary").addEventListener("click", async () => {
  let libraryOpened = false;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.runtime.sendMessage({
      type: "OPEN_LIBRARY",
      context: {
        source: "sidepanel",
        projectId: activeProject,
        filter,
        focusItemId: currentItemId
      }
    });
    if (!response?.ok || !activeTab?.windowId) throw new Error("完整界面未能打开");
    libraryOpened = true;
    await chrome.sidePanel.close({ windowId: activeTab.windowId });
  } catch (error) {
    console.error("切换完整界面失败", error);
    if (libraryOpened) window.close();
    else status.textContent = tr("libraryOpenFailed");
  }
});
const searchInput = document.querySelector("#searchInput");
const searchClear = document.querySelector("#searchClear");
function syncSearchClear() {
  if (searchClear) searchClear.hidden = !searchInput?.value;
}
searchInput?.addEventListener("input", (event) => {
  syncSearchClear();
  cancelCurrentLocate();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { query = event.target.value.trim().toLowerCase(); render(); }, 90);
});
searchClear?.addEventListener("click", () => {
  if (!searchInput?.value && !query) return;
  clearTimeout(searchTimer);
  if (searchInput) searchInput.value = "";
  query = "";
  syncSearchClear();
  cancelCurrentLocate();
  render();
  searchInput?.focus();
});
searchInput?.closest(".search")?.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("input, button")) {
    event.preventDefault();
    searchInput.focus();
  }
});

// 新一轮按下属于正常点击，排序结束的保护只过滤旧手势派发的点击。
list.addEventListener("pointerdown", () => { suppressCardClickUntil = 0; });
list.addEventListener("click", (event) => {
  const article = event.target.closest(".item");
  if (!article) return;
  // 浏览器通常会在拖拽结束后抑制 click，但不同平台行为不完全一致；
  // 这里再兜底一次，避免松手排序时误把文章打开。
  if (event.detail > 0 && Date.now() < suppressCardClickUntil) {
    event.preventDefault();
    return;
  }
  const item = items.find((entry) => entry.id === article.dataset.id);
  if (!item) return;
  const projectButton = event.target.closest(".item-project");
  if (projectButton) openProjectPicker(item, projectButton);
  else if (event.target.closest(".delete")) deleteItem(item.id);
  else if (event.target.closest(".edit")) editItem(item);
  else if (isTabPack(item)) {
    const preview = event.target.closest(".view-tab-pack");
    if (preview) window.LeafMoorTabPackPreview.open(item, preview);
    else if (event.target.closest(".restore-tab-pack")) restoreTabPack(item);
    else if (event.target.closest(".tab-pack-group-project")) openProjectPicker(item, event.target.closest(".tab-pack-group-project"));
  } else if (event.target.closest(".read-toggle")) {
    const button = event.target.closest(".read-toggle");
    if (button.hasAttribute("aria-busy")) return;
    button.setAttribute("aria-busy", "true");
    void updateItem(item.id, { status: nextStatus(item.status) }).finally(() => button.removeAttribute("aria-busy"));
  } else if (event.target.closest(".ai-quick-write")) {
    void window.LeafMoorWritingUI?.runQuickAction(event, item, collectionGeneration, reportQuickWriting, ensureDialogLoaded);
  }
  else if (event.target.closest(".open-item")) {
    // 这是一个真实链接：⌘/Ctrl/Shift 点击交还给浏览器，保留标准的新标签页/新窗口行为。
    // 普通左键也不会覆盖当前网页：LeafMoor 先复用已打开标签，否则新建前台标签页。
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openItem(item);
  }
});

function refreshTabPackProject(event) {
  const select = event.target.closest("select.tab-pack-project");
  if (!select) return;
  const item = items.find((entry) => entry.id === select.closest(".item").dataset.id);
  if (item && isTabPack(item)) showTabPackProject(select, item.projectId, event.type === "focusin");
}

list.addEventListener("focusin", refreshTabPackProject);
list.addEventListener("focusout", refreshTabPackProject);

list.addEventListener("change", async (event) => {
  const select = event.target.closest("select.tab-pack-project");
  if (!select) return;
  const item = items.find((entry) => entry.id === select.closest(".item").dataset.id);
  if (!item || !isTabPack(item)) return;
  const projectId = select.value || null;
  if (projectId === (item.projectId || null)) return;
  const name = select.selectedOptions[0]?.textContent;
  if (await updateItem(item.id, { projectId })) {
    status.textContent = projectId ? tr("movedTo", { name }) : tr("movedToInbox");
  } else {
    const latest = items.find((entry) => entry.id === item.id);
    if (latest) showTabPackProject(select, latest.projectId, select === document.activeElement);
  }
});

// ── 侧栏卡片拖拽排序 ─────────────────────────────────────
// 整张卡片都是拖动区域；按钮、下拉和输入控件仍只执行它们自己的操作。
list.addEventListener("dragstart", (event) => {
  const article = event.target.closest(".item");
  if (!article) return;
  // 搜索结果会跨越多个项目，此时没有唯一的排序范围；禁止在搜索结果里改顺序，
  // 避免把别的项目的卡片误写进当前项目的顺序。
  if (query) {
    event.preventDefault();
    return;
  }
  if (event.target.closest("button, select, input, textarea")) {
    event.preventDefault();
    return;
  }
  const id = article.dataset.id;
  if (!id) return;

  const elements = [...list.querySelectorAll(".item")];
  const rects = elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left + window.scrollX,
      top: rect.top + window.scrollY,
      right: rect.right + window.scrollX,
      bottom: rect.bottom + window.scrollY,
      width: rect.width,
      height: rect.height
    };
  });
  cardDrag = {
    id,
    fromIndex: elements.indexOf(article),
    isGrid: rects.length > 1 && Math.abs(rects[0].top - rects[1].top) < 2,
    slot: null,
    ids: elements.map((element) => element.dataset.id),
    rects
  };

  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  }
  const bounds = article.getBoundingClientRect();
  cardDragPreview = article.cloneNode(true);
  cardDragPreview.removeAttribute("draggable");
  cardDragPreview.classList.remove("dragging", "is-current");
  cardDragPreview.classList.add("card-drag-preview");
  cardDragPreview.style.width = `${bounds.width}px`;
  cardDragPreview.style.height = `${bounds.height}px`;
  document.body.append(cardDragPreview);
  event.dataTransfer?.setDragImage?.(
    cardDragPreview,
    Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)),
    Math.max(0, Math.min(bounds.height, event.clientY - bounds.top))
  );
  list.classList.add("is-reordering");
  const drag = cardDrag;
  nextFrame(() => {
    if (cardDrag === drag) article.classList.add("dragging");
  });
});

list.addEventListener("dragover", (event) => {
  if (!cardDrag?.rects?.length) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const index = sidepanelInsertionIndex(
    (Number.isFinite(event.clientX) ? event.clientX : 0) + window.scrollX,
    (Number.isFinite(event.clientY) ? event.clientY : 0) + window.scrollY
  );
  if (index === cardDrag.slot) return;
  previewSidepanelOrder(index);
  cardDrag.slot = index;
});

list.addEventListener("drop", (event) => {
  if (!cardDrag) return;
  event.preventDefault();
  const index = cardDrag.slot ?? sidepanelInsertionIndex(
    (Number.isFinite(event.clientX) ? event.clientX : 0) + window.scrollX,
    (Number.isFinite(event.clientY) ? event.clientY : 0) + window.scrollY
  );
  commitSidepanelCardOrder(index).catch(() => {
    finishSidepanelDrag();
    render();
  });
});

list.addEventListener("dragend", finishSidepanelDrag);

function sidepanelInsertionIndex(x, y) {
  if (!cardDrag?.rects) return 0;
  const { fromIndex, isGrid, rects, slot } = cardDrag;
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index];
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
    if (index === fromIndex) return fromIndex;
    const restIndex = index < fromIndex ? index : index - 1;
    // 窄侧栏按上下半区判断；拖宽后变成网格，则沿用左右半区判断。
    return isGrid
      ? (x >= rect.left + rect.width / 2 ? restIndex + 1 : restIndex)
      : (y >= rect.top + rect.height / 2 ? restIndex + 1 : restIndex);
  }
  if (y < rects[0].top) return 0;
  if (y > rects[rects.length - 1].bottom) return rects.length - 1;
  return slot ?? fromIndex;
}

function previewSidepanelOrder(dropIndex) {
  if (!cardDrag?.rects) return;
  const { fromIndex } = cardDrag;
  if (fromIndex === -1) return;
  const previous = cardDrag.slot ?? fromIndex;
  for (let index = Math.min(previous, dropIndex); index <= Math.max(previous, dropIndex); index += 1) {
    if (index === fromIndex) continue;
    const element = itemMap.get(cardDrag.ids[index]);
    if (!element) continue;
    const restIndex = index < fromIndex ? index : index - 1;
    const targetIndex = restIndex < dropIndex ? restIndex : restIndex + 1;
    const from = cardDrag.rects[index];
    const target = cardDrag.rects[targetIndex];
    element.style.transform = targetIndex === index ? "" : `translate(${target.left - from.left}px, ${target.top - from.top}px)`;
  }
  const from = cardDrag.rects[fromIndex];
  const target = cardDrag.rects[dropIndex];
  const dragged = itemMap.get(cardDrag.id);
  if (dragged) dragged.style.transform = dropIndex === fromIndex ? "" : `translate(${target.left - from.left}px, ${target.top - from.top}px)`;
}

function clearSidepanelOrderPreview() {
  if (cardDrag?.ids) {
    for (const id of cardDrag.ids) {
      const element = itemMap.get(id);
      if (element) element.style.transform = "";
    }
  }
  list.classList.remove("is-reordering");
  document.querySelectorAll(".item.dragging").forEach((element) => element.classList.remove("dragging"));
}

function finishSidepanelDrag() {
  if (!cardDrag && !cardDragPreview) return;
  clearSidepanelOrderPreview();
  cardDragPreview?.remove();
  cardDragPreview = null;
  cardDrag = null;
  suppressCardClickUntil = Date.now() + 250;
}

function sidepanelOrderScope() {
  return activeProject || "unfiled";
}

function sidepanelScopeOrder(scopedItems) {
  const saved = Array.isArray(orders[sidepanelOrderScope()]) ? orders[sidepanelOrderScope()] : [];
  const ids = new Set(scopedItems.map((item) => item.id));
  const known = saved.filter((id) => ids.has(id));
  const knownSet = new Set(known);
  const rest = scopedItems
    .filter((item) => !knownSet.has(item.id))
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .map((item) => item.id);
  return [...known, ...rest];
}

async function commitSidepanelCardOrder(dropIndex) {
  const draggedId = cardDrag?.id;
  if (!draggedId || dropIndex == null || dropIndex === cardDrag.fromIndex) {
    finishSidepanelDrag();
    return;
  }
  const visibleIds = [...list.querySelectorAll(".item")]
    .map((article) => article.dataset.id)
    .filter((id) => id && id !== draggedId);
  const anchorId = visibleIds[dropIndex] ?? null;
  const scoped = items.filter((item) => activeProject === "unfiled" ? !item.projectId : item.projectId === activeProject);
  const full = sidepanelScopeOrder(scoped).filter((id) => id !== draggedId);
  const anchorIndex = anchorId ? full.indexOf(anchorId) : -1;
  const nextOrder = anchorIndex === -1
    ? [...full, draggedId]
    : [...full.slice(0, anchorIndex), draggedId, ...full.slice(anchorIndex)];
  const scope = sidepanelOrderScope();
  const nextOrders = { ...orders, [scope]: nextOrder };
  const wasCustom = sortMode === "custom";

  // 先让本地界面落到最终位置，再异步写共享存储；这样松手不会先弹回原位。
  orders = nextOrders;
  sortMode = "custom";
  finishSidepanelDrag();
  render();
  status.textContent = tr(wasCustom ? "orderSaved" : "customSortEnabled");

  const response = await chrome.runtime.sendMessage({ type: "ORDER_ITEMS", scope, ids: nextOrder }).catch(() => null);
  if (!response?.ok) {
    try {
      const stored = await panelStore.get([ORDER_KEY, SETTINGS_KEY]);
      orders = stored[ORDER_KEY] || {};
      sortMode = stored[SETTINGS_KEY]?.defaultSort || "newest";
      render();
    } catch { /* keep the current view if even the reload fails */ }
    status.textContent = tr("operationFailed");
  }
}

list.addEventListener("contextmenu", (event) => {
  const link = event.target.closest(".open-item, .item-project, .restore-tab-pack");
  const article = link?.closest(".item");
  if (!article) return;
  const item = items.find((entry) => entry.id === article.dataset.id);
  if (!item || (!isTabPack(item) && !safeTarget(item.url))) return;
  // 侧栏卡片的封面和文字都属于同一个网页入口。用自己的菜单取代浏览器针对
  // “选中文字 / 单独图片”的菜单，避免出现复制图片、查询文字等无关动作。
  event.preventDefault();
  event.stopPropagation();
  showItemContextMenu(item, link, event);
});

function closeItemContextMenu({ restoreFocus = false } = {}) {
  const trigger = itemContextTrigger;
  itemContextMenu?.remove();
  itemContextMenu = null;
  itemContextTrigger = null;
  if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}

function showItemContextMenu(item, trigger, event) {
  closeItemContextMenu();
  const pack = isTabPack(item);
  // Chromium gives keyboard context-menu events a mouse pointer type and button -1.
  const pointer = event.button === 2 || event.pointerType === "touch" || event.pointerType === "pen";
  const menu = document.createElement("div");
  menu.className = "folder-menu";
  menu.classList.toggle("pointer-opened", pointer);
  menu.setAttribute("role", "menu");
  menu.append(
    pack ? sidepanelMenuItem(tr("restoreTabPack"), "open", () => restoreTabPack(item))
      : sidepanelMenuItem(tr("openInNewTab"), "open", () => openItemInNewTab(item)),
    pack ? sidepanelMenuItem(tr("renameTabPack"), "pencil", () => editItem(item))
      : sidepanelMenuItem(tr("itemEdit"), "pencil", () => editItem(item)),
    ...(!pack && aiReview ? [sidepanelMenuItem(tr("aiActionsMenu"), "spark", () =>
      window.LeafMoorWritingUI?.openActions(item, trigger, collectionGeneration, reportQuickWriting,
        panelCallbacks, !!aiWritingState?.ready, ensureDialogLoaded))] : []),
    sidepanelMenuItem(tr("moveTo"), "folder", () => {
      const card = trigger.closest(".item");
      const control = card.querySelector(pack ? ".tab-pack-group-project:not([hidden])" : ".item-project");
      openProjectPicker(item, control || trigger);
    }),
    ...(!pack && safeTarget(item.url) && window.LeafMoorRefreshUI
      ? [sidepanelMenuItem(tr("refreshBookmarks"), "refresh", async () => {
        try {
          await ensureDialogLoaded();
          await window.LeafMoorRefreshUI.open([item.id], collectionGeneration);
        } catch {
          status.textContent = tr("operationFailed");
        }
      })] : []),
    sidepanelMenuItem(tr("delete"), "trash", () => deleteItem(item.id), true)
  );
  document.body.append(menu);
  itemContextMenu = menu;
  itemContextTrigger = trigger;

  const margin = 8;
  const width = menu.offsetWidth || 172;
  const height = menu.offsetHeight || 120;
  const triggerBounds = trigger.getBoundingClientRect();
  const x = pointer ? event.clientX : triggerBounds.right;
  const y = pointer ? event.clientY : triggerBounds.bottom;
  const left = Math.min(Math.max(margin, x - width), Math.max(margin, window.innerWidth - width - margin));
  const top = Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - height - margin));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.transformOrigin = `${Math.max(0, Math.min(width, x - left))}px ${Math.max(0, Math.min(height, y - top))}px`;
  menu.querySelector("button")?.focus({ preventScroll: true });
}

function sidepanelMenuItem(label, icon, onPick, danger = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `folder-menu-item${danger ? " danger" : ""}`;
  button.setAttribute("role", "menuitem");
  button.tabIndex = -1;
  const paths = {
    open: "M14 3.5h6.5V10m0-6.5L11 13M10 5H5.5a2 2 0 0 0-2 2v11.5a2 2 0 0 0 2 2H17a2 2 0 0 0 2-2V14",
    pencil: "m4 15.8 12.4-12.4a2.1 2.1 0 0 1 3 0l1.2 1.2a2.1 2.1 0 0 1 0 3L8.2 20 3 21zM14.6 5.2l4.2 4.2M4 15.8 8.2 20",
    spark: "M10 3q1 6 7 7-6 1-7 7-1-6-7-7 6-1 7-7Zm8 11q.6 3.4 4 4-3.4.6-4 4-.6-3.4-4-4 3.4-.6 4-4Z",
    folder: "M3 5h7l2 3h9v11H3z",
    refresh: "M20.5 9a9 9 0 0 0-15.4-3L3 9m0-5v5h5m-4.5 6a9 9 0 0 0 15.4 3l2.1-3m0 5v-5h-5",
    trash: "M3.5 6.5h17M9 6V4.4Q9 3 10.4 3h3.2Q15 3 15 4.4V6M5.5 7l.9 12a2 2 0 0 0 2 2h7.2a2 2 0 0 0 2-2l.9-12M10 10.5v6.8m4-6.8v6.8"
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths[icon] || paths.open);
  svg.append(path);
  const text = document.createElement("span");
  text.textContent = label;
  button.append(svg, text);
  button.addEventListener("click", () => {
    closeItemContextMenu({ restoreFocus: true });
    onPick();
  });
  return button;
}

async function openItemInNewTab(item) {
  const target = safeTarget(item.url);
  if (!target) { status.textContent = tr("invalidItemUrl"); return; }
  try {
    // 和浏览器原生 ⌘/Ctrl + 点击一致：在当前窗口后台新建标签，不打断侧栏里的浏览。
    await chrome.tabs.create({ url: target, active: false });
  } catch {
    status.textContent = tr("invalidItemUrl");
  }
}

document.addEventListener("pointerdown", (event) => {
  if (itemContextMenu && !itemContextMenu.contains(event.target)) closeItemContextMenu();
}, true);
document.addEventListener("keydown", (event) => {
  if (!itemContextMenu) return;
  if (event.key === "Escape" || event.key === "Tab") {
    if (event.key === "Escape") event.preventDefault();
    closeItemContextMenu({ restoreFocus: true });
    return;
  }
  const buttons = [...itemContextMenu.querySelectorAll("button")];
  const index = buttons.indexOf(document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (step) buttons[(index + step + buttons.length) % buttons.length]?.focus();
  else if (event.key === "Home") buttons[0]?.focus();
  else if (event.key === "End") buttons[buttons.length - 1]?.focus();
  else return;
  event.preventDefault();
});
document.addEventListener("scroll", (event) => {
  // 项目栏自动横向定位不会移动下方的卡片，也不应关闭刚打开的卡片菜单。
  if (event.target === projectFilters) return;
  if (itemContextMenu && !itemContextMenu.contains(event.target)) closeItemContextMenu({ restoreFocus: true });
}, true);
window.addEventListener("blur", closeItemContextMenu);
window.addEventListener("resize", closeItemContextMenu);
document.querySelectorAll(".filters .filter").forEach((button) => button.addEventListener("click", () => {
  setFilter(button.dataset.filter);
}));

// 剩下的排在浏览器空闲时继续，鼠标点什么都不会被卡住。
function nextIdle(fn) {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(fn, { timeout: 300 });
  else window.setTimeout(fn, 16);
}

// 骨架屏 / 「正在打开…」提示条：真内容一画出来就撤掉，让真界面露面。
// body 上的 .booting 一去掉，#appBody 就从「不占位」变回正常显示，两者不会同时出现。
function hideBootPlaceholder() {
  document.querySelector("#bootSkeleton")?.remove();
  document.querySelector("#bootTip")?.remove();
  document.body?.classList.remove("booting");
  if (typeof window.LeafMoorBoot?.done === "function") window.LeafMoorBoot.done();
}

function render() {
  // 数据或筛选切换后，旧卡片坐标不再适用于排序预览。
  if (cardDrag) finishSidepanelDrag();
  // 只要画得出东西（秒开缓存也好、真数据也好），骨架屏就完成使命了。
  hideBootPlaceholder();
  const visible = items.filter((item) => {
    // 搜索是全局的（和全屏页同一个规矩）：搜索框里有字时一律在「全部收藏」里找，
    // 不受上面那排项目筛选影响——否则在某个项目里搜一个明明存在的标题会一无所获，
    // 还以为是收藏丢了。「未读 / 已读」那一档仍然生效，它是用户自己拨过去的开关。
    if (archivedProjectIds.has(item.projectId)) return false;
    const matchesProject = !!query
      || activeProject === "all"
      || (activeProject === "unfiled" ? !item.projectId : item.projectId === activeProject);
    // 「未读」= 还没读完（未读 + 在读）；「已读」= 手动标完成的那批。
    const matchesFilter = filter === "all" || (filter === "done" ? item.status === "done" : item.status !== "done");
    if (!matchesProject || !matchesFilter) return false;
    if (!query) return true;
    let text = searchableContent.get(item);
    if (text === undefined) {
      const originalTitle = isTabPack(item) ? "" : item.aiWriting?.title?.original;
      text = [item.title, item.description, item.source, item.url, originalTitle].join(" ").toLowerCase();
      searchableContent.set(item, text);
    }
    if (text.includes(query)) return true;
    if (window.LeafMoorWritingUI?.matchesXPost(item, query)) return true;
    return isTabPack(item) && tabPackTabs(item).some((tab) => [tab?.title, tab?.url].join(" ").toLowerCase().includes(query));
  });
  // 全屏那边选了「自定义顺序」并拖过卡片 —— 侧栏用同一份顺序，两边看到的先后一致。
  if (sortMode === "custom") {
    const rank = new Map((orders[activeProject || "all"] || []).map((id, index) => [id, index]));
    visible.sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return (b.savedAt || 0) - (a.savedAt || 0);
    });
  } else if (sortMode === "source") {
    visible.sort((a, b) => (a.source || "").localeCompare(b.source || ""));
  } else if (sortMode === "oldest") {
    visible.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
  } else {
    visible.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }
  const token = ++renderToken;
  renderComplete = false;   // 这一轮还没画完，先别拿半张列表的坐标去做定位
  const packs = visible.filter(isTabPack).length;
  document.querySelector("#itemCount").textContent = packs
    ? tr("sideCountWithTabPacks", { pages: visible.length - packs, packs })
    : tr("cardCount", { n: visible.length });

  // 已经不在列表里的卡片先撤掉（删掉的收藏要立刻从界面消失）。
  const visibleIds = new Set(visible.map((item) => item.id));
  for (const [id, article] of itemMap) {
    if (!visibleIds.has(id)) { article.remove(); itemMap.delete(id); }
  }
  empty.hidden = visible.length > 0;
  // 第一批同步画出来（保证「立刻有东西看」），其余交给空闲时段续画。
  renderSlice(visible, 0, token);
  // 每次画完存一份快照进 localStorage，下次打开侧栏先拿它秒开第一屏。
  saveSlimCache();
}

// 画 [start, start + FIRST_BATCH) 这段；没画完就约下一次空闲再继续。
// token 用来作废上一次没画完的重渲染，避免两次渲染交错。
function renderSlice(visible, start, token) {
  if (token !== renderToken) return;
  const end = Math.min(start + FIRST_BATCH, visible.length);
  const pendingCards = document.createDocumentFragment();
  for (let index = start; index < end; index += 1) {
    const item = visible[index];
    let article = itemMap.get(item.id);
    const content = article && itemCardContent.get(article);
    if (!article) { article = createItem(item); itemMap.set(item.id, article); }
    else if (content?.item !== item || content.projects !== projects || content.groups !== projectGroups ||
      content.covers !== covers || content.language !== document.documentElement.lang) updateItemCard(article, item);
    const next = list.children[index];
    if (!next && article.parentNode !== list) pendingCards.append(article);
    else if (next !== article) list.insertBefore(article, next || null);
  }
  if (pendingCards.childNodes.length) list.append(pendingCards);
  syncCurrentHighlight();
  if (end < visible.length) {
    const next = () => renderSlice(visible, end, token);
    // 有定位任务在等 → 不等空闲了，下一帧接着画，让列表尽快铺完（没铺完量不准位置）。
    if (pendingLocate) nextFrame(next);
    else nextIdle(next);
    return;
  }
  finishRender(token);
}

// 整张列表画完了：这时量出来的坐标才可信，可以去做「滚到正在读那篇」了。
function finishRender(token) {
  if (token !== renderToken) return;
  renderComplete = true;
  // 注意：这里必须包一层。直接写 nextFrame(locateCurrent) 会把 rAF 的时间戳
  // 当成「第几次尝试」传进去（几万毫秒），结果第一次就走成瞬间滚动、而且不再复查。
  if (pendingLocate) nextFrame(() => locateCurrent());
}

// 高亮「正在读」的那篇，并保证它落在可视区域里（只在该视图还活着时调用）。
// 分两步：卡片已经画出来就立刻定位（快路径）；还没画到 / 列表没铺完，
// 就挂一个定位任务，等整张列表画完（finishRender）再定位。
function syncCurrentHighlight() {
  const candidate = itemMap.get(currentItemId);
  const article = candidate?.classList.contains("is-tab-pack") ? null : candidate || null;
  if (highlightedArticle !== article) {
    highlightedArticle?.classList.remove("is-current");
    highlightedArticle?.querySelector(".open-item").removeAttribute("aria-current");
    article?.classList.add("is-current");
    article?.querySelector(".open-item").setAttribute("aria-current", "page");
    highlightedArticle = article;
  }
  if (article) article.dataset.currentLabel = tr("currentReading");
}

function applyCurrentAndLocate() {
  // 当前文章变了，上一篇的延迟复查也必须作废，否则会把新定位抢回去。
  cancelCurrentLocate();
  syncCurrentHighlight();
  pendingLocate = Boolean(currentItemId);
  if (!pendingLocate) return;
  locateCurrent();
}

// 用户主动操作时，停止尚未完成的滚动，并取消延迟校正。
function cancelCurrentLocate() {
  if (pendingLocate && locatingSmoothly) window.scrollTo({ top: window.scrollY, behavior: "instant" });
  pendingLocate = false;
  locatingSmoothly = false;
  clearTimeout(locateTimer);
}

window.addEventListener("wheel", cancelCurrentLocate, { passive: true });
window.addEventListener("pointerdown", cancelCurrentLocate, { passive: true });
document.addEventListener("keydown", (event) => {
  if (!event.defaultPrevented && /^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(event.key)) cancelCurrentLocate();
});

function locateCurrent(attempt = 0) {
  if (!pendingLocate || !currentItemId) return;
  const article = itemMap.get(currentItemId);
  if (!article) {
    // 列表都画完了还没有它 → 被筛选条件挡在外面（比如筛「已读」但它还没读完），这次不定位。
    if (renderComplete) { pendingLocate = false; saveLocateDiag({ found: false, attempts: attempt }); }
    return;
  }
  if (article.classList.contains("is-tab-pack")) {
    pendingLocate = false;
    return;
  }
  // 已经在视野里先别乱跳，但不立刻宣布完成：侧栏刚展开、
  // 宽度媒体查询或封面完成布局时，卡片还可能被再挤到吸顶栏下面。
  // 延迟复查一次，如果位置变了就用瞬时滚动补正。
  if (isCardInView(article)) {
    if (attempt === 0) {
      locateTimer = setTimeout(() => {
        if (!pendingLocate) return;
        const target = itemMap.get(currentItemId);
        if (target && !isCardInView(target)) { locateCurrent(1); return; }
        pendingLocate = false;
        saveLocateDiag({ found: Boolean(target), inView: Boolean(target), scrolled: false, attempts: 0 });
      }, 320);
      return;
    }
    pendingLocate = false;
    saveLocateDiag({ found: true, inView: true, scrolled: attempt > 0, attempts: attempt });
    return;
  }
  // 初次定位用平滑滚动帮助确认方向，补滚立即到位。
  scrollCardToCenter(article, attempt === 0);
  // 侧栏刚滑出来的那一瞬间页面可能还不可滚动，这次滚动会被浏览器直接丢掉 ——
  // 表现就是「明明定位了，那篇却不在视野里」。所以隔一会儿复查：没进视野就再滚一次，
  // 最多试 3 次。
  clearTimeout(locateTimer);
  locateTimer = setTimeout(() => {
    if (!pendingLocate) return;
    const target = itemMap.get(currentItemId) || article;
    if (!isCardInView(target) && attempt < 2) { locateCurrent(attempt + 1); return; }
    pendingLocate = false;
    saveLocateDiag({
      found: true,
      inView: isCardInView(target),
      scrolled: true,
      attempts: attempt + 1,
      scrollY: Math.round(window.scrollY || 0)
    });
  }, 420);
}

// 自己算位置、自己滚。不用 scrollIntoView：侧栏里它时有失灵（滚动被丢掉、或滚偏），
// 而 window.scrollTo 是我们能自己算、也能自己验证的。
function scrollCardToCenter(article, smooth) {
  const rect = article.getBoundingClientRect();
  const viewport = window.innerHeight || 0;
  if (!viewport || !rect.height) return;
  const current = window.scrollY || window.pageYOffset || 0;
  const visibleTop = visibleTopInset();
  const visibleHeight = Math.max(0, viewport - visibleTop);
  // 目标：把卡片放到「吸顶栏以下」那块真正可见区域的中间。
  let target = current + rect.top - visibleTop - (visibleHeight - rect.height) / 2;
  // 别滚出文档范围（滚到底就停在那儿）
  const docHeight = document.documentElement?.scrollHeight || document.body?.scrollHeight || 0;
  const max = docHeight - viewport;
  if (max > 0) target = Math.min(Math.max(0, target), max);
  else target = Math.max(0, target);
  if (Math.abs(target - current) < 2) return;   // 已经在那儿了，不用滚
  locatingSmoothly = smooth && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  try {
    window.scrollTo({ top: target, behavior: locatingSmoothly ? "smooth" : "auto" });
  } catch {
    window.scrollTo(0, target);   // 老式写法兜底
  }
}

// 实时量出顶部不可见区域，多留 10px 呼吸空间，避免高亮边框贴着栏底。
function visibleTopInset() {
  const headerRect = document.querySelector("header")?.getBoundingClientRect?.();
  const measured = Number(headerRect?.bottom);
  return (Number.isFinite(measured) && measured > 0 ? measured : TOPBAR_FALLBACK_H) + LOCATE_EDGE_GAP;
}

// 卡片是不是整个都落在真正可见区域里（被吸顶栏压住不算）。
function isCardInView(article) {
  const rect = article.getBoundingClientRect();
  const viewport = window.innerHeight || 0;
  // 量不出来（还没排版）就别乱动，等下一次机会。
  if (!viewport || !rect.height) return true;
  return rect.top >= visibleTopInset() - 1 && rect.bottom <= viewport + 1;
}

// 定位到底成没成，记一笔：设置页「自检信息 → 侧栏『滚到正在读』」能看到，不用猜。
function saveLocateDiag(record) {
  try {
    panelStore.set({
      leafMoorLocateDiag: { at: Date.now(), itemId: currentItemId, viewport: window.innerHeight || 0, ...record }
    });
  } catch {}
}

function groupView(groupId) {
  if (!projectGroupViews.has(groupId)) {
    let view;
    if (!localStorageSlow) {
      try { view = JSON.parse(localStorage.getItem(PROJECT_GROUP_VIEW_PREFIX + groupId)); } catch {}
    }
    projectGroupViews.set(groupId, {
      projectId: typeof view?.projectId === "string" ? view.projectId : null,
      scrollLeft: Number.isFinite(view?.scrollLeft) && view.scrollLeft >= 0 ? view.scrollLeft : 0
    });
  }
  return projectGroupViews.get(groupId);
}

function rememberGroupView(groupId, patch) {
  const view = groupView(groupId);
  const next = { ...view, ...patch };
  if (next.projectId === view.projectId && next.scrollLeft === view.scrollLeft) return;
  projectGroupViews.set(groupId, next);
  if (localStorageSlow) return;
  try { localStorage.setItem(PROJECT_GROUP_VIEW_PREFIX + groupId, JSON.stringify(next)); } catch {}
}

function groupProjects(groupId) {
  const members = projects.filter(project => projectGroupId(project) === groupId);
  return [...members.filter(project => project.pinned), ...members.filter(project => !project.pinned)];
}

// Keep partial chips readable at both scroll edges while leaving the active chip untouched.
let projectEdgeFrame = false;
function queueProjectFilterEdges() {
  if (visibleProjectGroup === null || projectEdgeFrame) return;
  projectEdgeFrame = true;
  nextFrame(() => {
    projectEdgeFrame = false;
    const { clientWidth, scrollLeft, scrollWidth } = projectFilters;
    const grouped = visibleProjectGroup !== null && clientWidth > 20;
    let moreStart = grouped && scrollLeft > 1;
    let moreEnd = grouped && scrollWidth - scrollLeft - clientWidth > 1;
    if (moreStart || moreEnd) {
      const active = projectFilters.querySelector(".project-filter.active");
      if (active) {
        const rail = projectFilters.getBoundingClientRect();
        const chip = active.getBoundingClientRect();
        if (chip.left < rail.left + 10 && chip.right > rail.left) moreStart = false;
        if (chip.right > rail.right - 10 && chip.left < rail.right) moreEnd = false;
      }
    }
    projectFilters.toggleAttribute("data-more-start", moreStart);
    projectFilters.toggleAttribute("data-more-end", moreEnd);
  });
}

projectFilters.addEventListener("scroll", () => {
  if (railBeforeFold && projectFilters.scrollLeft !== railBeforeFold.compact) railBeforeFold = null;
  queueProjectFilterEdges();
}, { passive: true });
if (typeof ResizeObserver === "function") {
  new ResizeObserver(queueProjectFilterEdges).observe(projectFilters);
}

function activeProjectGroup() {
  if (!projectGroups.length) return null;
  const active = projectsById.get(activeProject);
  if (active) return projectGroupId(active);
  const populated = new Set(projects.map(projectGroupId));
  if (populated.has(lastProjectGroup)) return lastProjectGroup;
  return projectGroups.find(group => populated.has(group.id))?.id || "";
}

function groupJumpTarget(groupId, first) {
  const remembered = projectsById.get(groupView(groupId).projectId);
  if (remembered && projectGroupId(remembered) === groupId) return remembered;
  return first || groupProjects(groupId)[0];
}

// 收起后横栏变宽，浏览器会把超出范围的偏移压到最右端。
// 用户没有另选项目或滚动时，保存原偏移，重新打开侧栏也能回到同一处。
function projectScrollOffset() {
  const offset = projectFilters.scrollLeft;
  return railBeforeFold?.compact === offset ? railBeforeFold.expanded : offset;
}

function syncProjectNavControls() {
  const grouped = visibleProjectGroup !== null;
  if (grouped && projectNavFolded === undefined) {
    projectNavFolded = false;
    if (!localStorageSlow) {
      try { projectNavFolded = localStorage.getItem(PROJECT_NAV_FOLDED_KEY) === "1"; } catch {}
    }
  }
  const compact = grouped && projectNavFolded;
  projectNavigation.classList.toggle("is-compact", compact);
  projectNavToggle.hidden = projectGroupSwitch.hidden = !grouped;
  projectInbox.hidden = !grouped || compact;
  if (!grouped) return;

  const inInbox = activeProject === "unfiled";
  const count = projectCounts.get("unfiled") || 0;
  const inboxLabel = `${tr("inbox")} · ${count}`;
  projectInbox.toggleAttribute("data-has-items", count > 0);
  projectInbox.title = inboxLabel;
  projectInbox.setAttribute("aria-label", inboxLabel);
  projectGroupSwitch.toggleAttribute("data-has-items", count > 0);
  const name = groupsById.get(visibleProjectGroup)?.name || tr("ungrouped");
  projectInbox.classList.toggle("active", inInbox);
  projectInbox.setAttribute("aria-pressed", String(inInbox));
  setText(projectGroupSwitch.querySelector(".project-name"), name);
  projectGroupSwitch.classList.toggle("is-inbox", inInbox);
  projectGroupSwitch.toggleAttribute("data-ungrouped", !visibleProjectGroup);
  const context = inInbox ? inboxLabel : count ? `${name} · ${inboxLabel}` : name;
  projectGroupSwitch.title = compact
    ? tr("panelCompactProject", { name: context })
    : tr("panelProjectGroupAria", { name });
  projectGroupSwitch.setAttribute("aria-label", projectGroupSwitch.title);
  projectNavToggle.setAttribute("aria-expanded", String(!compact));
  projectNavToggle.title = tr(compact ? "panelExpandNav" : "panelCollapseNav");
  projectNavToggle.setAttribute("aria-label", projectNavToggle.title);
}

projectNavToggle.addEventListener("click", () => {
  if (visibleProjectGroup === null) return;
  navigationPicker?.close();
  const offset = projectFilters.scrollLeft;
  projectNavFolded = !projectNavFolded;
  if (projectNavFolded) {
    syncProjectNavControls();
    railBeforeFold = { expanded: offset, compact: projectFilters.scrollLeft };
  } else {
    const active = projectFilters.querySelector(".project-filter.active")?.getBoundingClientRect();
    const rail = projectFilters.getBoundingClientRect();
    const keepVisible = active && active.right > rail.left && active.left < rail.right;
    syncProjectNavControls();
    if (railBeforeFold?.compact === offset) projectFilters.scrollLeft = railBeforeFold.expanded;
    else if (keepVisible) ensureActiveProjectVisible();
    railBeforeFold = null;
  }
  queueProjectFilterEdges();
  if (!localStorageSlow) {
    try { localStorage.setItem(PROJECT_NAV_FOLDED_KEY, projectNavFolded ? "1" : "0"); } catch {}
  }
});

projectInbox.addEventListener("click", () => selectPanelProject("unfiled"));
projectGroupSwitch.addEventListener("click", () => {
  if (navigationPicker) {
    navigationPicker.close();
    return;
  }
  navigationPicker = openPanelProjectPicker({
    anchor: projectGroupSwitch,
    titleText: tr("panelChooseProject"),
    selected: activeProject === "unfiled" ? "" : activeProject,
    pickerScope: "navigate",
    defaultGroupId: visibleProjectGroup,
    onClose() {
      projectGroupSwitch.setAttribute("aria-expanded", "false");
      navigationPicker = null;
    },
    onPick: (id) => selectPanelProject(id),
    groupJumpTarget,
    onPickGroup(id) {
      const target = groupJumpTarget(id || "");
      if (target) selectPanelProject(target.id, { restorePosition: true });
    }
  });
  if (navigationPicker) projectGroupSwitch.setAttribute("aria-expanded", "true");
});

function renderProjectFilters({ scrollLeft = projectFilters.scrollLeft, revealActive = false, restorePosition = false } = {}) {
  const groupId = activeProjectGroup();
  const changedGroup = groupId !== visibleProjectGroup;
  if (changedGroup) {
    if (visibleProjectGroup !== null && projectFilters.clientWidth) {
      rememberGroupView(visibleProjectGroup, { scrollLeft: projectScrollOffset() });
    }
    railBeforeFold = null;
    visibleProjectGroup = groupId;
    const view = groupId === null ? null : groupView(groupId);
    scrollLeft = view?.scrollLeft ?? savedProjectScrollLeft ?? 0;
    // Returning to a group keeps its viewport. An explicit project selection or reading navigation reveals the target.
    revealActive = !restorePosition || view?.projectId !== activeProject;
  }

  const grouped = groupId !== null;
  projectNavigation.classList.toggle("has-groups", grouped);
  if (grouped) {
    if (activeProject !== "unfiled") rememberGroupView(groupId, { projectId: activeProject });
    if (lastProjectGroup !== groupId) {
      lastProjectGroup = groupId;
      if (!localStorageSlow) {
        try { localStorage.setItem(LAST_PROJECT_GROUP_KEY, groupId); } catch {}
      }
    }
  } else {
    navigationPicker?.close();
    projectFilters.removeAttribute("data-more-start");
    projectFilters.removeAttribute("data-more-end");
  }

  if (countedItems !== items) {
    countedItems = items;
    projectCounts = new Map();
    for (const item of items) {
      const id = item.projectId || "unfiled";
      projectCounts.set(id, (projectCounts.get(id) || 0) + 1);
    }
  }
  syncProjectNavControls();
  const container = projectFilters;
  const existing = new Map([...container.children].map(button => [button.dataset.project, button]));
  const visibleProjects = grouped ? groupProjects(groupId) : projects;
  const choices = [
    ...(grouped ? [] : [{ id: "unfiled", name: tr("inbox"), count: projectCounts.get("unfiled") || 0 }]),
    ...visibleProjects.map(({ id, name }) => ({ id, name, count: projectCounts.get(id) || 0 }))
  ];
  choices.forEach((choice, index) => {
    let button = existing.get(choice.id);
    existing.delete(choice.id);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "project-filter";
      button.dataset.project = choice.id;
      const name = document.createElement("span");
      name.className = "project-name";
      button.append(name, document.createElement("strong"));
      button.addEventListener("click", () => selectPanelProject(choice.id));
    }
    const selected = activeProject === choice.id;
    button.classList.toggle("active", selected);
    if (button.getAttribute("aria-pressed") !== String(selected)) button.setAttribute("aria-pressed", String(selected));
    setText(button.firstElementChild, choice.name);
    setOverflowTitle(button.firstElementChild, choice.name);
    setText(button.lastElementChild, choice.count);
    if (container.children[index] !== button) container.insertBefore(button, container.children[index] || null);
  });
  for (const button of existing.values()) button.remove();
  // 更新计数与项目按钮时保留横向位置，只有切换项目才定位选中的按钮。
  container.scrollLeft = scrollLeft;
  if (revealActive) {
    railBeforeFold = null;
    nextFrame(ensureActiveProjectVisible);
  } else if (changedGroup && grouped && projectNavFolded && scrollLeft > container.scrollLeft) {
    railBeforeFold = { expanded: scrollLeft, compact: container.scrollLeft };
  }
  queueProjectFilterEdges();
}

function ensureActiveProjectVisible() {
  const container = projectFilters;
  if (container.classList.contains("is-dragging")) return;
  const active = container.querySelector(".project-filter.active");
  const { clientWidth, scrollWidth, scrollLeft } = container;
  if (!active || !clientWidth || scrollWidth <= clientWidth) return;
  const { left } = container.getBoundingClientRect();
  const right = left + clientWidth;
  const button = active.getBoundingClientRect();
  if (button.left >= left && button.right <= right) return;
  const centerOffset = (button.left + button.right - left - right) / 2;
  container.scrollLeft = Math.max(0, Math.min(scrollWidth - clientWidth, scrollLeft + centerOffset));
}

// 鼠标停在项目栏内时，上下滚轮用来横向浏览项目；到达两端后继续滚动收藏列表。
projectFilters.addEventListener("wheel", (event) => {
  if (!event.cancelable || event.ctrlKey || event.shiftKey) return;
  const { deltaMode, deltaX, deltaY } = event;
  if (deltaX || !deltaY) return;

  const container = event.currentTarget;
  const { clientWidth, scrollWidth, scrollLeft } = container;
  if (scrollWidth <= clientWidth) return;

  let distance = deltaY;
  if (deltaMode === WheelEvent.DOM_DELTA_LINE) distance *= 16;
  else if (deltaMode === WheelEvent.DOM_DELTA_PAGE) distance *= clientWidth;
  const next = Math.max(0, Math.min(scrollWidth - clientWidth, scrollLeft + distance));
  if (next === scrollLeft) return;

  event.preventDefault();
  container.scrollLeft = next;
}, { passive: false });

let projectDrag = null;
projectFilters.addEventListener("pointerdown", (event) => {
  if (event.pointerType !== "mouse" || event.button !== 0 || projectFilters.scrollWidth <= projectFilters.clientWidth) return;
  projectDrag = { pointerId: event.pointerId, lastX: event.clientX, started: false };
});

projectFilters.addEventListener("pointermove", (event) => {
  if (projectDrag?.pointerId !== event.pointerId) return;
  if (!(event.buttons & 1)) {
    endProjectDrag(event);
    return;
  }
  const distance = projectDrag.lastX - event.clientX;
  if (!projectDrag.started) {
    if (Math.abs(distance) < 6) return;
    // 过阈值才捕获指针，让拖动结束时的点击落在项目栏上。
    projectFilters.setPointerCapture(event.pointerId);
    projectDrag.started = true;
    projectFilters.classList.add("is-dragging");
  }
  projectFilters.scrollLeft += distance;
  projectDrag.lastX = event.clientX;
});

function endProjectDrag(event) {
  if (projectDrag?.pointerId !== event.pointerId) return;
  const { started } = projectDrag;
  projectDrag = null;
  projectFilters.classList.remove("is-dragging");
  if (started) saveProjectScrollPosition();
}

for (const type of ["pointerup", "pointercancel", "lostpointercapture", "pointerleave"]) {
  projectFilters.addEventListener(type, endProjectDrag);
}

function saveProjectScrollPosition() {
  // 项目还没加载时，不能把临时空栏的位置写回。
  if (savedProjectScrollLeft === undefined || !projectFilters.clientWidth) return;
  const scrollLeft = projectScrollOffset();
  if (visibleProjectGroup !== null) {
    rememberGroupView(visibleProjectGroup, { scrollLeft });
    return;
  }
  if (scrollLeft === savedProjectScrollLeft) return;
  savedProjectScrollLeft = scrollLeft;
  panelStore.set({ [PROJECT_SCROLL_KEY]: scrollLeft }).catch(() => {
    if (savedProjectScrollLeft === scrollLeft) savedProjectScrollLeft = null;
  });
}

projectFilters.addEventListener("scrollend", () => {
  if (!projectDrag?.started) saveProjectScrollPosition();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveProjectScrollPosition();
});
window.addEventListener("pagehide", saveProjectScrollPosition);

function normalizeProject(projectId) {
  if (projectId === "unfiled") return "unfiled";
  // 「全部项目」只属于全屏图板总览；侧栏没有这个范围，收到 all 或失效项目时
  // 回到「等待整理」，保证始终有一个真实可见的目录处于选中状态。
  return projectsById.has(projectId) ? projectId : "unfiled";
}

// 旧收藏只有 read 布尔、没有 status：按 read 推导成三档之一，兼容已有数据。
// doneAt（标为已读的时刻）由全屏界面负责补写并落盘，这里只保证内存里读得到，不重复写存储。
function normalizeItems(list) {
  return (list || []).map((it) => {
    if (!it) return it;
    const status = isTabPack(it) ? "unread" : it.status || (it.read ? "done" : "unread");
    const description = globalThis.LeafMoorWriting?.description?.(it);
    return { ...it, ...(description === undefined ? {} : { description }), status, doneAt: status === "done" ? Number(it.doneAt) || null : null };
  });
}

// ── 封面取值 ────────────────────────────────────────────────
// item.image 里存的可能是三种东西：
//   ① 远程图片网址（自动抓取的）——直接用
//   ② local://<收藏id> —— 用户上传的封面，本体在 COVERS_KEY 那个键里，按 id 取
//   ③ data: 开头的老数据（封面搬家功能上线前存的）——兼容直接用
function resolveImage(item) {
  const image = item?.image;
  if (typeof image !== "string" || !image) return "";
  if (image.startsWith("local://")) return covers[image.slice(8)] || "";
  return image;
}

// The worker migrates the latest records in the same queue as ordinary edits.
async function migrateLegacyCovers(rawItems) {
  if (!rawItems?.some(item => item?.image?.startsWith?.("data:"))) return null;
  try {
    const result = await chrome.runtime.sendMessage({ type: "MIGRATE_COLLECTION" });
    if (!result?.ok) return null;
    const stored = await panelStore.get([STORAGE_KEY, COVERS_KEY]);
    covers = stored[COVERS_KEY] || {};
    return stored[STORAGE_KEY] || [];
  } catch { return null; }
}

// ── 秒开缓存 ────────────────────────────────────────────────
// 收藏列表（不含封面本体，那在 COVERS_KEY 里）的快照存本页 localStorage。
// 侧栏每次重新画完都存一份，下次打开先拿它画第一屏。
// 写快照是给「下一次打开」用的，不急——推迟到下一轮事件循环再写，
// 这样它永远不会挡住眼前的这一次绘制。
function saveSlimCache() {
  if (localStorageSlow) return;
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    try {
      const json = JSON.stringify(items.filter((item) => !archivedProjectIds.has(item.projectId)).slice(0, CACHE_PREVIEW_LIMIT));
      if (json.length < 2000000) localStorage.setItem(CACHE_KEY, json);
      else localStorage.removeItem(CACHE_KEY);
    } catch { /* localStorage 用不了就算了，不影响正常功能 */ }
  }, 300);
}
function readSlimCache() {
  if (localStorageSlow) return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 缩略图：卡片 DOM 是复用的，用户自己换/移除封面后要能同步刷新。
function applyThumb(article, item) {
  const thumb = article.querySelector(".thumb");
  if (!thumb) return;
  // 占位（LeafMoor Logo）是模板自带的，封面图插在它上面盖住；没有封面就只留占位。
  const current = thumb.querySelector("img.thumb-img");
  const src = resolveImage(item);
  if (src) {
    if (current && current.getAttribute("src") === src) return;
    const image = document.createElement("img");
    image.className = "thumb-img";
    // 小红书等站点的图片 CDN 会拒绝带 chrome-extension:// Referer 的请求（403），
    // 明确声明「不发 Referer」它们才会正常返回图片。
    image.referrerPolicy = "no-referrer";
    image.src = src;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => {
      const fallback = nextCoverFallback(image.src);
      if (fallback) image.src = fallback;
      // 降级链走完仍拿不到图：移掉坏图，露出底下的 Logo 占位。
      else image.remove();
    });
    if (current) current.replaceWith(image);
    else thumb.prepend(image);
  } else if (current) {
    current.remove();
  }
}

function createItem(item) {
  const fragment = template.content.cloneNode(true);
  const article = fragment.querySelector(".item");
  article.dataset.id = item.id;
  article.draggable = true;
  fragment.querySelector("time").textContent = formatTime(item.savedAt);
  const favicon = fragment.querySelector(".meta img");
  favicon.addEventListener("error", () => { favicon.hidden = true; });
  updateItemCard(article, item);
  return article;
}

function showTabPackProject(select, projectId, expanded) {
  const inbox = { id: "", name: tr("inbox") };
  const current = projects.find(({ id }) => id === projectId) || inbox;
  const choices = expanded ? [inbox, ...projects] : [current];
  if (select.options.length !== choices.length || choices.some(({ id }, index) => select.options[index].value !== id)) {
    select.replaceChildren(...choices.map(({ name, id }) => new Option(name, id)));
  } else {
    choices.forEach(({ name }, index) => setText(select.options[index], name));
  }
  if (select.value !== current.id) select.value = current.id;
}

function updateItemCard(article, item) {
  itemCardContent.set(article, { item, projects, covers, groups: projectGroups, language: document.documentElement.lang });
  const pack = isTabPack(item);
  const projectButton = article.querySelector(".item-project");
  projectButton.hidden = pack;
  if (!pack) {
    const name = projectName(item.projectId);
    setText(projectButton.querySelector("span"), name);
    projectButton.title = tr("changePageProject", { name });
    projectButton.setAttribute("aria-label", projectButton.title);
  }
  const wasPack = article.classList.contains("is-tab-pack");
  article.classList.toggle("is-read", !pack && item.status === "done");
  article.classList.toggle("is-reading", !pack && item.status === "reading");
  const readToggle = article.querySelector(".read-toggle");
  const favicon = article.querySelector(".meta img");
  if (pack || wasPack) {
    article.classList.toggle("is-tab-pack", pack);
    article.querySelector(".tab-pack-thumb").hidden = !pack;
    article.querySelector(".tab-pack-actions").hidden = !pack;
    const edit = article.querySelector(".edit");
    edit.title = tr(pack ? "renameTabPack" : "editItemAria");
    edit.setAttribute("aria-label", edit.title);
    const remove = article.querySelector(".delete");
    remove.title = tr(pack ? "deleteTabPack" : "deleteSave");
    remove.setAttribute("aria-label", remove.title);
    readToggle.hidden = pack;
  }
  if (pack) {
    setText(article.querySelector(".restore-tab-pack"), tr("restoreTabPack"));
    setText(article.querySelector(".view-tab-pack"), tr("viewTabPack"));
    const select = article.querySelector("select.tab-pack-project");
    const button = article.querySelector(".tab-pack-group-project");
    select.hidden = Boolean(projectGroups.length);
    button.hidden = !select.hidden;
    if (select.hidden) {
      const name = projectName(item.projectId);
      setText(button.firstElementChild, name);
      button.title = tr("changePageProject", { name });
      button.setAttribute("aria-label", button.title);
    } else {
      select.setAttribute("aria-label", tr("projectMembership"));
      showTabPackProject(select, item.projectId, select === document.activeElement);
    }
  }
  if (!pack) {
    readToggle.classList.toggle("is-on", item.status === "done");
    setText(readToggle, readToggleLabel(item.status));
    readToggle.setAttribute("aria-label", readToggleLabel(item.status));
    if (readToggle.hasAttribute("title")) readToggle.removeAttribute("title");
  }
  // 卡片 DOM 是复用的，不同步的话改完标题/摘要会一直显示旧文字。
  setText(article.querySelector("h2"), item.title || (pack ? tr("tabPack") : ""));
  setText(article.querySelector(".description"), pack ? "" : window.LeafMoorWritingUI?.xPostPreview(item) || item.description);
  updateQuickWritingActions(article, item);
  setText(article.querySelector(".source"), pack ? tr("tabPackCardCount", { n: tabPackTabs(item).length }) : item.source);
  const faviconSource = pack ? "" : item.favicon || "";
  if ((favicon.getAttribute("src") || "") !== faviconSource) {
    favicon.hidden = !faviconSource;
    if (faviconSource) favicon.src = faviconSource;
    else favicon.removeAttribute("src");
  }
  const link = article.querySelector(".open-item");
  if (pack) {
    link.removeAttribute("href");
    link.removeAttribute("title");
  } else {
    const target = safeTarget(item.url) || "#";
    if (link.getAttribute("href") !== target) link.href = target;
    if (wasPack) link.title = tr("openInNewTab");
    applyThumb(article, item);
  }
}

// 只在文字真的变了时才写 DOM —— 避免每次重渲染都惊动浏览器重新排版。
function setText(element, value) {
  if (!element) return;
  const next = value == null ? "" : String(value);
  if (element.textContent !== next) element.textContent = next;
}

// ── 编辑收藏的标题 / 摘要 ──────────────────────────────────
// 自动抓取难免有偏差（标题带站名、摘要抓成导航文字），所以允许用户自己改。
// 改过的会被标记为 titleEdited / descriptionEdited，
// 之后再次收藏同一网址时，后台不会再拿自动抓取的结果覆盖掉用户手写的版本。
const NO_SUMMARY = "暂无摘要";
const IS_EMPTY_SUMMARY = /^\s*(暂无摘要|No summary)?\s*$/i;

async function editItem(item, { openWriting = false } = {}) {
  const generation = collectionGeneration;
  try {
    await ensureDialogLoaded();
  } catch {
    status.textContent = tr("dialogLoadFailed");
    return;
  }
  const pack = isTabPack(item);
  const originalCover = pack ? "" : resolveImage(item);
  const fields = [{ name: "title", label: tr("title"), value: item.title, maxLength: 200 }];
  if (!pack) fields.push({
    name: "description",
    label: tr("summary"),
    value: IS_EMPTY_SUMMARY.test(item.description) ? "" : item.description,
    placeholder: tr("summaryPlaceholder"),
    multiline: true,
    maxLength: 500
  });
  let editor;
  let editorSaved = false;
  const result = await LeafMoorDialog.prompt({
    title: tr(pack ? "renameTabPack" : "editItem"),
    focusFirstField: pack,
    message: !pack && IS_EMPTY_SUMMARY.test(item.description) ? tr("missingSummaryHint") : "",
    // 封面：可以自己上传一张本地图片（自动压缩后保存），也可以移除。
    cover: pack ? undefined : { name: "cover", label: tr("cover"), value: originalCover },
    fields,
    renderExtra: pack ? undefined : (mount, context) => {
      editor = window.LeafMoorWritingUI?.renderEditor(mount, context, item, fields, Boolean(safeTarget(item.url)), generation,
        { openWriting, ready: aiWritingState?.ready, visionReady: aiWritingState?.visionReady });
    },
    onSubmit(values) {
      return editor?.save(values, originalCover)?.then(saved => (editorSaved = saved?.success === true));
    },
    confirmText: tr("save")
  });
  if (!result?.ok) return;
  if (editorSaved) { status.textContent = tr("changesSaved"); return; }

  const values = result.values || {};
  const patch = {};
  const nextTitle = (values.title ?? "").trim();
  if (nextTitle && nextTitle !== String(fields[0].value ?? "").trim()) {
    patch.title = nextTitle;
    patch.titleEdited = true;
  }
  if (!pack) {
    const nextDescription = (values.description ?? fields[1].value ?? "").trim();
    if (nextDescription !== String(fields[1].value ?? "").trim()) {
      patch.description = nextDescription || NO_SUMMARY;
      patch.descriptionEdited = true;
    }
  }
  const cover = !pack && typeof values.cover === "string" && values.cover !== originalCover ? values.cover : undefined;
  if (!Object.keys(patch).length && cover === undefined) return;
  await commitItemMutation("update", [item.id], patch, cover);
}

async function restoreTabPack(item) {
  if (restoringTabPack) return;
  restoringTabPack = true;
  try {
    const windowId = await windowIdReady;
    if (!Number.isInteger(windowId)) throw new Error("No window available");
    const result = await chrome.runtime.sendMessage({ type: "RESTORE_TAB_PACK", id: item.id, windowId });
    status.textContent = result?.ok ? tr("restoreTabPackResult", result) : tr("restoreTabPackFailed");
  } catch {
    status.textContent = tr("restoreTabPackFailed");
  } finally {
    restoringTabPack = false;
  }
}

async function openItem(item) {
  const target = safeTarget(item.url);
  if (!target) {
    status.textContent = tr("invalidItemUrl");
    return;
  }
  const openTab = await globalThis.LeafMoorTabs.findOpen(target);
  if (openTab && await globalThis.LeafMoorTabs.activate(openTab)) {
    if (autoMarkRead && item.status === "unread") await updateItem(item.id, { status: "reading" });
    // 如果命中的页面在另一个窗口，也让 LeafMoor 侧栏跟到那个窗口。
    if (openTab.windowId != null && typeof chrome.sidePanel?.open === "function") {
      await chrome.sidePanel.open({ windowId: openTab.windowId }).catch(() => null);
    }
    return;
  }
  // 侧栏依附在用户正在浏览的网页旁边，普通点击不能把那个网页覆盖掉。
  // 没有可复用页面时，在当前窗口创建一个新的前台标签页。
  try {
    await chrome.tabs.create({ url: target, active: true });
  } catch {
    status.textContent = tr("invalidItemUrl");
    return;
  }
  // 打开未读的那篇会自动标记为「在读」（读完再由用户手动点按钮标成已完成）。
  if (autoMarkRead && item.status === "unread") await updateItem(item.id, { status: "reading" });
}

function safeTarget(url) {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) ? String(url).trim() : "";
  } catch {
    return "";
  }
}

async function commitItemMutation(operation, ids, patch = {}, cover, expectedMove) {
  const revision = collectionRevision;
  const targets = new Set(ids);
  try {
    const response = await chrome.runtime.sendMessage({
      type: "MUTATE_ITEMS", operation, ids: [...targets], patch, cover, ...(expectedMove && { expectedMove })
    });
    if (expectedMove && !response?.ok) {
      return { ok: false, error: tr(response?.error === "moveSelectionChanged" ? "moveSelectionChanged" : "operationFailed") };
    }
    if (!response?.ok) throw new Error(response?.error || "Item write failed");
    // The storage notification normally updates the view. Apply the local delta when it has not arrived yet.
    if (collectionRevision === revision && response.affected) {
      if (operation === "delete") {
        items = items.filter(item => !targets.has(item.id));
        for (const id of targets) delete covers[id];
      } else {
        items = items.map(item => {
          if (!targets.has(item.id)) return item;
          const updated = { ...item, ...patch };
          if (patch.status) {
            updated.read = patch.status === "done";
            updated.doneAt = updated.read ? (item.status === "done" && item.doneAt || response.doneAt) : null;
          }
          if (cover !== undefined) {
            if (cover) covers[item.id] = cover;
            else delete covers[item.id];
            updated.image = cover ? `local://${item.id}` : "";
            updated.imageEdited = true;
          }
          return updated;
        });
      }
      render();
      renderProjectFilters();
      if (currentItem?.url) syncCurrentTabItem(currentItem.url, { followProject: false });
    }
    return response;
  } catch {
    status.textContent = tr("operationFailed");
    return null;
  }
}

async function updateItem(id, patch) {
  return Boolean((await commitItemMutation("update", [id], patch))?.affected);
}

async function deleteItem(id) {
  const target = items.find((entry) => entry.id === id);
  if (!target) return;
  // 删除是没法撤销的，删之前一定问一句（弹窗组件是 defer 加载的，
  // 万一还没就绪就直接删，别把删除卡死）。
  const pack = target.kind === "tabs";
  const raw = (target.title || "").trim() || tr(pack ? "tabPack" : "itemFallback");
  const title = raw.length > 26 ? `${raw.slice(0, 26)}…` : raw;
  try { await ensureDialogLoaded(); }
  catch { status.textContent = tr("operationFailed"); return; }
  const confirmed = await window.LeafMoorDialog.confirm({
    tone: "danger", title: tr("deleteItemTitle", { title }),
    message: tr("deleteCannotUndo"), confirmText: tr("delete")
  });
  if (!confirmed) return;
  if (await commitItemMutation("delete", [id]) && pack) status.textContent = tr("tabPackDeleted");
}

const savedDateFormatters = new Map();
function formatTime(timestamp) {
  const days = Math.floor((Date.now() - timestamp) / 86400000);
  if (days < 1) return tr("today");
  if (days < 30) return tr("daysAgo", { n: days });
  const language = document.documentElement.lang === "en" ? "en" : "zh-CN";
  if (!savedDateFormatters.has(language)) {
    savedDateFormatters.set(language, new Intl.DateTimeFormat(language, { month: "short", day: "numeric" }));
  }
  return savedDateFormatters.get(language).format(timestamp);
}

// YouTube 的最大分辨率封面（maxresdefault）对部分视频并不存在，
// 加载失败时逐级降级，而不是让卡片/预览留下空白。
const COVER_CHAIN = ["maxresdefault.jpg", "hq720.jpg", "hqdefault.jpg", "mqdefault.jpg"];
function nextCoverFallback(currentSrc) {
  let url;
  try {
    url = new URL(currentSrc);
  } catch {
    return "";
  }
  const matched = /^\/vi\/([^/]+)\/([^/]+\.jpg)$/.exec(url.pathname);
  if (!matched || url.hostname !== "i.ytimg.com") return "";
  const index = COVER_CHAIN.indexOf(matched[2]);
  if (index === -1) return "";
  const next = COVER_CHAIN[index + 1];
  if (!next) return "";
  url.pathname = `/vi/${matched[1]}/${next}`;
  url.search = "";
  return url.href;
}

// 没抓到封面（或封面加载不出来）时，缩略图区域继续显示 LeafMoor 的 Logo。
function resetCurrentThumb() {
  const thumb = document.querySelector("#currentThumb");
  thumb.style.backgroundImage = "";
  thumb.classList.remove("has-cover");
}

function setCurrentThumb(src) {
  const thumb = document.querySelector("#currentThumb");
  const probe = new Image();
  // 先悄悄试加载：确认拿得到图才盖到缩略图上，拿不到就让 Logo 继续兜底。
  probe.addEventListener("load", () => {
    thumb.style.backgroundImage = `url("${src.replace(/"/g, "%22")}")`;
    thumb.classList.add("has-cover");
  });
  probe.addEventListener("error", () => {
    const fallback = nextCoverFallback(src);
    if (fallback) setCurrentThumb(fallback);
    else resetCurrentThumb();
  });
  probe.src = src;
}
