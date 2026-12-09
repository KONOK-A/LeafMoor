const libraryStore = globalThis.LeafMoorStorage?.local ?? chrome.storage.local;
const STORAGE_KEY = "leafMoorItems";
const COLLECTION_GENERATION_KEY = "leafMoorCollectionGeneration";
const PROJECTS_KEY = "leafMoorProjects";
const GROUPS_KEY = "leafMoorProjectGroups";
const RECENT_PROJECTS_KEY = "leafMoorRecentProjectIds";
const UNGROUPED_COLLAPSED_KEY = "leafMoorUngroupedCollapsed";
const ACTIVE_PROJECT_KEY = "leafMoorActiveProject";
const SETTINGS_KEY = "leafMoorSettings";
// 全屏与侧栏共享的「当前正在读哪篇」标记：任意一方点开文章都写它，
// 另一方据此高亮 + 滚动定位，保证两个视图的阅读位置一致。
const CURRENT_ITEM_KEY = "leafMoorCurrentItem";
// 全屏与侧栏共享的「当前筛到哪一档」（全部 / 未读 / 已读）：
// 一边切换筛选，另一边跟着切——不用两边各点一次。
const FILTER_KEY = "leafMoorFilter";
const FILTER_CHOSEN_KEY = "leafMoorFilterChosen";
const DEFAULT_FILTER = "unread";
// 「自定义顺序」：用户在一个项目里拖出来的阅读顺序。
// 结构是 { 范围: [收藏 id, ...] }，范围是 "all" / "unfiled" / 某个项目 id——
// 每个项目各自记一份，互不干扰。
const ORDER_KEY = "leafMoorOrder";
// 用户自己上传的封面（体积大）：单独放一个键，不和收藏列表混在一个数组里。
// 否则每次读写列表都要「连图一起搬」，数据攒多了哪个页面打开都会卡很久。
const COVERS_KEY = "leafMoorCovers";
// 图钉图标：菜单里的「置顶 / 取消置顶」和列表上的置顶角标共用这一个形状。
// 路径是「实心」画法（Material 的 push_pin），因为角标只有十几像素——
// 描边款在这个尺寸下会糊成一团黑，根本看不出是图钉。用实心 + currentColor 填充，
// 小到 11px 也还认得出「钉子 + 针」的轮廓。
// ⚠️ 放在文件最上面的常量区：renderProjects() 在页面初始化时就会用到它，
// 声明在下面会踩到 const 的暂时性死区，整个页面直接白屏。
const PIN_FILL_PATH = "M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z";
let items = [];
let collectionRevision = 0;
let collectionGeneration = 0;
let projects = [];
let projectGroups = [];
let followedGroupId = null;
let recentProjectIds = [];
let movePicker = null;
let refreshNewProjectGroups = null;
let projectContents = new Map();
let ungroupedCollapsed = false;
let indexedProjects = null;
let projectsById = new Map();
let filter = DEFAULT_FILTER;
let query = "";
let sort = "newest";
let orders = {};
let activeProject = "all";
// 首页用品牌 slogan；用户明确进入某个导航范围后，标签页改成对应范围名称。
let pageTitleMode = "home";
let autoMarkRead = true;
// 视图：全部项目 = 图板（一个类目一张），待整理 / 某个项目 = 卡片列表。
// 不再提供手动切换——图板只在「全部项目」总览下有意义，钻进某个项目就是卡片。
let libraryTabId = null;
let libraryWindowId = null;
let settingsReturnScroll;
const cardMap = new Map();
const cardContent = new WeakMap();
const searchableContent = new WeakMap();
let cardProjects = null;
// 完整收藏库也可能累积到上千条。第一屏同步画 48 张（桌面宽屏也足够覆盖数屏），
// 其余分批排进空闲时间，避免一次 render() 长时间占住主线程。
const LIBRARY_RENDER_BATCH = 48;
let libraryRenderToken = 0;
let dragPreview = null;
// 当前这次拖拽的全部状态（null = 现在没在拖）。卡片视图和图板视图共用同一套逻辑，
// 区别只有「拖的是什么、松手后写到哪儿」，都记在这个对象里：
//   container / selector / idAttr —— 在哪个容器里拖哪些元素、元素的 id 记在哪个 data 属性上
//   id —— 正在拖的这个的 id
//   layout —— 拖动开始那一刻拍的布局快照（整段拖动都用它，绝不重新读真实位置）
//   slot —— 当前算出的插入位置（用来判断要不要重排，避免抖动）
let drag = null;
let dragHomeFrame = null;   // 原位置留下的那个空虚线框（绝对定位浮层，不占格子）
let selectMode = false;
let selectionContextRevision = 0;
let restoringTabPacks = false;
let fillingXPosts = false;
const selectedIds = new Set();
let visibleItems = [];
let visibleItemIds = new Set();
let renamingId = null;        // 正在改名的项目 id（null = 当前没有在改名）
let renameDraft = "";         // 改名输入框里的内容，重渲染时不会丢
let renameFocusPending = false;
let menuTrigger = null;
let menuPosition = null;
let folderMenu = null;        // 项目的「更多 / 右键」菜单
let folderPress = null;
let draggingGroup = false;
let folderDrop = null;
let folderDragId = null;      // 正在拖拽排序的项目 id（null = 当前没在拖）
let currentItemId = null;
let readingRevision = 0;
let highlightedCard = null;
// 从侧栏展开全屏时，等目标卡片真正分批渲染出来后再滚过去；普通打开首页不定位。
let initialLocateItemId = null;
let covers = {};              // 用户上传的封面：{ 收藏 id: dataURL }（与 COVERS_KEY 对应）
let folderDragPreview = null; // 跟着光标走的拖拽影像（行本身是透明的，要做一份实体化的）
let folderDropLine = null;    // 列表里那条「会插到这里」的指示线
let folderDragBlocked = false; // 这次按下是从「改名输入框 / ⋯ 按钮」上开始的，不能当拖拽

const grid = document.querySelector("#cardGrid");
const libraryContextTip = document.querySelector("#libraryContextTip");
const bulkContextTip = document.querySelector("#bulkContextTip");
const contextHints = window.LeafMoorContextHints;
const boardGrid = document.querySelector("#boardGrid");
const createProjectButton = document.querySelector(".board-create");
const empty = document.querySelector("#emptyState");
const countText = document.querySelector("#countText");
const collectionTitle = document.querySelector("#collectionTitle");
const heading = collectionTitle.closest(".collection-heading");
const landscapes = ["beacon", "viaduct", "peaks", "sails", "cabin", "balloons"];
const collectionBar = document.querySelector(".collection-bar");
const readingSpot = document.querySelector("#readingSpot");
const readingMore = readingSpot.querySelector(".reading-more");
const restoreReading = document.querySelector("#restoreReading");
let readingItem = null;
let collapsedReadingId = null;
let readingImageSource = "";
if (/Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform)) {
  document.querySelector(".search kbd").textContent = "⌘ K";
}
const template = document.querySelector("#cardTemplate");
const boardTemplate = document.querySelector("#boardTemplate");
const searchInput = document.querySelector("#searchInput");
const searchClear = document.querySelector("#searchClear");
const sortSelect = document.querySelector("#sortSelect");
const toast = document.querySelector("#toast");
const itemDetails = document.querySelector("#itemDetails");
const detailVideoNotes = document.querySelector("#detailVideoNotes");
let detailItemId = null;
let openingClick = null;
const aiReview = window.LeafMoorAIReview;
const aiReviewEntry = document.querySelector("#openAIReview");
const aiReviewDialog = document.querySelector("#aiReviewDialog");
const aiReviewTitle = document.querySelector("#aiReviewTitle");
const aiReviewClose = document.querySelector("#closeAIReview");
const aiReviewContent = document.querySelector("#aiReviewContent");
const aiReviewStatus = document.querySelector("#aiReviewStatus");
const aiReviewPending = document.querySelector("#aiReviewPending");
const aiReviewHistory = document.querySelector("#aiReviewHistory");
const aiReviewPreviewButton = document.querySelector("#aiPreviewMoves");
const aiReviewSelectButton = document.querySelector("#aiSelectPages");
const aiReviewRunning = document.querySelector("#aiReviewRunning");
const aiAllRecords = document.querySelector("#aiAllRecords");
const aiReviewSettings = document.querySelector("#aiReviewSettings");
let reviewItemId = null;
const RECORD_PAGE_SIZE = 40;
const recordLimits = new Map();
let receiptItems;
let hasReceipts = false;
let aiItemStates = new Map();
let classificationProjects;
let canClassify = false;
const aiCallbacks = {
  get canClassify() {
    if (classificationProjects !== projects) {
      classificationProjects = projects;
      canClassify = projects.some(project => !project.archived && project.aiEligible !== false);
    }
    return canClassify;
  },
  openSettings: openAISettings,
  openRecord: itemId => openAIReview("", "auto", itemId),
  details: itemId => openAIReview("", "auto", itemId),
  retry: (jobId, itemId) => runAIReviewAction("AI_RETRY", { jobId, itemId }),
  undo: (batchId, itemId, jobId) => runAIReviewAction("AI_UNDO_QUICK_WRITE", { batchId, itemId, jobId })
};
const aiWritingActivity = document.querySelector("#aiWritingActivity");
const aiWritingProgress = document.querySelector("#aiWritingProgress");
const aiWritingMessage = document.querySelector("#aiWritingMessage");
const aiWritingNotice = aiReview?.writingNotice(aiWritingActivity, aiWritingProgress, aiWritingMessage, aiReviewEntry, aiCallbacks);
const aiWritingEnqueue = document.querySelector("#bulkAIWrite");
const bulkRefreshButton = document.querySelector("#bulkRefresh");
const fillXPostsButton = document.querySelector("#bulkFillXPost");
let aiState = null;
let aiReviewSession = null;
let reviewTimer;
let aiRefreshInFlight = false;
let aiRefreshPending = false;
let aiReviewMode = "pending";
let aiMovePreview = [];
const aiProjectChoices = new Map();
let aiBusy = false;
let aiWritingBusy = false;
let cancelWritingConfirmation = null;
const tr = (key, vars) => {
  if (window.LeafMoorI18n?.t) return window.LeafMoorI18n.t(key, vars);
  const fallback = {
    deleteProject: "删除项目", deleteProjectTitle: "删除项目「{name}」？", deleteProjectItems: "项目和里面的 {n} 篇网页会一起删除，且无法恢复。", deleteEmptyProject: "这是个空项目，删除后无法恢复。", projectDeletedWithItems: "已删除「{name}」及里面的 {n} 篇网页", projectDeleted: "已删除项目「{name}」",
    archive: "归档", archiveProject: "归档项目", restoreProject: "恢复项目", projectArchived: "已归档，随时可在「归档」里恢复", projectRestored: "项目和内容已恢复",
    noInbox: "暂时清空了", searchCount: "找到 {count} 篇 · {unfinished} 篇未读",
    scopedCount: "{count} 篇网页 · {unfinished} 篇未读", noMatches: "没找到匹配的网页",
    noMatchesHint: "换个关键词，或切换上面的阅读状态筛选。", quiet: "这里还很安静",
    quietHint: "逛到好网页时，点浏览器工具栏的 LeafMoor 图标就能收进来。",
    noBoard: "没找到匹配的项目", noBoardHint: "换个关键词，或切换上面的阅读状态筛选。",
    boardCount: "{groups} 个项目 · {total} 篇网页 · {unfinished} 篇未读", notFinished: "未读",
    slogan: "让灵感靠岸。", inbox: "等待整理", allProjectsOverview: "全部项目",
    searchResults: "搜索结果", archiveSearchResults: "归档里的结果",
    openInNewWindow: "在新窗口打开", openingNewWindow: "正在新窗口打开 {n} 篇…",
    openedNewWindow: "已在新窗口打开 {n} 篇", newWindowOpenFailed: "新窗口打开失败，请重试",
    noValidPages: "选中的内容里没有能打开的网页",
    customSortEnabled: "已切到「自定义顺序」，顺序已保存",
    mainlyFrom: "主要来自 {sources}", updatedAt: "{time}更新",
    coverPicksHint: "点选加入、点 × 取消，最多 3 张；第 1 张作主图，拖动可调顺序。",
    noCoverPicked: "还没挑选，现在会自动从项目网页里拼封面。",
    coverPickLimitError: "最多选 {n} 张封面，先点 × 去掉一张。",
    coverPicksFull: "已经挑满 {n} 张，先点 × 去掉一张再换。",
    customCoverActive: "当前用的是上面的自定义封面，移除后才会显示下面挑的组合。",
    projectUpdateCollage: "封面组合", projectChangesSaved: "{changes}已保存"
  };
  return String(fallback[key] || key).replace(/\{(\w+)\}/g, (_, k) => vars?.[k] ?? `{${k}}`);
};

function projectFor(id) {
  if (indexedProjects !== projects) {
    projectsById = new Map(projects.map((project) => [project.id, project]));
    indexedProjects = projects;
  }
  return projectsById.get(id);
}

function itemIsArchived(item) {
  return !!projectFor(item.projectId)?.archived;
}

function isTabPack(item) {
  return item.kind === "tabs";
}

function tabPackTabs(item) {
  return Array.isArray(item.tabs) ? item.tabs : [];
}

function collectionCounts(list) {
  let packs = 0;
  let unfinished = 0;
  for (const item of list) {
    if (isTabPack(item)) packs += 1;
    else if (item.status !== "done") unfinished += 1;
  }
  return { count: list.length - packs, packs, unfinished };
}

function collectionName() {
  if (activeProject === "unfiled") return tr("inbox");
  if (activeProject === "archive") return tr("archive");
  if (activeProject === "all") return tr("allProjectsOverview");
  return projectFor(activeProject)?.name || tr("allProjectsOverview");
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
  const clipped = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 ||
    getComputedStyle(el).fontSize === "0px";
  if (clipped && text) {
    if (el.title !== text) el.title = text;
  } else if (el.hasAttribute("title")) {
    el.removeAttribute("title");
  }
});

function syncCollectionTitle() {
  // 搜索范围会跨项目，清空后才回到左栏选中的项目。标签页继续沿用原来的命名。
  const name = collectionName();
  const label = query ? tr(activeProject === "archive" ? "archiveSearchResults" : "searchResults") : name;
  setText(collectionTitle, label);
  setOverflowTitle(collectionTitle, label);
  const landscape = activeProject === "all" ? "lake" : activeProject === "unfiled" ? "beacon" :
    activeProject === "archive" ? "peaks" : printFor(activeProject, landscapes);
  if (heading.dataset.landscape !== landscape) heading.dataset.landscape = landscape;
  const title = `LeafMoor - ${pageTitleMode === "home" ? tr("slogan") : name}`;
  if (document.title !== title) document.title = title;
}

// 在全屏收藏库里按 Alt+1 / Alt+2 时，后台不能对这个扩展页面执行网页收藏或翻译。
// 直接复用本页 toast 解释原因，避免用户只看到工具栏图标上的「!」却不知道发生了什么。
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "SHOW_LIBRARY_NOTICE") return;
  if (message.tabId != null && libraryTabId != null && message.tabId !== libraryTabId) return;
  showToast(message.message || tr("openRegularPage"), 3200, "pill");
  sendResponse({ shown: true });
});

window.addEventListener("pageshow", (event) => {
  // A cached document already has its view and scroll position.
  if (event.persisted) takeSettingsReturnView();
});
init();

function normalizeItems(list) {
  // 旧收藏只有 read 布尔、没有 status：按 read 推导成三档之一，兼容已有数据。
  // 顺带补 doneAt（标为已读的时刻，自动清除按它起算）：本版本之前就标好的老收藏
  // 没有这个时间，这里补成「现在」，从今天开始计 30 天，不会一升级就全被清掉。
  return (list || []).map((it) => {
    if (!it) return it;
    const status = isTabPack(it) ? "unread" : it.status || (it.read ? "done" : "unread");
    const doneAt = status === "done" ? (Number(it.doneAt) || Date.now()) : null;
    const description = globalThis.LeafMoorWriting?.description?.(it);
    return { ...it, ...(description === undefined ? {} : { description }), status, doneAt };
  });
}

// ── 封面取值 / 搬家 / 写回 ──────────────────────────────────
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

// Only request migration when an old record needs it. The worker reads the latest collection.
async function migrateLegacyItems(rawItems) {
  if (!rawItems?.some(item => item?.image?.startsWith?.("data:")
    || (item && (item.status === "done" || (!item.status && item.read)) && !Number(item.doneAt)))) return null;
  try {
    const result = await chrome.runtime.sendMessage({ type: "MIGRATE_COLLECTION", withDates: true });
    if (!result?.ok) return null;
    const stored = await libraryStore.get([STORAGE_KEY, COVERS_KEY]);
    covers = stored[COVERS_KEY] || {};
    return stored[STORAGE_KEY] || [];
  } catch { return null; }
}

// 三档：未读 / 在读 / 已读（已完成）。点一下「标为已读」按钮 = 标记完成，再点取消；
// 「在读」由点开文章自动进入——这样「点过但没读完」不再被算作已读。
function nextStatus(status) {
  return status === "done" ? "unread" : "done";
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

function syncSearchClear() {
  if (searchClear) searchClear.hidden = !searchInput?.value;
}

// 搜索是临时查看状态；切换项目或移动收藏后离开搜索结果，避免旧关键词继续过滤新页面。
function clearSearch() {
  clearTimeout(searchTimer);
  if (query || searchInput?.value) changeSelectionContext();
  if (searchInput?.value) searchInput.value = "";
  query = "";
  syncSearchClear();
}
// 把三个筛选按钮的高亮同步成当前的 filter。
// 之前只有「点按钮」时才改高亮，另一边改了存储这边就对不上了，所以抽出来单独调。
function syncFilterButtons() {
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.filter === filter);
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  });
}
// 切换筛选：先本地生效，再写进共享存储，让另一个视图跟着切。
async function setFilter(value) {
  const next = normalizeFilter(value);
  if (next === filter) { syncFilterButtons(); return; }
  changeSelectionContext();
  filter = next;
  resetResultsScroll();
  syncFilterButtons();
  render();
  try { await libraryStore.set({ [FILTER_KEY]: filter, [FILTER_CHOSEN_KEY]: true }); } catch { /* 存不下就算了，本地筛选照常用 */ }
}

function takeSettingsReturnView() {
  const navigation = window.navigation;
  const state = navigation?.currentEntry?.getState();
  if (!state?.leafMoorLibraryView) return;
  const { leafMoorLibraryView, ...remainingState } = state;
  navigation.updateCurrentEntry({ state: remainingState });
  return leafMoorLibraryView;
}

async function init() {
  await window.LeafMoorI18n?.getLanguage();
  window.LeafMoorI18n?.applyStatic();
  const revision = readingRevision;
  const [result, activeTabs] = await Promise.all([
    libraryStore.get([STORAGE_KEY, COLLECTION_GENERATION_KEY, PROJECTS_KEY, GROUPS_KEY, RECENT_PROJECTS_KEY, UNGROUPED_COLLAPSED_KEY, ACTIVE_PROJECT_KEY, SETTINGS_KEY, CURRENT_ITEM_KEY, FILTER_KEY, FILTER_CHOSEN_KEY, ORDER_KEY, COVERS_KEY]),
    chrome.tabs.query({ active: true, currentWindow: true })
  ]);
  covers = result[COVERS_KEY] || {};
  const migrated = await migrateLegacyItems(result[STORAGE_KEY]);
  collectionGeneration = result[COLLECTION_GENERATION_KEY] ?? 0;
  items = normalizeItems(migrated || result[STORAGE_KEY]);
  projects = sortPinnedFirst(result[PROJECTS_KEY] || []);
  projectGroups = result[GROUPS_KEY] || [];
  recentProjectIds = result[RECENT_PROJECTS_KEY] || [];
  ungroupedCollapsed = result[UNGROUPED_COLLAPSED_KEY] === true;
  orders = result[ORDER_KEY] || {};
  const launchParams = new URLSearchParams(window.location.search);
  const launchedFromSidepanel = launchParams.get("from") === "sidepanel";
  // 普通打开仍落在“全部项目”首页；只有用户从侧栏主动展开时，才延续侧栏的项目现场。
  activeProject = launchedFromSidepanel
    ? normalizeProject(launchParams.get("project") || result[ACTIVE_PROJECT_KEY])
    : "all";
  pageTitleMode = launchedFromSidepanel ? "section" : "home";
  // 旧版本会永久保留最后一次阅读的 ID。首屏只接受仍有实际标签的收藏，
  // 查询期间若后台切换了当前文章，以更新的事件为准。
  const saved = result[CURRENT_ITEM_KEY] && items.find(item => item.id === result[CURRENT_ITEM_KEY]);
  const open = saved && !isTabPack(saved) && await globalThis.LeafMoorTabs.findOpen(saved.url, { committed: true });
  if (revision === readingRevision) currentItemId = open ? saved.id : null;
  const userSettings = result[SETTINGS_KEY] || {};
  sort = userSettings.defaultSort || "newest";
  sortSelect.value = sort;
  autoMarkRead = userSettings.autoMarkRead !== false;
  // 旧版本会在回首页时写入 all，但那不是用户的筛选偏好；升级后首次打开回到未读。
  filter = launchedFromSidepanel
    ? normalizeFilter(launchParams.get("filter") || result[FILTER_KEY])
    : (result[FILTER_CHOSEN_KEY] ? normalizeFilter(result[FILTER_KEY]) : DEFAULT_FILTER);
  // 地址栏输入 `lo 关键词` 后，默认回车会把用户带到这页并附上搜索词。
  // 此入口明确是在找收藏，所以临时查看全部阅读状态，不把这个选择写回用户的日常筛选偏好。
  const launchQuery = String(launchParams.get("q") || "").trim();
  if (launchQuery) {
    query = launchQuery.toLowerCase();
    searchInput.value = launchQuery;
    if (launchParams.get("from") === "omnibox") filter = "all";
    pageTitleMode = "section";
  }
  syncFilterButtons();
  // focus 只接受当前共享的正在读条目，防止陈旧链接把另一篇卡片误当成当前文章。
  const requestedFocus = launchParams.get("focus");
  initialLocateItemId = launchedFromSidepanel && requestedFocus === currentItemId ? currentItemId : null;
  const previous = takeSettingsReturnView();
  // History can restore the URL before the asynchronous card grid is ready to scroll.
  if (previous && performance.getEntriesByType?.("navigation")[0]?.type === "back_forward") {
    if (previous.project === result[ACTIVE_PROJECT_KEY]) {
      activeProject = normalizeProject(previous.project);
      if (activeProject !== "all") pageTitleMode = "section";
    }
    if (previous.project === activeProject) {
      searchInput.value = previous.search;
      query = previous.search.trim().toLowerCase();
      initialLocateItemId = null;
      settingsReturnScroll = previous.scrollY;
    }
  }
  libraryTabId = activeTabs[0]?.id || null;
  libraryWindowId = activeTabs[0]?.windowId || null;
  syncSearchClear();
  render();
  renderProjects();
  if (launchedFromSidepanel) followExternalProject(activeProject);
  const refreshActivity = document.querySelector("#refreshActivity");
  if (refreshActivity && window.LeafMoorRefreshUI) nextLibraryRender(() => window.LeafMoorRefreshUI.attach(refreshActivity, () => items));
  if ((launchParams.get("aiWriting") === "1" || launchParams.get("aiRecords") === "1") && aiReview) {
    openAIReview("", launchParams.get("aiWriting") === "1" ? "history" : "auto", launchParams.get("item"));
  } else if (aiReview) void refreshAIReview();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[COLLECTION_GENERATION_KEY]) {
    collectionGeneration = changes[COLLECTION_GENERATION_KEY].newValue ?? 0;
    changeSelectionContext();
  }
  const groupsChanged = area === "local" && (changes[GROUPS_KEY] || changes[UNGROUPED_COLLAPSED_KEY]);
  if (groupsChanged) {
    if (changes[GROUPS_KEY]) projectGroups = changes[GROUPS_KEY].newValue || [];
    if (changes[UNGROUPED_COLLAPSED_KEY]) ungroupedCollapsed = changes[UNGROUPED_COLLAPSED_KEY].newValue === true;
    if (!changes[PROJECTS_KEY] && !changes[STORAGE_KEY]) renderProjectRows();
  }
  if (area === "local" && (changes[STORAGE_KEY] || changes[COVERS_KEY] || changes[PROJECTS_KEY] || changes[COLLECTION_GENERATION_KEY])) {
    collectionRevision++;
    if (changes[STORAGE_KEY]) items = normalizeItems(changes[STORAGE_KEY].newValue || []);
    if (changes[COVERS_KEY]) covers = changes[COVERS_KEY].newValue || {};
    if (changes[PROJECTS_KEY]) projects = sortPinnedFirst(changes[PROJECTS_KEY].newValue || []);
    render();
    if (itemDetails.open) {
      const current = items.find((item) => item.id === detailItemId);
      if (current && !isTabPack(current)) renderItemDetails(current);
      else itemDetails.close();
    }
    if (changes[STORAGE_KEY] || changes[PROJECTS_KEY]) renderProjects();
  }
  if (area === "local" && changes[ACTIVE_PROJECT_KEY]) {
    const nextProject = normalizeProject(changes[ACTIVE_PROJECT_KEY].newValue);
    // 自己点击导航时本地状态已经先更新；别让随后到达的 storage 回声把首页标题
    // 从 slogan 又改回「全部项目」。只有另一个视图真正切换了范围才接管。
    if (nextProject !== activeProject) {
      changeSelectionContext();
      activeProject = nextProject;
      followExternalProject(activeProject);
      pageTitleMode = "section";
      syncProjectNavigation();
      revealActiveProject();
      render();
    }
  }
  if (area === "local" && changes[SETTINGS_KEY]) {
    const s = changes[SETTINGS_KEY].newValue || {};
    if (s.defaultSort && s.defaultSort !== sort) { sort = s.defaultSort; sortSelect.value = sort; render(); }
    if (typeof s.autoMarkRead === "boolean") autoMarkRead = s.autoMarkRead;
  }
  if (area === "local" && changes[CURRENT_ITEM_KEY]) {
    finishReorder();
    readingRevision++;
    currentItemId = changes[CURRENT_ITEM_KEY].newValue || null;
    collapsedReadingId = null;
    syncReadingSpot();
    applyCurrentHighlight();
    locateCard(currentItemId);
  }
  if (area === "local" && changes[ORDER_KEY]) {
    orders = changes[ORDER_KEY].newValue || {};
    render();
  }
  if (area === "local" && changes[FILTER_KEY]) {
    // 侧栏那边切了筛选 → 这边跟着切（反过来同理）。自己写的值不会变，自然被这个判断挡掉。
    const next = normalizeFilter(changes[FILTER_KEY].newValue);
    if (next !== filter) {
      changeSelectionContext();
      filter = next;
      syncFilterButtons();
      render();
    }
  }
  if (area !== "local") return;
  if (changes[RECENT_PROJECTS_KEY]) recentProjectIds = changes[RECENT_PROJECTS_KEY].newValue || [];
  if (changes[GROUPS_KEY]) {
    refreshNewProjectGroups?.();
    if (aiReviewDialog?.open && !changes[PROJECTS_KEY]) renderAIReview();
  }
  refreshMovePicker(changes);
  if (!aiReview) return;
  if (aiReview.updateKeys.some(key => changes[key]) ||
      (aiReviewDialog?.open && (changes[STORAGE_KEY] || changes[PROJECTS_KEY]))) {
    // 合并同一轮写入的任务和收藏通知。直接操作仍立即反馈。
    if (!reviewTimer) reviewTimer = setTimeout(() => void refreshAIReview(), 32);
  }
});

// 列表只订阅精简状态。记录弹窗打开时才取明细，并丢弃上一次会话的回执。
async function refreshAIReview() {
  if (!aiReview) return;
  clearTimeout(reviewTimer);
  reviewTimer = null;
  aiRefreshPending = true;
  if (aiRefreshInFlight) return;
  aiRefreshInFlight = true;
  try {
    do {
      aiRefreshPending = false;
      const summaryOnly = !aiReviewDialog?.open;
      const session = aiReviewSession;
      const next = await aiReview.send("AI_REVIEW_STATE", summaryOnly ? { summaryOnly: true } : undefined);
      if (summaryOnly === aiReviewDialog.open || session !== aiReviewSession) {
        aiRefreshPending = true;
        continue;
      }
      if (next?.success) {
        const readyChanged = aiState?.ready !== next.ready;
        aiState = next;
        if (!summaryOnly) session.loaded = true;
        const previous = aiItemStates;
        aiItemStates = new Map((next.itemStates || []).map(state => [state.itemId, state]));
        if (readingItem) syncQuickButton(readingSpot, readingItem);
        const ids = readyChanged ? cardMap.keys() : new Set([...previous.keys(), ...aiItemStates.keys()]);
        for (const id of ids) {
          if (!readyChanged && JSON.stringify(previous.get(id)) === JSON.stringify(aiItemStates.get(id))) continue;
          const card = cardMap.get(id);
          const item = card && cardContent.get(card)?.item;
          if (item) syncQuickButton(card, item);
        }
        aiWritingNotice?.update(next.latestWritingBatch || next.batches?.find(batch => batch.kind === "writing") || null);
        aiWritingNotice?.updateItems?.(aiItemStates, next.activeBatchIds);
      } else if (!summaryOnly) {
        session.error = aiReview.errorMessage(next?.code);
        if (session.loaded) aiReviewStatus.textContent = session.error;
      }
      syncAIReviewControls();
      renderAIReview();
    } while (aiRefreshPending);
  } finally {
    aiRefreshInFlight = false;
  }
}

function syncAIReviewControls(selection = selectedIds.size ? selectedItemsInViewOrder() : []) {
  if (!aiReview || !aiReviewEntry || !aiWritingEnqueue) return;
  if (receiptItems !== items) {
    receiptItems = items;
    hasReceipts = items.some(item => item.aiWriting?.title?.quickWrite || item.aiWriting?.description?.quickWrite ||
      item.aiWriting?.projectMove || item.videoSummaryId);
  }
  aiReviewEntry.hidden = !(hasReceipts || aiState?.enabled || aiState?.hasHistory || aiState?.latestWritingBatch ||
    aiState?.jobs?.length || aiState?.deepJobs?.length || aiState?.batches?.length);
  aiWritingEnqueue.hidden = !aiState?.ready;
  aiWritingEnqueue.disabled = aiWritingBusy || !selection.some(item => !isTabPack(item) && safeTarget(item.url));
}

function openAISettings() {
  return chrome.tabs.create({ url: chrome.runtime.getURL("ai-settings.html") });
}

function syncQuickButton(card, item) {
  window.LeafMoorWritingUI?.updateQuickActions(card, item, Boolean(aiState?.ready && safeTarget(item.url)),
    aiItemStates.get(item.id), aiCallbacks);
}

async function reportQuickWriting(type, result, target) {
  aiWritingNotice?.report(type, result, target);
  await refreshAIReview();
}

function openItemAI(item, anchor) {
  window.LeafMoorWritingUI?.openActions(item, anchor, collectionGeneration, reportQuickWriting, aiCallbacks, !!aiState?.ready);
}

function getAIMovePreview() {
  if (!aiReviewSession?.loaded) return [];
  const selections = [];
  for (const job of aiState?.jobs || []) {
    if (!job.canApply || (reviewItemId && job.itemId !== reviewItemId)) continue;
    const targets = aiReview.candidateProjects(job, projectFor);
    const target = targets.find(({ id }) => id === aiProjectChoices.get(job.id)) || targets.find(({ id }) => id === job.targetId);
    if (target) selections.push({ jobId: job.id, projectId: target.id, projectName: target.name });
  }
  return selections;
}

function syncAIMovePreviewButton() {
  aiReviewPreviewButton.hidden = aiReviewMode !== "pending" || !aiState?.enabled || !getAIMovePreview().length;
  aiReviewPreviewButton.disabled = aiBusy;
}

function setAIReviewMode(mode) {
  recordLimits.clear();
  aiReviewMode = mode;
  aiReviewDialog.scrollTop = 0;
  renderAIReview();
}

function openAIReview(message = "", mode = "auto", itemId = null) {
  if (!aiReview || !aiReviewDialog) return;
  reviewItemId = itemId || null;
  aiReviewStatus.textContent = message;
  if (!aiReviewDialog.open) {
    aiReviewSession = { loaded: false };
    aiProjectChoices.clear();
    aiReviewDialog.showModal();
  }
  setAIReviewMode(mode);
  void refreshAIReview();
}

function closeReviewFor(action) {
  if (aiReviewDialog.open) aiReviewDialog.close();
  action();
}

function showRecordDetails(item) {
  closeReviewFor(() => showItemDetails(item, { detail: 0 }));
}

function manualMoveFromRecord(item) {
  closeReviewFor(() => openCardProjectPicker(item, aiReviewEntry));
}

function recordRow(job, item) {
  if (job.video) return aiReview.renderVideo(job, item, showRecordDetails, runAIReviewAction, aiBusy);
  return aiReview.renderJob(job, {
    item, projectFor, groupNameFor, onAction: runAIReviewAction, disabled: aiBusy, writingReady: aiState.ready,
    selectedProjectId: aiProjectChoices.get(job.id),
    onProjectChange: (id, target) => { aiProjectChoices.set(id, target); syncAIMovePreviewButton(); },
    onManualMove: item && pickerReady() ? () => manualMoveFromRecord(item) : null,
    onEdit: (entry, needsText) => closeReviewFor(() => editItem(entry, { openWriting: needsText }))
  });
}

function batchStatus(batch, jobs) {
  if (batch.receiptOnly) return tr("aiSavedBatch", { total: batch.total });
  const pending = jobs.filter(aiReview.needsAttention).length;
  const parts = [batch.open || batch.queued || batch.running
    ? tr("aiActivityBatch", { total: batch.total, done: batch.done ?? batch.total - batch.queued - batch.running })
    : tr("aiRecordBatchTitle", { total: batch.total })];
  if (pending) parts.push(tr("aiActivityPendingCount", { n: pending }));
  if (batch.failed) parts.push(tr("aiActivityFailedCount", { n: batch.failed }));
  if (batch.skipped) parts.push(tr("aiActivitySkippedCount", { n: batch.skipped }));
  if (batch.canceled) parts.push(tr("aiActivityCanceledCount", { n: batch.canceled }));
  if (batch.undone) parts.push(tr("aiQuickUndonePages", batch));
  return parts.join(" · ");
}

function recordBatch(batch, jobs, byId) {
  const { element, button, disclosure } = aiReview;
  const section = element("section", "ai-batch");
  section.dataset.aiBatch = batch.id;
  const head = element("div", "ai-record-batch-head");
  const title = batch.open && batch.planned && !batch.cancelRequested
    ? tr("aiBatchPreparing", batch) : batchStatus(batch, jobs);
  section.append(head);
  head.append(element("h3", "ai-batch-title", title));
  if (batch.refreshBatchId) section.append(element("p", "ai-meta", tr("aiActivityRefresh")));
  const actions = element("div", "ai-actions");
  const active = batch.open || batch.queued || batch.running;
  if (active && !batch.cancelRequested && (batch.queued || batch.open)) {
    actions.append(button(batch.open ? "aiCancelOpenBatch" : "aiCancelBatch",
      () => runAIReviewAction("AI_CANCEL", { batchId: batch.id }), { disabled: aiBusy, focusKey: batch.id + "-cancel" }));
  }
  if (!active && batch.canRetry && aiState.ready) {
    actions.append(button("aiActivityRetry", () => enqueueOrganization(batch.id), { disabled: aiBusy || aiWritingBusy, focusKey: batch.id + "-retry" }));
  }
  if (!active && (batch.canUndoOperation || batch.canUndoWriting)) {
    actions.append(button("aiActivityUndoBatch", () => runAIReviewAction("AI_UNDO_QUICK_WRITE", { batchId: batch.id }),
      { disabled: aiBusy, focusKey: batch.id + "-undo-writing" }));
  }
  if (actions.childElementCount) head.append(actions);
  if (jobs.length) {
    const details = disclosure(tr("aiBatchDetails"), batch.id + "-rows");
    details.open = aiReviewMode !== "history" || recordLimits.has(batch.id);
    // 大批次折叠时只显示汇总。展开后再分段构建记录，避免一次绘制整批按钮。
    const fill = () => {
      if (details.dataset.filled) return;
      details.dataset.filled = "true";
      details.append(...recordPage(batch.id, jobs, job => recordRow(job, byId.get(job.itemId))));
    };
    if (jobs.length <= RECORD_PAGE_SIZE || details.open) fill();
    details.addEventListener("toggle", () => { if (details.open) fill(); });
    section.append(details);
  }
  return section;
}

function recordPage(key, entries, create) {
  const limit = recordLimits.get(key) || RECORD_PAGE_SIZE;
  const nodes = entries.slice(0, limit).map(create);
  if (limit < entries.length) {
    const more = aiReview.button("aiMoreRecords", () => {
      recordLimits.set(key, limit + RECORD_PAGE_SIZE);
      renderAIReview();
    }, { focusKey: "more-" + key });
    more.textContent = tr("aiMoreRecords", { n: Math.min(RECORD_PAGE_SIZE, entries.length - limit) });
    nodes.push(more);
  }
  return nodes;
}

function renderAIReview() {
  if (!aiReviewDialog?.open) return;
  const { element, button, replaceContent, isRunning, needsAttention } = aiReview;
  aiReviewContent.setAttribute("aria-busy", String(aiBusy || !aiReviewSession.loaded));
  if (!aiReviewSession.loaded) {
    replaceContent(aiReviewContent, [element("p", "ai-review-intro", aiReviewSession.error || tr("loading"))], aiReviewClose);
    return;
  }
  const byId = new Map(items.map(item => [item.id, item]));
  const jobs = [...(aiState.jobs || []), ...(aiState.deepJobs || []).filter(job => byId.has(job.itemId)).map(job => ({ ...job, video: true }))]
    .filter(job => !reviewItemId || job.itemId === reviewItemId)
    .map(job => aiState.ready || job.video ? job : { ...job, canApply: false, canRetry: false });
  const batches = reviewItemId ? [] : aiState.batches || [];
  const running = jobs.filter(isRunning);
  const pending = jobs.filter(needsAttention);
  if (aiReviewMode === "auto") aiReviewMode = running.length || batches.some(b => b.open || b.queued || b.running)
    ? "running" : pending.length ? "pending" : "history";
  const preview = aiReviewMode === "preview";
  const history = aiReviewMode === "history";
  const active = aiReviewMode === "running";
  setText(aiReviewTitle, reviewItemId ? tr("aiRecordItem") : tr("aiRecords"));
  aiAllRecords.hidden = !reviewItemId;
  aiReviewSelectButton.hidden = !!reviewItemId || isBoardView() || !aiState.ready || jobs.length > 0;
  aiReviewSettings.hidden = !!aiState.ready;
  for (const [control, mode, label, count] of [
    [aiReviewRunning, "running", "aiActivityRunning", running.length],
    [aiReviewPending, "pending", "aiReviewPending", pending.length],
    [aiReviewHistory, "history", "aiActivityPast", 0]
  ]) {
    control.setAttribute("aria-pressed", String(aiReviewMode === mode || (preview && mode === "pending")));
    setText(control, tr(label) + (count ? " " + count : ""));
  }
  syncAIMovePreviewButton();
  if (preview) {
    const counts = new Map();
    for (const { projectId, projectName } of aiMovePreview) {
      const project = projectFor(projectId);
      const name = [project?.name || projectName, groupNameFor(project)].filter(Boolean).join(" · ");
      const group = counts.get(projectId) || { name, n: 0 };
      group.n++;
      counts.set(projectId, group);
    }
    const panel = element("div", "ai-move-preview");
    const list = element("ul");
    for (const group of counts.values()) list.append(element("li", "", tr("aiPreviewGroup", group)));
    const controls = element("div", "ai-actions");
    controls.append(
      button("cancel", () => { setAIReviewMode("pending"); aiReviewPreviewButton.focus(); }),
      button("aiConfirmMoves", () => runAIReviewAction("AI_APPLY_BULK", {
        selections: aiMovePreview.map(({ jobId, projectId }) => ({ jobId, projectId }))
      }), { primary: true, disabled: aiBusy })
    );
    panel.append(element("h3", "", tr("aiPreviewTitle", { n: aiMovePreview.length })), list, controls);
    replaceContent(aiReviewContent, [panel], aiReviewClose);
    return;
  }

  const shown = active ? running : history ? jobs.filter(job => !isRunning(job)) : pending;
  const groups = new Map();
  const entries = [];
  for (const batch of batches) {
    if (batch.total > 1 || batch.open) groups.set(batch.id, { batch, jobs: [] });
  }
  for (const job of shown) {
    const group = groups.get(job.batchId);
    if (group) group.jobs.push(job);
    else entries.push({ time: job.updatedAt || job.createdAt || 0, create: () => recordRow(job, byId.get(job.itemId)) });
  }
  for (const { batch, jobs: rows } of groups.values()) {
    if (!rows.length && !(active && (batch.open || batch.queued || batch.running)) &&
        !(history && (batch.canUndoOperation || batch.canUndoWriting))) continue;
    entries.push({ time: batch.updatedAt || batch.createdAt || 0, create: () => recordBatch(batch, rows, byId) });
  }
  entries.sort((a, b) => b.time - a.time);
  const nodes = recordPage("all", entries, entry => entry.create());
  if (reviewItemId && byId.has(reviewItemId)) nodes.unshift(element("p", "ai-record-name", byId.get(reviewItemId).title));
  if (!entries.length) nodes.push(element("p", "ai-review-intro", tr(active ? "aiActivityIdle" : history ? "aiActivityEmpty" : "aiActivityClear")));
  else if (history) nodes.unshift(element("p", "ai-review-intro", tr("aiActivityHistoryHint") + " " + tr("aiRecordLimit")));
  replaceContent(aiReviewContent, nodes, active ? aiReviewRunning : history ? aiReviewHistory : aiReviewPending);
}

async function runAIReviewAction(type, payload) {
  if (aiBusy) return;
  const wasOpen = aiReviewDialog.open;
  const job = aiState?.jobs?.find(entry => entry.id === payload.jobId) || aiItemStates.get(payload.itemId);
  if (type === "AI_RETRY" && !await aiReview.confirmRetry(job)) return;
  aiBusy = true;
  aiReviewStatus.textContent = "";
  aiReviewContent.setAttribute("aria-busy", "true");
  let result;
  try {
    result = await aiReview.send(type, payload);
    const ok = result?.success || result?.ok;
    if (ok && type === "AI_APPLY_BULK") setAIReviewMode("pending");
    if (ok && type === "AI_RETRY" && wasOpen) setAIReviewMode("running");
    const message = type === "AI_UNDO_QUICK_WRITE" ? aiReview.writingMessage(type, result)
      : type.startsWith("AI_DEEP_") ? (ok ? tr(type === "AI_DEEP_UNDO" ? "aiQuickUndone" : "aiCanceled") : tr("aiActivityUnavailable"))
      : type === "AI_CANCEL" && ok ? tr("aiActivityCanceled") : aiReview.actionMessage(type, result);
    if (aiReviewDialog.open) aiReviewStatus.textContent = message;
    else aiWritingNotice?.show(message);
  } finally {
    aiBusy = false;
    await refreshAIReview();
  }
  return result;
}

// 四种模式共用同一个确认窗口。预览、切换模式和确认均绑定同一份选择。
async function enqueueOrganization(retryBatchId = null) {
  const retry = !!retryBatchId;
  if (aiWritingBusy || !aiState?.ready || (!retry && (aiWritingEnqueue.disabled || !selectMode))) return;
  const revision = selectionContextRevision;
  const generation = collectionGeneration;
  const selection = retry ? [] : selectedItemsInViewOrder();
  const target = retry ? { retryBatchId } : { itemIds: selection.map(item => item.id) };
  const valid = () => generation === collectionGeneration && (retry ||
    (selectMode && revision === selectionContextRevision && searchInput.value.trim().toLowerCase() === query));
  const canceled = () => {
    if (valid()) return false;
    showToast(tr("aiQuickSelectionChanged"), 3200);
    return true;
  };
  if (canceled()) return;
  let mode = "smart";
  let overwrite = false;
  let preview;
  let request = 0;
  let reopen = retry && aiReviewDialog.open;
  let submitted = false;
  const loadPreview = () => aiReview.send("AI_PREVIEW_QUICK_WRITE", { ...target, mode });
  aiWritingBusy = true;
  syncAIReviewControls(selection);
  try {
    preview = await loadPreview();
    if (canceled()) return;
    if (!preview?.success) {
      const message = aiReview.errorMessage(preview?.code);
      if (reopen) aiReviewStatus.textContent = message;
      else aiWritingNotice.show(message);
      return;
    }
    if (reopen) aiReviewDialog.close();
    const confirmed = await window.LeafMoorDialog.confirm({
      title: tr(retry ? "aiActivityRetry" : "aiReview"),
      confirmText: tr(retry ? "aiRetry" : "aiEnqueueConfirm"),
      focusFirstField: false, fields: [],
      renderExtra(mount, { isOpen, setSaving }) {
        const { element } = aiReview;
        const modes = element("fieldset", "ai-bulk-modes");
        modes.append(element("legend", "", tr("aiBatchMode")));
        const hint = element("p", "ai-meta");
        const budget = element("div", "ai-bulk-budget");
        budget.setAttribute("role", "status");
        const label = element("label", "lod-field-check");
        const check = element("input", "ai-overwrite-handwritten");
        check.type = "checkbox";
        check.dataset.field = "overwriteHandwritten";
        label.append(check, element("span", "", tr("aiOverwriteHandwritten")));
        function paint() {
          const alternative = !retry && preview?.withHandwritten;
          label.hidden = check.disabled = !alternative;
          if (!alternative) check.checked = false;
          overwrite = check.checked;
          hint.textContent = retry ? tr("aiBatchRetryHint") : mode === "smart" ? tr("aiBatchSmartHint")
            : mode === "write" ? "" : tr("aiBatchClassifyHint");
          hint.hidden = !hint.textContent;
          budget.replaceChildren();
          const selected = overwrite ? alternative : preview;
          setSaving(!valid() || !preview?.success || !selected?.eligible || !selected.approval);
          if (!preview?.success) {
            budget.textContent = preview ? aiReview.errorMessage(preview.code) : tr("aiBatchChecking");
            return;
          }
          const total = preview.total;
          const count = selected.eligible;
          const line = (text, key = "p") => budget.append(element(key, "", text));
          line(tr("aiBatchSelected", { total }), "strong");
          line(tr("aiBatchBudget", { write: selected.writeCount ?? count, sort: selected.classifyCount ?? 0, skip: total - count }));
          if (selected.protectedCount) line(tr("aiBatchProtected", { n: selected.protectedCount }));
          if (selected.classifyCount) line(tr(aiState.autoApply ? "aiBatchMoveAuto" : "aiBatchSuggest"));
          if (selected.maxVision) line(tr("aiBatchVisionCount", { n: selected.maxVision }));
          line(count ? tr("aiBatchCost", { n: selected.maxRequests ?? count }) : tr(retry ? "aiActivityRetryEmpty" : "aiBatchNoWork"));
        }
        for (const [value, key] of [["smart", "aiModeSmart"], ["write", "aiModeWrite"], ["classify", "aiModeClassify"], ["both", "aiModeBoth"]]) {
          const radio = element("input");
          radio.type = "radio";
          radio.name = "aiMode";
          radio.value = value;
          radio.checked = mode === value;
          radio.addEventListener("change", async () => {
            if (!radio.checked) return;
            const serial = ++request;
            mode = value;
            preview = null;
            paint();
            const next = await loadPreview();
            if (serial !== request || !isOpen() || !valid()) return;
            preview = next || { success: false };
            paint();
          });
          const option = element("label");
          option.append(radio, element("span", "", tr(key)));
          modes.append(option);
        }
        check.addEventListener("change", paint);
        if (!retry) mount.append(modes);
        mount.append(hint, budget, label);
        cancelWritingConfirmation = () => {
          if (!isOpen() || valid()) return;
          setSaving(true);
          queueMicrotask(() => { if (isOpen()) window.LeafMoorDialog.close(); });
        };
        paint();
        cancelWritingConfirmation();
      }
    });
    cancelWritingConfirmation = null;
    if (canceled() || !(confirmed === true || confirmed?.ok)) return;
    const approved = overwrite ? preview?.withHandwritten : preview;
    if (!approved?.eligible || !approved.approval) return;
    const result = await aiReview.send("AI_ENQUEUE_QUICK_WRITE", {
      ...target, mode, approval: approved.approval, ...(overwrite && { overwriteHandwritten: true })
    });
    submitted = Boolean(result?.queued);
    if (submitted && !retry && valid()) {
      finishBulkItems(selection);
      if (!selectMode && document.activeElement === document.body) document.querySelector("#selectMode")?.focus();
    }
    if (["STALE", "CONFIG_CHANGED"].includes(result?.code)) aiWritingNotice.show(tr("aiBatchChanged"));
    else await reportQuickWriting("AI_ENQUEUE_QUICK_WRITE", result);
    if (reopen) {
      reopen = false;
      openAIReview(aiReview.writingMessage("AI_ENQUEUE_QUICK_WRITE", result), submitted ? "running" : aiReviewMode);
    }
  } finally {
    cancelWritingConfirmation = null;
    aiWritingBusy = false;
    syncAIReviewControls();
    if (reopen && !aiReviewDialog.open) openAIReview("", aiReviewMode);
  }
}

aiReviewEntry?.addEventListener("click", () => openAIReview());
aiWritingEnqueue?.addEventListener("click", () => enqueueOrganization());
aiReviewClose?.addEventListener("click", () => aiReviewDialog.close());
aiReviewRunning?.addEventListener("click", () => setAIReviewMode("running"));
aiReviewPending?.addEventListener("click", () => setAIReviewMode("pending"));
aiReviewHistory?.addEventListener("click", () => setAIReviewMode("history"));
aiAllRecords?.addEventListener("click", () => openAIReview());
aiReviewSettings?.addEventListener("click", openAISettings);
aiReviewSelectButton?.addEventListener("click", () => {
  aiReviewDialog.close();
  setSelectMode(true);
  document.querySelector("#selectMode")?.focus();
});
aiReviewPreviewButton?.addEventListener("click", () => {
  aiMovePreview = getAIMovePreview();
  if (!aiMovePreview.length) return;
  setAIReviewMode("preview");
  aiReviewContent.querySelector("button")?.focus();
});

document.querySelectorAll(".project-nav").forEach((button) => {
  button.addEventListener("click", () => selectProject(button.dataset.project));
  enableDropTarget(button);
});

document.querySelector("#openArchive")?.addEventListener("click", () => selectProject("archive"));

const projectsSection = document.querySelector(".projects-section");

function syncProjectsVisibility() {
  // 所有视图都保留项目导航，方便切换和拖放。
  projectsSection?.classList.add("is-visible");
}

document.querySelector("#openSettings")?.addEventListener("click", async (event) => {
  const url = chrome.runtime.getURL("settings.html");
  // 默认就在「当前这个标签页」里切到设置页，点设置页的「返回」正好回到刚才的收藏墙。
  // 按住 ⌘ / Ctrl / Shift 点，仍按老习惯在新标签页打开。
  if (event.metaKey || event.ctrlKey || event.shiftKey) {
    chrome.tabs.create({ url });
    return;
  }
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id) {
    window.LeafMoorTabs?.rememberPage(event, {
      leafMoorLibraryView: { project: activeProject, search: searchInput.value, scrollY: window.scrollY }
    });
    await chrome.tabs.update(tab.id, { url });
  } else chrome.tabs.create({ url });
});

async function commitProjectMutation(message) {
  try {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok) {
      if (result?.error === "duplicateProject") showToast(tr("duplicateProject"));
      else showToast(tr("operationFailed"));
      return null;
    }
    projects = sortPinnedFirst((await libraryStore.get(PROJECTS_KEY))[PROJECTS_KEY] || []);
    return result;
  } catch {
    showToast(tr("operationFailed"));
    return null;
  }
}

async function requestNewProject(name, groupId) {
  const result = await chrome.runtime.sendMessage({
    type: "CREATE_PROJECT", name: name.trim(), groupId: groupId || null
  }).catch(() => null);
  if (!result?.ok) {
    return { ok: false, error: tr(result?.error === "invalidGroup" ? "invalidGroup" : "createProjectFailed") };
  }
  return result;
}

async function promptCreateProject(defaultGroupId = "") {
  let created;
  let selectedGroup = defaultGroupId;
  let showNewProjectError;
  const result = await LeafMoorDialog.prompt({
    title: tr("newProject"),
    message: tr("newProjectHint"),
    fields: [{
      name: "name", label: tr("projectNameLabel"), placeholder: tr("projectNamePlaceholder"), maxLength: 28,
      validate: name => name.trim() ? "" : tr("projectNameRequired")
    }],
    confirmText: tr("create"),
    renderExtra(host) {
      const label = groupElement("label", "lod-field");
      const select = groupElement("select", "lod-input new-project-group");
      label.append(groupElement("span", "lod-field-label", tr("projectGroupLabel")), select);
      const error = groupElement("p", "group-error");
      error.setAttribute("role", "alert");
      select.addEventListener("change", () => {
        selectedGroup = select.value;
        error.remove();
        refreshNewProjectGroups();
      });
      refreshNewProjectGroups = () => {
        const missing = selectedGroup && !projectGroups.some(group => group.id === selectedGroup);
        select.replaceChildren(new Option(tr("ungrouped"), ""),
          ...projectGroups.map(group => new Option(group.name, group.id)));
        if (missing) {
          const unavailable = new Option(tr("chooseGroupAgain"), selectedGroup);
          unavailable.disabled = true;
          select.add(unavailable);
        }
        select.value = selectedGroup;
        if (projectGroups.length || missing) {
          if (!label.isConnected) host.prepend(label);
        } else label.remove();
        host.hidden = !host.childElementCount;
      };
      refreshNewProjectGroups();
      showNewProjectError = message => {
        error.textContent = message;
        if (!error.isConnected) host.append(error);
        host.hidden = false;
      };
    },
    async onSubmit({ name }) {
      created = await requestNewProject(name, selectedGroup);
      if (!created.ok) showNewProjectError(created.error);
      return created.ok;
    },
    onClose() { refreshNewProjectGroups = null; }
  });
  if (!result?.ok) return;
  projects = sortPinnedFirst((await libraryStore.get(PROJECTS_KEY))[PROJECTS_KEY] || []);
  selectProject(created.project.id);
  showToast(tr(created.existed ? "projectExists" : "projectCreated", { name: created.project.name }));
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => setFilter(button.dataset.filter));
});

let searchTimer = null;
searchInput.addEventListener("input", () => {
  syncSearchClear();
  changeSelectionContext();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const next = searchInput.value.trim().toLowerCase();
    if (next !== query) resetResultsScroll();
    query = next;
    render();
  }, 90);
});
searchClear?.addEventListener("click", () => {
  if (!searchInput.value && !query) return;
  clearSearch();
  resetResultsScroll();
  render();
  searchInput.focus();
});
searchInput.closest(".search")?.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("input, button")) {
    event.preventDefault();
    searchInput.focus();
  }
});

// 点左上角的 LeafMoor 标识 = 回「全屏首页」。
// 首页 = 这一页刚打开时的那一屏：全部项目（图板总览）+ 筛选回到「未读」+ 没有搜索词 + 滚到顶。
// 之所以要一次性复位这么多：钻进某个项目或筛到「未读」之后，用户对「怎么退回去」是没有把握的，
// 点品牌标识就是那个万能的后退——不用去猜自己刚才点过什么。
function goHome() {
  clearSearch();
  setFilter("unread");
  selectProject("all", { asHome: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}

document.querySelector("#homeBrand")?.addEventListener("click", (event) => {
  // 它是个 <a href="#">：默认行为只是往地址栏塞个 #、页面闪一下，这里全权接管。
  event.preventDefault();
  goHome();
});

// 在网格上委托卡片事件，避免给每张卡片单独绑监听。
grid.addEventListener("click", (event) => {
  const card = event.target.closest(".card");
  if (!card) return;
  const item = items.find((entry) => entry.id === card.dataset.id);
  if (!item) return;
  if (selectMode) {
    // 复选框和 label 保留原生激活，由 change 统一同步（包含按空格勾选）。
    if (event.target.closest(".select-badge")) return;
    event.preventDefault();
    toggleSelect(item.id, card);
    return;
  }
  if (event.target.closest(".delete")) deleteItem(item.id);
  else if (event.target.closest(".edit")) editItem(item);
  else if (event.target.closest(".open-direct")) {
    if (event.metaKey || event.ctrlKey || event.shiftKey) void openItemInNewTab(item);
    else void openItem(item);
  }
  else if (isTabPack(item)) {
    const preview = event.target.closest(".view-tab-pack");
    if (preview) window.LeafMoorTabPackPreview.open(item, preview);
    else if (event.target.closest(".restore-tab-pack")) restoreTabPacks([item]);
  } else if (event.target.closest(".read-toggle")) {
    const button = event.target.closest(".read-toggle");
    if (button.hasAttribute("aria-busy")) return;
    button.setAttribute("aria-busy", "true");
    void updateItem(item.id, { status: nextStatus(item.status) }).finally(() => button.removeAttribute("aria-busy"));
  } else if (event.target.closest(".ai-quick-write")) {
    void window.LeafMoorWritingUI?.runQuickAction(event, item, collectionGeneration, reportQuickWriting);
  } else if (isPageCardSurface(event.target) && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    showItemDetails(item, event);
  }
});
grid.addEventListener("change", async (event) => {
  if (selectMode) {
    const check = event.target.closest(".select-check");
    if (check) {
      const card = event.target.closest(".card");
      const item = items.find((entry) => entry.id === card.dataset.id);
      if (item) toggleSelect(item.id, card, check.checked);
    }
    return;
  }
  const select = event.target.closest(".project-select");
  if (!select) return;
  const card = event.target.closest(".card");
  const item = items.find((entry) => entry.id === card.dataset.id);
  if (item) {
    clearSearch();
    if (!await updateItem(item.id, { projectId: select.value || null })) {
      select.value = select.dataset.projectId;
    }
  }
});
// 卡片上右键 = 这一篇的菜单（打开 / 标记已读 / 编辑 / 移动 / 多选 / 删除）。
// 和多选模式不冲突：多选时右键照样出菜单，只是「多选」那一项变成「取消选择」。
grid.addEventListener("contextmenu", (event) => {
  const card = event.target.closest(".card");
  if (!card) return;
  const item = items.find((entry) => entry.id === card.dataset.id);
  if (!item) return;
  // 不拦掉默认行为的话，浏览器会把自己的原生菜单叠在我们那个上面。
  event.preventDefault();
  openItemMenu(item.id, event.clientX, event.clientY, event.target.closest("button, a, select") || card.querySelector(".title-link"));
});

// 共享浮层处理项目选择。共享脚本缺失时，只为正在操作的原生下拉加载选项。
const pickerReady = () => typeof window.openFolderPicker === "function";
grid.addEventListener("focusin", (event) => {
  const select = event.target.closest(".project-select");
  if (select && !selectMode && !pickerReady()) fillNativeProjectSelect(select);
});
grid.addEventListener("focusout", (event) => {
  const select = event.target.closest(".project-select");
  if (select) showCardProject(select, select.dataset.projectId);
});
grid.addEventListener("mousedown", (event) => {
  const select = event.target.closest(".project-select");
  if (!select) return;
  if (selectMode || pickerReady()) event.preventDefault();
  else fillNativeProjectSelect(select);
});
grid.addEventListener("click", (event) => {
  const select = event.target.closest(".project-select");
  if (!select || event.defaultPrevented || selectMode || !pickerReady()) return;
  event.preventDefault();
  const card = select.closest(".card");
  const item = items.find((entry) => entry.id === card.dataset.id);
  if (item) openCardProjectPicker(item, select);
});
grid.addEventListener("keydown", (event) => {
  const select = event.target.closest(".project-select");
  if (!select) return;
  if (selectMode) {
    if (event.key !== "Tab" && event.key !== "Escape") event.preventDefault();
    return;
  }
  if (!pickerReady()) return;
  // 键盘聚焦到下拉时，回车 / 空格 / 方向键也改为打开浮层（而不是原生下拉）。
  if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const card = select.closest(".card");
    const item = items.find((entry) => entry.id === card.dataset.id);
    if (item) openCardProjectPicker(item, select);
  }
});
// ── 拖拽排序（卡片视图和图板视图共用同一套）─────────────────
// 把一个元素拖到另一个元素上：插到它前面（光标落在左半边）或后面（右半边），
// 松手就把这个顺序存下来。
//
// ⚠️ 关键：拖动过程中**绝对不能改 DOM、也不能重新读元素位置**。
// 老做法是「在落点插入一个占格的空位 + 把被拖的元素 display:none」，
// 这会立刻让所有元素重新排布；下一次 dragover 再按新位置判定，
// 鼠标底下就换成了另一个 → 又插一次 → 两个来回互换，看着就是疯狂跳动
// （叠加 FLIP 动画后更糟：动画期间 getBoundingClientRect 读到的是中间值）。
// 现在改成：布局只在拖动开始时拍一次快照，之后判定用快照、让位用 transform。
//
// 参数：container 在哪个容器里拖 / selector 被拖的元素 / idAttr 元素上记 id 的
// data 属性名（"id" → data-id、"project" → data-project）/ commit 松手时怎么存。
function enableReorder({ container, selector, idAttr, commit, dragImageHotspotX = null }) {
  function start(event, el) {
    if (!el) return;
    // 拖拽是另一种明确操作：离开多选状态，避免拖动后仍保留旧的勾选。
    if (selectMode) setSelectMode(false);
    // 从按钮 / 下拉上按下的是想点它，不是想拖整块（图板上那个改简介的铅笔就是）。
    if (event.target.closest("button, select")) { event.preventDefault(); return; }
    const id = el.dataset[idAttr];
    if (!id) return;
    finishReorder();
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
    }
    const bounds = el.getBoundingClientRect();
    dragPreview = el.cloneNode(true);
    dragPreview.removeAttribute("draggable");
    dragPreview.classList.remove("dragging");
    dragPreview.classList.add("drag-preview");
    dragPreview.style.width = `${bounds.width}px`;
    dragPreview.style.height = `${bounds.height}px`;
    document.body.append(dragPreview);
    const grabbedOffsetX = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left));
    // 收藏卡片拖向左侧项目时，用卡片左边缘作为横向触发基准：拖影的光标热点
    // 固定在左边缘附近后，左边缘刚碰到项目行，真实指针也就进入了放置区。
    // 纵向仍保留用户原本抓住的位置，避免目标项目上下错位。
    const offsetX = Number.isFinite(dragImageHotspotX)
      ? Math.max(0, Math.min(bounds.width, dragImageHotspotX))
      : grabbedOffsetX;
    const offsetY = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
    event.dataTransfer?.setDragImage?.(dragPreview, offsetX, offsetY);
    // 快照要在 setDragImage 之后拍，并且此时元素还没加 .dragging（那个类会改变外观）。
    const layout = snapshotLayout(container, selector);
    const from = layout.elements.indexOf(el);
    const current = { container, id, layout, from, slot: from, moved: new Set() };
    drag = current;
    showDragHomeFrame();
    container.classList.add("is-reordering");
    requestAnimationFrame(() => {
      if (drag === current) el.classList.add("dragging");
    });
  }
  container.addEventListener("dragstart", event => start(event, event.target.closest(selector)));
  if (container === grid) {
    readingSpot.addEventListener("dragstart", event => {
      if (!readingItem || event.target.closest("button")) { event.preventDefault(); return; }
      const card = cardMap.get(readingItem.id);
      if (card) start(event, card);
      else if (event.dataTransfer) {
        // 总览没有网页网格，仍可以拖到左侧项目。
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", readingItem.id);
      }
    });
    readingSpot.addEventListener("dragend", () => { finishReorder(); clearDropHighlights(); });
  }
  container.addEventListener("dragend", finishReorder);
  container.addEventListener("dragover", (event) => {
    if (!drag || drag.container !== container || !drag.layout) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const index = insertionIndexAt(
      (Number.isFinite(event.clientX) ? event.clientX : 0) + window.scrollX,
      (Number.isFinite(event.clientY) ? event.clientY : 0) + window.scrollY
    );
    if (index === drag.slot) return;   // 位置没变就什么都不做，这是不抖动的第一道保险
    applyReorderPreview(index);
  });
  container.addEventListener("drop", (event) => {
    if (!drag || drag.container !== container) return;
    event.preventDefault();
    const { id, layout, from, slot } = drag;
    const source = layout.elements[from];
    const anchor = layout.elements[slot < from ? slot : slot + 1];
    finishReorder();
    if (slot === from || source.parentNode !== container || (anchor && anchor.parentNode !== container)) return;

    // 松手就把真实卡片放到预览位置，后台回执到达前不会闪回原位。
    container.classList.add("no-transition");
    container.insertBefore(source, anchor || null);
    void container.offsetHeight;
    container.classList.remove("no-transition");
    commit(id, anchor?.dataset[idAttr]).catch(() => { render(); showToast(tr("operationFailed")); });
  });
}

// 卡片：拖一张卡片到另一个位置 → 换阅读顺序（每个项目各存一份，互不影响）。
enableReorder({ container: grid, selector: ".card", idAttr: "id", commit: commitCardOrder, dragImageHotspotX: 8 });
// 图板：拖一块图板 → 换这个类目在图板墙上的位置。和拖卡片是同一套手感。
enableReorder({ container: boardGrid, selector: ".board-card", idAttr: "project", commit: commitBoardOrder });

// 拖动开始时拍一张布局快照：记下每个元素当时占的是第几个格子、格子在哪。
// 坐标存成文档坐标（加上滚动量），这样拖动中页面万一滚动了也不会算歪。
function snapshotLayout(container, selector) {
  const elements = [...container.querySelectorAll(selector)];
  return {
    elements,
    rects: elements.map((el) => {
      const rect = el.getBoundingClientRect();
      return {
        left: rect.left + window.scrollX, top: rect.top + window.scrollY,
        right: rect.right + window.scrollX, bottom: rect.bottom + window.scrollY,
        width: rect.width, height: rect.height
      };
    })
  };
}

// 原位置留下的空虚线框：一块被拖走后，它原来的格子不应该空得没影，
// 而是显示一个虚线框占住「这里是它的老家」。
// 实现成绝对定位的浮层（不占网格格子）→ 不会让任何元素重新排布，
// 也就不会重新引发「插占格元素 → 位置全变 → 判定错乱」的抖动问题。
// 位置取自拖动开始时的快照（老家的格子全程不动），所以只需要算一次。
function showDragHomeFrame() {
  if (!drag?.layout) return;
  const rect = drag.layout.rects[drag.from];
  const container = drag.container;
  const box = container.getBoundingClientRect();
  if (!dragHomeFrame) {
    dragHomeFrame = document.createElement("div");
    dragHomeFrame.className = "drag-home-frame";
    dragHomeFrame.setAttribute("aria-hidden", "true");
  }
  container.append(dragHomeFrame);
  // 快照是文档坐标，浮层相对容器定位：先减掉滚动量换回视口坐标，再减掉容器自己的偏移。
  dragHomeFrame.style.width = `${rect.width}px`;
  dragHomeFrame.style.height = `${rect.height}px`;
  dragHomeFrame.style.left = `${rect.left - window.scrollX - box.left}px`;
  dragHomeFrame.style.top = `${rect.top - window.scrollY - box.top}px`;
}

function clearDragHomeFrame() {
  dragHomeFrame?.remove();
  dragHomeFrame = null;
}

// 光标现在的位置，应该插到第几个「不含被拖那个」的元素前面（0 = 最前面）。
// 判定用的是拖动开始时的快照坐标，所以元素怎么让开都不会反过来影响判定。
function insertionIndexAt(x, y) {
  if (!drag?.layout) return 0;
  const { from, slot, layout: { rects } } = drag;
  for (let k = 0; k < rects.length; k += 1) {
    const rect = rects[k];
    if (y < rect.top || y > rect.bottom || x < rect.left || x > rect.right) continue;
    if (k === from) return from;
    const restIndex = k < from ? k : k - 1;
    return x >= rect.left + rect.width / 2 ? restIndex + 1 : restIndex;
  }
  // 格子之间保持上一次的落点。尚未离开原位时松手不改变排序。
  return slot;
}

function applyReorderPreview(index) {
  const { from, slot, layout: { elements, rects }, moved } = drag;
  // 光标从上一格移到下一格时，只有跨过的卡片和拖动对象需要更新。
  function move(i, target) {
    const el = elements[i];
    if (i === target) {
      el.style.transform = "";
      moved.delete(el);
      return;
    }
    const dx = rects[target].left - rects[i].left;
    const dy = rects[target].top - rects[i].top;
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    moved.add(el);
  }
  for (let pos = Math.min(slot, index); pos < Math.max(slot, index); pos++) {
    const i = pos < from ? pos : pos + 1;
    move(i, pos < index ? pos : pos + 1);
  }
  move(from, index);
  drag.slot = index;
}

function finishReorder() {
  if (!drag) return;
  drag.layout.elements[drag.from].classList.remove("dragging");
  for (const el of drag.moved) el.style.transform = "";
  drag.container.classList.remove("is-reordering");
  drag = null;
  dragPreview?.remove();
  dragPreview = null;
  clearDragHomeFrame();
  clearDropHighlights();
}

// 把拖拽结果写成新的顺序存起来。
// 注意存的是「这个范围里所有收藏」的顺序，不只是眼前筛出来的这几张——
// 否则在「未读」筛选下拖一次，被筛掉的「已读」就会丢掉自己的位置。
async function commitCardOrder(draggedId, anchorId) {
  const scoped = items.filter(item => {
    if (activeProject === "archive") return itemIsArchived(item);
    if (activeProject === "all") return !itemIsArchived(item);
    return activeProject === "unfiled" ? !item.projectId : item.projectId === activeProject;
  });
  const full = scopeOrder(scoped).filter((id) => id !== draggedId);
  const at = anchorId ? full.indexOf(anchorId) : -1;
  const nextOrder = at === -1
    ? [...full, draggedId]
    : [...full.slice(0, at), draggedId, ...full.slice(at)];

  const scope = orderScope();
  const wasCustom = sort === "custom";
  const response = await chrome.runtime.sendMessage({ type: "ORDER_ITEMS", scope, ids: nextOrder }).catch(() => null);
  if (!response?.ok) { render(); showToast(tr("operationFailed")); return; }
  orders = { ...orders, [scope]: response.order };

  // 原来不是「自定义顺序」的话，拖这一次就说明你想自己排，顺手切过去并说一声。
  if (!wasCustom) {
    sort = "custom";
    sortSelect.value = "custom";
    render();
    showToast(tr("customSortEnabled"));
  } else {
    render();
    showToast(tr("orderSaved"));
  }
}

// ── 图板排序 ────────────────────────────────────────────
// 图板使用完整的项目顺序，左栏在每个分组内沿用这个顺序。
// 注意：图板上只有项目，「待整理」不占一块（见 boardGroups）。
function boardOrderIds() {
  return projects.map((project) => project.id);
}

async function commitBoardOrder(draggedId, anchorId) {
  const full = boardOrderIds().filter((id) => id !== draggedId);
  const at = anchorId ? full.indexOf(anchorId) : -1;
  const next = at === -1 ? [...full, draggedId] : [...full.slice(0, at), draggedId, ...full.slice(at)];

  const nextProjects = next.map((id) => projects.find((project) => project.id === id)).filter(Boolean);
  for (const project of projects) if (!nextProjects.includes(project)) nextProjects.push(project);
  if (nextProjects.every((project, i) => project.id === projects[i]?.id)) return;   // 位置没变，不用写库

  const name = projects.find((project) => project.id === draggedId)?.name || tr("unnamedProject");
  if (!await commitProjectMutation({ type: "REORDER_PROJECTS", ids: nextProjects.map(project => project.id) })) {
    render();
    return;
  }
  render();
  renderProjects();   // 侧栏的项目列表跟着换，两边顺序始终一致
  showToast(tr("movedToPosition", { name, n: next.indexOf(draggedId) + 1 }));
}

// ── 项目排序的接线（挂在列表上，行是每次渲染重建的）──────────
const projectListEl = document.querySelector("#projectList");
const horizontalProjects = window.matchMedia?.("(max-width: 620px)");
horizontalProjects?.addEventListener?.("change", revealActiveProject);
projectListEl.addEventListener("wheel", event => {
  if (!horizontalProjects?.matches || event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
  const before = projectListEl.scrollLeft;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? projectListEl.clientWidth : 1;
  projectListEl.scrollLeft += event.deltaY * unit;
  if (before !== projectListEl.scrollLeft) event.preventDefault();
}, { passive: false });
projectListEl.addEventListener("pointerdown", (event) => {
  // 记下这次按压是不是从「改名输入框 / ⋯ 按钮」上开始的，
  // 因为拖拽事件的 target 是整行，读不出内层元素。
  folderPress = event.target.closest(".project-row, .project-group");
  folderDragBlocked = !!event.target.closest(".project-rename, .project-more, .group-more");
});
projectListEl.addEventListener("pointerup", () => { folderPress = null; folderDragBlocked = false; });
projectListEl.addEventListener("dragover", (event) => {
  if (!folderDragId) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  moveFolderDropLine(event);
});
projectListEl.addEventListener("drop", (event) => {
  if (!folderDragId) return;
  event.preventDefault();
  if (!folderDrop && event.target.closest("[data-group]")) moveFolderDropLine(event);
  void commitFolderOrder().catch(() => showToast(tr("operationFailed")));
  endFolderDrag();
});
projectListEl.addEventListener("dragleave", event => {
  if (folderDragId && !projectListEl.contains(event.relatedTarget)) clearFolderDrop();
});
sortSelect.addEventListener("change", () => {
  sort = sortSelect.value;
  render();
  // 排序方式存进共享设置：侧栏照着同一份排，下次打开也还是这一档，
  // 不会出现「全屏自定义顺序、侧栏还是按时间」的错位。
  saveSortSetting();
});
async function saveSortSetting() {
  const response = await chrome.runtime.sendMessage({ type: "UPDATE_SETTINGS", patch: { defaultSort: sort } }).catch(() => null);
  if (!response?.ok) showToast(tr("operationFailed"));
}
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || itemDetails.open || aiReviewDialog?.open || document.querySelector(".tab-pack-preview[open], .lod-root:not([hidden]), dialog[open]")) return;
  if (event.key === "Escape") {
    if (folderMenu) { closeFolderMenu(true); return; }
    if (renamingId) { stopRename(); return; }
    if (selectMode) setSelectMode(false);
    return;
  }
  // F2 = 给正在查看的项目改名（和系统的文件管理器一致的习惯）。
  if (event.key === "F2" && !isTypingTarget(event.target) && projects.some((project) => project.id === activeProject)) {
    event.preventDefault();
    startRename(activeProject, projects.find((project) => project.id === activeProject).name);
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    closeFolderMenu();
    searchInput.focus();
    searchInput.select();
  }
});

function isTypingTarget(element) {
  if (!element) return false;
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable === true;
}

// 当前在看哪个范围：全部项目 / 待整理 / 某个项目。自定义顺序按范围各存一份。
function orderScope() {
  return activeProject || "all";
}

// 这个范围里所有收藏的「当前顺序」：先按存下来的自定义顺序，
// 没排过的新收藏（比如刚存的）接在后面，新的在前。
function scopeOrder(scopedItems) {
  const saved = Array.isArray(orders[orderScope()]) ? orders[orderScope()] : [];
  const scopeIds = new Set(scopedItems.map((item) => item.id));
  const known = new Set(saved.filter((id) => scopeIds.has(id)));
  const rest = scopedItems
    .filter((item) => !known.has(item.id))
    .sort((a, b) => b.savedAt - a.savedAt)
    .map((item) => item.id);
  return [...known, ...rest];
}

// 排序规则：仍是「最新收藏 / 最早收藏 / 按来源」时照旧；
// 选了「自定义顺序」就按用户拖出来的先后排（没排过的按收藏时间倒序排在末尾附近）。
function customOrderComparator(scopedItems) {
  if (sort !== "custom") {
    return (a, b) => sort === "oldest" ? a.savedAt - b.savedAt
      : sort === "source" ? (a.source ?? "").localeCompare(b.source ?? "")
      : b.savedAt - a.savedAt;
  }
  const rank = new Map(scopeOrder(scopedItems).map((id, index) => [id, index]));
  return (a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return b.savedAt - a.savedAt;
  };
}

function render() {
  // 数据或筛选变化后，旧的拖拽坐标已经失效。
  finishReorder();
  syncViewUI();
  if (isBoardView()) {
    renderBoards();
    restoreSettingsScroll(true);
    return;
  }
  renderCardsView();
}

function restoreSettingsScroll(renderComplete) {
  if (settingsReturnScroll === undefined) return;
  if (!renderComplete && document.documentElement.scrollHeight < window.innerHeight + settingsReturnScroll) return;
  window.scrollTo({ top: settingsReturnScroll, behavior: "instant" });
  settingsReturnScroll = undefined;
}

function renderCardsView() {
  boardGrid.replaceChildren();
  // 搜索是全局的：搜索框里有字时一律在「全部收藏」里找，不受当前所在项目限制。
  // （以前是在当前项目的范围里找，人在某个项目里搜一个明明存在的标题会一无所获，
  //   还以为这篇收藏丢了。）「未读 / 已读」那一档仍然生效——它是用户自己拨过去的开关，
  // 不该被搜索悄悄改掉；没结果时的提示里也说了可以切它。
  const scopedItems = items.filter((item) => {
    if (activeProject === "archive") return itemIsArchived(item);
    if (itemIsArchived(item) && activeProject !== item.projectId) return false;
    return !!query || activeProject === "all" || (activeProject === "unfiled" ? !item.projectId : item.projectId === activeProject);
  });
  const visible = scopedItems.filter((item) => {
    // 「未读」= 还没读完（未读 + 在读）；「已读」= 手动标完成的那批。
    // 这样点开文章（自动进「在读」）不会让它从「未读」里消失——没读完就还算没读。
    if (!matchesReadFilter(item)) return false;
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
  visible.sort(customOrderComparator(scopedItems));
  // 计数要说清是「在哪找的」：搜索时报命中数，并写明是在全部收藏里找的
  // ——否则人在某个项目里会以为顶上那个数字还是这个项目的。
  const counts = collectionCounts(query ? visible : scopedItems);
  const countKey = query && activeProject !== "archive" ? (counts.packs ? "searchWithTabPacks" : "searchCount")
    : (counts.packs ? "scopedCountWithTabPacks" : "scopedCount");
  countText.textContent = tr(countKey, counts);

  // 增量更新：只增删/重排发生变化的卡片，保留已有 DOM（不丢滚动、不重建监听）。
  visibleItems = visible;
  visibleItemIds = new Set(visible.map((item) => item.id));
  const pruned = new Set();
  for (const id of selectedIds) {
    if (visibleItemIds.has(id)) continue;
    selectedIds.delete(id);
    pruned.add(id);
  }
  // 即使只是删除了一篇，原确认范围也已失效。
  if (pruned.size) changeSelectionContext();
  updateSelectionUI();
  for (const [id, card] of cardMap) {
    if (!visibleItemIds.has(id)) { card.remove(); cardMap.delete(id); }
  }
  syncReadingSpot();
  const token = ++libraryRenderToken;
  renderCards(visible, 0, token);

  empty.hidden = visible.length > 0;
  if (!visible.length && items.length) {
    empty.querySelector("h2").textContent = tr("noMatches");
    empty.querySelector("p").textContent = tr("noMatchesHint");
  } else if (!items.length) {
    empty.querySelector("h2").textContent = tr("quiet");
    empty.querySelector("p").textContent = tr("quietHint");
  }
}

// ── 图板视图 ──────────────────────────────────────────────
// 一个类目 = 一张图板：封面由这个类目里最新几篇收藏的封面拼成（第一张为主图），
// 下面是类目名、简介和篇数。点进去就是原来的卡片列表。
// 图板 = 全部项目总览。待整理 / 某个项目都是卡片列表，没有图板可看。
// 搜索时也让位给卡片列表：搜索要找的是「文章」，不是「类目」——所以只要搜索框里有字，
// 即便是「全部项目」也直接铺出命中的卡片（见 renderCardsView 里的全局搜索）。
function isBoardView() {
  return (activeProject === "all" || activeProject === "archive") && !query;
}

// 哪些控件在当前视图下该出现：排序和批量选择只对卡片列表有意义，
// 图板视图（全部项目）下收起它们。
function syncViewUI() {
  syncCollectionTitle();
  const board = isBoardView();
  grid.hidden = board;
  boardGrid.hidden = !board;
  createProjectButton.hidden = !board || activeProject === "archive";
  sortSelect.hidden = board;
  const selectButton = document.querySelector("#selectMode");
  if (selectButton) selectButton.hidden = board;
  if (board && selectMode) setSelectMode(false);
  if (board) contextHints?.clear("library");
  syncAIReviewControls();
}

// 顶部「未读 / 已读」筛选（filter 是模块级变量，两个视图共用）
function matchesReadFilter(item) {
  return filter === "all" || (filter === "done" ? item.status === "done" : item.status !== "done");
}

function groupItemsByProject() {
  const grouped = new Map();
  for (const item of items) {
    const id = item.projectId || "";
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(item);
  }
  return grouped;
}

// 类目分组：一个项目一块图板。
// 「待整理」（没归到任何项目的收藏）不占一块，也不在侧栏当筛选项——
// 那些收藏在「全部项目」的卡片视图里照样看得到，只是不再单独成一类。
// 顶部「未读 / 已读」筛选照样生效——只影响每组里算进来的篇数和封面。
function boardGroups() {
  const grouped = groupItemsByProject();
  const groups = projects.filter((project) => !!project.archived === (activeProject === "archive")).map((project) => {
    const own = grouped.get(project.id) || [];
    return {
      id: project.id,
      name: project.name,
      note: project.note || "",
      cover: project.cover || "",
      pick: Array.isArray(project.coverPick) ? project.coverPick : [],
      items: own.filter(matchesReadFilter),
      own
    };
  });
  // 按存下来的图板顺序排（拖过就有顺序，没拖过就是项目的创建顺序）。
  const byId = new Map(groups.map((group) => [group.id, group]));
  const ordered = [];
  for (const id of boardOrderIds()) {
    const group = byId.get(id);
    if (group) ordered.push(group);
    byId.delete(id);
  }
  ordered.push(...byId.values());
  // 真正的空项目也要显示：这里叫“全部项目”，而且用户刚从末尾加号创建的项目
  // 返回首页后必须找得到。只有“本来有内容、但当前阅读筛选下一篇都不剩”的项目才隐藏。
  // 注意：搜索时根本不会走到这里——有搜索词时视图直接切到卡片列表（见 isBoardView），
  // 因为搜索要找的是「文章」，按类目名去筛图板是另一回事。
  return ordered.filter((group) => activeProject === "archive" || group.items.length > 0 || group.own.length === 0);
}

function renderBoards() {
  ++libraryRenderToken;
  visibleItems = [];
  visibleItemIds = new Set();
  cardMap.clear();
  grid.replaceChildren();
  applyCurrentHighlight();

  syncReadingSpot();
  const groups = boardGroups();
  const { count: total, packs, unfinished } = collectionCounts(groups.flatMap((group) => group.items));
  // 「全部项目」是项目总览，不把未归类收藏伪装成一个项目统计；
  // 待整理数量只在左侧待整理入口显示。
  countText.textContent = tr(packs ? "boardCountWithTabPacks" : "boardCount", { groups: groups.length, total, packs, unfinished });

  boardGrid.replaceChildren();
  for (const group of groups) boardGrid.append(createBoardCard(group));

  empty.hidden = groups.length > 0;
  if (!groups.length && items.length) {
    empty.querySelector("h2").textContent = tr("noBoard");
    empty.querySelector("p").textContent = tr("noBoardHint");
  } else if (!items.length) {
    empty.querySelector("h2").textContent = tr("quiet");
    empty.querySelector("p").textContent = tr("quietHint");
  }
}

createProjectButton.addEventListener("click", () => {
  promptCreateProject().catch(() => showToast(tr("createProjectFailed")));
});

function createBoardCard(group) {
  const fragment = boardTemplate.content.cloneNode(true);
  const card = fragment.querySelector(".board-card");
  const cover = fragment.querySelector(".board-cover");
  card.dataset.project = group.id;
  // 整块图板可拖：拖它就能换这个类目在图板墙上的位置（和拖卡片同一套逻辑）。
  // 右上角那个改简介的铅笔是按钮，按下时不会触发拖拽。
  card.draggable = activeProject !== "archive";
  cover.classList.toggle("is-custom", !!group.cover);
  const sources = group.cover ? [group.cover] : boardCoverSources(group);
  for (const src of sources) cover.append(createBoardCell(src));
  cover.dataset.count = String(cover.childElementCount);
  cover.dataset.initial = Array.from(group.name.trim())[0] || "";

  const name = fragment.querySelector(".board-open");
  name.textContent = group.name;
  setOverflowTitle(name, group.name);
  const note = boardNote(group);
  const noteEl = fragment.querySelector(".board-note");
  noteEl.textContent = note.text;
  noteEl.classList.toggle("is-auto", note.auto);
  setOverflowTitle(noteEl, note.text);
  const meta = fragment.querySelector(".board-meta");
  const counts = collectionCounts(group.own || group.items);
  meta.textContent = boardMeta(counts);
  meta.classList.toggle("has-unread", counts.unfinished > 0);
  fragment.querySelector(".board-updated").textContent = note.updated;
  return card;
}

// 手选顺序优先，阅读筛选不改变门面。没有可用的手选图时，取最近三张。
function boardCoverSources(group) {
  const all = group.own || group.items;
  const picked = (group.pick || []).map(id => resolveImage(all.find(item => item.id === id))).filter(Boolean);
  if (picked.length) return picked.slice(0, 3);
  const sources = [];
  for (const item of [...all].sort((a, b) => b.savedAt - a.savedAt)) {
    const src = resolveImage(item);
    if (src) sources.push(src);
    if (sources.length === 3) break;
  }
  return sources;
}

function createBoardCell(src) {
  const cell = document.createElement("div");
  cell.className = "board-cell";
  const img = document.createElement("img");
  img.className = "board-img";
  img.referrerPolicy = "no-referrer";
  img.alt = "";
  img.loading = "lazy";
  img.addEventListener("error", () => {
    const fallback = nextCoverFallback(img.src);
    if (fallback) { img.src = fallback; return; }
    // 某张图失效时让后面的图补位，最后一张也失效时回到项目首字。
    const cover = cell.parentElement;
    cell.remove();
    if (cover) cover.dataset.count = String(cover.childElementCount);
  });
  img.src = src;
  cell.append(img);
  return cell;
}

// 项目简介与更新时间分别排版。
function boardNote(group) {
  const written = (group.note || "").trim();
  const list = group.own || group.items;
  const latest = list.reduce((time, item) => Math.max(time, Number(item.savedAt) || 0), 0);
  const updated = latest ? tr("updatedAt", { time: formatTime(latest) }) : "";
  if (written) return { text: written, auto: false, updated };
  if (!list.length) return { text: "", auto: true, updated };
  const counts = new Map();
  for (const item of list) {
    const source = (item.source || "").trim();
    if (source) counts.set(source, (counts.get(source) || 0) + 1);
  }
  const topSources = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([source]) => source);
  const sources = topSources.join(document.documentElement.lang === "en" ? ", " : "、");
  return { text: sources ? tr("mainlyFrom", { sources }) : "", auto: true, updated };
}

function boardMeta({ count, packs, unfinished }) {
  if (!count && !packs) return tr("emptyCollection");
  const english = document.documentElement.lang === "en";
  const parts = [];
  if (count) {
    if (unfinished < count) parts.push(english ? `${count} saves` : `${count} 篇`);
    parts.push(unfinished ? (english ? `${unfinished} ${tr("notFinished")}` : `${unfinished} 篇未读`) : tr("allRead"));
  }
  if (packs) parts.push(tr("tabPacksCount", { n: packs }));
  return parts.join(" · ");
}

boardGrid.addEventListener("click", (event) => {
  const card = event.target.closest(".board-card");
  if (!card) return;
  const projectId = card.dataset.project;
  if (event.target.closest(".board-edit")) { editBoard(projectId); return; }
  selectProject(projectId);   // 进这个类目看卡片列表
  if (!event.detail) collectionTitle.focus({ preventScroll: true });
});

// 图板上右键 = 和侧栏里一样的项目菜单（重命名 / 编辑简介 / 删除）。
boardGrid.addEventListener("contextmenu", (event) => {
  const card = event.target.closest(".board-card");
  if (!card || card.dataset.project === "unfiled") return;
  event.preventDefault();
  openFolderMenu(card.dataset.project, event.clientX, event.clientY, card.querySelector(".board-open"));
});

function parseProjectAIKeywords(value) {
  const keywords = new Map();
  for (const part of value.normalize("NFKC").split(/[,、\r\n]/u)) {
    const keyword = part.trim().replace(/\s+/gu, " ");
    const key = keyword.toLowerCase();
    if (keyword && !keywords.has(key)) keywords.set(key, keyword);
  }
  return [...keywords.values()];
}

async function editBoard(projectId) {
  const project = projects.find((entry) => entry.id === projectId);
  if (!project) return;
  // 在图板上点铅笔 = 直接编辑这个项目的「名称 / 简介 / 封面」，
  // 比从前只能写一句简介更顺手。名称/封面留空就维持原样，简介留空则退回自动生成。
  //
  // 封面这里要显示「这个项目现在真正在用的那张」，而不是 project.cover（它常常是空的）：
  //   自己传过 → 显示传的那张；没传过 → 显示挑过的第一张 / 项目里第一篇的封面
  //   （侧栏缩略图也是这张）。显示的不是自定义封面时用 derived 标出来：
  //   那种封面没有「移除」的意义（移除后还是它），所以弹窗里禁用「移除封面」并说明来路。
  const storedCover = project.cover || "";
  const shownCover = projectCoverFor(projectId) || "";

  // 备选封面 = 这个项目里所有「能解析出图」的收藏，最新的排前面。
  // 只给有图的：没图的挑上去也拼不出东西。（最多列 48 张，够挑的了。）
  const candidates = items
    .filter((item) => (item.projectId || "") === projectId && resolveImage(item))
    .sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0))
    .slice(0, 48)
    .map((item) => ({ id: item.id, src: resolveImage(item), title: item.title || item.url || "" }));
  // 已经挑过的（按顺序），顺手把已经不存在的收藏剔除——存储里别留着死 id。
  const pickAlive = (list) => (Array.isArray(list) ? list : []).filter((id) => items.some((item) => item.id === id));
  const storedPick = pickAlive(project.coverPick);
  // 当前显示的那张到底是怎么来的，决定封面栏的说明文案。
  const source = storedCover ? "custom" : storedPick.length ? "picked" : shownCover ? "auto" : "none";
  const coverNotes = {
    custom: [tr("coverDefaultNote"), tr("coverRemoved")],
    picked: [tr("coverDefaultNote"), tr("coverReady")],
    auto: [tr("coverDefaultNote"), tr("coverReady")],
    none: [tr("coverDefaultNote"), tr("coverRemoved")]
  }[source];
  const existingKeywords = Array.isArray(project.aiKeywords) ? project.aiKeywords : [];
  const existingKeywordsText = existingKeywords.join(", ");
  const aiFields = aiState?.enabled ? [
    { name: "aiEligible", label: tr("aiProjectEligible"), type: "checkbox", value: project.aiEligible !== false },
    {
      name: "aiKeywords", label: tr("aiProjectKeywords"), value: existingKeywordsText,
      placeholder: tr("aiProjectKeywordsHint"), multiline: true, rows: 2,
      validate(value) {
        if (value === existingKeywordsText) return "";
        const keywords = parseProjectAIKeywords(value);
        if (keywords.length > 20 || keywords.some((keyword) => [...keyword].length > 64)) return tr("aiProjectKeywordLimit");
        return "";
      }
    }
  ] : [];

  const result = await LeafMoorDialog.prompt({
    title: tr("editProjectTitle", { name: project.name }),
    fields: [
      {
        name: "name",
        label: tr("projectNameLabel"),
        value: project.name,
        placeholder: tr("projectNamePlaceholder"),
        maxLength: 28
      },
      {
        name: "note",
        label: tr("projectNoteLabel"),
        value: project.note || "",
        placeholder: tr("projectNotePlaceholder"),
        multiline: true,
        rows: 3,
        maxLength: 200
      },
      ...aiFields
    ],
    cover: {
      name: "cover",
      label: tr("cover"),
      value: shownCover,
      derived: !storedCover,
      note: coverNotes[0],
      removedNote: coverNotes[1],
      // 封面组合：从项目里已抓到的封面里点选最多 3 张，拖拽决定顺序。
      // 传了 candidates 才会出现这一块（收藏条目的编辑弹窗不传，界面不变）。
      candidates,
      picks: storedPick,
      picksName: "coverPick",
      picksLabel: tr("coverPicks"),
      maxPicks: 3,
      picksNote: tr("coverPicksHint")
    },
    confirmText: tr("save")
  });
  if (!result?.ok) return;
  const nextName = (result.values?.name ?? "").trim();
  const nextNote = (result.values?.note ?? "").trim();
  const nextCover = (result.values?.cover ?? "") || "";
  const nameChanged = nextName && nextName !== project.name;
  const noteChanged = nextNote !== (project.note || "").trim();
  // 封面动没动，要跟「打开弹窗时看到的那张」比。关键是别把自动取的那张
  // 顺手写成项目自己的封面 —— 那样它就不再跟着项目里的新收藏变了。
  const coverChanged = nextCover !== shownCover && nextCover !== storedCover;
  // 封面组合：弹窗里给了备选就一定会带回一个数组（可能是空数组 = 全部取消）。
  // 没给备选（比如这个项目里还没有任何封面）时这份结果里没有这个键，那就维持原样。
  const nextPick = pickAlive(result.values?.coverPick ?? storedPick);
  const pickChanged = nextPick.join(",") !== storedPick.join(",");
  const aiEligible = result.values?.aiEligible;
  const eligibleChanged = typeof aiEligible === "boolean" && aiEligible !== (project.aiEligible !== false);
  const keywordsText = result.values?.aiKeywords;
  const aiKeywords = typeof keywordsText === "string" && keywordsText !== existingKeywordsText ? parseProjectAIKeywords(keywordsText) : existingKeywords;
  const keywordsChanged = JSON.stringify(aiKeywords) !== JSON.stringify(existingKeywords);
  if (!nameChanged && !noteChanged && !coverChanged && !pickChanged && !eligibleChanged && !keywordsChanged) return;
  // 名字若清空就沿用原来的，避免类目变成空白。
  const finalName = nameChanged ? nextName : project.name;
  if (nameChanged && projects.some((entry) => entry.id !== projectId && entry.name === finalName)) {
    showToast(tr("duplicateProject"));
    return;
  }
  const patch = {
    ...(nameChanged ? { name: finalName } : {}),
    ...(noteChanged ? { note: nextNote } : {}),
    ...(coverChanged ? { cover: nextCover } : {}),
    ...(pickChanged ? { coverPick: nextPick } : {}),
    ...(eligibleChanged ? { aiEligible } : {}),
    ...(keywordsChanged ? { aiKeywords } : {})
  };
  if (!await commitProjectMutation({ type: "UPDATE_PROJECT", id: projectId, patch })) return;
  render();
  // 提示按实际改了什么来写，不啰嗦。
  const changed = [
    nameChanged ? tr("projectUpdateName") : "",
    noteChanged ? tr("projectUpdateNote") : "",
    coverChanged ? tr("projectUpdateCover") : "",
    pickChanged ? tr("projectUpdateCollage") : "",
    eligibleChanged || keywordsChanged ? tr("aiProjectUpdate") : ""
  ].filter(Boolean).join(" · ");
  showToast(nameChanged ? tr("projectUpdated", { name: finalName, changes: changed }) : tr("projectChangesSaved", { changes: changed }));
}

function nextLibraryRender(fn) {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(fn, { timeout: 250 });
  else window.setTimeout(fn, 16);
}

function renderCards(visible, start, token) {
  if (token !== libraryRenderToken) return;
  const end = Math.min(start + LIBRARY_RENDER_BATCH, visible.length);
  const pendingCards = document.createDocumentFragment();
  for (let index = start; index < end; index += 1) {
    const item = visible[index];
    let card = cardMap.get(item.id);
    const content = card && cardContent.get(card);
    if (!card) { card = createCard(item); cardMap.set(item.id, card); }
    else if (content?.item !== item || content.projects !== projects || content.covers !== covers ||
      content.language !== document.documentElement.lang || content.picker !== pickerReady()) updateCard(card, item);
    else syncCardSelection(card);
    const next = grid.children[index];
    if (!next && card.parentNode !== grid) pendingCards.append(card);
    else if (next !== card) grid.insertBefore(card, next || null);
  }
  if (pendingCards.childNodes.length) grid.append(pendingCards);
  applyCurrentHighlight();
  if (initialLocateItemId && cardMap.has(initialLocateItemId)) {
    const targetId = initialLocateItemId;
    initialLocateItemId = null;
    requestAnimationFrame(() => locateCard(targetId));
  } else if (end >= visible.length) {
    // 当前筛选里没有这篇时尊重筛选，不强行跳档；同时结束这次定位任务。
    initialLocateItemId = null;
  }
  restoreSettingsScroll(end >= visible.length);
  if (end < visible.length) nextLibraryRender(() => renderCards(visible, end, token));
}

// YouTube 的最大分辨率封面（maxresdefault）对部分视频并不存在，
// 加载失败时逐级降到 hq720 / hqdefault / mqdefault，而不是让卡片留下空白。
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

// 把「正在读」那篇标出来（全屏与侧栏都会用到这个共享标记）。
function applyCurrentHighlight() {
  const candidate = cardMap.get(currentItemId);
  const card = candidate?.classList.contains("is-tab-pack") ? null : candidate || null;
  if (card === highlightedCard) return;
  highlightedCard?.classList.remove("is-current");
  highlightedCard?.querySelector(".title-link").removeAttribute("aria-current");
  if (card) {
    card.dataset.currentLabel = tr("currentReading");
    card.classList.add("is-current");
    card.querySelector(".title-link").setAttribute("aria-current", "page");
  }
  highlightedCard = card;
}

// 把「正在读」的卡片滚进可视区域（只在该页面还活着时调用，比如从侧栏点开、
// 全屏标签页还没跳走时；标签页一旦导航走就别滚了）。
function locateCard(id) {
  if (!id) return;
  const card = cardMap.get(id);
  // jsdom / 极端环境下没有 scrollIntoView，包一层避免报错（真实浏览器里才有用）。
  if (card && typeof card.scrollIntoView === "function") {
    const behavior = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
    card.scrollIntoView({ block: "center", behavior });
  }
}

// 卡片是复用的 DOM，封面换了要能同步刷新（用户自己上传/移除封面时尤其明显）。
const coverPlaceholders = new WeakMap();
const coverPrints = ["ridge", "water", "grove", "island", "flight"];

// 按项目或收藏 ID 固定选画。排序、改名和重新打开都不会换图。
function printFor(id, prints = coverPrints) {
  let hash = 0;
  for (const ch of String(id)) hash = (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0;
  return prints[hash % prints.length];
}
function applyCover(card, item) {
  const cover = card.querySelector(".cover");
  if (!cover) return;
  // 插画只用于本地展示，不作为网页封面保存或发送给模型。
  let placeholder = coverPlaceholders.get(card);
  if (!placeholder) {
    placeholder = cover.querySelector(".cover-placeholder");
    if (placeholder) {
      placeholder.dataset.print = printFor(item.id);
      coverPlaceholders.set(card, placeholder);
    }
  }
  const current = cover.querySelector("img.cover-img");
  const src = resolveImage(item);
  if (src) {
    // 封面没变就别动 DOM，省得图片重新加载闪一下。
    if (current && current.getAttribute("src") === src) return;
    const img = document.createElement("img");
    img.className = "cover-img";
    // 小红书等站点的图片 CDN 会拒绝带 chrome-extension:// Referer 的请求（403），
    // 明确声明「不发 Referer」它们才会正常返回图片。
    img.referrerPolicy = "no-referrer";
    img.src = src;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      // 旧图片的迟到错误不能替换用户刚选的新封面，也无需继续尝试备用地址。
      if (img.parentNode !== cover) return;
      const fallback = nextCoverFallback(img.src);
      if (fallback) img.src = fallback;
      else if (placeholder) cover.replaceChildren(placeholder);
    });
    // 有真实封面就替换掉占位，避免占位与封面上下叠在一起。
    cover.replaceChildren(img);
  } else if (current || (placeholder && !cover.contains(placeholder))) {
    if (placeholder) cover.replaceChildren(placeholder);
    else cover.replaceChildren();
  }
}

function createCard(item) {
  const fragment = template.content.cloneNode(true);
  const card = fragment.querySelector(".card");
  const favicon = fragment.querySelector(".favicon");
  card.dataset.id = item.id;
  card.draggable = true;
  fragment.querySelector("time").textContent = formatTime(item.savedAt);
  favicon.addEventListener("error", () => { favicon.hidden = true; });
  if (selectMode) setCardSelectionMode(card, true);
  updateCard(card, item);
  return card;
}

function showCardProject(select, id, fallbackName) {
  const projectId = id || "";
  const name = projectFor(projectId)?.name || fallbackName || tr("inbox");
  select.dataset.projectId = projectId;
  const tip = tr("changePageProject", { name });
  if (select.title !== tip) select.title = tip;
  const selected = select.selectedOptions[0];
  if (select.options.length === 1 && selected?.value === projectId && selected.textContent === name) return;
  select.replaceChildren(new Option(name, projectId));
}

function fillNativeProjectSelect(select) {
  const projectId = select.dataset.projectId || "";
  const options = [new Option(tr("inbox"), "")];
  const sections = new Map(projectGroups.map(group => [group.id, group.name]));
  sections.set("", tr("ungrouped"));
  const buckets = new Map([...sections].map(([id, label]) => {
    const group = document.createElement("optgroup");
    group.label = label;
    return [id, group];
  }));
  for (const project of projects) {
    if (project.archived && project.id !== projectId) continue;
    const option = new Option(project.name, project.id);
    if (!projectGroups.length) options.push(option);
    else (buckets.get(project.groupId) || buckets.get("")).append(option);
  }
  options.push(...[...buckets.values()].filter(group => group.childElementCount));
  if (projectId && !projectFor(projectId)) options.push(new Option(tr("inbox"), projectId));
  select.replaceChildren(...options);
  select.value = projectId;
}

function updateCard(card, item) {
  cardContent.set(card, { item, projects, covers, language: document.documentElement.lang, picker: pickerReady() });
  const pack = isTabPack(item);
  card.classList.toggle("is-read", !pack && item.status === "done");
  card.classList.toggle("is-reading", !pack && item.status === "reading");
  card.querySelector(".select-check").setAttribute("aria-label", tr(pack ? "selectTabPack" : "selectItem"));
  const readToggle = card.querySelector(".read-toggle");
  const favicon = card.querySelector(".favicon");
  if (pack || card.classList.contains("is-tab-pack")) {
    card.classList.toggle("is-tab-pack", pack);
    card.querySelector(".tab-pack-cover").hidden = !pack;
    const restore = card.querySelector(".restore-tab-pack");
    const preview = card.querySelector(".view-tab-pack");
    restore.hidden = !pack;
    preview.hidden = !pack;
    if (pack) {
      setText(restore, tr("restoreTabPack"));
      setText(preview, tr("viewTabPack"));
    }
    const edit = card.querySelector(".edit");
    edit.title = tr(pack ? "renameTabPack" : "editItemAria");
    edit.setAttribute("aria-label", edit.title);
    const remove = card.querySelector(".delete");
    remove.title = tr(pack ? "deleteTabPack" : "deleteSave");
    remove.setAttribute("aria-label", remove.title);
    readToggle.hidden = pack;
  }
  if (!pack) {
    const label = readToggleLabel(item.status);
    setText(readToggle, label);
    readToggle.setAttribute("aria-label", label);
    setOverflowTitle(readToggle, label);
  }
  // 标题和摘要也能同步跟上：卡片是复用的 DOM（只在第一次出现时新建），
  // 不同步的话，改完标题、或重复收藏抓到更好的信息，卡片上会一直是旧文字。
  setText(card.querySelector(".title-link h2"), item.title || (pack ? tr("tabPack") : ""));
  setText(card.querySelector(".description"), pack ? "" : itemSummary(item));
  syncQuickButton(card, item);
  setText(card.querySelector(".source-name"), pack ? tr("tabPackCardCount", { n: tabPackTabs(item).length }) : item.source);
  if (pack || !item.favicon) {
    if (favicon.hasAttribute("src")) favicon.removeAttribute("src");
    favicon.hidden = true;
  } else if (favicon.getAttribute("src") !== item.favicon) {
    favicon.hidden = false;
    favicon.src = item.favicon;
  }
  // 修饰键直接走 href，因此链接本身也只能放 http/https。
  const validUrl = safeTarget(item.url);
  const target = pack ? "" : validUrl || "#";
  const openDirect = card.querySelector(".open-direct");
  if (openDirect) {
    const canOpen = !pack && Boolean(validUrl);
    openDirect.hidden = !canOpen;
    if (canOpen) {
      const openTip = tr("itemOpenDirectHint");
      const openLabel = tr("itemOpenPage");
      if (openDirect.title !== openTip) openDirect.title = openTip;
      if (openDirect.getAttribute("aria-label") !== openLabel) openDirect.setAttribute("aria-label", openLabel);
    }
  }
  const hint = pack ? "" : tr("itemCardClickHint");
  for (const link of card.querySelectorAll(".title-link, .cover-link")) {
    if (!target) link.removeAttribute("href");
    else if (link.getAttribute("href") !== target) link.href = target;
    if (pack) link.removeAttribute("aria-haspopup");
    else if (!link.hasAttribute("aria-haspopup")) link.setAttribute("aria-haspopup", "dialog");
    if (link.title !== hint) link.title = hint;
    if (link.classList.contains("cover-link")) {
      const name = item.title || item.source || hint;
      if (link.getAttribute("aria-label") !== name) link.setAttribute("aria-label", name);
    }
  }
  if (!pack) applyCover(card, item);
  const projectSelect = card.querySelector(".project-select");
  if (projectSelect.dataset.projectId !== (item.projectId || "") || document.activeElement !== projectSelect || pickerReady()) {
    showCardProject(projectSelect, item.projectId);
  }
  syncCardSelection(card);
}

// 只在文字真的变了时才写 DOM —— 避免每次重渲染都惊动浏览器重新排版。
function setText(element, value) {
  if (!element) return;
  const next = value == null ? "" : String(value);
  if (element.textContent !== next) element.textContent = next;
}

// ── 查看收藏详情 ──────────────────────────────────────────
function isPageCardSurface(target) {
  const control = target.closest("button, select, input, label, a");
  return !control || control.matches(".title-link, .cover-link");
}

// 正在读只引用共享的当前收藏。搜索和归档保持原来的结果范围。
function readingCandidate() {
  if (!currentItemId || query || activeProject === "archive") return null;
  if (!isBoardView() && !visibleItemIds.has(currentItemId)) return null;
  const item = items.find(entry => entry.id === currentItemId);
  return item && !isTabPack(item) && !itemIsArchived(item) && matchesReadFilter(item) && safeTarget(item.url) ? item : null;
}

function syncReadingImage(src) {
  const image = readingSpot.querySelector(".reading-art");
  if (src === readingImageSource) return;
  readingImageSource = src;
  image.hidden = true;
  if (!src) {
    image.removeAttribute("src");
    return;
  }
  image.onload = () => { image.hidden = false; };
  image.onerror = () => {
    const fallback = nextCoverFallback(image.src);
    if (fallback) image.src = fallback;
    else image.hidden = true;
  };
  image.src = src;
}

function syncReadingSpot() {
  const candidate = readingCandidate();
  const item = candidate && candidate.id !== collapsedReadingId ? candidate : null;
  if (readingItem !== item && menuTrigger === readingMore) closeFolderMenu();
  readingItem = item;
  if (readingSpot.dataset.id !== (item?.id || "")) {
    readingSpot.dataset.id = item?.id || "";
    readingSpot.dataset.landscape = item ? printFor(item.id, landscapes) : "";
  }
  readingSpot.hidden = !item;
  restoreReading.hidden = !candidate || !!item;
  // 同一份标题和计数在阅读横幅下方显示。收起后恢复湖景页头。
  if (item && heading.parentElement !== collectionBar) collectionBar.prepend(heading);
  if (!item && heading.parentElement === collectionBar) collectionBar.before(heading);
  syncReadingImage(item && !isBoardView() ? resolveImage(item) : "");
  if (item) {
    const url = safeTarget(item.url);
    const source = item.source || new URL(url).hostname;
    setText(readingSpot.querySelector(".reading-origin"), isBoardView() ? projectFor(item.projectId)?.name || tr("inbox") : source);
    const title = readingSpot.querySelector("#readingTitle");
    setText(title, item.title || source);
    title.href = url;
    title.title = tr("itemCardClickHint");
    const summary = readingSpot.querySelector(".reading-summary");
    const text = itemSummary(item);
    // 横幅只摘第一句，完整简介保留在详情中。短引子和没有句号的内容按两行截断。
    const lead = text.match(/^.{16,}?(?:[。！？]|[.!?](?=\s|$))/u);
    setText(summary, lead?.[0] || text);
    summary.hidden = !text || text === tr("noDescription");
    syncQuickButton(readingSpot, item);
  }
}

readingSpot.querySelector(".reading-actions").insertBefore(
  template.content.querySelector(".ai-quick-write").cloneNode(true), readingMore
);
readingSpot.addEventListener("click", event => {
  const item = readingItem;
  if (!item) return;
  if (event.target.closest(".reading-more")) {
    if (menuTrigger === readingMore) closeFolderMenu(true);
    else openItemMenu(item.id, 0, 0, readingMore);
  } else if (event.target.closest(".ai-quick-write")) {
    void window.LeafMoorWritingUI?.runQuickAction(event, item, collectionGeneration, reportQuickWriting);
  } else if (event.target.closest(".reading-open")) {
    void openItem(item);
  } else if (!event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    showItemDetails(item, event);
  }
});
readingSpot.addEventListener("contextmenu", event => {
  if (!readingItem) return;
  event.preventDefault();
  openItemMenu(readingItem.id, event.clientX, event.clientY, readingMore);
});
restoreReading.addEventListener("click", () => {
  collapsedReadingId = null;
  syncReadingSpot();
  if (readingItem) readingSpot.querySelector(".reading-open").focus();
});

function setDetailImage(selector, src) {
  const image = itemDetails.querySelector(selector);
  if (!src) {
    image.hidden = true;
    image.removeAttribute("src");
  } else if (image.getAttribute("src") !== src) {
    image.hidden = false;
    image.onerror = () => { image.hidden = true; };
    image.src = src;
  }
}

function renderItemDetails(item) {
  const url = safeTarget(item.url);
  const source = item.source || (url ? new URL(url).hostname : "");
  setText(itemDetails.querySelector(".detail-source"), source);
  setText(itemDetails.querySelector("h2"), item.title || source || tr("itemFallback"));
  setText(itemDetails.querySelector(".detail-summary"), itemSummary(item));
  setText(itemDetails.querySelector(".detail-project span"), projectFor(item.projectId)?.name || tr("inbox"));
  const saved = new Date(item.savedAt);
  const date = item.savedAt && Number.isFinite(saved.getTime())
    ? saved.toLocaleDateString(document.documentElement.lang || "zh-CN", { dateStyle: "medium" }) : "";
  setText(itemDetails.querySelector("time"), date ? tr("itemSavedDate", { date }) : "");
  setDetailImage(".detail-favicon", item.favicon);
  const cover = cardMap.get(item.id)?.querySelector(".cover-img");
  itemDetails.querySelector(".detail-heading").dataset.print = printFor(item.id);
  setDetailImage(".detail-cover", cover?.src || resolveImage(item));
  itemDetails.querySelector(".detail-open").disabled = !url;
  if (detailVideoNotes) window.LeafMoorDeepUI?.mount(detailVideoNotes, item, collectionGeneration);
}

function showItemDetails(item, event) {
  detailItemId = item.id;
  openingClick = event.detail ? { x: event.clientX, y: event.clientY, time: event.timeStamp } : null;
  itemDetails.classList.toggle("pointer-opened", event.detail > 0);
  renderItemDetails(item);
  itemDetails.showModal();
  itemDetails.querySelector(".detail-reading").scrollTop = 0;
}

itemDetails.addEventListener("close", () => {
  if (!itemDetails.open && detailVideoNotes) window.LeafMoorDeepUI?.unmount(detailVideoNotes);
});

itemDetails.addEventListener("click", (event) => {
  // 首击同步打开弹窗，第二击会落在弹窗或遮罩上。只有紧接着的同位置点击
  // 才属于原卡片。浏览器切换目标后可能重新计数，此时用两次事件的时间差判断。
  const first = openingClick;
  openingClick = null;
  const doubleClick = first && event.detail > 0 &&
    Math.abs(event.clientX - first.x) <= 6 && Math.abs(event.clientY - first.y) <= 6 &&
    (event.detail === 2 || event.timeStamp - first.time <= 350);
  if (doubleClick || event.target.closest(".detail-open")) {
    event.preventDefault();
    if (doubleClick) contextHints?.complete("library");
    const item = items.find((entry) => entry.id === detailItemId);
    itemDetails.close();
    if (item && !isTabPack(item)) void openItem(item);
  } else if (event.target === itemDetails || event.target.closest(".detail-close")) {
    itemDetails.close();
  }
});

// ── 编辑收藏的标题 / 摘要 ──────────────────────────────────
// 没抓到摘要时存的就是「暂无摘要」这几个字，编辑时要把占位当成「空」显示给用户。
const NO_SUMMARY = "暂无摘要";
const IS_EMPTY_SUMMARY = /^\s*(暂无摘要|No summary)?\s*$/i;

function itemSummary(item) {
  return window.LeafMoorWritingUI?.xPostPreview(item) ||
    (IS_EMPTY_SUMMARY.test(item.description ?? "") ? tr("noDescription") : item.description);
}

// 自动抓取难免有偏差（标题带站名、摘要抓成导航文字），所以允许用户自己改。
// 改过的会被标记为 titleEdited / descriptionEdited，
// 之后再次收藏同一网址时，后台不会再拿自动抓取的结果覆盖掉用户手写的版本。
async function editItem(item, { openWriting = false } = {}) {
  const generation = collectionGeneration;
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
    // 移除封面后，收藏库只在卡片上展示本地插画。
    cover: pack ? undefined : { name: "cover", label: tr("cover"), value: originalCover },
    fields,
    renderExtra: pack ? undefined : (mount, context) => {
      editor = window.LeafMoorWritingUI?.renderEditor(mount, context, item, fields, Boolean(safeTarget(item.url)), generation,
        { openWriting, ready: aiState?.ready, visionReady: aiState?.visionReady });
    },
    onSubmit(values) {
      return editor?.save(values, originalCover)?.then(saved => (editorSaved = saved?.success === true));
    },
    confirmText: tr("save")
  });
  if (!result?.ok) return;
  if (editorSaved) { showToast(tr("changesSaved")); return; }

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
  if (!Object.keys(patch).length && cover === undefined) { showToast(tr("noChanges")); return; }
  if (!await commitItemMutation("update", [item.id], patch, cover)) return;
  showToast(tr("changesSaved"));
}

// 只在用户主动换范围时回到列表开头。后台同步和普通编辑不打断浏览。
function resetResultsScroll() {
  if (!window.scrollY) return;
  const top = window.matchMedia?.("(max-width: 620px)").matches
    ? Math.max(0, document.querySelector("main").getBoundingClientRect().top + window.scrollY)
    : 0;
  if (window.scrollY > top) window.scrollTo({ top, behavior: "instant" });
}

function selectProject(projectId, { asHome = false } = {}) {
  const next = normalizeProject(projectId);
  const fromSearch = !projectSearchBar.hidden;
  if (fromSearch) setProjectSearch(false);
  const wasFollowing = followedGroupId !== null;
  followedGroupId = null;
  const revealed = revealProjectGroup(next);
  if (next !== activeProject || query) resetResultsScroll();
  clearSearch();
  if (next !== activeProject) changeSelectionContext();
  activeProject = next;
  pageTitleMode = asHome ? "home" : "section";
  // 切换项目只改变选中状态，保留原按钮、键盘焦点和双击目标。
  if (cardProjects !== projects || renamingId || wasFollowing) renderProjects();
  else syncProjectNavigation();
  revealActiveProject();
  if (fromSearch) void Promise.resolve(revealed).then(() => {
    if (activeProject === next && document.activeElement === findProject) {
      projectListEl.querySelector(".project-nav.active")?.focus({ preventScroll: true });
    }
  });
  render();
  libraryStore.set({ [ACTIVE_PROJECT_KEY]: activeProject });
}

function revealActiveProject() {
  const active = projectListEl.querySelector(".project-nav.active");
  if (active) {
    // 只滚动左栏，不让浏览器同时滚动收藏列表。
    const list = projectListEl.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (horizontalProjects?.matches) {
      if (row.left < list.left) projectListEl.scrollLeft += row.left - list.left;
      else if (row.right > list.right) projectListEl.scrollLeft += row.right - list.right;
    } else if (row.top < list.top) projectListEl.scrollTop += row.top - list.top;
    else if (row.bottom > list.bottom) projectListEl.scrollTop += row.bottom - list.bottom;
  }
}

function normalizeProject(projectId) {
  if (projectId === "archive" || projectId === "all" || projectId === "unfiled") return projectId;
  return projects.some((project) => project.id === projectId) ? projectId : "all";
}

// ── 项目置顶 ────────────────────────────────────────────────
// 保留图板和其他入口共用的项目顺序。左栏在每个分组内按这个顺序显示。
function sortPinnedFirst(list) {
  const pinned = list.filter((project) => project.pinned);
  const rest = list.filter((project) => !project.pinned);
  return [...pinned, ...rest];
}

async function toggleProjectPin(id) {
  const project = projects.find((entry) => entry.id === id);
  if (!project) return;
  const result = await commitProjectMutation({ type: "TOGGLE_PROJECT_PIN", id });
  if (!result) return;
  renderProjects();
  showToast(tr(result.pinned ? "pinDone" : "unpinDone", { name: project.name }));
}

function syncProjectNavigation() {
  const current = projectFor(activeProject);
  const groupId = groupIdFor(current);
  for (const header of projectListEl.querySelectorAll(".project-group")) {
    const contains = !!current && !current.archived && header.dataset.group === groupId;
    header.classList.toggle("has-current", contains);
    const toggle = header.querySelector(".group-toggle");
    const foldedCurrent = contains && toggle.getAttribute("aria-expanded") === "false";
    const caption = header.querySelector(".group-current");
    caption.hidden = !foldedCurrent;
    setText(caption, foldedCurrent ? current.name : "");
    if (foldedCurrent) {
      toggle.title = header.querySelector(".group-name").textContent + " · " + tr("groupCurrent") + " · " + current.name;
    } else if (toggle.hasAttribute("title")) {
      toggle.removeAttribute("title");
    }
  }
  for (const button of document.querySelectorAll(".project-sidebar .project-nav, #openArchive")) {
    const active = (button.dataset.project || "archive") === activeProject;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

// 分组只组织左栏，收藏、图板和 AI 仍使用原来的项目 ID。
const projectSearch = document.querySelector("#projectSearch");
const projectSearchBar = document.querySelector("#projectSearchBar");
const findProject = document.querySelector("#findProject");
const createGroupButton = document.querySelector("#newGroup");
const toggleGroups = document.querySelector("#toggleGroups");
let searchOrigin;

function groupArtwork() {
  const icon = groupElement("span", "group-art");
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

function groupElement(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function groupNameFor(project) {
  return projectGroups.find(group => group.id === project?.groupId)?.name || "";
}

function groupIdFor(project) {
  return projectGroups.some(group => group.id === project?.groupId) ? project.groupId : "";
}

function groupHeader(id) {
  return projectListEl.querySelector(`.project-group[data-group="${cssEscape(id)}"]`);
}

function focusGroup(id) {
  const button = groupHeader(id)?.querySelector(".group-toggle") || createGroupButton;
  button.focus({ preventScroll: true });
  button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function setProjectSearch(open) {
  if (open) searchOrigin = { top: projectListEl.scrollTop, left: projectListEl.scrollLeft };
  findProject.setAttribute("aria-expanded", String(open));
  projectSearchBar.hidden = !open;
  findProject.parentElement.hidden = open;
  if (!open && projectSearch.value) {
    projectSearch.value = "";
    renderProjectRows();
  }
  if (!open && searchOrigin) {
    projectListEl.scrollTop = searchOrigin.top;
    projectListEl.scrollLeft = searchOrigin.left;
    searchOrigin = null;
  }
  (open ? projectSearch : findProject).focus({ preventScroll: true });
}

findProject.addEventListener("click", () => setProjectSearch(true));
document.querySelector("#closeProjectSearch").addEventListener("click", () => setProjectSearch(false));
createGroupButton.addEventListener("click", () => editGroup());
projectSearch.addEventListener("input", () => {
  renderProjectRows();
  projectListEl.scrollTop = projectListEl.scrollLeft = 0;
});
projectSearch.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    setProjectSearch(false);
  } else if (event.key === "Enter" || event.key === "ArrowDown") {
    const first = projectListEl.querySelector(".project-nav");
    if (!first) return;
    event.preventDefault();
    if (event.key === "ArrowDown") first.focus();
    else first.click();
  }
});

projectListEl.addEventListener("keydown", event => {
  if (projectSearchBar.hidden || event.isComposing || !event.target.matches(".project-nav")) return;
  if (event.key === "Escape") {
    event.preventDefault();
    projectSearch.focus();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const rows = [...projectListEl.querySelectorAll(".project-nav")];
  const next = rows.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1);
  if (next < 0) projectSearch.focus();
  else rows[next]?.focus();
});

toggleGroups.addEventListener("click", async () => {
  followedGroupId = null;
  toggleGroups.disabled = true;
  try {
    await changeGroup("collapseAll", { collapsed: toggleGroups.dataset.action === "collapse" });
  } finally {
    toggleGroups.disabled = false;
  }
});

async function changeGroup(operation, fields, reportError = showToast) {
  const previousGroups = projectGroups;
  const previousProjects = projects;
  const result = await chrome.runtime.sendMessage({ type: "PROJECT_GROUP", operation, ...fields }).catch(() => null);
  if (!result?.ok) {
    reportError(tr(["duplicateGroup", "invalidGroup"].includes(result?.error) ? result.error : "operationFailed"));
    return null;
  }
  // storage 通知通常先到。只有本窗口还没有收到更新时才补读，以便定位新行。
  if (previousGroups === projectGroups && previousProjects === projects) {
    const keys = [GROUPS_KEY];
    if (operation === "collapseAll") keys.push(UNGROUPED_COLLAPSED_KEY);
    else if (operation !== "collapse" && operation !== "reorder") keys.push(PROJECTS_KEY);
    const stored = await libraryStore.get(keys);
    if (previousGroups === projectGroups) {
      projectGroups = stored[GROUPS_KEY] || [];
      if (operation === "collapseAll") ungroupedCollapsed = stored[UNGROUPED_COLLAPSED_KEY] === true;
    }
    if (keys.includes(PROJECTS_KEY) && previousProjects === projects) projects = sortPinnedFirst(stored[PROJECTS_KEY] || []);
    renderProjectRows();
  }
  return result;
}

async function setGroupCollapsed(id, collapsed) {
  if (followedGroupId === id) followedGroupId = null;
  if (id) {
    if (!await changeGroup("collapse", { id, collapsed })) return;
  } else {
    await libraryStore.set({ [UNGROUPED_COLLAPSED_KEY]: collapsed });
    if (ungroupedCollapsed !== collapsed) {
      ungroupedCollapsed = collapsed;
      renderProjectRows();
    }
  }
}

// 从侧栏跟随正在读的项目时只在当前窗口临时展开，不改用户保存的折叠偏好。
function followExternalProject(id) {
  const project = projectFor(id);
  const group = projectGroups.find(entry => entry.id === project?.groupId);
  const reveal = project && !project.archived && projectGroups.length && (group ? group.collapsed : ungroupedCollapsed);
  const next = reveal ? group?.id || "" : null;
  if (next === followedGroupId) return;
  followedGroupId = next;
  renderProjectRows();
}

function revealProjectGroup(id) {
  const project = projects.find(entry => entry.id === id);
  if (!project || project.archived || !projectGroups.length) return;
  const group = projectGroups.find(entry => entry.id === project.groupId);
  if (group ? group.collapsed : ungroupedCollapsed) {
    return setGroupCollapsed(group?.id || "", false).then(revealActiveProject);
  }
}

function renderGroupMembers(host, choices, names, groupId, selected) {
  const box = groupElement("div", "group-members");
  const title = groupElement("div", "group-member-title", tr("groupMembers"));
  const selectVisible = groupElement("button", "group-select-visible");
  selectVisible.type = "button";
  title.append(selectVisible);
  const list = groupElement("div", "group-member-list");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", tr("groupMembers"));
  const empty = groupElement("p", "group-empty", tr("groupNoMatch"));
  const summary = groupElement("p", "group-selection-summary");
  summary.setAttribute("role", "status");
  const search = groupElement("input", "lod-input group-member-search");
  const rows = [];
  let visible = [];
  let allChecked = false;

  function updateSelection() {
    allChecked = visible.length > 0 && visible.every(({ input }) => input.checked);
    selectVisible.disabled = !visible.length;
    const filtered = !!search.value.trim();
    selectVisible.textContent = tr(filtered
      ? (allChecked ? "groupClearMatches" : "groupSelectMatches")
      : (allChecked ? "groupClearAll" : "groupSelectAll"));
    const transfers = rows.filter(({ input, moving }) => moving && input.checked).length;
    summary.textContent = tr("groupSelected", { n: selected.size });
    if (transfers) summary.append(groupElement("span", "group-transfers", tr("groupTransfers", { n: transfers })));
  }

  function filterMembers() {
    const term = search.value.trim().toLowerCase();
    visible = rows.filter(entry => {
      entry.row.hidden = !entry.searchText.includes(term);
      return !entry.row.hidden;
    });
    empty.hidden = !!visible.length;
    list.scrollTop = 0;
    updateSelection();
  }

  function check(input, value) {
    input.checked = value;
    if (value) selected.add(input.value);
    else selected.delete(input.value);
  }
  selectVisible.addEventListener("click", () => {
    for (const { input } of visible) check(input, !allChecked);
    updateSelection();
  });
  box.append(title);
  if (choices.length > 6) {
    search.type = "search";
    search.placeholder = tr("groupFind");
    search.setAttribute("aria-label", search.placeholder);
    search.addEventListener("input", filterMembers);
    search.addEventListener("keydown", event => {
      if ((event.key === "Enter" || event.key === "ArrowDown") && !event.isComposing) {
        event.preventDefault();
        visible[0]?.input.focus();
      }
    });
    const field = groupElement("div", "group-member-filter");
    field.append(projectSearchBar.querySelector("svg").cloneNode(true), search);
    box.append(field);
  }

  // 只在打开弹窗时把已选项排到前面。勾选期间不换行，方便连续操作。
  for (const project of choices.sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)))) {
    const row = groupElement("label", "group-member");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = project.id;
    input.checked = selected.has(project.id);
    input.addEventListener("change", () => {
      check(input, input.checked);
      updateSelection();
    });
    const from = names.get(project.groupId);
    const moving = !!from && project.groupId !== groupId;
    const thumb = projectThumb(project.name, projectCoverFor(project.id, projectContents.get(project.id) || []));
    thumb.setAttribute("aria-hidden", "true");
    const name = groupElement("span", "group-member-name", project.name);
    setOverflowTitle(name, project.name);
    row.append(thumb, name);
    if (moving) {
      const source = groupElement("small", "group-member-source", from);
      setOverflowTitle(source, from);
      row.append(source);
    }
    row.append(input);
    list.append(row);
    rows.push({ row, input, moving, searchText: [project.name, from || tr("ungrouped")].join(" ").toLowerCase() });
  }
  list.append(empty);
  box.append(list, summary);
  host.append(box);
  filterMembers();
}

async function editGroup(group = null, initialProject = null) {
  const groupId = group?.id;
  const choices = projects.filter(project => !project.archived);
  const names = new Map(projectGroups.map(entry => [entry.id, entry.name]));
  const original = new Set(choices.filter(project => groupId && project.groupId === groupId).map(project => project.id));
  const selected = new Set(original);
  if (initialProject) selected.add(initialProject);
  let saved;
  let showError;
  const result = await LeafMoorDialog.prompt({
    title: tr(group ? "groupManage" : "newGroup"),
    icon: groupArtwork(),
    fields: [{
      name: "name", label: tr("groupName"), placeholder: tr("groupPlaceholder"),
      value: group?.name || "", maxLength: 28,
      validate(value) {
        const name = value.trim().replace(/\s+/g, " ").toLowerCase();
        if (!name) return tr("groupRequired");
        if (projectGroups.some(entry => entry.id !== groupId && entry.name.toLowerCase() === name)) return tr("duplicateGroup");
        return "";
      }
    }],
    focusFirstField: !group,
    confirmText: tr(group ? "save" : "create"),
    renderExtra(host) {
      const error = groupElement("p", "group-error");
      error.setAttribute("role", "alert");
      showError = text => {
        error.textContent = text;
        host.prepend(error);
        host.hidden = false;
        error.scrollIntoView?.({ block: "nearest" });
      };
      if (choices.length) renderGroupMembers(host, choices, names, groupId, selected);
    },
    async onSubmit({ name }) {
      saved = await changeGroup(group ? "rename" : "create", {
        ...(group && { id: groupId, originalName: group.name }), name: name.trim(),
        addIds: [...selected].filter(id => !original.has(id)),
        removeIds: [...original].filter(id => !selected.has(id)),
        previousGroups: choices.filter(p => selected.has(p.id) && !original.has(p.id))
          .map(p => [p.id, p.groupId || null])
      }, showError);
      return !!saved;
    }
  });
  if (result?.ok) {
    if (!projectSearchBar.hidden) setProjectSearch(false);
    focusGroup(groupId || saved.group.id);
  }
}

async function dissolveGroup(group) {
  if (!await LeafMoorDialog.confirm({
    title: tr("groupDissolveTitle", { name: group.name }), message: tr("groupDissolveHint"),
    confirmText: tr("groupDissolve"), tone: "danger"
  })) return;
  if (await changeGroup("delete", { id: group.id })) {
    if (ungroupedCollapsed) await setGroupCollapsed("", false);
    focusGroup("");
  }
}

async function reorderGroup(id, beforeId) {
  if (await changeGroup("reorder", { id, beforeId })) focusGroup(id);
}

function openGroupMenu(group, trigger, x, y) {
  if (menuTrigger === trigger) { closeFolderMenu(true); return; }
  closeFolderMenu();
  const index = projectGroups.findIndex(entry => entry.id === group.id);
  if (index < 0) return;
  const menu = groupElement("div", "folder-menu");
  menu.setAttribute("role", "menu");
  menu.append(groupElement("p", "folder-menu-title", group.name),
    menuItem(tr("groupManage"), "pencil", () => editGroup(group)),
    menuItem(tr("createInGroup"), "plus", () => promptCreateProject(group.id)));
  if (index > 0) menu.append(menuItem(tr("groupUp"), "up", () => reorderGroup(group.id, projectGroups[index - 1].id)));
  if (index < projectGroups.length - 1) menu.append(menuItem(tr("groupDown"), "down", () => reorderGroup(group.id, projectGroups[index + 2]?.id || null)));
  menu.append(menuItem(tr("groupDissolve"), "ungroup", () => dissolveGroup(group), true));
  showMenu(menu, x, y, trigger);
}

async function moveProjectToGroup(projectId, groupId, beforeId) {
  const result = await changeGroup("move", { projectId, groupId: groupId || null, beforeId });
  if (!result) return;
  if (!projectSearchBar.hidden) setProjectSearch(false);
  if (!groupId && ungroupedCollapsed) await setGroupCollapsed("", false);
  const row = projectListEl.querySelector(`.project-row[data-project="${cssEscape(projectId)}"]`);
  row?.querySelector(".project-nav").focus({ preventScroll: true });
  row?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  const group = projectGroups.find(entry => entry.id === groupId);
  showToast(group ? tr("groupMoved", { name: group.name }) : tr("groupMovedOut"));
}

function openMoveGroupMenu(project, trigger, x, y) {
  if (!projectGroups.length) { void editGroup(null, project.id); return; }
  const menu = groupElement("div", "folder-menu group-destinations");
  menu.setAttribute("role", "menu");
  menu.append(groupElement("p", "folder-menu-title", tr("groupMove")));
  const current = groupIdFor(project);
  for (const group of projectGroups) {
    const option = menuItem(group.name, group.id === current ? "check" : "group", () => {
      if (group.id !== current) void moveProjectToGroup(project.id, group.id);
    });
    setOverflowTitle(option.querySelector("span") || option, group.name);
    if (group.id === current) option.setAttribute("aria-current", "true");
    menu.append(option);
  }
  if (current) menu.append(menuItem(tr("groupMoveOut"), "ungroup", () => moveProjectToGroup(project.id, "")));
  menu.append(menuItem(tr("newGroup"), "plus", () => editGroup(null, project.id)));
  showMenu(menu, x, y, trigger);
}

function makeGroupHeader(group, members, searching) {
  const id = group?.id || "";
  const name = group?.name || tr("ungrouped");
  const collapsed = !searching && followedGroupId !== id && (group ? group.collapsed : ungroupedCollapsed);
  const row = groupElement("div", "project-group");
  row.dataset.group = id;
  const toggle = groupElement("button", "group-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  const copy = groupElement("span", "group-copy");
  const groupNameEl = groupElement("span", "group-name", name);
  setOverflowTitle(groupNameEl, name);
  copy.append(groupNameEl, groupElement("span", "group-current"));
  toggle.append(groupElement("span", "group-chevron"), groupArtwork(), copy);
  const count = groupElement("span", "group-count", members.length);
  count.title = tr("groupCount", { n: members.length });
  toggle.append(count);
  row.dataset.dropLabel = tr(group ? "groupDropAction" : "groupDropRemove");
  toggle.addEventListener("click", async () => {
    if (searching) setProjectSearch(false);
    await setGroupCollapsed(id, searching ? false : !collapsed);
    groupHeader(id)?.querySelector(".group-toggle")?.focus({ preventScroll: true });
  });
  row.append(toggle);
  if (group) {
    const more = groupElement("button", "group-more", "⋯");
    more.type = "button";
    more.title = tr("moreActions");
    more.setAttribute("aria-label", tr("groupOptions", { name }));
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("click", () => {
      const rect = more.getBoundingClientRect();
      openGroupMenu(group, more, rect.right, rect.bottom + 6);
    });
    row.append(more);
    row.addEventListener("contextmenu", event => {
      event.preventDefault();
      openGroupMenu(group, toggle, event.clientX, event.clientY);
    });
    row.draggable = !searching;
    row.addEventListener("dragstart", event => startFolderDrag(event, group.id, row, true));
    row.addEventListener("dragend", endFolderDrag);
  }
  return row;
}

function appendProjectSections(list, grouped, reusable) {
  const term = projectSearch.value.trim().toLowerCase();
  const buckets = new Map(projectGroups.map(group => [group.id, []]));
  buckets.set("", []);
  for (const project of projects) {
    if (!project.archived) (buckets.get(project.groupId) || buckets.get("")).push(project);
  }
  const hasUngrouped = buckets.get("").length > 0;
  const expanded = projectGroups.some(group => !group.collapsed || group.id === followedGroupId) ||
    (hasUngrouped && (!ungroupedCollapsed || followedGroupId === ""));
  toggleGroups.hidden = projectGroups.length === 0 || projectGroups.length + Number(hasUngrouped) < 2;
  toggleGroups.dataset.action = expanded ? "collapse" : "expand";
  toggleGroups.title = tr(expanded ? "groupFoldAll" : "groupUnfoldAll");
  toggleGroups.setAttribute("aria-label", toggleGroups.title);
  for (const group of [...projectGroups, null]) {
    const id = group?.id || "";
    const all = buckets.get(id);
    const matchGroup = projectGroups.length && (group?.name || tr("ungrouped")).toLowerCase().includes(term);
    const members = !term || matchGroup ? all : all.filter(project => project.name.toLowerCase().includes(term));
    if (term && !members.length && !matchGroup) continue;
    if (projectGroups.length) {
      const header = makeGroupHeader(group, members, !!term);
      if (!group && !members.length && !term) header.classList.add("empty-ungrouped");
      list.append(header);
      if (header.firstElementChild.getAttribute("aria-expanded") === "false") continue;
      if (!members.length && !term) {
        const hint = groupElement("div", "group-empty group-drop-hint", tr(group ? "groupDropHint" : "groupDropOut"));
        hint.dataset.group = id;
        list.append(hint);
      }
    }
    let pinned = false;
    for (const project of members) {
      if (pinned && !project.pinned) {
        const divider = groupElement("div", "project-pin-sep");
        divider.setAttribute("role", "separator");
        divider.setAttribute("aria-label", tr("pinnedProjects"));
        divider.dataset.group = id;
        list.append(divider);
      }
      pinned = !!project.pinned;
      const row = reusable?.get(project.id) || makeProjectRow(project, grouped);
      row.dataset.group = id;
      row.draggable = !term;
      list.append(row);
    }
  }
  if (term && !list.childElementCount) list.append(groupElement("p", "group-empty", tr("groupNoMatch")));
}

function renderProjects() {
  syncCollectionTitle();
  const grouped = groupItemsByProject();
  const unfiled = grouped.get("")?.length || 0;
  document.querySelector("#allCount").textContent = items.filter((item) => !itemIsArchived(item)).length;
  document.querySelector("#unfiledCount").textContent = unfiled;
  syncProjectsVisibility();
  // 「待整理」那块：有内容就高亮，并把提示写成一句要去办的事。
  const inbox = document.querySelector(".inbox-card");
  if (inbox) {
    inbox.classList.toggle("has-items", unfiled > 0);
    inbox.querySelector(".inbox-hint").textContent = unfiled
      ? tr(grouped.get("").some(isTabPack) ? "inboxItemsPending" : "inboxPending", { n: unfiled })
      : tr("noInbox");
  }

  projectContents = grouped;
  renderProjectRows(true);
}

// 搜索、折叠和分组排序只重画导航，不重复扫描全部收藏。
function renderProjectRows(refresh = false) {
  const projectList = document.querySelector("#projectList");
  // 正在改名时，重建列表会打断输入；先记下焦点是否在改名输入框上，重建后再还回去。
  const focused = projectList.contains(document.activeElement) ? document.activeElement : null;
  const focusedId = focused?.closest(".project-row")?.dataset.project;
  const focusedGroup = focused?.closest(".project-group")?.dataset.group;
  const editing = focused?.classList.contains("project-rename");
  const selection = editing ? [focused.selectionStart, focused.selectionEnd] : null;
  const scroll = projectList.scrollTop;
  const left = projectList.scrollLeft;
  const previousActive = projectList.querySelector(".project-nav.active")?.dataset.project;
  // 移除正在编辑的输入框也可能触发 blur，不能把尚在输入的草稿提前提交。
  if (editing) focused.onblur = null;
  if (folderDragId) endFolderDrag();
  if (menuTrigger && projectList.contains(menuTrigger)) closeFolderMenu();
  const previousFold = new Map([...projectList.querySelectorAll(".project-group")].map(row =>
    [row.dataset.group, row.querySelector(".group-toggle").getAttribute("aria-expanded")]));
  // 仅分组、折叠或搜索发生变化时，沿用仍可见的项目行和缩略图。
  const reusable = !refresh && !renamingId && cardProjects === projects
    ? new Map([...projectList.querySelectorAll(".project-row")].map(row => [row.dataset.id, row]))
    : null;
  projectList.replaceChildren();
  appendProjectSections(projectList, projectContents, reusable);
  // 只转动发生变化的箭头。文字、缩略图和滚动位置保持稳定。
  if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    for (const row of projectList.querySelectorAll(".project-group")) {
      const old = previousFold.get(row.dataset.group);
      if (!old || old === row.querySelector(".group-toggle").getAttribute("aria-expanded")) continue;
      const from = old === "true" ? 45 : -45;
      row.querySelector(".group-chevron").animate?.([
        { transform: `rotate(${from}deg)` }, { transform: `rotate(${-from}deg)` }
      ], { duration: 140, easing: "ease-out" });
    }
  }

  syncProjectNavigation();
  projectList.scrollTop = scroll;
  projectList.scrollLeft = left;
  if (horizontalProjects?.matches && previousActive !== activeProject) revealActiveProject();
  const renameInput = projectList.querySelector(".project-rename");
  if (renameInput && (editing || renameFocusPending)) {
    const selectAll = renameFocusPending;
    renameFocusPending = false;
    renameInput.focus({ preventScroll: !selectAll });
    renameInput.setSelectionRange(...(selectAll ? [0, renameInput.value.length] : selection));
  } else if (focusedGroup !== undefined) {
    groupHeader(focusedGroup)?.querySelector(focused.classList.contains("group-more") ? ".group-more" : ".group-toggle")?.focus({ preventScroll: true });
  } else if (focusedId) {
    const row = projectList.querySelector(`.project-row[data-project="${cssEscape(focusedId)}"]`);
    row?.querySelector(focused.classList.contains("project-more") ? ".project-more" : ".project-nav")?.focus({ preventScroll: true });
  }

  // 新建、改名或归档后同步卡片标签。条目变更无需再刷新整批项目选项。
  if (cardProjects !== projects) {
    cardProjects = projects;
    for (const card of cardMap.values()) {
      const select = card.querySelector(".project-select");
      if (document.activeElement === select && !selectMode && !pickerReady()) fillNativeProjectSelect(select);
      else showCardProject(select, select.dataset.projectId);
    }
  }
}

function makeProjectRow(project, grouped) {
  const row = document.createElement("div");
  row.className = "project-row";
  row.dataset.id = project.id;
  row.dataset.project = project.id; // 拖拽放下时要读它，缺了会把归属写成 undefined

  row.classList.toggle("is-pinned", !!project.pinned);
  const button = document.createElement("button");
  button.type = "button";
  button.className = `project-nav${activeProject === project.id ? " active" : ""}`;
  button.dataset.project = project.id;
  // 每行左侧不是文件夹图标，而是该项目的缩略图（和选项目浮层里的一样）：
  // 项目自带封面就用封面，否则取项目里某篇的封面，都没有就用名字首字做占位色块。
  const projectItems = grouped.get(project.id) || [];
  const thumb = projectThumb(project.name, projectCoverFor(project.id, projectItems));
  // 置顶的项目在缩略图右下角挂一枚图钉：一眼能看出「它不是因为名字排第一，是钉住的」。
  if (project.pinned) thumb.append(pinBadge());
  button.append(thumb);

  if (project.id === renamingId) {
    // 改名中：名字位置换成输入框（回车保存、Esc 取消、点到别处自动保存）。
    button.classList.add("is-renaming");
    const input = document.createElement("input");
    input.className = "project-rename";
    input.value = renameDraft;
    input.maxLength = 28;
    input.autocomplete = "off";
    input.setAttribute("aria-label", tr("projectNameLabel"));
    input.addEventListener("input", () => { renameDraft = input.value; });
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("dblclick", (event) => event.stopPropagation());
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter") { event.preventDefault(); input.blur(); }
      else if (event.key === "Escape") { event.preventDefault(); stopRename(); }
    });
    input.onblur = () => commitRename(project.id, input);
    button.append(input);
  } else {
    const name = document.createElement("span");
    name.className = "project-name";
    name.textContent = project.name;
    const tip = tr("projectTip", { name: project.name, pinned: project.pinned ? tr("pinnedPrefix") : "" });
    button.title = tip;
    name.title = tip;
    button.append(name);
  }

  const count = document.createElement("strong");
  count.className = "nav-count";   // 和顶部两个入口同一个小圆标样式
  count.textContent = projectItems.length;
  button.append(count);

  button.addEventListener("click", () => { if (project.id !== renamingId) selectProject(project.id); });
  button.addEventListener("dblclick", (event) => {
    if (project.id === renamingId) return;
    event.preventDefault();
    startRename(project.id, project.name);
  });
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openFolderMenu(project.id, event.clientX, event.clientY, button);
  });

  const more = document.createElement("button");
  more.type = "button";
  more.className = "project-more";
  more.title = tr("moreActions");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  more.setAttribute("aria-label", tr("projectAria", { name: project.name }));
  more.textContent = "⋯";
  more.addEventListener("click", (event) => {
    event.stopPropagation();
    if (menuTrigger === more) { closeFolderMenu(true); return; }
    const rect = more.getBoundingClientRect();
    openFolderMenu(project.id, rect.right, rect.bottom + 6, more);
  });

  row.append(button, more);
  // 拖拽排序：整行可拖，抓着上下移动就能换顺序。
  row.draggable = true;
  row.addEventListener("dragstart", (event) => startFolderDrag(event, project.id, row));
  row.addEventListener("dragend", endFolderDrag);
  // 拖拽收藏到项目：监听挂在外层行上，这样右侧「⋯」那一小块也能接收放下。
  enableDropTarget(row);

  return row;
}

function enableDropTarget(target) {
  if (target.dataset.project === "all") return;
  target.addEventListener("dragover", (event) => {
    // 正在拖的是「项目自己」（排序），这不是「把收藏放进项目」，别抢。
    if (isFolderDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    clearDropHighlights();
    target.classList.add("drop-target");
  });
  target.addEventListener("dragleave", (event) => {
    if (!isFolderDrag(event) && !target.contains(event.relatedTarget)) target.classList.remove("drop-target");
  });
  target.addEventListener("drop", async (event) => {
    if (isFolderDrag(event)) return; // 交给列表上的排序逻辑处理
    event.preventDefault();
    const itemId = event.dataTransfer.getData("text/plain");
    const destination = target.dataset.project;
    const projectId = destination === "unfiled" ? null : destination;
    const projectName = projectId ? projects.find((project) => project.id === projectId)?.name : tr("inbox");
    clearDropHighlights();
    if (!itemId || !items.some((item) => item.id === itemId)) return;
    if (!await updateItem(itemId, { projectId })) return;
    showToast(tr("movedIntoProject", { name: projectName || tr("genericProject") }));
  });
}

function clearDropHighlights() {
  document.querySelectorAll(".drop-target").forEach((element) => element.classList.remove("drop-target"));
}

// ── 项目排序：按住项目行上下拖，换它在侧栏里的位置 ──────────
// 拖拽用自定义数据类型标记，和「拖收藏卡片进项目」共用一个放下的区域，
// 靠 isFolderDrag() 区分——否则拖项目会被当成「把某篇收藏移进来」。
const FOLDER_DRAG_TYPE = "application/x-leafmoor-folder";

function isFolderDrag(event) {
  if (folderDragId) return true;
  const types = event?.dataTransfer?.types;
  return !!types && Array.from(types).includes(FOLDER_DRAG_TYPE);
}

function startFolderDrag(event, projectId, row, group = false) {
  // 从改名输入框或「⋯」按钮上按下的，交给它们自己处理（选文字 / 开菜单）。
  // 列表可能在按下后滚动或重绘，不能误拖到另一行。
  if ((folderPress && folderPress !== row) || folderDragBlocked || renamingId || projectSearch.value.trim()) {
    event.preventDefault();
    return;
  }
  draggingGroup = group;
  folderDragId = projectId;
  const transfer = event.dataTransfer;
  if (transfer) {
    transfer.effectAllowed = "move";
    try { transfer.setData(FOLDER_DRAG_TYPE, projectId); } catch {}
    if (typeof transfer.setDragImage === "function") {
      // 行本身是透明底，直接用它当拖拽影像会糊；克隆一份实体化的贴在光标上。
      const bounds = row.getBoundingClientRect();
      folderDragPreview = row.cloneNode(true);
      folderDragPreview.removeAttribute("draggable");
      folderDragPreview.classList.remove("is-dragging");
      folderDragPreview.classList.add("folder-drag-preview");
      folderDragPreview.style.width = `${bounds.width || 180}px`;
      document.body.append(folderDragPreview);
      const point = (value, size) => (Number.isFinite(value) ? Math.max(0, Math.min(size, value)) : 0);
      transfer.setDragImage(
        folderDragPreview,
        point(event.clientX - bounds.left, bounds.width || 180),
        point(event.clientY - bounds.top, bounds.height || 36)
      );
    }
  }
  row.classList.add("is-dragging");
  document.querySelector("#projectList")?.classList.add("is-sorting");
}

// 分组标题是整组的落点。拖到项目行时用相邻项目 ID 表示位置，
// 不把折叠、归档或分组后变化的屏幕下标写回全库。
function clearFolderDrop() {
  folderDrop = null;
  folderDropLine?.remove();
  projectListEl.querySelector(".group-drop-target")?.classList.remove("group-drop-target");
}

function showFolderLine(before) {
  if (!folderDropLine) folderDropLine = groupElement("div", "folder-drop-line");
  if (folderDropLine.parentNode !== projectListEl || folderDropLine.nextSibling !== before) {
    projectListEl.insertBefore(folderDropLine, before);
  }
}

function moveFolderDropLine(event) {
  if (!folderDragId) return;
  const horizontal = horizontalProjects?.matches;
  const after = el => {
    const rect = el.getBoundingClientRect();
    return horizontal ? event.clientX >= rect.left + rect.width / 2 : event.clientY >= rect.top + rect.height / 2;
  };
  const hit = event.target.closest?.("[data-group]");
  const header = hit?.closest(".project-group, .group-drop-hint");
  // 指针在行间空隙时归到上方最近的分组，避免放进无关分组。
  const groupId = hit?.dataset.group ??
    [...projectListEl.querySelectorAll(".project-group")].findLast(after)?.dataset.group ??
    projectGroups[0]?.id ?? "";
  const highlighted = projectListEl.querySelector(".group-drop-target");
  if (header && highlighted?.dataset.group === groupId && !draggingGroup) return;
  highlighted?.classList.remove("group-drop-target");

  if (draggingGroup) {
    const headers = [...projectListEl.querySelectorAll(".project-group")];
    const before = headers.find(row => row.dataset.group !== folderDragId && (!row.dataset.group || !after(row)));
    folderDrop = { beforeId: before?.dataset.group || null };
    showFolderLine(before || null);
    return;
  }

  const dragged = projectFor(folderDragId);
  if (!dragged) return;
  if (header) {
    folderDropLine?.remove();
    if (groupIdFor(dragged) !== groupId) groupHeader(groupId)?.classList.add("group-drop-target");
    folderDrop = { groupId };
    return;
  }

  const rows = [...projectListEl.querySelectorAll(".project-row")].filter(row =>
    row.dataset.group === groupId && row.dataset.id !== folderDragId);
  const lane = rows.filter(row => row.classList.contains("is-pinned") === !!dragged.pinned);
  const before = lane.find(row => !after(row));
  const sectionIndex = projectGroups.findIndex(group => group.id === groupId);
  const boundary = sectionIndex < 0 ? null : groupHeader(projectGroups[sectionIndex + 1]?.id || "");
  const firstPlain = dragged.pinned && rows.find(row => !row.classList.contains("is-pinned"));
  folderDrop = { groupId, beforeId: before?.dataset.id || null };
  showFolderLine(before || firstPlain || boundary);
}

async function commitFolderOrder() {
  if (!folderDrop) return;
  const { groupId, beforeId } = folderDrop;
  if (draggingGroup) {
    const index = projectGroups.findIndex(group => group.id === folderDragId);
    if (index >= 0 && (projectGroups[index + 1]?.id || null) !== beforeId) await reorderGroup(folderDragId, beforeId);
    return;
  }
  const dragged = projectFor(folderDragId);
  if (!dragged) return;
  if (groupIdFor(dragged) !== groupId) {
    await moveProjectToGroup(dragged.id, groupId, beforeId);
    return;
  }
  if (beforeId === undefined) return; // 放到自己的组名上，顺序不变。
  const lane = projects.filter(p => !p.archived && !!p.pinned === !!dragged.pinned && (p.groupId || "") === groupId);
  if ((lane[lane.indexOf(dragged) + 1]?.id || null) === beforeId) return;
  if (await changeGroup("move", { projectId: dragged.id, groupId: groupId || null, beforeId })) {
    const visible = [...projectListEl.querySelectorAll(".project-row")].filter(row => row.dataset.group === groupId);
    const position = visible.findIndex(row => row.dataset.id === dragged.id) + 1;
    if (position) showToast(tr("movedToPosition", { name: dragged.name, n: position }));
  }
}

function endFolderDrag() {
  clearFolderDrop();
  folderPress = null;
  draggingGroup = false;
  folderDragId = null;
  folderDragBlocked = false;
  folderDropLine = null;
  folderDragPreview?.remove();
  folderDragPreview = null;
  projectListEl.querySelectorAll(".is-dragging").forEach((row) => row.classList.remove("is-dragging"));
  document.querySelector("#projectList")?.classList.remove("is-sorting");
  clearDropHighlights();
}

// ── 项目：图标 / 改名 / 更多菜单 / 删除 ───────────────────

// 项目封面：优先项目自己上传的封面（data URL），其次用户在「编辑项目」里挑的
// 封面组合里的第一张，否则取该项目里某篇的封面。
// 侧栏项目行和卡片上的「所属项目」浮层共用这一个，两处的缩略图才永远一致。
function projectCoverFor(projectId, inProject = items.filter((entry) => (entry.projectId || "") === projectId)) {
  const project = projectFor(projectId);
  if (project?.cover) return project.cover;
  // resolveImage 兼容三种来源：本地上传的封面（local://<id> 指针）、旧的 data: 内联、远程 URL。
  // 挑过的就按挑的顺序找第一张能用的——和图板上「第 1 张占大格」保持一致。
  for (const id of (Array.isArray(project?.coverPick) ? project.coverPick : [])) {
    const picked = inProject.find((entry) => entry.id === id);
    const src = picked && resolveImage(picked);
    if (src) return src;
  }
  // 取第一篇「能解析出图」的收藏当这个项目的门面。
  for (const entry of inProject) {
    const src = resolveImage(entry);
    if (src) return src;
  }
  return null;
}

// 图钉图标（置顶 / 取消置顶共用）：slashed = true 时叠一道斜杠表示「取消」。
function pinIconSvg(slashed = false) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "pin-icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PIN_FILL_PATH);
  svg.append(path);
  if (slashed) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", "M4 20 20 4");
    line.setAttribute("class", "pin-slash");
    svg.append(line);
  }
  return svg;
}

// 置顶角标：缩略图右下角的一枚小图钉。
function pinBadge() {
  const badge = document.createElement("span");
  badge.className = "project-pin-badge";
  badge.title = tr("pinned");
  badge.append(pinIconSvg());
  return badge;
}

// 项目没有封面时，缩略图和总览都显示名称首字。
function projectThumbPlaceholder(name) {
  const placeholder = document.createElement("span");
  placeholder.className = "project-ph";
  placeholder.textContent = (name || "·").trim().slice(0, 1);
  return placeholder;
}

// 项目缩略图（封面 / 首字占位），和「选项目」浮层里每行左侧那张小图同一套外观。
function projectThumb(name, cover) {
  const box = document.createElement("span");
  box.className = "nav-icon project-thumb";
  if (cover) {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    // 远程封面被防盗链挡掉时退回占位色块，不留一个破图。
    img.addEventListener("error", () => box.replaceChildren(projectThumbPlaceholder(name)));
    img.src = cover;
    box.append(img);
  } else {
    box.append(projectThumbPlaceholder(name));
  }
  return box;
}

function startRename(id, currentName) {
  closeFolderMenu();
  if (!projectSearchBar.hidden) setProjectSearch(false);
  revealProjectGroup(id);
  renamingId = id;
  renameDraft = currentName ?? projects.find((project) => project.id === id)?.name ?? "";
  renameFocusPending = true;
  renderProjects();
}

function stopRename() {
  renamingId = null;
  renameDraft = "";
  renameFocusPending = false;
  renderProjects();
}

async function commitRename(id, input) {
  // 已经取消或提交过了（Esc / 重复触发）就忽略，免得 blur 又把旧值写回去。
  if (renamingId !== id) return;
  const name = input.value.trim();
  const project = projects.find((entry) => entry.id === id);
  renamingId = null;
  renameDraft = "";
  renameFocusPending = false;
  if (!project) { renderProjects(); return; }
  if (!name || name === project.name) { renderProjects(); return; }
  if (projects.some((entry) => entry.id !== id && entry.name === name)) {
    showToast(tr("projectExists", { name }));
    renderProjects();
    return;
  }
  const result = await commitProjectMutation({ type: "UPDATE_PROJECT", id, patch: { name } });
  renderProjects();
  if (!result) return;
  showToast(tr("renamedTo", { name }));
}

async function toggleProjectArchive(id) {
  const project = projects.find((entry) => entry.id === id);
  if (!project) return;
  const archived = !project.archived;
  if (!await commitProjectMutation({ type: "UPDATE_PROJECT", id, patch: { archived } })) return;
  selectProject(archived ? "archive" : id);
  showToast(tr(archived ? "projectArchived" : "projectRestored"));
}

async function deleteProject(id) {
  const project = projects.find((entry) => entry.id === id);
  if (!project) return;
  const inProject = items.filter((item) => item.projectId === id);
  const hasPacks = inProject.some(isTabPack);
  const confirmed = await LeafMoorDialog.confirm({
    tone: "danger",
    title: tr("deleteProjectTitle", { name: project.name }),
    message: inProject.length
      ? tr(hasPacks ? "deleteProjectSaves" : "deleteProjectItems", { n: inProject.length })
      : tr("deleteEmptyProject"),
    confirmText: tr("deleteProject")
  });
  if (!confirmed) return;
  const revision = collectionRevision;
  const result = await commitProjectMutation({ type: "DELETE_PROJECT", id });
  if (!result) return;
  if (collectionRevision === revision) {
    const deleted = new Set(items.filter(item => item.projectId === id).map(item => item.id));
    items = items.filter(item => item.projectId !== id);
    for (const item of items) deleted.delete(item.id);
    for (const itemId of deleted) delete covers[itemId];
  }
  if (activeProject === id) selectProject("all");
  else { renderProjects(); render(); }
  const message = result.affected ? (hasPacks ? "projectDeletedWithSaves" : "projectDeletedWithItems") : "projectDeleted";
  showToast(tr(message, { name: project.name, n: result.affected }));
}

function openFolderMenu(projectId, x, y, trigger) {
  closeFolderMenu();
  const project = projects.find((entry) => entry.id === projectId);
  if (!project) return;
  const menu = document.createElement("div");
  menu.className = "folder-menu";
  menu.setAttribute("role", "menu");
  const title = document.createElement("p");
  title.className = "folder-menu-title";
  title.textContent = project.name;
  setOverflowTitle(title, project.name);
  menu.append(
    title,
    // 置顶放在第一项：这是最常用的一步操作（把常用的项目挪到手边），
    // 也比「双击改名」更安全——点错了再点一次「取消置顶」就回来。
    menuItem(project.pinned ? tr("unpinProject") : tr("pinProject"), project.pinned ? "unpin" : "pin", () => toggleProjectPin(projectId)),
    ...(!project.archived ? [menuItem(tr("groupMove"), "group", () => openMoveGroupMenu(project, trigger, x, y))] : []),
    menuItem(tr("rename"), "pencil", () => startRename(projectId, project.name)),
    menuItem(tr("editNote"), "note", () => editBoard(projectId)),
    menuItem(tr(project.archived ? "restoreProject" : "archiveProject"), "archive", () => toggleProjectArchive(projectId)),
    menuItem(tr("deleteProject"), "trash", () => deleteProject(projectId), true)
  );
  showMenu(menu, x, y, trigger);
}

// ── 单篇收藏的右键菜单 ────────────────────────────────────
// 卡片上右键 = 这一篇能做的所有事，样式和图板的「项目菜单」完全一致（同一个 .folder-menu）。
// 这里刻意复用 folderMenu 这个变量：于是「点别处 / Esc / 滚动 / 窗口失焦自动关闭」全都白拿，
// 不用再抄一遍关闭逻辑。
function openItemMenu(itemId, x, y, trigger) {
  closeFolderMenu();
  const item = items.find((entry) => entry.id === itemId);
  if (!item) return;
  const pack = isTabPack(item);
  const card = cardMap.get(itemId) || grid.querySelector(`.card[data-id="${cssEscape(itemId)}"]`);
  const menu = document.createElement("div");
  menu.className = "folder-menu";
  menu.setAttribute("role", "menu");
  const title = document.createElement("p");
  title.className = "folder-menu-title";
  const heading = (item.title || "").trim() || item.source || tr(pack ? "tabPack" : "itemFallback");
  const truncated = heading.length > 20;
  title.textContent = truncated ? `${heading.slice(0, 20)}…` : heading;
  if (truncated) title.title = heading;
  else setOverflowTitle(title, heading);
  const picked = selectMode && selectedIds.has(item.id);
  // 普通卡片已有阅读状态和项目控件。横幅把这两项放进菜单。
  menu.append(
    title,
    pack ? menuItem(tr("restoreTabPack"), "open", () => restoreTabPacks([item]))
      : menuItem(tr("itemOpen"), "open", () => openItemInNewTab(item)),
    menuItem(tr(pack ? "renameTabPack" : "itemEdit"), "pencil", () => editItem(item)),
    ...(!pack && aiReview && safeTarget(item.url) ? [menuItem(tr("aiActionsMenu"), "spark", () => openItemAI(item, trigger))] : []),
    ...(!pack && safeTarget(item.url) && window.LeafMoorRefreshUI
      ? [menuItem(tr("refreshBookmarks"), "refresh", () => window.LeafMoorRefreshUI.open([item.id], collectionGeneration))] : []),
    ...(trigger === readingMore ? [
      menuItem(readToggleLabel(item.status), "read", () => updateItem(item.id, { status: nextStatus(item.status) })),
      ...(pickerReady() ? [menuItem(tr("moveTo"), "folder", () => openCardProjectPicker(item, readingMore))] : []),
      menuItem(tr("collapseReading"), "collapse", () => {
        collapsedReadingId = item.id;
        syncReadingSpot();
        restoreReading.focus();
      })
    ] : []),
    ...(!isBoardView() ? [menuItem(picked ? tr("itemDeselect") : tr("itemSelect"), picked ? "deselect" : "multi",
      () => startMultiSelect(item.id, card, !picked))] : []),
    menuItem(tr("delete"), "trash", () => deleteItem(item.id), true)
  );
  showMenu(menu, x, y, trigger);
}

async function openItemInNewTab(item) {
  const target = safeTarget(item.url);
  if (!target) { showToast(tr("invalidUrlShort")); return; }
  await chrome.tabs.create({ url: target, active: false, openerTabId: libraryTabId || undefined });
}

function showMenu(menu, x, y, trigger) {
  if (!x && !y && trigger) {
    const rect = trigger.getBoundingClientRect();
    x = rect.right;
    y = rect.bottom + 6;
  }
  document.body.append(menu);
  positionMenu(menu, x, y);
  folderMenu = menu;
  menuTrigger = trigger;
  menuPosition = {
    page: window.scrollY, projects: projectListEl.scrollTop, left: projectListEl.scrollLeft,
    width: window.innerWidth, height: window.innerHeight
  };
  if (trigger?.getAttribute("aria-haspopup") === "menu") trigger.setAttribute("aria-expanded", "true");
  const buttons = [...menu.querySelectorAll(".folder-menu-item")];
  menu.addEventListener("keydown", event => {
    if (event.key === "Tab") {
      closeFolderMenu(true);
      return;
    }
    const i = buttons.indexOf(document.activeElement);
    const next = { ArrowDown: (i + 1) % buttons.length, ArrowUp: (i + buttons.length - 1) % buttons.length,
      Home: 0, End: buttons.length - 1 }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    buttons[next].focus();
  });
  buttons[0].focus({ preventScroll: true });
}

// 菜单贴边时自动往回收，保证整块完整可见（项目菜单和收藏菜单共用）。
function positionMenu(menu, x, y) {
  const rect = menu.getBoundingClientRect();
  const width = rect.width || 180;
  const height = rect.height || 96;
  const left = Math.min(Math.max(8, x - width), Math.max(8, window.innerWidth - width - 8));
  const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.transformOrigin = `${Math.max(0, Math.min(width, x - left))}px ${Math.max(0, Math.min(height, y - top))}px`;
}

function cssEscape(value) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&");
}

// 从右键菜单里点「多选」：进入多选模式，并把这一篇先勾上（取消则勾掉）。
// 已经选中时这项变成「取消选择」，方便在多选状态里直接反悔。
function startMultiSelect(itemId, card, on) {
  if (!selectMode) setSelectMode(true);
  toggleSelect(itemId, card, on);
}

function menuItem(label, icon, onPick, danger = false) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = `folder-menu-item${danger ? " danger" : ""}`;
  item.setAttribute("role", "menuitem");
  // 铅笔（重命名 / 编辑）/ 带字的纸（简介）/ 垃圾桶（删除）——都是描边图标（fill:none）。
  // 置顶用另一套实心图钉（见 pinIconSvg），不在这里。
  const ICON_PATHS = {
    pencil: "m4 15.8 12.4-12.4a2.1 2.1 0 0 1 3 0l1.2 1.2a2.1 2.1 0 0 1 0 3L8.2 20 3 21zM14.6 5.2l4.2 4.2M4 15.8 8.2 20",
    note: "M6 3.5h8l5 5v10a2 2 0 0 1-2 2H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1ZM14 4v5h4.5M8.5 13h7m-7 3.5h4.5",
    archive: "M3 4h18v4H3zM5 8v12h14V8M9 12h6",
    trash: "M3.5 6.5h17M9 6V4.4Q9 3 10.4 3h3.2Q15 3 15 4.4V6M5.5 7l.9 12a2 2 0 0 0 2 2h7.2a2 2 0 0 0 2-2l.9-12M10 10.5v6.8m4-6.8v6.8",
    refresh: "M20.5 9a9 9 0 0 0-15.4-3L3 9m0-5v5h5m-4.5 6a9 9 0 0 0 15.4 3l2.1-3m0 5v-5h-5",
    read: "M4 5h16v14H4zM8 12l3 3 5-6",
    folder: "M3 5h7l2 3h9v11H3z",
    group: "M3 6h7l2 3h9v11H3zM5 3h7l2 3h5",
    ungroup: "M10 5H4v14h12v-4M9 12h12m-4-4 4 4-4 4",
    plus: "M12 5v14M5 12h14", check: "m5 12 4 4 10-10",
    up: "M12 20V4m-7 7 7-7 7 7", down: "M12 4v16m-7-7 7 7 7-7",
    collapse: "m6 15 6-6 6 6",
    spark: "M10 3q1 6 7 7-6 1-7 7-1-6-7-7 6-1 7-7Zm8 11q.6 3.4 4 4-3.4.6-4 4-.6-3.4-4-4 3.4-.6 4-4Z",
    // 下面几个是「单篇收藏菜单」用的：
    open: "M14 3.5h6.5V10m0-6.5L11 13M10 5H5.5a2 2 0 0 0-2 2v11.5a2 2 0 0 0 2 2H17a2 2 0 0 0 2-2V14",
    multi: "M9.5 4H6a2 2 0 0 0-2 2v3.5m10.5-5.5H18a2 2 0 0 1 2 2v3.5M20 14.5V18a2 2 0 0 1-2 2h-3.5M9.5 20H6a2 2 0 0 1-2-2v-3.5m4-2.4 2.7 2.7 5.4-5.6",
    deselect: "M5.5 3.5h13a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM8 12h8"
  };
  const text = document.createElement("span");
  text.textContent = label;
  if (icon === "pin" || icon === "unpin") {
    item.append(pinIconSvg(icon === "unpin"), text);
  } else {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ICON_PATHS[icon] || ICON_PATHS.trash);
    svg.append(path);
    item.append(svg, text);
  }
  item.addEventListener("click", (event) => {
    event.stopPropagation();
    closeFolderMenu(true);
    onPick();
  });
  return item;
}

function closeFolderMenu(restoreFocus = false) {
  const trigger = menuTrigger;
  folderMenu?.remove();
  folderMenu = null;
  menuTrigger = null;
  menuPosition = null;
  if (trigger?.getAttribute("aria-haspopup") === "menu") trigger.setAttribute("aria-expanded", "false");
  if (restoreFocus === true && trigger?.isConnected) trigger.focus({ preventScroll: true });
}

document.addEventListener("pointerdown", (event) => {
  if (!folderMenu || folderMenu.contains(event.target)) return;
  if (menuTrigger?.matches(".project-more, .group-more, .reading-more") && menuTrigger.contains(event.target)) return;
  closeFolderMenu();
}, true);
window.addEventListener("blur", closeFolderMenu);
window.addEventListener("resize", () => {
  // 打开菜单前的尺寸变化也可能延迟到下一帧才通知。
  if (menuPosition && (window.innerWidth !== menuPosition.width || window.innerHeight !== menuPosition.height)) closeFolderMenu();
});
document.addEventListener("scroll", event => {
  if (!folderMenu || folderMenu.contains(event.target)) return;
  // 切换项目后，上一帧的滚动事件可能晚于菜单打开。只响应打开后真正发生的位移。
  if (event.target === document && window.scrollY === menuPosition.page) return;
  if (event.target === projectListEl && projectListEl.scrollTop === menuPosition.projects && projectListEl.scrollLeft === menuPosition.left) return;
  closeFolderMenu();
}, true);

// 从全屏收藏库打开原网页：把「全屏」切换成「原文 + 侧栏」的阅读状态——
// 先在这个窗口打开侧栏（侧栏不会随页面跳转消失），再把收藏库自己这个标签页导航到原文。
async function openItem(item) {
  const target = safeTarget(item.url);
  if (!target) { showToast(tr("invalidUrlShort")); return; }

  const windowId = await resolveWindowId();
  const openTab = await globalThis.LeafMoorTabs.findOpen(target, { excludeTabId: libraryTabId });
  const destinationWindowId = openTab?.windowId ?? windowId;
  let panelOpened = await openSidePanel(destinationWindowId);
  // 标签可能已关闭或导航到别处。复用失败时继续在收藏库所在窗口打开原文。
  if (openTab && await globalThis.LeafMoorTabs.activate(openTab)) {
    if (panelOpened && autoMarkRead && item.status === "unread") await updateItem(item.id, { status: "reading" });
    return;
  }
  if (destinationWindowId !== windowId) panelOpened = await openSidePanel(windowId);
  if (!panelOpened) {
    // 侧栏打不开（极少数情况）：至少别让这次点击落空。
    showToast(tr("sidePanelFallback"));
    await chrome.tabs.create({ url: target, openerTabId: libraryTabId || undefined });
    return;
  }

  // 等侧栏脚本就绪后再跳转，避免侧栏刚打开时读到「正在导航」的空页面；超时也照样跳。
  await waitForSidePanelReady(windowId);
  if (autoMarkRead && item.status === "unread") await updateItem(item.id, { status: "reading" });
  if (libraryTabId) await chrome.tabs.update(libraryTabId, { url: target });
  else await chrome.tabs.create({ url: target });
}

// 只放行 http/https，避免收藏里混进 javascript: 之类的地址。
function safeTarget(url) {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) ? String(url).trim() : "";
  } catch {
    return "";
  }
}

// 认准「收藏库自己在哪个窗口、哪个标签页」。用户可能把收藏库拖到别的窗口，
// 所以每次点击都重新问一次，而不是只信打开页面时缓存的值。
async function resolveWindowId() {
  const self = await chrome.tabs.getCurrent().catch(() => null);
  if (self?.id && self.windowId != null) {
    libraryTabId = self.id;
    libraryWindowId = self.windowId;
    return self.windowId;
  }
  const win = await chrome.windows.getCurrent().catch(() => null);
  if (win?.id != null) { libraryWindowId = win.id; return win.id; }
  return libraryWindowId;
}

async function restoreTabPacks(packs) {
  if (restoringTabPacks) return false;
  restoringTabPacks = true;
  try {
    const windowId = await resolveWindowId();
    if (!Number.isInteger(windowId)) throw new Error("No window available");
    const total = { opened: 0, skipped: 0, failed: 0 };
    let restored = false;
    for (const item of packs) {
      const result = await chrome.runtime.sendMessage({ type: "RESTORE_TAB_PACK", id: item.id, windowId }).catch(() => null);
      if (result?.ok) {
        total.opened += result.opened;
        total.skipped += result.skipped;
        total.failed += result.failed;
        restored = true;
      } else {
        total.failed += tabPackTabs(item).length;
      }
    }
    showToast(restored ? tr("restoreTabPackResult", total) : tr("restoreTabPackFailed"), 3200);
    return restored && total.failed === 0;
  } catch {
    showToast(tr("restoreTabPackFailed"), 3200);
    return false;
  } finally {
    restoringTabPacks = false;
  }
}

// 打开浏览器侧栏。必须在用户点击的手势里调用，所以放在流程最前面。
async function openSidePanel(windowId) {
  if (typeof chrome.sidePanel?.open !== "function") return false;
  if (windowId != null) {
    try { await chrome.sidePanel.open({ windowId }); return true; } catch {}
  }
  // 缓存的窗口 id 过期时（比如刚把收藏库拖到另一个窗口）再刷新一次。
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.windowId != null) { await chrome.sidePanel.open({ windowId: tab.windowId }); return true; }
  } catch {}
  return false;
}

async function waitForSidePanelReady(windowId) {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "PING_SIDEPANEL", windowId });
      if (response?.ready) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return false;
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
      renderProjects();
    }
    return response;
  } catch {
    showToast(tr("operationFailed"));
    return null;
  }
}

async function updateItem(id, patch) {
  return Boolean((await commitItemMutation("update", [id], patch))?.affected);
}

// 全屏单篇、批量移动共用一份目录。只有选择器打开时才整理数量和封面。
function projectPickerFolders() {
  const grouped = groupItemsByProject();
  const folders = [{ id: "", name: tr("inbox"), count: grouped.get("")?.length || 0 }];
  for (const project of projects) {
    if (project.archived) continue;
    const entries = grouped.get(project.id) || [];
    folders.push({
      id: project.id, name: project.name, groupId: project.groupId, pinned: !!project.pinned,
      count: entries.length, cover: projectCoverFor(project.id, entries)
    });
  }
  return folders;
}

function refreshMovePicker(changes) {
  if (!movePicker) return;
  if (changes[COLLECTION_GENERATION_KEY]) {
    movePicker.close();
    return;
  }
  const update = {};
  if (changes[PROJECTS_KEY] || changes[STORAGE_KEY] || changes[COVERS_KEY]) update.folders = projectPickerFolders();
  if (changes[GROUPS_KEY]) update.groups = projectGroups;
  if (changes[RECENT_PROJECTS_KEY]) update.recentProjectIds = recentProjectIds;
  if (Object.keys(update).length) movePicker.updateProjects(update);
}

function openMovePicker(anchor, picked, titleText, bulk) {
  if (!picked.length) return;
  const revision = selectionContextRevision;
  const generation = collectionGeneration;
  const destinations = new Set(picked.map(item => item.projectId || ""));
  const groups = new Set([...destinations].map(id => groupIdFor(projectFor(id))));
  const ids = picked.map(item => item.id);
  const valid = () => {
    if (generation !== collectionGeneration) return false;
    if (bulk && (!selectMode || revision !== selectionContextRevision || ids.length !== selectedIds.size ||
        ids.some(id => !selectedIds.has(id) || !visibleItemIds.has(id)))) return false;
    const current = new Map(items.map(item => [item.id, item]));
    return picked.every(item => {
      const latest = current.get(item.id);
      return latest && latest.url === item.url && latest.projectId === item.projectId;
    });
  };
  const stale = () => ({ ok: false, error: tr("moveSelectionChanged") });
  movePicker = window.openFolderPicker({
    anchor, titleText, pickerScope: "move", quickMove: !bulk,
    theme: document.documentElement.dataset.theme || "light",
    language: document.documentElement.lang,
    folders: projectPickerFolders(), groups: projectGroups, recentProjectIds,
    selected: destinations.size === 1 ? picked[0].projectId || "" : "",
    defaultGroupId: groups.size === 1 ? [...groups][0] : groupIdFor(projectFor(activeProject)),
    onClose: () => { movePicker = null; },
    onCreateProject: (name, groupId) => valid() ? requestNewProject(name, groupId) : stale(),
    onPick: async (projectId, name) => {
      if (!valid()) return stale();
      const destination = projectId || null;
      if (!bulk && (picked[0].projectId || null) === destination) return;
      const result = await commitItemMutation("update", ids, { projectId: destination }, undefined, {
        generation, projects: picked.map(item => item.projectId || null)
      });
      if (!result?.affected) return { ok: false, error: result?.error || tr("operationFailed") };
      if (bulk) {
        finishBulk();
        showToast(tr(picked.some(isTabPack) ? "bulkItemsMoved" : "bulkMoved", {
          n: result.affected, name: name || tr("inbox")
        }));
      } else {
        const select = cardMap.get(ids[0])?.querySelector(".project-select");
        if (select) showCardProject(select, projectId, name);
        showToast(projectId ? tr("movedTo", { name }) : tr("movedToInbox"));
      }
    }
  });
}

function openCardProjectPicker(item, anchor) {
  openMovePicker(anchor, [item], isTabPack(item) ? tr("pickerMoveTabPackTitle") : undefined, false);
}

async function deleteItem(id) {
  const target = items.find((entry) => entry.id === id);
  if (!target) return;
  // 删除是没法撤销的，删之前一定问一句。标题可能很长，截断免得把弹窗撑成一整段。
  const pack = isTabPack(target);
  const raw = (target.title || "").trim() || tr(pack ? "tabPack" : "itemFallback");
  const title = raw.length > 26 ? `${raw.slice(0, 26)}…` : raw;
  const confirmed = await LeafMoorDialog.confirm({
    tone: "danger",
    title: tr("deleteItemTitle", { title }),
    message: tr("deleteCannotUndo"),
    confirmText: tr("delete")
  });
  if (!confirmed) return;
  const result = await commitItemMutation("delete", [id]);
  if (result) showToast(tr(pack ? "tabPackDeleted" : "itemDeleted"));
}

// ── 批量操作 ─────────────────────────────────────────────
function changeSelectionContext() {
  selectionContextRevision++;
  cancelWritingConfirmation?.();
}

function clearSelection() {
  selectedIds.clear();
  grid.querySelectorAll(".card.selected").forEach(syncCardSelection);
}

function setCardSelectionMode(card, selecting) {
  // 多选时整张卡片只做勾选。保留原布局，Tab 跳过暂不可用的单篇操作。
  card.querySelector(".cover-link").inert = selecting;
  card.querySelector(".card-body").inert = selecting;
}

function setSelectMode(on) {
  const next = Boolean(on);
  const bar = document.querySelector("#bulkBar");
  const restoreFocus = !next && (bar?.contains(document.activeElement) || document.activeElement?.matches(".select-check"));
  if (next !== selectMode) {
    changeSelectionContext();
    for (const card of cardMap.values()) setCardSelectionMode(card, next);
  }
  // 每次新进入多选都从空状态开始；任何退出路径都同时清理
  // 内部数据和可视状态，包括“完成”、点页面空白处和批量操作完成。
  if (!next || !selectMode) clearSelection();
  selectMode = next;
  grid.classList.toggle("selecting", next);
  const button = document.querySelector("#selectMode");
  button?.classList.toggle("active", next);
  button?.setAttribute("aria-pressed", String(next));
  if (bar) {
    bar.inert = !next;
    bar.classList.toggle("is-open", next);
  }
  updateSelectionUI();
  if (restoreFocus && !button?.hidden) button?.focus({ preventScroll: true });
}

// 多选期间点击卡片以外的页面操作区，视为用户要离开多选；
// 卡片本身、底部批量工具栏、“选择”按钮、项目浮层和确认弹窗保留原有交互。
document.addEventListener("pointerdown", (event) => {
  if (!selectMode) return;
  const target = event.target;
  // Shadow DOM 内的点击会重定向到浮层宿主，选项目和确认时不能清空选择。
  if (target?.closest?.(".card, #bulkBar, #selectMode, #leafmoor-folder-picker, .lod-root, .folder-menu")) return;
  setSelectMode(false);
}, true);

function toggleSelect(id, card, force) {
  if (!visibleItemIds.has(id)) return;
  const wasSelected = selectedIds.has(id);
  const willSelect = force !== undefined ? force : !wasSelected;
  if (wasSelected !== willSelect) changeSelectionContext();
  if (willSelect) selectedIds.add(id); else selectedIds.delete(id);
  if (card) syncCardSelection(card);
  updateSelectionUI();
}

function syncCardSelection(card) {
  const selected = selectedIds.has(card.dataset.id);
  card.classList.toggle("selected", selected);
  const check = card.querySelector(".select-check");
  if (check && check.checked !== selected) check.checked = selected;
}

function updateSelectionUI() {
  const count = selectedIds.size;
  const selection = count ? selectedItemsInViewOrder() : [];
  const hasPacks = selection.some(isTabPack);
  const countEl = document.querySelector("#bulkCount");
  if (countEl) countEl.textContent = tr(hasPacks ? "selectCountWithPacks" : "selectCount", { count });
  const allBtn = document.querySelector("#bulkSelectAll");
  if (allBtn) {
    allBtn.disabled = visibleItems.length === 0;
    allBtn.textContent = count > 0 && count === visibleItems.length ? tr("deselectAll") : tr("selectAll");
  }
  const hasPages = selection.some((item) => !isTabPack(item));
  if (bulkRefreshButton) {
    bulkRefreshButton.hidden = !window.LeafMoorRefreshUI;
    bulkRefreshButton.disabled = !selection.some(item => !isTabPack(item) && safeTarget(item.url));
  }
  const openWindow = document.querySelector("#bulkOpenWindow");
  openWindow.hidden = hasPacks && !hasPages;
  openWindow.textContent = tr(hasPacks ? "bulkOpenSelectedPages" : "openInNewWindow");
  document.querySelector("#bulkRestorePacks").hidden = !hasPacks;
  document.querySelector("#bulkRead").hidden = hasPacks && !hasPages;
  document.querySelector("#bulkUnread").hidden = hasPacks && !hasPages;
  if (fillXPostsButton) {
    fillXPostsButton.hidden = !fillingXPosts && !selection.some((item) => window.LeafMoorWritingUI?.needsXPost(item));
    fillXPostsButton.disabled = fillingXPosts;
    setText(fillXPostsButton, tr(fillingXPosts ? "xPostFilling" : "xPostFill"));
  }
  syncAIReviewControls(selection);
  if (contextHints) {
    if (!grid.hidden && !selectMode && visibleItems.some(item => !isTabPack(item))) {
      contextHints.show("library", libraryContextTip, () => document.querySelector("#selectMode"));
    } else {
      contextHints.clear("library");
    }
    if (selectMode && hasPages) {
      contextHints.show("bulk", bulkContextTip, () => document.querySelector("#bulkDone"));
    } else {
      contextHints.clear("bulk");
    }
  }
}

async function bulkFillXPosts() {
  if (!selectMode || fillingXPosts) return;
  const writing = window.LeafMoorWritingUI;
  if (!writing) return;
  const generation = collectionGeneration;
  const selection = selectedItemsInViewOrder().filter(writing.needsXPost);
  if (!selection.length) return;
  const revision = selectionContextRevision;
  const hadFocus = document.activeElement === fillXPostsButton;
  fillingXPosts = true;
  updateSelectionUI();
  let next = 0;
  let filled = 0;
  async function fillSelected() {
    while (next < selection.length) {
      const result = await writing.fillXPost(selection[next++], generation);
      if (result?.success && result.added) filled++;
    }
  }
  try {
    await Promise.all([fillSelected(), fillSelected()]);
    showToast(tr("xPostBulkResult", { filled, skipped: selection.length - filled }), 3200);
  } finally {
    fillingXPosts = false;
    updateSelectionUI();
    if (hadFocus && revision === selectionContextRevision && fillXPostsButton.hidden &&
        (document.activeElement === fillXPostsButton || document.activeElement === document.body)) {
      document.querySelector("#bulkDone")?.focus({ preventScroll: true });
    }
  }
}

async function bulkUpdate(patch) {
  const pages = selectedItemsInViewOrder().filter((item) => !isTabPack(item));
  if (!pages.length) return;
  if (await commitItemMutation("update", pages.map((item) => item.id), patch)) finishBulkItems(pages);
}

function openBulkProjectPicker() {
  if (!selectedIds.size || typeof window.openFolderPicker !== "function") return;
  const anchor = document.querySelector("#bulkProject");
  if (!anchor) return;
  const picked = selectedItemsInViewOrder();
  const title = tr(picked.some(isTabPack) ? "bulkMoveItemsTitle" : "bulkMoveTitle", { n: picked.length });
  openMovePicker(anchor, picked, title, true);
}

async function bulkDelete() {
  if (!selectedIds.size) return;
  // 固定确认框所对应的网页，确认期间的选择变化不能改写删除目标。
  const ids = new Set(selectedIds);
  const count = ids.size;
  const hasPacks = selectedItemsInViewOrder().some(isTabPack);
  const confirmed = await LeafMoorDialog.confirm({
    tone: "danger",
    title: tr(hasPacks ? "bulkDeleteItemsTitle" : "bulkDeleteTitle", { n: count }),
    message: tr("cannotUndo"),
    confirmText: tr(hasPacks ? "bulkDeleteItemsButton" : "bulkDeleteButton", { n: count })
  });
  if (!confirmed) return;
  const result = await commitItemMutation("delete", ids);
  if (!result) return;
  finishBulk();
  showToast(tr(hasPacks ? "bulkItemsDeleted" : "bulkDeleted", { n: result.affected }));
}

function selectedItemsInViewOrder() {
  return visibleItems.filter((item) => selectedIds.has(item.id));
}

async function bulkOpenInNewWindow() {
  if (!selectedIds.size) return;
  const selected = selectedItemsInViewOrder().filter((item) => !isTabPack(item));
  const targets = selected.map((item) => safeTarget(item.url)).filter(Boolean);
  if (!targets.length) { showToast(tr("noValidPages")); return; }

  showToast(tr("openingNewWindow", { n: targets.length }));
  try {
    const created = await chrome.windows.create({ url: targets, focused: true, type: "normal" });
    if (created?.id == null) throw new Error("No window was created");
    finishBulkItems(selected);
    showToast(tr("openedNewWindow", { n: targets.length }));
  } catch {
    showToast(tr("newWindowOpenFailed"));
  }
}

async function bulkRestoreTabPacks() {
  const packs = selectedItemsInViewOrder().filter(isTabPack);
  if (packs.length && await restoreTabPacks(packs)) finishBulkItems(packs);
}

function finishBulkItems(processed) {
  if (processed.length) changeSelectionContext();
  for (const item of processed) selectedIds.delete(item.id);
  if (!selectedIds.size) finishBulk();
  else {
    cardMap.forEach(syncCardSelection);
    updateSelectionUI();
  }
}

function finishBulk() {
  setSelectMode(false);
}

document.querySelector("#selectMode")?.addEventListener("click", () => setSelectMode(!selectMode));
document.querySelector("#bulkSelectAll")?.addEventListener("click", () => {
  if (!selectMode || !visibleItems.length) return;
  changeSelectionContext();
  const allSelected = selectedIds.size === visibleItems.length;
  selectedIds.clear();
  if (!allSelected) for (const id of visibleItemIds) selectedIds.add(id);
  cardMap.forEach(syncCardSelection);
  updateSelectionUI();
});
document.querySelector("#bulkRead")?.addEventListener("click", () => bulkUpdate({ status: "done" }));
document.querySelector("#bulkUnread")?.addEventListener("click", () => bulkUpdate({ status: "unread" }));
document.querySelector("#bulkOpenWindow")?.addEventListener("click", bulkOpenInNewWindow);
bulkRefreshButton?.addEventListener("click", () => {
  const ids = selectedItemsInViewOrder().filter(item => !isTabPack(item) && safeTarget(item.url)).map(item => item.id);
  if (ids.length) window.LeafMoorRefreshUI?.open(ids, collectionGeneration);
});
document.querySelector("#bulkRestorePacks")?.addEventListener("click", bulkRestoreTabPacks);
fillXPostsButton?.addEventListener("click", bulkFillXPosts);
document.querySelector("#bulkProject")?.addEventListener("click", openBulkProjectPicker);
document.querySelector("#bulkDelete")?.addEventListener("click", bulkDelete);
document.querySelector("#bulkDone")?.addEventListener("click", () => setSelectMode(false));

const savedDateFormatters = new Map();
function formatTime(timestamp) {
  const diff = Date.now() - timestamp;
  const day = 86400000;
  if (diff < 60000) return tr("justNow");
  if (diff < 3600000) return tr("minutesAgo", { n: Math.floor(diff / 60000) });
  if (diff < day) return tr("hoursAgo", { n: Math.floor(diff / 3600000) });
  if (diff < day * 30) return tr("daysAgo", { n: Math.floor(diff / day) });
  const language = document.documentElement.lang === "en" ? "en" : "zh-CN";
  if (!savedDateFormatters.has(language)) {
    savedDateFormatters.set(language, new Intl.DateTimeFormat(language, { month: "short", day: "numeric" }));
  }
  return savedDateFormatters.get(language).format(timestamp);
}

let toastTimer = null;
let toastGeneration = 0;
function showToast(message, duration = 1800, variant = "") {
  const generation = ++toastGeneration;
  toast.classList.toggle("pill-toast", variant === "pill");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (generation !== toastGeneration) return;
    toast.classList.remove("show");
    // 等退出动画播完再卸掉药丸变体，避免元素在淡出途中突然跳回右下角。
    setTimeout(() => {
      if (generation === toastGeneration) toast.classList.remove("pill-toast");
    }, 260);
  }, duration);
}
