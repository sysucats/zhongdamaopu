// pages/game/detective/detective.js —— 猫谱侦探：每校每天一道推理题
import { text as text_cfg } from "../../../config";
import { detectiveOp } from "../../../utils/cloudApi";
import { signPhoto } from "../../../utils/guess";
import { shareTo } from "../../../utils/utils";

const BATCH_SIZE = 6;
const SHARE_IMAGE = "/pages/public/images/game/detective-share.png";
// 基础遮罩固定为右上角形状，后续可通过 CSS transform 旋转或镜像复用。
// 开发 / 体验 / 预览版才出现「重答」入口，正式版不显示
function isDevEnv() {
  try {
    if (typeof wx.getAccountInfoSync !== "function") return false;
    const info = (wx.getAccountInfoSync() || {}).miniProgram || {};
    return !!info.envVersion && info.envVersion !== "release";
  } catch (e) {
    return false;
  }
}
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

// 结算页线索表：隐藏谜底时猫名打码、线索只留对错不显示具体值
function buildClueRows(history, hidden) {
  return (Array.isArray(history) ? history : []).map((row) => ({
    step: row.step,
    name: hidden ? "**" : (row.name || ""),
    marks: (row.marks || []).map((m) => ({
      key: m.key,
      label: m.label,
      ok: !!m.ok,
      value: hidden ? "" : (m.value || ""),
    })),
  }));
}

function initialClueStyle(clue, photoUrl) {
  if (!clue || !photoUrl) return '';
  const grid = 3;
  const index = Math.max(0, Math.min(grid * grid - 1, Number(clue.index) || 0));
  const col = index % grid;
  const row = Math.floor(index / grid);
  const radius = Math.max(2, Math.min(18, Number(clue.blur && clue.blur.radius) || 8));
  const px = col / 2 * 100;
  const py = row / 1 * 100;
  return `background-image: url("${photoUrl}"); background-size: 300% 200%; background-position: ${px}% ${py}%; filter: blur(${radius}rpx);`;
}

function buildInitialClueCells(clue, photoUrl) {
  if (!clue || !photoUrl) return [];
  const grid = Math.max(1, Math.min(20, Number(clue.grid) || 5));
  const selected = new Set((Array.isArray(clue.indices) ? clue.indices : [clue.index])
    .map((index) => Number(index)).filter((index) => Number.isInteger(index) && index >= 0 && index < grid * grid));
  const cells = [];
  for (let index = 0; index < grid * grid; index += 1) {
    cells.push({ index, selected: selected.has(index), style: selected.has(index) ? initialClueStyle({ ...clue, index }, photoUrl) : '' });
  }
  return cells;
}

function buildRankView(res) {
  if (!res) return null;
  const mine = res.mine || null;
  let myText = "";
  let mineSteps = "";
  let mineTime = "";
  if (!mine) {
    myText = "登录后查看我的今日排名";
  } else if (mine.state === "ranked") {
    myText = `我的今日排名：第 ${mine.rank} 名`;
    mineSteps = mine.steps;
    mineTime = mine.timeLabel || "";
  } else if (mine.state === "out_of_top50") {
    myText = `我的今日排名：第 ${mine.rank} 名（榜外）`;
    mineSteps = mine.steps;
    mineTime = mine.timeLabel || "";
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
    rule: res.rule || "步数越少越靠前，同步数先破案者优先",
    myText,
    mineSteps,
    mineTime,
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
    pausedReason: "",
    initialClue: null,
    clueReady: false,
    clueCollapsed: false,
    streakDays: 0,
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
    // 重答 / 重建今日题（仅非正式版显示）
    devMode: false,
    resetting: false,
    rebuilding: false,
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
    resetting: false,
    rebuilding: false,
    wasNewDay: false,
  },

  onLoad() {
    this.setData({ devMode: isDevEnv() });
    this.loadToday();
  },

  onShow() {
    // 回到页面重新核对日期与服务端状态（新的一天、换设备、后台回来都在这里同步）
    if (this.jsData.loadedOnce && !this.jsData.loadingToday) {
      this.loadToday({ soft: true });
    }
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

  // ---------- 重答（开发期测试用） ----------

  async onReset() {
    if (this.jsData.resetting || this.jsData.rebuilding || this.data.submitting) return;
    this.jsData.resetting = true;
    this.setData({ resetting: true });
    try {
      const res = await detectiveOp({ op: "reset" });
      if (!res || !res.ok || !res.state) throw new Error((res && res.errMsg) || "重答失败");
      this.jsData.pending = null;
      this.setData({ showRank: false, rankData: null, rankView: null, streakDays: 0 });
      await this.applyState(res.state, { resetBatch: true, resetSelection: true });
      wx.showToast({ title: "已重置，可以重答", icon: "none" });
    } catch (e) {
      console.warn("[detective] 重答失败", e);
      wx.showToast({ title: (e && e.message) || "重答失败，请稍后再试", icon: "none" });
    } finally {
      this.jsData.resetting = false;
      this.setData({ resetting: false });
    }
  },

  // 重建今日题：删当天快照与全部进度，按最新规则重新出题（开发期改规则后用）
  async onRebuild() {
    if (this.jsData.resetting || this.jsData.rebuilding || this.data.submitting) return;
    this.jsData.rebuilding = true;
    this.setData({ rebuilding: true });
    try {
      const res = await detectiveOp({ op: "rebuild" });
      if (!res || !res.ok || !res.state) throw new Error((res && res.errMsg) || "重建失败");
      this.jsData.pending = null;
      this.setData({ showRank: false, rankData: null, rankView: null, streakDays: 0 });
      await this.applyState(res.state, { resetBatch: true, resetSelection: true, changedDay: true });
      wx.showToast({ title: "今日题目已重建", icon: "none" });
    } catch (e) {
      console.warn("[detective] 重建今日题目失败", e);
      wx.showToast({ title: (e && e.message) || "重建失败，请稍后再试", icon: "none" });
    } finally {
      this.jsData.rebuilding = false;
      this.setData({ rebuilding: false });
    }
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
        avatarPath: c.avatarPath || "",
        avatarUrl,
        avatarLetter: String(c.name || "猫").slice(0, 1),
      };
    }));

    let answer = state.answer || null;
    if (answer) {
      let photoUrl = "";
      if (answer.photoPath) {
        try { photoUrl = await signPhoto(answer.photoPath); } catch (e) { photoUrl = ""; }
      }
      answer = { ...answer, photoUrl };
    }

    let initialClue = state.initialClue || null;
    this.setData({ clueReady: false });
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
          maskStyle: '',
          cells: buildInitialClueCells(initialClue, clueUrl),
        };
      } catch (e) {
        initialClue = null;
      }
    }

    if (token !== this.jsData.applySeq) return;

    this.jsData.candidates = candidates;
    this.jsData.remainingIds = candidates.map((c) => c.id);
    const prevIds = this.jsData.appliedIds || [];
    const sameList = prevIds.length === this.jsData.remainingIds.length
      && prevIds.every((id, i) => id === this.jsData.remainingIds[i]);
    this.jsData.appliedIds = this.jsData.remainingIds.slice();

    let gridList = (this.data.gridList || []).filter((c) => this.jsData.remainingIds.indexOf(c.id) !== -1);
    if (opts.resetBatch || !sameList || !gridList.length || this.data.searched) {
      gridList = pickBatch(candidates, BATCH_SIZE, []);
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

    const history = state.history || [];
    const answerHidden = status === "result" && !opts.changedDay && !!this.data.answerHidden;
    const patch = {
      status,
      finalStatus: state.status || "playing",
      dayKey: state.dayKey || "",
      dateLabel: state.dateLabel || state.dayKey || "",
      fieldDefs: state.fieldDefs || [],
      version: state.version || 0,
      attemptsUsed: state.attemptsUsed || 0,
      attemptsLeft: state.attemptsLeft === undefined ? 6 : state.attemptsLeft,
      maxAttempts: state.maxAttempts || 6,
      totalCandidates: state.totalCandidates || candidates.length,
      remainingCount: candidates.length,
      gridList,
      hasMoreBatches: candidates.length > BATCH_SIZE,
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
      pausedReason: state.pausedReason || "",
      initialClue,
    };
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
    // 搜索里已经排除的猫灰显，点它只提示不选中
    if (card.eliminated) {
      wx.showToast({ title: "这只猫不符合要求", icon: "none" });
      return;
    }
    if (this.jsData.remainingIds.indexOf(id) === -1) return;
    this.setData({ selectedId: card.id, selectedName: card.name });
  },

  // 换一批：每次从剩余候选里随机抽一批，尽量避开当前这屏
  onBatch() {
    if (this.data.searched) return;
    const list = this.jsData.candidates || [];
    if (list.length <= BATCH_SIZE) return;
    const gridList = pickBatch(list, BATCH_SIZE, (this.data.gridList || []).map((c) => c.id));
    this.setData({ gridList });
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
    const seq = (this.jsData.searchSeq = (this.jsData.searchSeq || 0) + 1);
    try {
      const res = await detectiveOp({ op: "search", keyword: kw });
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
    const gridList = pickBatch(this.jsData.candidates || [], BATCH_SIZE, []);
    this.setData({ searchKeyword: "", searched: false, searchTotal: 0, gridList });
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
    if (this.jsData.remainingIds.indexOf(id) === -1) {
      wx.showToast({ title: "这只已经排除啦", icon: "none" });
      this.setData({ selectedId: "", selectedName: "" });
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
        wx.showToast({ title: "这只已经排除啦，换一只", icon: "none" });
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

  previewAnswerPhoto() {
    if (this.data.answerHidden) return;
    const url = this.data.answer && this.data.answer.photoUrl;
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
        metaText: item.timeLabel || "",
        scoreText: `${item.steps || 0} 步`,
      }));
      const rankMine = view && view.myText ? {
        rank: res.mine && res.mine.rank ? res.mine.rank : "",
        label: view.myText,
        scoreText: view.mineSteps !== "" ? `${view.mineSteps} 步${view.mineTime ? ` · ${view.mineTime}` : ""}` : "",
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
