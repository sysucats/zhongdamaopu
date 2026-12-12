// pages/game/puzzle/puzzle.js —— 猫咪拼图（拖拽/点选交换，无空格）
import { text as text_cfg } from "../../../config";
import { getPuzzlePool, excludePuzzlePhoto, signPhoto, resetSignCache } from "../../../utils/guess";
import { shareTo } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";

// 换玩法后单独记最佳，避免旧华容道玩法的步数留在榜单里
const BEST_KEY_PREFIX = "catSwapPuzzleBest_";
const BOARD_SIZE = 660;
const TAP_SLOP = 12; // px，手指移动小于这个值按“点一下”处理

// 任意交换即可复原，所以直接洗牌；保证不是已完成状态
function shuffledBoard(n) {
  const total = n * n;
  const board = Array.from({ length: total }, (_, i) => i);
  for (let i = total - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = board[i];
    board[i] = board[j];
    board[j] = tmp;
  }
  if (board.every((value, i) => value === i)) return shuffledBoard(n);
  return board;
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return m > 0 ? `${m}分${rest}秒` : `${rest}秒`;
}

// 统一积分榜：不同难度的成绩折算到同一把尺子上。
// 任意两块交换的玩法下，n×n 棋盘最多 n²-1 次交换就能全部归位，
// 所以「超出理论最少步数」越少越好；时间只做展示，同分时作参考。
function calcPuzzleScore(n, moves) {
  const base = n === 3 ? 100 : n === 4 ? 200 : 300;
  const minMoves = n * n - 1;
  return Math.max(10, base - Math.max(0, moves - minMoves) * 5);
}

function pieceBackground(value, n, url) {
  if (!url) return "";
  const row = Math.floor(value / n);
  const col = value % n;
  const pct = (v) => (n === 1 ? 0 : (v * 100) / (n - 1));
  return `background-image:url('${url}');background-size:${n * 100}% ${n * 100}%;background-position:${pct(col)}% ${pct(row)}%;`;
}

Page({
  data: {
    gameText: text_cfg.game,
    status: "ready", // ready | loading | playing | result | error
    errorText: "",
    n: 3,
    selectedN: 3, // 开始页选中的难度
    tileSize: 220,
    boardSize: BOARD_SIZE,
    tiles: [],
    photoUrl: "",
    catName: "",
    showBigPreview: false, // 开局看 3 秒，或「再看一眼」点开后常驻，再点大图收起
    moves: 0,
    elapsed: 0,
    elapsedText: "0秒",
    best: null,
    result: null,
    selected: -1, // 点选模式下已选中的格子位置
    dragGhost: null, // 拖拽时跟随手指的碎片
    dragTarget: -1, // 拖拽时手指所在的格子
    showRank: false,
    rankMode: "puzzle3",
    rankType: "best", // best 单次最高 / total 总分榜
    rankList: [],
    rankLoading: false,
    myRank: null,
  },

  jsData: {
    board: [],
    cat: null,
    accum: 0,
    startedAt: 0,
    running: false,
    boardRect: null,
    tilePx: 0,
    gesture: null,
  },

  onLoad() {
    this.loadBest(3);
  },

  // 开始页：选难度（不直接开局）
  onReadyDifficulty(e) {
    const n = Number((e.currentTarget.dataset || {}).n);
    if (!Number.isInteger(n) || n < 3 || n > 5) return;
    this.setData({ selectedN: n });
    this.loadBest(n);
  },

  startFromReady() {
    const n = this.data.selectedN;
    this.jsData.boardRect = null;
    this.jsData.tilePx = 0;
    this.setData({ n, tileSize: Math.floor(BOARD_SIZE / n) });
    this.startGame();
  },

  onShow() {
    if (this.data.status === "playing") {
      this.resumeTimer();
      this.measureBoard();
    }
  },

  onHide() {
    this.pauseTimer();
    clearTimeout(this._bigPreviewTimer);
    this.setData({ showBigPreview: false });
  },

  onUnload() {
    this.pauseTimer();
    clearTimeout(this._bigPreviewTimer);
  },

  loadBest(n) {
    let best = null;
    try {
      best = wx.getStorageSync(BEST_KEY_PREFIX + n) || null;
    } catch (e) {
      best = null;
    }
    this.setData({ best });
  },

  // skipCatId：换照片时避开当前这只；forceReload：排除照片后重建精选池
  async startGame(skipCatId, forceReload) {
    this.pauseTimer();
    clearTimeout(this._bigPreviewTimer);
    this.jsData.accum = 0;
    this.jsData.cat = null;
    this.jsData.gesture = null;
    this.setData({
      status: "loading",
      errorText: "",
      photoUrl: "",
      catName: "",
      showBigPreview: false,
      moves: 0,
      elapsed: 0,
      elapsedText: "0秒",
      tiles: [],
      result: null,
      selected: -1,
      dragGhost: null,
      dragTarget: -1,
    });
    resetSignCache();

    try {
      let pool = await getPuzzlePool(!!forceReload);
      if (!pool || !pool.length) throw new Error("暂时没有可用于拼图的精选猫咪照片");
      let candidates = pool;
      if (skipCatId && pool.length > 1) {
        const others = pool.filter(item => item.catId !== skipCatId);
        if (others.length) candidates = others;
      }
      const cat = candidates[Math.floor(Math.random() * candidates.length)];
      const url = await signPhoto(cat.photoPath);
      if (!url) throw new Error("照片地址获取失败");

      this.jsData.cat = cat;
      this.setData({ status: "playing", photoUrl: url, catName: cat.name || text_cfg.game.share_cat_default });
      this.newBoard();
      this.peekBigFor(3000);
      this.resumeTimer();
    } catch (e) {
      console.error("[puzzle] 加载照片失败", e);
      this.setData({
        status: "error",
        errorText: (e && e.message) || "照片加载失败，请稍后再试",
      });
    }
  },

  newBoard() {
    const n = this.data.n;
    this.jsData.board = shuffledBoard(n);
    this.setData({ moves: 0, elapsed: 0, elapsedText: "0秒", selected: -1 });
    this.renderTiles();
  },

  renderTiles() {
    const n = this.data.n;
    const url = this.data.photoUrl;
    const size = Math.floor(BOARD_SIZE / n);
    const selected = this.data.selected;
    const dragTarget = this.data.dragTarget;

    const tiles = this.jsData.board.map((tileValue, position) => ({
      pos: position,
      selected: position === selected,
      hovered: position === dragTarget && position !== selected,
      style: `width:${size}rpx;height:${size}rpx;${pieceBackground(tileValue, n, url)}`,
    }));

    this.setData({ tiles }, () => this.measureBoard());
  },

  // 测量棋盘在屏幕上的实际像素位置，用于把手指坐标换算成格子
  measureBoard() {
    const query = wx.createSelectorQuery();
    query
      .select("#puzzle-board")
      .boundingClientRect((rect) => {
        if (!rect || !rect.width) return;
        this.jsData.boardRect = rect;
        this.jsData.tilePx = rect.width / this.data.n;
      })
      .exec();
  },

  pointToIndex(clientX, clientY) {
    const rect = this.jsData.boardRect;
    const tilePx = this.jsData.tilePx;
    const n = this.data.n;
    if (!rect || !tilePx) return -1;
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return -1;
    const col = Math.min(n - 1, Math.max(0, Math.floor((clientX - rect.left) / tilePx)));
    const row = Math.min(n - 1, Math.max(0, Math.floor((clientY - rect.top) / tilePx)));
    return row * n + col;
  },

  onBoardTouchStart(e) {
    if (this.data.status !== "playing") return;
    const touch = (e.touches || [])[0];
    if (!touch) return;
    const from = Number(((e.target || {}).dataset || {}).index);
    if (!Number.isInteger(from) || from < 0 || from >= this.data.n * this.data.n) return;

    this.jsData.gesture = { from, x: touch.clientX, y: touch.clientY, moved: false, target: from };
    this.setData({
      dragGhost: {
        left: touch.clientX - this.jsData.tilePx / 2,
        top: touch.clientY - this.jsData.tilePx / 2,
        size: this.jsData.tilePx,
        bg: pieceBackground(this.jsData.board[from], this.data.n, this.data.photoUrl),
      },
      dragTarget: from,
    });
  },

  onBoardTouchMove(e) {
    const gesture = this.jsData.gesture;
    if (!gesture || this.data.status !== "playing") return;
    const touch = (e.touches || [])[0];
    if (!touch) return;

    if (Math.abs(touch.clientX - gesture.x) > TAP_SLOP || Math.abs(touch.clientY - gesture.y) > TAP_SLOP) {
      gesture.moved = true;
    }
    const target = this.pointToIndex(touch.clientX, touch.clientY);
    gesture.target = target;
    this.setData({
      dragGhost: {
        left: touch.clientX - this.jsData.tilePx / 2,
        top: touch.clientY - this.jsData.tilePx / 2,
        size: this.jsData.tilePx,
        bg: pieceBackground(this.jsData.board[gesture.from], this.data.n, this.data.photoUrl),
      },
      dragTarget: target,
    });
  },

  onBoardTouchEnd(e) {
    const gesture = this.jsData.gesture;
    if (!gesture) return;
    this.jsData.gesture = null;
    this.setData({ dragGhost: null, dragTarget: -1 });
    if (this.data.status !== "playing") return;

    const touch = ((e.changedTouches || [])[0]) || {};
    const target = Number.isFinite(touch.clientX) ? this.pointToIndex(touch.clientX, touch.clientY) : gesture.target;
    const from = gesture.from;

    if (gesture.moved) {
      // 拖拽：拖到另一块上就交换
      if (target >= 0 && target !== from) this.swap(from, target);
      return;
    }

    // 点一下：第一次选中，第二次交换
    const selected = this.data.selected;
    if (selected < 0) {
      this.setData({ selected: from });
      this.renderTiles();
    } else if (selected === from) {
      this.setData({ selected: -1 });
      this.renderTiles();
    } else {
      this.setData({ selected: -1 });
      this.swap(selected, from);
    }
  },

  swap(a, b) {
    const board = this.jsData.board.slice();
    const tmp = board[a];
    board[a] = board[b];
    board[b] = tmp;
    this.jsData.board = board;
    this.setData({ moves: this.data.moves + 1, selected: -1 });
    this.renderTiles();
    if (board.every((value, i) => value === i)) this.finish();
  },

  // 开局用大图展示 3 秒；期间可以点大图提前收起。计时照常走，不暂停。
  peekBigFor(ms) {
    clearTimeout(this._bigPreviewTimer);
    this.setData({ showBigPreview: true });
    this._bigPreviewTimer = setTimeout(() => {
      this.setData({ showBigPreview: false });
    }, ms);
  },

  // 「再看一眼」：点开大图常驻，再点大图收起；计时始终继续。
  toggleBigPreview() {
    if (this.data.status !== "playing") return;
    if (this.data.showBigPreview) {
      this.closeBigPreview();
      return;
    }
    clearTimeout(this._bigPreviewTimer);
    this.setData({ showBigPreview: true });
  },

  closeBigPreview() {
    clearTimeout(this._bigPreviewTimer);
    if (!this.data.showBigPreview) return;
    this.setData({ showBigPreview: false });
  },

  onPhotoError() {
    this.pauseTimer();
    this.setData({
      status: "error",
      errorText: "照片没加载出来，点下面的按钮再试一次",
    });
  },

  onDifficulty(e) {
    const n = Number((e.currentTarget.dataset || {}).n);
    if (!Number.isInteger(n) || n < 3 || n > 5) return;
    if (n === this.data.n && this.data.status === "playing") return;

    const apply = () => {
      this.jsData.boardRect = null;
      this.jsData.tilePx = 0;
      this.loadBest(n);
      this.setData({ n, tileSize: Math.floor(BOARD_SIZE / n) });
      this.startGame();
    };

    if (this.data.status === "playing" && this.data.moves > 0) {
      wx.showModal({
        title: "换难度？",
        content: "当前这局会重新开始。",
        confirmText: "重新开始",
        success: (res) => {
          if (res.confirm) apply();
        },
      });
      return;
    }
    apply();
  },

  restart() {
    this.startGame();
  },

  // 拼好后跳猫档案，路径与猜猫页保持一致
  viewCat() {
    const cat = this.jsData.cat;
    if (!cat || !cat.catId) return;
    wx.navigateTo({
      url: `/pages/genealogy/detailCat/detailCat?cat_id=${cat.catId}`,
    });
  },

  // 换一张：保留难度，避开当前这只猫，重新洗牌（拼完也能换）
  changePhoto() {
    if (this.data.status !== "playing" && this.data.status !== "result") return;
    this.startGame(this.jsData.cat && this.jsData.cat.catId, false);
  },

  // 标记构图不合适：加入本机排除名单，以后不再抽到，并立刻换一张
  markUnsuitable() {
    if (this.data.status !== "playing" || !this.jsData.cat) return;
    const path = this.jsData.cat.photoPath;
    const name = this.data.catName;
    const added = excludePuzzlePhoto(path);
    wx.showToast({
      title: added ? `已记下，不再用这张${name ? "的照片" : ""}` : "这张已经在排除名单里了",
      icon: "none",
    });
    this.startGame(null, added);
  },

  backToPark() {
    const pages = getCurrentPages();
    // 从猫乐园进来时正常返回；扫码直达时页面栈只有本页，navigateBack 无效，改重定向到大厅
    if (pages && pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.redirectTo({ url: "/pages/game/index/index" });
    }
  },

  finish() {
    this.pauseTimer();
    const n = this.data.n;
    const moves = this.data.moves;
    const seconds = Math.max(1, Math.ceil(this.jsData.accum / 1000));
    let isNew = false;

    try {
      const old = wx.getStorageSync(BEST_KEY_PREFIX + n) || null;
      isNew = !old || moves < old.moves || (moves === old.moves && seconds < old.seconds);
      if (isNew) wx.setStorageSync(BEST_KEY_PREFIX + n, { moves, seconds });
    } catch (e) {
      console.warn("[puzzle] 保存最佳纪录失败", e);
    }

    this.loadBest(n);
    const score = calcPuzzleScore(n, moves);
    this.setData({
      status: "result",
      result: {
        moves,
        seconds,
        secondsText: formatTime(seconds),
        catName: this.jsData.cat ? this.jsData.cat.name || text_cfg.game.share_cat_default : text_cfg.game.share_cat_default,
        isNew,
        score,
      },
    });
    this.submitScore(n, score, moves);
  },

  // 成绩提交：未登录会返回 needLogin，静默跳过即可，不打扰游戏
  // rounds 传本局实际步数，榜单同分时步数少者排前面
  async submitScore(n, score, moves) {
    try {
      const res = await gameOp({
        op: "submit",
        mode: "puzzle" + n,
        score,
        rounds: moves,
        correct: 0,
      });
      if (!res || !res.ok) console.warn("[puzzle] 成绩提交失败", res && res.errMsg);
    } catch (e) {
      console.warn("[puzzle] 成绩提交异常", e);
    }
  },

  // ---------- 成绩榜 ----------
  async openRank() {
    this.setData({
      showRank: true,
      rankMode: "puzzle" + this.data.n,
      rankType: "best",
      rankList: [],
      myRank: null,
    });
    await this.loadRank();
  },

  closeRank() {
    this.setData({ showRank: false });
  },

  stopPropagation() {},

  onRankMode(e) {
    const mode = (e.currentTarget.dataset || {}).mode;
    if (["puzzle3", "puzzle4", "puzzle5"].indexOf(mode) < 0) return;
    this.setData({ rankMode: mode }, () => this.loadRank());
  },

  onRankType(e) {
    const type = (e.currentTarget.dataset || {}).type;
    if (type !== "best" && type !== "total") return;
    this.setData({ rankType: type }, () => this.loadRank());
  },

  async loadRank() {
    this.setData({ rankLoading: true });
    try {
      const res = await gameOp({ op: "ranks", mode: this.data.rankMode });
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "榜单加载失败");
      const list = res[this.data.rankType] || [];
      const mine = list.find((item) => item.isMe) || null;
      this.setData({ rankList: list, myRank: mine, rankLoading: false });
    } catch (e) {
      console.warn("[puzzle] 榜单加载失败", e);
      this.setData({ rankList: [], myRank: null, rankLoading: false });
      wx.showToast({ title: "榜单暂时打不开", icon: "none" });
    }
  },

  pauseTimer() {
    if (!this.jsData.running) return;
    this.jsData.accum += Date.now() - this.jsData.startedAt;
    this.jsData.running = false;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  },

  resumeTimer() {
    if (this.data.status !== "playing" || this.jsData.running) return;
    this.jsData.startedAt = Date.now();
    this.jsData.running = true;
    this._timer = setInterval(() => {
      const ms = this.jsData.accum + Date.now() - this.jsData.startedAt;
      const seconds = Math.floor(ms / 1000);
      if (seconds !== this.data.elapsed) {
        this.setData({ elapsed: seconds, elapsedText: formatTime(seconds) });
      }
    }, 250);
  },

  onShareAppMessage() {
    const score = this.data.status === "result" && this.data.result ? this.data.result.score : null;
    return shareTo(
      score ? `我在${text_cfg.app_name}拼图拿了 ${score} 分，来挑战？` : `我在${text_cfg.app_name}拼猫猫照片，来试试？`,
      "/pages/game/puzzle/puzzle"
    );
  },

  onShareTimeline() {
    return { title: `${text_cfg.app_name} · 猫咪拼图` };
  },
});
