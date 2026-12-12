// pages/game/merge/merge.js —— 合成咪：2048 玩法，合成到目标等级即过关
import { text as text_cfg } from "../../../config";
import { shareTo, shuffle } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";
import { getPuzzlePool, signPhoto } from "../../../utils/guess";

const SIZE = 4;
const CELLS = SIZE * SIZE;
const GAP = 14;
const BOARD_WIDTH = 660;
const CELL = Math.floor((BOARD_WIDTH - (SIZE + 1) * GAP) / SIZE); // 147
const SWIPE_MIN = 24;
const BEST_KEY_PREFIX = "catMergeBest_";

// 目标等级决定难度；不同目标分开存最佳与榜单
const LEVELS = {
  5: { title: "轻松", desc: "合成 Lv.5 猫猫就能过关", bonus: 32 },
  8: { title: "进阶", desc: "合成 Lv.8 猫猫，考验规划", bonus: 256 },
  10: { title: "挑战", desc: "合成 Lv.10 猫猫，高手向", bonus: 1024 },
};

// Lv.1 – Lv.10 各用一只精选猫的照片；数字提示留在图片左下角
const CAT_LEVEL_COUNT = 10;

const COLORS = {
  1: { bg: "#FFF3C4", fg: "#461B11" },
  2: { bg: "#FFE082", fg: "#461B11" },
  3: { bg: "#FFD54F", fg: "#461B11" },
  4: { bg: "#FFC107", fg: "#461B11" },
  5: { bg: "#FFB300", fg: "#461B11" },
  6: { bg: "#FF9800", fg: "#FFF9E6" },
  7: { bg: "#F57C00", fg: "#FFF9E6" },
  8: { bg: "#EF6C00", fg: "#FFF9E6" },
  9: { bg: "#E65100", fg: "#FFF9E6" },
  10: { bg: "#BF360C", fg: "#FFF9E6" },
};

function colorOf(level) {
  if (COLORS[level]) return COLORS[level];
  if (level > 10) return { bg: "#461B11", fg: "#FFF9E6" };
  return { bg: "#FDC83B", fg: "#461B11" };
}

function lineIndices(dir, line) {
  const indices = [];
  for (let i = 0; i < SIZE; i++) {
    if (dir === "left") indices.push(line * SIZE + i);
    else if (dir === "right") indices.push(line * SIZE + (SIZE - 1 - i));
    else if (dir === "up") indices.push(i * SIZE + line);
    else indices.push((SIZE - 1 - i) * SIZE + line);
  }
  return indices;
}

// 返回新棋盘、本次合并得分、是否发生变化；tile id 用全局计数器保证 wx:key 唯一
function slide(board, dir, nextId) {
  const result = new Array(CELLS).fill(null);
  let gained = 0;
  let changed = false;

  for (let line = 0; line < SIZE; line++) {
    const indices = lineIndices(dir, line);
    const tiles = indices.map((index) => board[index]).filter(Boolean);
    const merged = [];

    for (let i = 0; i < tiles.length; i++) {
      const current = tiles[i];
      const next = tiles[i + 1];
      if (next && next.level === current.level) {
        const level = current.level + 1;
        merged.push({ id: nextId(), level });
        gained += Math.pow(2, level);
        i++;
      } else {
        merged.push({ id: current.id, level: current.level });
      }
    }

    merged.forEach((tile, position) => {
      result[indices[position]] = tile;
    });
  }

  for (let i = 0; i < CELLS; i++) {
    const before = board[i] ? board[i].level : 0;
    const after = result[i] ? result[i].level : 0;
    if (before !== after) changed = true;
  }
  return { board: result, gained, changed };
}

function canMove(board) {
  for (let i = 0; i < CELLS; i++) {
    if (!board[i]) return true;
    const col = i % SIZE;
    if (col < SIZE - 1 && board[i + 1] && board[i + 1].level === board[i].level) return true;
    if (i + SIZE < CELLS && board[i + SIZE] && board[i + SIZE].level === board[i].level) return true;
  }
  return false;
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return m > 0 ? `${m}分${rest}秒` : `${rest}秒`;
}

Page({
  data: {
    gameText: text_cfg.game,
    status: "loading", // loading | ready | playing | result | error
    errorText: "",
    target: 5,
    selectedTarget: 5,
    catLevels: [], // 本局 Lv.1–Lv.10 对应的猫猫照片
    slots: [],
    boardWidth: BOARD_WIDTH,
    gap: GAP,
    cell: CELL,
    tiles: [],
    score: 0,
    moves: 0,
    best: null,
    elapsed: 0,
    elapsedText: "0秒",
    result: null,
    showRank: false,
    rankMode: "merge5",
    rankType: "best",
    rankList: [],
    rankLoading: false,
    myRank: null,
  },

  jsData: {
    board: new Array(CELLS).fill(null),
    idCounter: 0,
    accum: 0,
    startedAt: 0,
    running: false,
    touchStart: null,
    finished: false,
    levelUrls: {}, // level -> 签名后的照片地址
  },

  onLoad() {
    const slots = Array.from({ length: CELLS }, (_, i) => {
      const row = Math.floor(i / SIZE);
      const col = i % SIZE;
      const left = GAP + col * (CELL + GAP);
      const top = GAP + row * (CELL + GAP);
      return { id: i, style: `left:${left}rpx;top:${top}rpx;width:${CELL}rpx;height:${CELL}rpx;` };
    });
    this.setData({ slots });
    this.loadBest(5);
    this.loadCats();
  },

  noop() {},

  // 从拼图精选池随机取 10 只猫，按 Lv.1–Lv.10 固定下来，开局前可预览 / 换一组
  async loadCats(force) {
    this.setData({ status: "loading", errorText: "" });
    try {
      const pool = await getPuzzlePool(!!force);
      if (!pool || pool.length < CAT_LEVEL_COUNT) throw new Error("精选猫猫照片不足 10 张");
      const picked = shuffle(pool.slice()).slice(0, CAT_LEVEL_COUNT);
      const urls = await Promise.all(picked.map((cat) => signPhoto(cat.photoPath)));
      const catLevels = picked.map((cat, index) => ({
        level: index + 1,
        catId: cat.catId,
        name: cat.name || text_cfg.game.share_cat_default,
        url: urls[index] || "",
      }));
      this.jsData.levelUrls = catLevels.reduce((map, cat) => {
        map[cat.level] = cat.url;
        return map;
      }, {});
      this.setData({ catLevels, status: "ready" });
    } catch (e) {
      console.warn("[merge] 猫猫照片加载失败", e);
      this.jsData.levelUrls = {};
      this.setData({
        catLevels: [],
        status: "error",
        errorText: "猫猫照片暂时加载失败，请重试",
      });
    }
  },

  changeCats() {
    if (this.data.status === "playing") return;
    this.loadCats(true);
  },

  onShow() {
    if (this.data.status === "playing") this.resumeTimer();
  },

  onHide() {
    this.pauseTimer();
  },

  onUnload() {
    this.pauseTimer();
  },

  // ---------- 开始页 ----------
  onReadyTarget(e) {
    const target = Number((e.currentTarget.dataset || {}).target);
    if (!LEVELS[target]) return;
    this.setData({ selectedTarget: target });
    this.loadBest(target);
  },

  startFromReady() {
    if (this.data.status !== "ready") return;
    this.setData({ target: this.data.selectedTarget });
    this.startGame();
  },

  loadBest(target) {
    let best = null;
    try {
      best = wx.getStorageSync(BEST_KEY_PREFIX + target) || null;
    } catch (e) {
      best = null;
    }
    this.setData({ best });
  },

  startGame() {
    this.pauseTimer();
    this.jsData.idCounter = 0;
    this.jsData.finished = false;
    this.jsData.touchStart = null;
    this.jsData.accum = 0;
    this.jsData.board = new Array(CELLS).fill(null);

    this.spawnTile();
    this.spawnTile();

    this.setData({
      status: "playing",
      score: 0,
      moves: 0,
      elapsed: 0,
      elapsedText: "0秒",
      result: null,
    });
    this.renderTiles();
    this.resumeTimer();
  },

  nextId() {
    this.jsData.idCounter += 1;
    return this.jsData.idCounter;
  },

  spawnTile() {
    const empty = [];
    this.jsData.board.forEach((tile, index) => {
      if (!tile) empty.push(index);
    });
    if (!empty.length) return;
    const pos = empty[Math.floor(Math.random() * empty.length)];
    const level = Math.random() < 0.9 ? 1 : 2;
    this.jsData.board[pos] = { id: this.nextId(), level };
  },

  renderTiles() {
    const tiles = [];
    this.jsData.board.forEach((tile, index) => {
      if (!tile) return;
      const row = Math.floor(index / SIZE);
      const col = index % SIZE;
      const left = GAP + col * (CELL + GAP);
      const top = GAP + row * (CELL + GAP);
      const color = colorOf(tile.level);
      const url = this.jsData.levelUrls[tile.level] || "";
      tiles.push({
        id: tile.id,
        level: tile.level,
        url,
        style: `left:${left}rpx;top:${top}rpx;width:${CELL}rpx;height:${CELL}rpx;background:${color.bg};color:${color.fg};`,
      });
    });
    this.setData({ tiles });
  },

  // ---------- 操作 ----------
  onBoardTouchStart(e) {
    if (this.data.status !== "playing") return;
    const touch = (e.touches || [])[0];
    if (!touch) return;
    this.jsData.touchStart = { x: touch.clientX, y: touch.clientY };
  },

  onBoardTouchEnd(e) {
    const start = this.jsData.touchStart;
    this.jsData.touchStart = null;
    if (!start || this.data.status !== "playing") return;
    const touch = ((e.changedTouches || [])[0]) || {};
    if (!Number.isFinite(touch.clientX) || !Number.isFinite(touch.clientY)) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN && Math.abs(dy) < SWIPE_MIN) return;
    const dir = Math.abs(dx) > Math.abs(dy)
      ? (dx > 0 ? "right" : "left")
      : (dy > 0 ? "down" : "up");
    this.move(dir);
  },

  move(dir) {
    if (this.data.status !== "playing" || this.jsData.finished) return;
    const before = this.jsData.board;
    const outcome = slide(before, dir, () => this.nextId());
    if (!outcome.changed) return;

    this.jsData.board = outcome.board;
    const score = this.data.score + outcome.gained;
    const moves = this.data.moves + 1;
    this.spawnTile();
    this.setData({ score, moves });
    this.renderTiles();

    const target = this.data.target;
    const won = this.jsData.board.some((tile) => tile && tile.level >= target);
    if (won) {
      this.finish(true, score + LEVELS[target].bonus);
      return;
    }
    if (!canMove(this.jsData.board)) this.finish(false, score);
  },

  onDifficulty(e) {
    const target = Number((e.currentTarget.dataset || {}).target);
    if (!LEVELS[target] || target === this.data.target) return;
    const apply = () => {
      this.setData({ target });
      this.loadBest(target);
      this.startGame();
    };
    if (this.data.status === "playing" && this.data.moves > 0) {
      wx.showModal({
        title: "换目标？",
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

  backToPark() {
    const pages = getCurrentPages();
    if (pages && pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.redirectTo({ url: "/pages/game/index/index" });
    }
  },

  // ---------- 结算 ----------
  finish(won, score) {
    this.pauseTimer();
    this.jsData.finished = true;
    const target = this.data.target;
    const moves = this.data.moves;
    const seconds = Math.max(1, Math.ceil(this.jsData.accum / 1000));
    let isNew = false;
    try {
      const old = wx.getStorageSync(BEST_KEY_PREFIX + target) || null;
      isNew = !old || score > old.score || (score === old.score && moves < old.moves);
      if (isNew) wx.setStorageSync(BEST_KEY_PREFIX + target, { score, moves, seconds });
    } catch (e) {
      console.warn("[merge] 保存最佳纪录失败", e);
    }
    this.loadBest(target);
    this.setData({
      status: "result",
      result: {
        won,
        target,
        score,
        moves,
        seconds,
        secondsText: formatTime(seconds),
        bonus: LEVELS[target].bonus,
        isNew,
      },
    });
    this.submitScore(target, score);
  },

  async submitScore(target, score) {
    try {
      const res = await gameOp({
        op: "submit",
        mode: "merge" + target,
        score,
        rounds: this.data.moves,
        correct: 0,
      });
      if (!res || !res.ok) console.warn("[merge] 成绩提交失败", res && res.errMsg);
    } catch (e) {
      console.warn("[merge] 成绩提交异常", e);
    }
  },

  // ---------- 成绩榜 ----------
  async openRank() {
    this.setData({
      showRank: true,
      rankMode: "merge" + this.data.target,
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
    if (["merge5", "merge8", "merge10"].indexOf(mode) < 0) return;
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
      this.setData({
        rankList: list,
        myRank: list.find((item) => item.isMe) || null,
        rankLoading: false,
      });
    } catch (e) {
      console.warn("[merge] 榜单加载失败", e);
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
      const seconds = Math.floor((this.jsData.accum + Date.now() - this.jsData.startedAt) / 1000);
      if (seconds !== this.data.elapsed) {
        this.setData({ elapsed: seconds, elapsedText: formatTime(seconds) });
      }
    }, 250);
  },

  onShareAppMessage() {
    const score = this.data.status === "result" && this.data.result ? this.data.result.score : null;
    return shareTo(
      score ? `我在${text_cfg.app_name}「合成咪」拿了 ${score} 分，来挑战？` : `来${text_cfg.app_name}玩合成咪，把猫猫合成到更高等级`,
      "/pages/game/merge/merge"
    );
  },

  onShareTimeline() {
    return { title: `${text_cfg.app_name} · 合成咪` };
  },
});
