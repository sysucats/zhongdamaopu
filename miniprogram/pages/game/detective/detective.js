// pages/game/detective/detective.js —— 猫谱侦探：每校每天一道推理题
import { text as text_cfg, cat_status_adopt } from "../../../config";
import { loadFilter } from "../../../utils/page";
import { detectiveOp } from "../../../utils/cloudApi";
import { signPhoto } from "../../../utils/guess";
import { shareTo } from "../../../utils/utils";

const BATCH_SIZE = 6;
const SHARE_IMAGE = "/pages/game/images/detective-share.png";
// 每次从剩余候选里随机抽一批（不重复抽取；尽量不和上一屏完全相同）
function pickBatch(list, size, avoidIds) {
  const all = Array.isArray(list) ? list : [];
  if (all.length <= size) return all.slice();
  const avoidKey = (Array.isArray(avoidIds) ? avoidIds : []).slice().sort().join("|");
  let out = all.slice(0, size);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const arr = all.slice();
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    out = arr.slice(0, size);
    if (!avoidKey) break;
    const key = out.map((c) => c.id).sort().join("|");
    if (key !== avoidKey) break;
  }
  return out;
}

// ---------- 筛选（沿用首页的选项结构：校区/区域、花色、性别、领养） ----------
function buildFilters(cfg) {
  const c = cfg || {};
  const campuses = Array.isArray(c.campuses) ? c.campuses.filter(Boolean) : [];
  const areas = Array.isArray(c.area) ? c.area : [];
  const colours = Array.isArray(c.colour) ? c.colour.filter(Boolean) : [];
  const filters = [];
  if (campuses.length) {
    const areaItem = {
      key: "area",
      cateKey: "campus",
      name: "校区",
      category: [{ name: "全部校区", items: [], all_active: true }],
    };
    const byCampus = {};
    campuses.forEach((name) => { byCampus[name] = { name, items: [], all_active: false }; });
    areas.forEach((a) => {
      if (a && byCampus[a.campus] && a.name) byCampus[a.campus].items.push({ name: a.name });
    });
    campuses.forEach((name) => areaItem.category.push(byCampus[name]));
    filters.push(areaItem);
  }
  const addSingle = (key, name, allName, itemNames) => {
    if (!itemNames.length) return;
    filters.push({
      key,
      name,
      category: [{ name: allName, items: itemNames.map((n) => ({ name: n })), all_active: true }],
    });
  };
  addSingle("colour", "花色", "全部花色", colours);
  addSingle("gender", "性别", "全部性别", ["公", "母"]);
  addSingle("adopt", "领养", "全部领养", Array.isArray(cat_status_adopt) ? cat_status_adopt : []);
  return filters;
}

// 把筛选面板的选中状态转成候选匹配条件
function buildFilterCriteria(filters) {
  const criteria = { regions: [], colours: [], genders: [], adopts: [] };
  (Array.isArray(filters) ? filters : []).forEach((mainF) => {
    const cats = (mainF && mainF.category) || [];
    if (!cats.length || (cats[0] && cats[0].all_active)) return;
    if (mainF.cateKey) {
      cats.forEach((cat, i) => {
        if (i === 0) return;
        const picked = (cat.items || []).filter((it) => it.active).map((it) => it.name);
        if (picked.length) picked.forEach((area) => criteria.regions.push({ campus: cat.name, area }));
        else if (cat.all_active) criteria.regions.push({ campus: cat.name, area: "" });
      });
      return;
    }
    const picked = [];
    cats.forEach((cat) => (cat.items || []).forEach((it) => {
      if (cat.all_active || it.active) picked.push(it.name);
    }));
    if (!picked.length) return;
    if (mainF.key === "colour") criteria.colours = picked;
    else if (mainF.key === "gender") criteria.genders = picked;
    else if (mainF.key === "adopt") criteria.adopts = picked;
  });
  return criteria;
}

function candidateMatchesFilters(c, criteria) {
  if (!criteria) return true;
  if (criteria.regions.length) {
    const ok = criteria.regions.some((r) => {
      if ((c.campus || "") !== r.campus) return false;
      return r.area ? (c.area || "") === r.area : true;
    });
    if (!ok) return false;
  }
  if (criteria.colours.length && criteria.colours.indexOf(c.colour || "") === -1) return false;
  if (criteria.genders.length && criteria.genders.indexOf(c.gender || "") === -1) return false;
  if (criteria.adopts.length && criteria.adopts.indexOf(c.adopt || "") === -1) return false;
  return true;
}

function hasFilterCriteria(criteria) {
  return !!(criteria && (
    criteria.regions.length || criteria.colours.length || criteria.genders.length || criteria.adopts.length
  ));
}

// 筛选按钮角标：选中的校区（多个显示数量）
function campusShortLabel(filters) {
  const areaF = (Array.isArray(filters) ? filters : []).find((f) => f && f.cateKey);
  if (!areaF) return "";
  const names = [];
  (areaF.category || []).forEach((c, i) => {
    if (i === 0) return;
    const on = c.all_active || (c.items || []).some((it) => it.active);
    if (on) names.push(c.name);
  });
  if (names.length === 1) return names[0];
  if (names.length > 1) return `${names.length} 个校区`;
  return "";
}

// 笔记标记：兼容没有 state 字段的旧数据（仅有 ok 布尔）
function markStateOf(m) {
  if (m && (m.state === "ok" || m.state === "wrong" || m.state === "unknown")) return m.state;
  if (m && m.ok === true) return "ok";
  if (m && (m.ok === false || m.ok === 0)) return "wrong";
  return "unknown";
}

function normalizeHistory(history) {
  return (Array.isArray(history) ? history : []).map((row) => Object.assign({}, row, {
    marks: (row.marks || []).map((m) => {
      const state = markStateOf(m);
      return Object.assign({}, m, { ok: state === "ok", state });
    }),
  }));
}

// 结算页线索表：只显示对错/未知符号，不显示具体线索值；隐藏谜底时猫名打码
function buildClueRows(history, hidden) {
  return normalizeHistory(history).map((row) => ({
    step: row.step,
    name: hidden ? "**" : (row.name || ""),
    marks: row.marks.map((m) => ({
      key: m.key,
      label: m.label,
      ok: m.ok,
      state: m.state,
      value: "",
    })),
  }));
}

// 线索画面按 rotation 裁出照片一角的正方形（顺时针旋转）
function clueCorner(rotation) {
  const deg = ((Number(rotation) % 360) + 360) % 360;
  if (deg === 90) return "br";
  if (deg === 180) return "bl";
  if (deg === 270) return "tl";
  return "tr";
}

function buildRankView(res) {
  if (!res) return null;
  const mine = res.mine || null;
  let myText = "";
  let mineSteps = "";
  let mineTime = "";
  let mineScore = "";
  if (!mine) {
    myText = "登录后查看我的今日排名";
  } else if (mine.state === "ranked") {
    myText = `我的今日排名：第 ${mine.rank} 名`;
    mineSteps = mine.steps;
    mineTime = mine.timeLabel || "";
    mineScore = mine.score;
  } else if (mine.state === "out_of_top50") {
    myText = `我的今日排名：第 ${mine.rank} 名（榜外）`;
    mineSteps = mine.steps;
    mineTime = mine.timeLabel || "";
    mineScore = mine.score;
  } else if (mine.state === "failed") {
    myText = "今日未破案，未上榜";
  } else if (mine.state === "playing") {
    myText = "今日进行中，尚未破案";
  } else {
    myText = "今日尚未参与";
  }
  const personal = res.personal || null;
  return {
    list: res.list || [],
    participants: res.participants || 0,
    solved: res.solved || 0,
    rateText: res.solveRate === null || res.solveRate === undefined
      ? "暂无数据"
      : `${Math.round(res.solveRate * 1000) / 10}%`,
    avgText: res.avgSteps === null || res.avgSteps === undefined
      ? "暂无数据"
      : `${Math.round(res.avgSteps * 10) / 10} 步`,
    rule: res.rule || "得分越高越靠前，同分步数少、提交早者优先",
    myText,
    mineSteps,
    mineTime,
    mineScore,
    personal,
  };
}

Page({
  data: {
    status: "loading", // loading | error | ready | playing | result | insufficient | paused
    errorText: "",
    finalStatus: "playing", // playing | solved | failed
    dayKey: "",
    dateLabel: "",
    fieldDefs: [],
    version: 0,
    attemptsUsed: 0,
    attemptsLeft: 6,
    maxAttempts: 6,
    totalCandidates: 0,
    remainingCount: 0,
    gridList: [],
    hasMoreBatches: false,
    selectedId: "",
    selectedName: "",
    submitting: false,
    history: [],
    clueRows: [],
    answerHidden: false,
    answer: null,
    solvedTimeLabel: "",
    score: 0,
    scoreDetail: null,
    pausedReason: "",
    initialClue: null,
    clueReady: false,
    clueCollapsed: false,
    streakDays: 0,
    watermarkRows: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    // 榜单
    showRank: false,
    rankLoading: false,
    rankError: false,
    rankData: null,
    rankView: null,
    rankRows: [],
    rankMine: null,
    // 搜索
    searchKeyword: "",
    searched: false,
    searchTotal: 0,
    // 筛选（沿用首页面板样式，条件同时作用于随机批次和搜索结果）
    filters: [],
    filtersSub: 0,
    filtersShow: false,
    filtersTabCounts: [],
    campusOn: [],
    filterBodyH: 0,
    filterBodyScroll: false,
    filterTop: 0,
    filterActive: false,
    filterCampusLabel: "",
    appName: text_cfg.app_name,
  },

  jsData: {
    loadedOnce: false,
    loadingToday: false,
    todaySeq: 0,
    applySeq: 0,
    rankSeq: 0,
    searchSeq: 0,
    searchTimer: null,
    candidates: [],
    remainingIds: [],
    appliedIds: [],
    pending: null, // 未确认结果的提交（网络错误时用同一 requestId 重试）
    wasNewDay: false,
    captureHandler: null,
    captureTipShowing: false,
  },

  onLoad() {
    this.loadFilterConfig();
    this.loadToday();
  },

  onShow() {
    this.bindCaptureWatch();
    // 回到页面重新核对日期与服务端状态（新的一天、换设备、后台回来都在这里同步）
    if (this.jsData.loadedOnce && !this.jsData.loadingToday) {
      this.loadToday({ soft: true });
    }
  },

  onHide() {
    this.unbindCaptureWatch();
  },

  onUnload() {
    this.unbindCaptureWatch();
  },

  // 监听系统截屏：仅在谜底未隐藏时提醒，不拦截截屏本身
  bindCaptureWatch() {
    if (typeof wx === "undefined" || typeof wx.onUserCaptureScreen !== "function") return;
    if (!this.jsData.captureHandler) {
      this.jsData.captureHandler = () => this.onCaptureScreen();
    }
    wx.onUserCaptureScreen(this.jsData.captureHandler);
  },

  unbindCaptureWatch() {
    if (typeof wx === "undefined" || typeof wx.offUserCaptureScreen !== "function") return;
    const handler = this.jsData.captureHandler;
    if (!handler) return;
    try {
      wx.offUserCaptureScreen(handler);
    } catch (e) {
      try { wx.offUserCaptureScreen(); } catch (err) { /* 基础库不支持则忽略 */ }
    }
  },

  onCaptureScreen() {
    if (this.data.status !== "result" || this.data.answerHidden) return;
    if (this.jsData.captureTipShowing) return;
    this.jsData.captureTipShowing = true;
    wx.showModal({
      title: "请勿剧透哦",
      content: "截图里有今天的谜底，可以先「隐藏谜底」再分享~",
      confirmText: "知道了",
      showCancel: false,
      complete: () => {
        this.jsData.captureTipShowing = false;
      },
    });
  },

  async loadToday(opts = {}) {
    if (this.jsData.loadingToday) return;
    this.jsData.loadingToday = true;
    const seq = ++this.jsData.todaySeq;
    if (!opts.soft) this.setData({ status: "loading", errorText: "" });
    try {
      const res = await detectiveOp({ op: "today" });
      if (seq !== this.jsData.todaySeq) return;
      if (!res || !res.ok || !res.state) throw new Error((res && res.errMsg) || "加载失败");
      const state = res.state;
      const changedDay = !!this.data.dayKey && state.dayKey !== this.data.dayKey;
      if (changedDay) {
        wx.showToast({ title: "新的一天，今日委托已更新", icon: "none" });
        this.jsData.pending = null;
      }
      this.jsData.loadedOnce = true;
      await this.applyState(state, {
        resetBatch: true,
        resetSelection: true,
        changedDay,
      });
    } catch (e) {
      if (seq !== this.jsData.todaySeq) return;
      console.warn("[detective] 读取今日委托失败", e);
      if (this.data.dayKey && opts.soft) {
        wx.showToast({ title: "状态同步失败，稍后再试", icon: "none" });
      } else {
        this.setData({ status: "error", errorText: (e && e.message) || "加载失败，请稍后重试" });
      }
    } finally {
      if (seq === this.jsData.todaySeq) this.jsData.loadingToday = false;
    }
  },

  retryLoad() {
    this.setData({ status: "loading", errorText: "" });
    this.loadToday({ soft: false });
  },

  // 把服务端 state 转成页面数据：签名照片、拆批次、还原高亮
  async applyState(state, opts = {}) {
    if (!state) return;
    const token = ++this.jsData.applySeq;

    const rawCandidates = state.candidates || [];
    const candidates = await Promise.all(rawCandidates.map(async (c) => {
      let avatarUrl = "";
      if (c.avatarPath) {
        try { avatarUrl = await signPhoto(c.avatarPath); } catch (e) { avatarUrl = ""; }
      }
      const campus = c.campus || "";
      const area = c.area || "";
      return {
        id: c.id,
        name: c.name,
        campus,
        area,
        place: [campus, area].filter(Boolean).join(" · ") || "—",
        colour: c.colour || "",
        gender: c.gender || "",
        adopt: c.adopt || "",
        avatarPath: c.avatarPath || "",
        avatarUrl,
        avatarLetter: String(c.name || "猫").slice(0, 1),
        eliminated: !!c.eliminated,
      };
    }));

    const answer = state.answer || null;

    let initialClue = state.initialClue || null;
    const prevClue = this.data.initialClue;
    const prevClueKey = prevClue && prevClue.photoUrl
      ? `${prevClue.photoUrl}|${Number(prevClue.maskRotation) || 0}`
      : "";
    const clueCandidate = initialClue && initialClue.photoId
      ? rawCandidates.find((c) => c.photoId === initialClue.photoId || c.avatarPath === initialClue.photoId)
      : null;
    const cluePath = initialClue && initialClue.photoPath
      ? initialClue.photoPath
      : (clueCandidate && clueCandidate.avatarPath);
    if (initialClue && cluePath) {
      try {
        const clueUrl = await signPhoto(cluePath);
        initialClue = {
          ...initialClue,
          photoUrl: clueUrl,
          maskUrl: '/pages/game/detective/torn-mask.png',
          maskRotation: Number(initialClue.rotation) || 0,
          corner: clueCorner(initialClue.rotation),
        };
      } catch (e) {
        initialClue = null;
      }
    }
    const nextClueKey = initialClue && initialClue.photoUrl
      ? `${initialClue.photoUrl}|${Number(initialClue.maskRotation) || 0}`
      : "";
    // 锁屏/切页回来会软刷新状态：同一张线索图的 src 不变不会再触发 bindload，保留已就绪状态，避免底图一直透明
    const clueReady = !!nextClueKey
      && !opts.changedDay
      && nextClueKey === prevClueKey
      && !!this.data.clueReady;

    if (token !== this.jsData.applySeq) return;

    this.jsData.candidates = candidates;
    this.jsData.remainingIds = candidates.filter((c) => !c.eliminated).map((c) => c.id);
    const criteria = buildFilterCriteria(this.data.filters);
    this.jsData.criteria = criteria;
    const filtered = candidates.filter((c) => candidateMatchesFilters(c, criteria));
    const allIds = candidates.map((c) => c.id);
    const prevIds = this.jsData.appliedIds || [];
    const sameList = prevIds.length === allIds.length
      && prevIds.every((id, i) => id === allIds[i]);
    this.jsData.appliedIds = allIds.slice();

    const byId = {};
    candidates.forEach((c) => { byId[c.id] = c; });
    let gridList = (this.data.gridList || []).map((c) => byId[c.id]).filter(Boolean);
    if (opts.resetBatch || !sameList || !gridList.length || this.data.searched) {
      gridList = pickBatch(filtered, BATCH_SIZE, []);
    }

    let selectedId = opts.resetSelection ? "" : this.data.selectedId;
    let selectedName = opts.resetSelection ? "" : this.data.selectedName;
    if (selectedId && !candidates.some((c) => c.id === selectedId)) {
      selectedId = "";
      selectedName = "";
    }
    if (selectedId && !selectedName) {
      const hit = candidates.find((c) => c.id === selectedId);
      selectedName = hit ? hit.name : "";
    }

    let status = "ready";
    if (state.insufficient) status = "insufficient";
    else if (state.paused) status = "paused";
    else if (state.status === "solved" || state.status === "failed") status = "result";
    else if (state.attemptsUsed > 0) status = "playing";

    // 状态刷新后退出搜索态：旧结果的排除标记可能已过期
    if (this.jsData.searchTimer) {
      clearTimeout(this.jsData.searchTimer);
      this.jsData.searchTimer = null;
    }
    this.jsData.searchSeq = (this.jsData.searchSeq || 0) + 1;

    const history = normalizeHistory(state.history);
    const answerHidden = status === "result" && !opts.changedDay && !!this.data.answerHidden;
    const prevUsed = Number(this.data.attemptsUsed) || 0;
    const nextUsed = Number(state.attemptsUsed) || 0;
    const patch = {
      status,
      finalStatus: state.status || "playing",
      dayKey: state.dayKey || "",
      dateLabel: state.dateLabel || state.dayKey || "",
      fieldDefs: state.fieldDefs || [],
      version: state.version || 0,
      attemptsUsed: nextUsed,
      attemptsLeft: state.attemptsLeft === undefined ? 6 : state.attemptsLeft,
      maxAttempts: state.maxAttempts || 6,
      totalCandidates: state.totalCandidates || candidates.length,
      remainingCount: state.remainingCount === undefined ? this.jsData.remainingIds.length : state.remainingCount,
      gridList,
      hasMoreBatches: filtered.length > BATCH_SIZE,
      filterActive: hasFilterCriteria(criteria),
      filterCampusLabel: campusShortLabel(this.data.filters),
      selectedId,
      selectedName,
      searchKeyword: "",
      searched: false,
      searchTotal: 0,
      history,
      clueRows: buildClueRows(history, answerHidden),
      answerHidden,
      answer,
      solvedTimeLabel: state.solvedTimeLabel || "",
      score: Number(state.score) || 0,
      scoreDetail: state.scoreDetail || null,
      pausedReason: state.pausedReason || "",
      initialClue,
      clueReady,
    };
    // 猜过一次后自动收起线索，换日回到未作答时展开
    if (nextUsed > prevUsed) patch.clueCollapsed = true;
    else if (nextUsed === 0 && prevUsed > 0) patch.clueCollapsed = false;
    if (opts.changedDay) {
      patch.rankData = null;
      patch.rankView = null;
      patch.streakDays = 0;
      patch.showRank = false;
    }
    if (typeof opts.finalStatus === "string") patch.finalStatus = opts.finalStatus;
    this.setData(patch);

    if (status === "result") {
      this.loadRanks();
    }
  },

  onInitialClueMaskLoad() {
    this.setData({ clueReady: true });
  },

  toggleClueCollapsed() {
    this.setData({ clueCollapsed: !this.data.clueCollapsed });
  },

  // ---------- 选猫 / 换一批 / 搜索 ----------

  onSelect(e) {
    if (this.data.submitting) return;
    if (this.data.status !== "ready" && this.data.status !== "playing") return;
    const id = (e.currentTarget.dataset || {}).id;
    if (!id) return;
    const card = (this.data.gridList || []).find((c) => c.id === id);
    if (!card) return;
    this.setData({ selectedId: card.id, selectedName: card.name });
  },

  // 符合条件的候选池（未筛选时就是全部候选）
  filteredCandidates(criteria) {
    const list = this.jsData.candidates || [];
    const cur = criteria || this.jsData.criteria || null;
    if (!cur || !hasFilterCriteria(cur)) return list.slice();
    return list.filter((c) => candidateMatchesFilters(c, cur));
  },

  // 换一批：从符合筛选条件的候选里随机抽一批，尽量避开当前这屏
  onBatch() {
    if (this.data.searched) return;
    const list = this.filteredCandidates();
    if (list.length <= BATCH_SIZE) return;
    const gridList = pickBatch(list, BATCH_SIZE, (this.data.gridList || []).map((c) => c.id));
    this.setData({ gridList, selectedId: "", selectedName: "" });
  },

  // ---------- 筛选面板（沿用首页的展开卡片、重置/完成交互） ----------

  async loadFilterConfig() {
    let res = null;
    try {
      res = await loadFilter();
    } catch (e) {
      console.warn("[detective] 读取筛选配置失败", e);
    }
    this.setFilters(buildFilters(res || {}));
  },

  onFilterToggle() {
    if (this.data.filtersShow) this.onFilterCancel();
    else this.onFilterOpen();
  },

  onFilterOpen() {
    this.jsData.filtersSnapshot = JSON.parse(JSON.stringify(this.data.filters));
    this.setFilters(this.data.filters, { filtersShow: true });
    this.measureFilterTop();
  },

  measureFilterTop() {
    let query = null;
    if (typeof this.createSelectorQuery === "function") query = this.createSelectorQuery();
    else if (typeof wx !== "undefined" && typeof wx.createSelectorQuery === "function") query = wx.createSelectorQuery();
    if (!query) return;
    query.select(".search-row").boundingClientRect((rect) => {
      if (!rect) return;
      this.setData({ filterTop: Math.round(rect.bottom + 12) });
    }).exec();
  },

  onFilterCancel() {
    const snapshot = this.jsData.filtersSnapshot;
    this.jsData.filtersSnapshot = null;
    this.setData({ filtersShow: false });
    if (snapshot) this.setFilters(snapshot);
  },

  onFilterTab(e) {
    const index = Number((e.currentTarget.dataset || {}).index) || 0;
    this.setData({ filtersSub: index }, () => this.fitFilterBody());
  },

  // 写回筛选，并算出面板要用的派生数据：各组已选项数、各校区是否选中
  setFilters(filters, extra = {}) {
    const isOn = (c) => c.all_active || (c.items || []).some((item) => item.active);
    const filtersTabCounts = (filters || []).map((mainF) => {
      const cats = mainF.category || [];
      if (!cats.length || (cats[0] && cats[0].all_active)) return 0;
      if (mainF.cateKey) return cats.filter((c, i) => i > 0 && isOn(c)).length;
      return cats.reduce((n, c, i) => n + (c.items || []).filter((item) => item.active).length + (i > 0 && c.all_active ? 1 : 0), 0);
    });
    const campusF = (filters || []).find((mainF) => mainF.cateKey);
    const campusOn = campusF ? campusF.category.map((c, i) => i > 0 && isOn(c)) : [];
    this.setData({ ...extra, filters, filtersTabCounts, campusOn }, () => this.fitFilterBody());
  },

  // 面板内容区高度跟着当前页签走，超长时内部滚动
  fitFilterBody() {
    if (!this.data.filtersShow || typeof this.createSelectorQuery !== "function") return;
    const query = this.createSelectorQuery();
    query.select(".filter-body-inner").boundingClientRect();
    query.select(".filter-body-wrap").fields({ computedStyle: ["max-height"] });
    query.exec(([rect, wrap]) => {
      if (!rect || !rect.height) return;
      const maxH = wrap ? parseFloat(wrap["max-height"]) : NaN;
      const filterBodyScroll = !(maxH > 0) || rect.height > maxH + 1;
      if (rect.height !== this.data.filterBodyH || filterBodyScroll !== this.data.filterBodyScroll) {
        this.setData({ filterBodyH: rect.height, filterBodyScroll });
      }
    });
  },

  // 面板里点选项：data-cat 为分类下标，data-item 为分类内选项下标（缺省表示点分类本身）
  onFilterPick(e) {
    const { cat, item } = e.currentTarget.dataset || {};
    const filters = this.data.filters;
    const mainF = filters[this.data.filtersSub];
    if (!mainF) return;
    const cats = mainF.category;
    const resetAll = () => cats.forEach((c, i) => {
      c.all_active = i === 0;
      (c.items || []).forEach((it) => { it.active = false; });
    });
    const catIndex = Number(cat);
    if (catIndex === 0 && item === undefined) {
      resetAll();
    } else if (item === undefined) {
      // 校区：整校区开关，区域清空
      const c = cats[catIndex];
      if (!c) return;
      const on = c.all_active || (c.items || []).some((it) => it.active);
      (c.items || []).forEach((it) => { it.active = false; });
      c.all_active = !on;
      if (!on) cats[0].all_active = false;
    } else {
      const c = cats[catIndex];
      const it = c && c.items && c.items[Number(item)];
      if (!it) return;
      it.active = !it.active;
      if (mainF.cateKey) {
        // 校区下的区域一个都不选时，回到整个校区
        c.all_active = !(c.items || []).some((x) => x.active);
      } else {
        c.all_active = false;
        cats[0].all_active = false;
      }
    }
    // 一项都没选时回到「全部」，保证面板始终是合法状态
    const any = cats.some((c, i) => (i > 0 && c.all_active) || (c.items || []).some((it) => it.active));
    if (!any) resetAll();
    this.setFilters(filters);
  },

  onFilterReset() {
    const filters = this.data.filters;
    filters.forEach((mainF) => (mainF.category || []).forEach((c) => {
      c.all_active = String(c.name || "").indexOf("全部") === 0;
      (c.items || []).forEach((it) => { it.active = false; });
    }));
    this.setFilters(filters);
  },

  onFilterConfirm() {
    this.jsData.filtersSnapshot = null;
    this.setData({ filtersShow: false });
    this.applyFilters();
  },

  // 应用筛选：重新抽样随机批次；搜索态则按同一条件重新搜索
  applyFilters() {
    const criteria = buildFilterCriteria(this.data.filters);
    this.jsData.criteria = criteria;
    const patch = {
      filterActive: hasFilterCriteria(criteria),
      filterCampusLabel: campusShortLabel(this.data.filters),
    };
    if (this.data.searched) {
      this.setData(patch);
      const kw = String(this.data.searchKeyword || "").trim();
      if (kw) this.runSearch(kw);
      return;
    }
    const pool = this.filteredCandidates(criteria);
    this.setData({
      ...patch,
      gridList: pickBatch(pool, BATCH_SIZE, []),
      hasMoreBatches: pool.length > BATCH_SIZE,
      selectedId: "",
      selectedName: "",
    });
  },

  // ---------- 搜索（结果直接替换候选区） ----------

  onSearchInput(e) {
    const value = (e && e.detail && e.detail.value) || "";
    this.setData({ searchKeyword: value });
    if (this.jsData.searchTimer) {
      clearTimeout(this.jsData.searchTimer);
      this.jsData.searchTimer = null;
    }
    const keyword = value.trim();
    if (!keyword) {
      this.resetSearch();
      return;
    }
    this.jsData.searchTimer = setTimeout(() => {
      this.jsData.searchTimer = null;
      this.runSearch(keyword);
    }, 250);
  },

  onSearchConfirm(e) {
    const value = ((e && e.detail && e.detail.value) || this.data.searchKeyword || "").trim();
    if (this.jsData.searchTimer) {
      clearTimeout(this.jsData.searchTimer);
      this.jsData.searchTimer = null;
    }
    if (value) this.runSearch(value);
  },

  async runSearch(keyword) {
    if (this.data.status !== "ready" && this.data.status !== "playing") return;
    const kw = String(keyword || "").trim();
    if (!kw) return;
    this.setData({ selectedId: "", selectedName: "" });
    const seq = (this.jsData.searchSeq = (this.jsData.searchSeq || 0) + 1);
    const criteria = this.jsData.criteria || buildFilterCriteria(this.data.filters);
    const args = { op: "search", keyword: kw };
    if (hasFilterCriteria(criteria)) args.filters = criteria;
    try {
      const res = await detectiveOp(args);
      if (seq !== this.jsData.searchSeq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "搜索失败");
      if (res.dayKey && this.data.dayKey && res.dayKey !== this.data.dayKey) {
        this.loadToday({ soft: true });
        return;
      }
      const results = await Promise.all((res.list || []).map(async (c) => {
        let avatarUrl = "";
        if (c.avatarPath) {
          try { avatarUrl = await signPhoto(c.avatarPath); } catch (e) { avatarUrl = ""; }
        }
        const campus = c.campus || "";
        const area = c.area || "";
        return {
          id: c.id,
          name: c.name,
          campus,
          area,
          place: [campus, area].filter(Boolean).join(" · ") || "—",
          colour: c.colour || "",
          gender: c.gender || "",
          adopt: c.adopt || "",
          avatarPath: c.avatarPath || "",
          avatarUrl,
          avatarLetter: String(c.name || "猫").slice(0, 1),
          eliminated: !!c.eliminated,
        };
      }));
      if (seq !== this.jsData.searchSeq) return;
      this.setData({
        searched: true,
        searchTotal: res.total || results.length,
        gridList: results,
      });
    } catch (e) {
      if (seq !== this.jsData.searchSeq) return;
      console.warn("[detective] 搜索失败", e);
      this.setData({ searched: true, searchTotal: 0, gridList: [] });
      wx.showToast({ title: "搜索失败，请重试", icon: "none" });
    }
  },

  // 清空搜索：退出搜索态，回到随机候选
  resetSearch() {
    if (this.jsData.searchTimer) {
      clearTimeout(this.jsData.searchTimer);
      this.jsData.searchTimer = null;
    }
    this.jsData.searchSeq = (this.jsData.searchSeq || 0) + 1;
    if (!this.data.searched && !this.data.searchKeyword) return;
    const pool = this.filteredCandidates(this.jsData.criteria);
    const gridList = pickBatch(pool, BATCH_SIZE, []);
    this.setData({
      searchKeyword: "",
      searched: false,
      searchTotal: 0,
      gridList,
      hasMoreBatches: pool.length > BATCH_SIZE,
      selectedId: "",
      selectedName: "",
    });
  },

  clearSearch() {
    this.setData({ searchKeyword: "" });
    this.resetSearch();
  },

  viewSelectedProfile() {
    const id = this.data.selectedId;
    if (!id) return;
    wx.navigateTo({
      url: `/pages/genealogy/detailCat/detailCat?cat_id=${id}`,
    });
  },

  onAvatarError(e) {
    const idx = Number((e.currentTarget.dataset || {}).index);
    const card = (this.data.gridList || [])[idx];
    if (!Number.isInteger(idx) || !card) return;
    const id = card.id;
    const patch = {};
    patch[`gridList[${idx}].avatarUrl`] = "";
    this.setData(patch);
    const item = (this.jsData.candidates || []).find((c) => c.id === id);
    if (item) item.avatarUrl = "";
  },

  // ---------- 提交猜测 ----------

  async onSubmit() {
    if (this.data.submitting) return;
    if (this.data.status !== "ready" && this.data.status !== "playing") return;
    const id = this.data.selectedId;
    if (!id) {
      wx.showToast({ title: "先选一只猫", icon: "none" });
      return;
    }
    const version = this.data.version;
    let pending = this.jsData.pending;
    if (!pending || pending.catId !== id || pending.version !== version) {
      pending = {
        requestId: `d_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        catId: id,
        version,
      };
      this.jsData.pending = pending;
    }
    this.setData({ submitting: true });
    try {
      const res = await detectiveOp({
        op: "guess",
        dayKey: this.data.dayKey,
        catId: id,
        requestId: pending.requestId,
        expectedVersion: version,
      });
      // 服务端有响应（成功或业务拒绝）都代表这次请求已结算，不再复用旧 requestId
      this.jsData.pending = null;
      if (res && res.ok && res.state) {
        await this.applyState(res.state, { resetSelection: true, resetBatch: false });
        if (this.data.status !== "result") {
          const last = (res.state.history || []).slice(-1)[0];
          const eliminated = last ? Number(last.eliminated) || 0 : 0;
          let title = "猜错了，再想想";
          if (res.state.guessNote) title = res.state.guessNote;
          else if (eliminated > 0) title = `排除了 ${eliminated} 只`;
          wx.showToast({ title, icon: "none" });
        }
        return;
      }
      const code = res && res.code;
      if (res && res.state) {
        await this.applyState(res.state, {
          resetSelection: code === "ENDED" || code === "INVALID_GUESS" || code === "PAUSED" || code === "INSUFFICIENT",
          resetBatch: false,
        });
      }
      if (code === "DAY_CHANGED") {
        wx.showToast({ title: "新的一天，题目已更新", icon: "none" });
        this.loadToday({ soft: true });
      } else if (code === "VERSION_CONFLICT") {
        wx.showToast({ title: "进度已同步，请再确认一次", icon: "none" });
      } else if (code === "INVALID_GUESS") {
        wx.showToast({ title: "这只已经猜过啦，换一只", icon: "none" });
      } else if (code === "ENDED") {
        wx.showToast({ title: "今天的委托已经结束了", icon: "none" });
      } else if (code === "NEED_LOGIN" || (res && res.needLogin)) {
        wx.showToast({ title: "请先登录后再提交", icon: "none" });
      } else if (code === "GENERATING") {
        wx.showToast({ title: "题目正在准备，请稍后再试", icon: "none" });
      } else if (code === "PAUSED") {
        wx.showToast({ title: "今日委托已暂停", icon: "none" });
      } else if (code !== "INSUFFICIENT") {
        wx.showToast({ title: (res && res.errMsg) || "提交失败，请重试", icon: "none" });
      }
    } catch (e) {
      // 网络异常 / 超时：保留 pending，下次点同一只猫用原 requestId 重试；不做本地扣次
      console.warn("[detective] 提交失败，可重试", e);
      wx.showToast({ title: "网络不稳，再点一次重试", icon: "none" });
    } finally {
      this.setData({ submitting: false });
    }
  },

  // ---------- 图片预览 ----------

  noop() {},

  // ---------- 隐藏谜底（结算页截图分享用） ----------

  toggleAnswer() {
    const next = !this.data.answerHidden;
    this.setData({
      answerHidden: next,
      clueRows: buildClueRows(this.data.history, next),
    });
  },

  previewCluePhoto() {
    const url = this.data.initialClue && this.data.initialClue.photoUrl;
    if (!url) return;
    wx.previewImage({ urls: [url], current: url });
  },

  // ---------- 档案 / 榜单 ----------

  viewAnswerProfile() {
    if (this.data.answerHidden) return;
    const answer = this.data.answer;
    if (!answer || !answer.id) return;
    wx.navigateTo({
      url: `/pages/genealogy/detailCat/detailCat?cat_id=${answer.id}`,
    });
  },

  openRank() {
    this.setData({ showRank: true });
    this.loadRanks();
  },

  closeRank() {
    this.setData({ showRank: false });
  },

  async loadRanks() {
    const seq = ++this.jsData.rankSeq;
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await detectiveOp({ op: "ranks" });
      if (seq !== this.jsData.rankSeq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "榜单加载失败");
      const view = buildRankView(res);
      const rankRows = (view && view.list ? view.list : []).map((item) => ({
        ...item,
        metaText: item.status === "failed"
          ? `未破案 · ${item.steps || 0} 次`
          : `${item.steps || 0} 步${item.timeLabel ? ` · ${item.timeLabel}` : ""}`,
        scoreText: item.score !== undefined && item.score !== null ? `${item.score} 分` : `${item.steps || 0} 步`,
      }));
      const hasMineScore = view && view.mineScore !== "" && view.mineScore !== undefined && view.mineScore !== null;
      const rankMine = view && view.myText ? {
        rank: res.mine && res.mine.rank ? res.mine.rank : "",
        label: view.myText,
        scoreText: hasMineScore ? `${view.mineScore} 分` : "—",
        showAlways: true,
      } : null;
      this.setData({
        rankData: res,
        rankView: view,
        rankRows,
        rankMine,
        rankLoading: false,
        rankError: false,
        streakDays: view && view.personal ? view.personal.streakDays : 0,
      });
    } catch (e) {
      if (seq !== this.jsData.rankSeq) return;
      console.warn("[detective] 榜单加载失败", e);
      this.setData({ rankLoading: false, rankError: true });
    }
  },

  // ---------- 分享（无剧透） ----------

  shareTitle() {
    if (this.data.status === "result" && this.data.finalStatus === "solved") {
      return `猫谱侦探｜我用 ${this.data.attemptsUsed} 步破案，你能更少吗？`;
    }
    if (this.data.status === "result" && this.data.finalStatus === "failed") {
      return "今天这题难住我了，你来试试？";
    }
    return "猫谱侦探｜今天这道题，你来试试？";
  },

  onShareAppMessage() {
    // 只带游戏入口，不携带任何猫名 / 照片 / 进度；接收者打开自己的今日状态
    const share = shareTo(this.shareTitle(), "/pages/game/detective/detective");
    return { ...share, imageUrl: SHARE_IMAGE };
  },

  onShareTimeline() {
    return {
      title: this.shareTitle(),
      imageUrl: SHARE_IMAGE,
    };
  },
});
