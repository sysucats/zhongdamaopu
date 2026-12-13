// pages/game/puzzle/puzzle.js —— 猫咪拼图（拖拽/点选交换，无空格）
import { text as text_cfg } from "../../../config";
import { getPuzzlePool, signPhoto, resetSignCache } from "../../../utils/guess";
import { shareTo } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";
import { scoreOf, formatDuration, formatClock } from "../../../utils/gameScore";

// 看一次原图的代价：本局用时记 10 秒
const PEEK_PENALTY_MS = 10000;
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

// 每块碎片就是原图上对应的那一格：先按「中间取正方形」裁好，再切 n×n，
// 这样非正方形的照片也不会被拉扁（两边多余的内容裁掉）。
function pieceBackground(value, n, url, img, boardPx) {
  if (!url) return "";
  const row = Math.floor(value / n);
  const col = value % n;
  if (!img || !img.w || !img.h || !boardPx) {
    const pct = (v) => (n === 1 ? 0 : (v * 100) / (n - 1));
    return `background-image:url('${url}');background-size:${n * 100}% ${n * 100}%;background-position:${pct(col)}% ${pct(row)}%;`;
  }
  const tilePx = boardPx / n;
  const scale = boardPx / Math.min(img.w, img.h);
  const w = img.w * scale;
  const h = img.h * scale;
  const ox = (boardPx - w) / 2 - col * tilePx;
  const oy = (boardPx - h) / 2 - row * tilePx;
  return `background-image:url('${url}');background-size:${w.toFixed(2)}px ${h.toFixed(2)}px;background-position:${ox.toFixed(2)}px ${oy.toFixed(2)}px;`;
}

// 照片原始像素尺寸，用来算上面那个正方形裁切
function imageSize(url) {
  return new Promise((resolve) => {
    wx.getImageInfo({
      src: url,
      success: (res) => resolve({ w: res.width, h: res.height }),
      fail: () => resolve(null),
    });
  });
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
    showBigPreview: false, // 「看原图」展开了整张照片
    moves: 0,
    elapsed: 0,
    elapsedText: "0秒",
    best: null,
    result: null,
    selected: -1, // 点选模式下已选中的格子位置
    dragGhost: null, // 拖拽时跟随手指的碎片
    dragTarget: -1, // 拖拽时手指所在的格子
    rankType: "best",
    rankError: false, // best 单次最高 / total 总分榜
    rankList: [],
    rankLoading: false,
    myRank: null,
  },

  jsData: {
    board: [],
    cat: null,
    img: null, // { w, h } 照片原始尺寸，决定正方形裁切
    boardPx: 0, // 棋盘的实际像素宽度
    accum: 0,
    startedAt: 0,
    running: false,
    boardRect: null,
    tilePx: 0,
    gesture: null,
    rankSeq: 0, // 连点难度时丢弃过期榜单响应
  },

  onLoad() {
    // rpx 换算成 px：棋盘宽固定 BOARD_SIZE rpx
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      this.jsData.boardPx = (BOARD_SIZE * info.windowWidth) / 750;
    } catch (e) {
      this.jsData.boardPx = BOARD_SIZE / 2;
    }
    this.loadRank();
  },

  // 开始页：选难度（不直接开局）
  onReadyDifficulty(e) {
    const n = Number((e.currentTarget.dataset || {}).n);
    if (!Number.isInteger(n) || n < 3 || n > 5) return;
    this.setData({ selectedN: n });
    this.loadRank();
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
    this.setData({ showBigPreview: false });
  },

  onUnload() {
    this.pauseTimer();
  },

  // skipCatId：换照片时避开当前这只
  async startGame(skipCatId) {
    this.pauseTimer();
    this.jsData.accum = 0;
    this.jsData.cat = null;
    this.jsData.img = null;
    this.jsData.gesture = null;
    this.setData({
      status: "loading",
      errorText: "",
      photoUrl: "",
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
      let pool = await getPuzzlePool(false);
      if (!pool || !pool.length) throw new Error("暂时没有可用于拼图的精选猫咪照片");
      let candidates = pool;
      if (skipCatId && pool.length > 1) {
        const others = pool.filter(item => item.catId !== skipCatId);
        if (others.length) candidates = others;
      }
      const cat = candidates[Math.floor(Math.random() * candidates.length)];
      const url = await signPhoto(cat.photoPath);
      if (!url) throw new Error("照片地址获取失败");
      this.jsData.img = await imageSize(url);

      this.jsData.cat = cat;
      this.setData({ status: "playing", photoUrl: url });
      this.newBoard();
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
      style: `width:${size}rpx;height:${size}rpx;${pieceBackground(tileValue, n, url, this.jsData.img, this.jsData.boardPx)}`,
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
        bg: pieceBackground(this.jsData.board[from], this.data.n, this.data.photoUrl, this.jsData.img, this.jsData.boardPx),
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
        bg: pieceBackground(this.jsData.board[gesture.from], this.data.n, this.data.photoUrl, this.jsData.img, this.jsData.boardPx),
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

  // 「看原图」：在按钮上方铺开整张照片，再点收起。
  // 每看一次，本局用时记 10 秒，会直接算进最终得分。
  toggleBigPreview() {
    if (this.data.status !== "playing") return;
    if (this.data.showBigPreview) {
      this.setData({ showBigPreview: false });
      return;
    }
    this.jsData.accum += PEEK_PENALTY_MS;
    const seconds = Math.floor(this.jsData.accum / 1000);
    this.setData({
      showBigPreview: true,
      elapsed: seconds,
      elapsedText: formatTime(seconds),
    });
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

  // 换一张：保留难度，避开当前这只猫，重新洗牌（拼完也能换）
  changePhoto() {
    if (this.data.status !== "playing" && this.data.status !== "result") return;
    this.startGame(this.jsData.cat && this.jsData.cat.catId);
  },

  finish() {
    this.pauseTimer();
    const n = this.data.n;
    const moves = this.data.moves;
    const ms = Math.max(1, Math.round(this.jsData.accum));
    const score = scoreOf(`puzzle${n}`, { ms, opDone: moves });
    // 基准是开始页从云端取回的最佳；提交后服务端会回一份权威结果再校正
    const prev = this.data.best;
    const isNew = !prev || score > prev.score
      || (score === prev.score && ms < (Number(prev.ms) || Infinity));

    this.setData({
      status: "result",
      showBigPreview: false,
      result: {
        moves,
        ms,
        msText: formatDuration(ms),
        catName: this.jsData.cat ? this.jsData.cat.name || text_cfg.game.share_cat_default : text_cfg.game.share_cat_default,
        isNew,
        score,
      },
    });
    this.submitScore(n, score, moves, ms);
  },

  // 成绩提交：未登录会返回 needLogin，静默跳过即可，不打扰游戏
  // rounds 传本局实际步数，榜单同分时步数少者排前面
  async submitScore(n, score, moves, ms) {
    try {
      const res = await gameOp({
        op: "submit",
        mode: "puzzle" + n,
        score,
        rounds: moves,
        seconds: Math.round(ms) / 1000,
        correct: 0,
      });
      if (!res || !res.ok) {
        console.warn("[puzzle] 成绩提交失败", res && res.errMsg);
        return;
      }
      const patch = {
        best: {
          score: res.best.score,
          ms: Math.round((Number(res.best.seconds) || 0) * 1000),
          moves: res.best.rounds,
        },
      };
      // 服务端算的「新纪录」才是准的：本地只是拿上次读到的成绩猜的
      const result = this.data.result;
      if (result && result.ms === ms) patch["result.isNew"] = !!res.isNew;
      this.setData(patch);
    } catch (e) {
      console.warn("[puzzle] 成绩提交异常", e);
    }
  },

  // ---------- 成绩榜 ----------
  // 开始页直接把榜单铺在开始按钮下面，不再用弹层
  async loadRank() {
    const seq = (this.jsData.rankSeq = (this.jsData.rankSeq || 0) + 1);
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await gameOp({ op: "ranks", mode: 'puzzle' + this.data.selectedN });
      if (seq !== this.jsData.rankSeq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "榜单加载失败");
      const all = res[this.data.rankType] || [];
      // 页面上只铺前十，自己不在前十时单独补一行
      const list = all.slice(0, 10).map((item) => Object.assign({}, item, {
        roundsText: item.rounds
          ? `${item.rounds} 步` + (item.seconds > 0 ? `·${formatClock(item.seconds * 1000)}` : "")
          : "",
      }));
      this.setData({
        rankList: list,
        myRank: all.find((item) => item.isMe) || null,
        // 自己的最佳直接取云端，本地不再留副本
        best: res.mine ? {
          score: res.mine.value,
          moves: res.mine.rounds,
          ms: Math.round((Number(res.mine.seconds) || 0) * 1000),
        } : null,
        rankLoading: false,
      });
    } catch (e) {
      if (seq !== this.jsData.rankSeq) return;
      console.warn("[puzzle] 榜单加载失败", e);
      this.setData({ rankList: [], myRank: null, rankLoading: false, rankError: true });
    }
  },

  onRankType(e) {
    const type = (e.currentTarget.dataset || {}).type;
    if (type !== "best" && type !== "total") return;
    this.setData({ rankType: type }, () => this.loadRank());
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
