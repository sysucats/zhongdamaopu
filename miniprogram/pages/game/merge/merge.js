// pages/game/merge/merge.js —— 合成咪：2048 玩法，合成到目标等级即过关
import { text as text_cfg } from "../../../config";
import { shareTo, shuffle } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";
import { getPuzzlePool, signPhoto } from "../../../utils/guess";
import { scoreOf, formatDuration, formatClock } from "../../../utils/gameScore";

const SIZE = 4;
const CELLS = SIZE * SIZE;
const GAP = 14;
const BOARD_WIDTH = 660;
const CELL = Math.floor((BOARD_WIDTH - (SIZE + 1) * GAP) / SIZE); // 147
const SWIPE_MIN = 24;

// 目标等级决定难度；不同目标分开记分与排榜
// target 0 是无尽模式：没有过关等级，棋盘填满才结算，计分以 Lv.20 为满级
const LEVELS = {
  0: { title: "无尽", desc: "没有过关线，能合多高合多高" },
  5: { title: "轻松", desc: "合成 Lv.5 猫猫就能过关" },
  8: { title: "进阶", desc: "合成 Lv.8 猫猫，考验规划" },
  10: { title: "挑战", desc: "合成 Lv.10 猫猫，高手向" },
};

const FULL_LEVEL = 20; // 无尽模式的满级：合到 Lv.20 记满进度
// 无尽模式一局一个 runId：本地存当前局随时接上，服务端按 runId 覆盖同一条记录
const RUN_STORAGE_KEY = "mergeInfRun_v1";
// 实时上传的合并窗口：窗口内又走了一步，旧的待上传记录直接丢掉，只发最新一步
const LIVE_COALESCE_MS = 1000;
// 「已保存」提示停留多久后淡出
const SAVED_TIP_MS = 1500;

function makeRunId() {
  return Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

// 榜单与计分用的模式键；无尽模式单独一档
function modeOf(target) {
  return target === 0 ? "mergeInf" : "merge" + target;
}

// 选择模式页的图鉴只展示 Lv.1–Lv.10；后台实际为 Lv.1–Lv.20 每级选一只不同的猫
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

// 返回新棋盘、变化标记、以及每处合并的落点（用来飘一个等级提示）；
// tile id 用全局计数器保证 wx:key 唯一
function slide(board, dir, nextId) {
  const result = new Array(CELLS).fill(null);
  const merges = [];
  let changed = false;

  for (let line = 0; line < SIZE; line++) {
    const indices = lineIndices(dir, line);
    const tiles = indices.map((index) => board[index]).filter(Boolean);
    const merged = [];

    for (let i = 0; i < tiles.length; i++) {
      const current = tiles[i];
      const next = tiles[i + 1];
      if (next && next.level === current.level) {
        merged.push({ id: nextId(), level: current.level + 1, isMerge: true });
        i++;
      } else {
        merged.push({ id: current.id, level: current.level });
      }
    }

    merged.forEach((tile, position) => {
      const index = indices[position];
      result[index] = tile;
      if (tile.isMerge) merges.push({ index, level: tile.level });
    });
  }

  for (let i = 0; i < CELLS; i++) {
    const before = board[i] ? board[i].level : 0;
    const after = result[i] ? result[i].level : 0;
    if (before !== after) changed = true;
  }
  return { board: result, changed, merges };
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
    gains: [],
    topLevel: 0,
    moves: 0,
    best: null,
    elapsed: 0,
    elapsedText: "0秒",
    result: null,
    rankError: false, // best 单次最高 / total 总分榜
    rankList: [],
    rankLoading: false,
    myRank: null,
    saveTip: false, // 上传成功后短暂显示的「已保存」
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
    catPhotos: [], // 本局 Lv.1–Lv.10 的原始照片路径，退出重进时恢复同一组猫
    popIds: new Set(), // 本次要播「弹一下」动画的块
    gainTimers: [],
    rankSeq: 0, // 连点难度时丢弃过期榜单响应
    runId: "", // 无尽模式当前局 ID
    livePending: null, // 待上传的最新一步成绩（覆盖同一局）
    liveTimer: null, // 合并窗口定时器
    liveUploading: false,
    liveTask: null,
    saveTipTimer: null, // 「已保存」淡出定时器
    unloaded: false,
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
    this.loadRank();
    this.loadCats().then(() => this.tryRestoreRun());
  },

  noop() {},

  // 从拼图精选池随机取 10 只猫，按 Lv.1–Lv.10 固定下来，开局前可预览 / 换一组
  async loadCats(force) {
    this.setData({ status: "loading", errorText: "" });
    try {
      const pool = await getPuzzlePool(!!force);
      if (!pool || pool.length < CAT_LEVEL_COUNT) throw new Error("精选猫猫照片不足 10 张");
      // 后台一次选到 Lv.20，每级一只不同的猫；页面图鉴只拿前 10 级
      const picked = shuffle(pool.slice()).slice(0, Math.min(FULL_LEVEL, pool.length));
      const urls = await Promise.all(picked.map((cat) => signPhoto(cat.photoPath)));
      const allLevels = picked.map((cat, index) => ({
        level: index + 1,
        catId: cat.catId,
        name: cat.name || text_cfg.game.share_cat_default,
        url: urls[index] || "",
      }));
      const catLevels = allLevels.slice(0, CAT_LEVEL_COUNT);
      this.jsData.levelUrls = allLevels.reduce((map, cat) => {
        map[cat.level] = cat.url;
        return map;
      }, {});
      this.jsData.catPhotos = picked.map((cat, index) => ({
        catId: cat.catId,
        name: allLevels[index].name,
        photoPath: cat.photoPath,
      }));
      this.setData({ catLevels, status: "ready" });
    } catch (e) {
      console.warn("[merge] 猫猫照片加载失败", e);
      this.jsData.levelUrls = {};
      this.jsData.catPhotos = [];
      this.setData({
        catLevels: [],
        status: "error",
        errorText: "猫猫照片暂时加载失败，请重试",
      });
    }
  },

  changeCats() {
    if (this.data.status === "playing") return;
    this.loadCats(true).then(() => {
      if (this.data.status === "ready") this.loadRank();
    });
  },

  onShow() {
    this.jsData.unloaded = false;
    if (this.data.status === "playing") this.resumeTimer();
  },

  onHide() {
    this.pauseTimer();
    this.saveLocalRun();
    // 切后台不等合并窗口，有没发出的最新一步就立刻补上
    this.flushLiveUpload();
  },

  onUnload() {
    this.jsData.unloaded = true;
    this.pauseTimer();
    this.saveLocalRun();
    this.flushLiveUpload();
    if (this.jsData.saveTipTimer) clearTimeout(this.jsData.saveTipTimer);
    this.jsData.saveTipTimer = null;
    this.jsData.gainTimers.forEach((timer) => clearTimeout(timer));
    this.jsData.gainTimers = [];
  },

  // ---------- 开始页 ----------
  onReadyTarget(e) {
    const target = Number((e.currentTarget.dataset || {}).target);
    if (!LEVELS[target]) return;
    this.setData({ selectedTarget: target });
    this.loadRank();
  },

  startFromReady() {
    if (this.data.status !== "ready") return;
    this.setData({ target: this.data.selectedTarget });
    this.startGame();
  },

  startGame() {
    this.pauseTimer();
    // 上一局还没发出去的待上传记录直接作废，新局从 0 步开始
    if (this.jsData.liveTimer) clearTimeout(this.jsData.liveTimer);
    this.jsData.liveTimer = null;
    this.jsData.livePending = null;
    if (this.jsData.saveTipTimer) clearTimeout(this.jsData.saveTipTimer);
    this.jsData.saveTipTimer = null;
    this.clearLocalRun();
    this.jsData.runId = this.data.target === 0 ? makeRunId() : "";
    this.jsData.idCounter = 0;
    this.jsData.finished = false;
    this.jsData.touchStart = null;
    this.jsData.accum = 0;
    this.jsData.board = new Array(CELLS).fill(null);
    this.clearGains();

    this.spawnTile();
    this.spawnTile();

    this.setData({
      status: "playing",
      topLevel: 0,
      moves: 0,
      elapsed: 0,
      elapsedText: "0秒",
      result: null,
      saveTip: false,
    });
    this.renderTiles();
    this.resumeTimer();
  },

  // 上传成功后浮一个「已保存」，停一会儿自己淡出
  showSavedTip() {
    if (this.jsData.unloaded) return;
    if (this.jsData.saveTipTimer) clearTimeout(this.jsData.saveTipTimer);
    this.jsData.saveTipTimer = setTimeout(() => {
      this.jsData.saveTipTimer = null;
      if (!this.jsData.unloaded) this.setData({ saveTip: false });
    }, SAVED_TIP_MS);
    if (!this.data.saveTip) this.setData({ saveTip: true });
  },

  // 当前累计用时：计时中要把这一段算进去
  elapsedMs() {
    return Math.max(0, this.jsData.accum + (this.jsData.running ? Date.now() - this.jsData.startedAt : 0));
  },

  saveLocalRun() {
    if (this.data.status !== "playing" || this.data.target !== 0) return;
    if (!this.data.moves || !this.jsData.runId) return;
    try {
      wx.setStorageSync(RUN_STORAGE_KEY, {
        runId: this.jsData.runId,
        board: this.jsData.board.map((tile) => (tile ? { id: tile.id, level: tile.level } : null)),
        idCounter: this.jsData.idCounter,
        moves: this.data.moves,
        ms: Math.round(this.elapsedMs()),
        cats: this.jsData.catPhotos,
      });
    } catch (e) {
      console.warn("[merge] 保存本地对局失败", e);
    }
  },

  clearLocalRun() {
    try {
      wx.removeStorageSync(RUN_STORAGE_KEY);
    } catch (e) {
      // 存储不可用时忽略
    }
  },

  // 本地存着没打完的无尽对局就直接接上，沿用同一个 runId 和同一组猫猫
  async tryRestoreRun() {
    if (this.data.status !== "ready") return;
    let saved = null;
    try {
      saved = wx.getStorageSync(RUN_STORAGE_KEY);
    } catch (e) {
      saved = null;
    }
    if (!saved || typeof saved !== "object" || !saved.runId) return;
    const rawBoard = Array.isArray(saved.board) ? saved.board : [];
    const moves = Math.floor(Number(saved.moves) || 0);
    const valid = rawBoard.length === CELLS
      && moves > 0
      && rawBoard.every((tile) => !tile || (Number(tile.level) >= 1 && Number.isFinite(Number(tile.level))));
    if (!valid) {
      this.clearLocalRun();
      return;
    }

    // 存档里是本局猫猫的原始照片路径，重新签名再显示，避免签名地址过期
    let allLevels = null;
    const savedCats = Array.isArray(saved.cats) ? saved.cats : [];
    if (savedCats.length >= CAT_LEVEL_COUNT) {
      try {
        const cats = savedCats.slice(0, FULL_LEVEL).map((cat, index) => {
          const photoPath = cat && typeof cat.photoPath === "string" ? cat.photoPath : "";
          if (!photoPath) throw new Error("猫猫照片路径缺失");
          return {
            level: index + 1,
            catId: String(cat.catId || ""),
            name: cat.name || text_cfg.game.share_cat_default,
            photoPath,
          };
        });
        // 旧存档只记了 10 只：用本次加载到的其他猫把 11–20 级补齐，且不与前面重复
        if (cats.length < FULL_LEVEL) {
          const used = new Set(cats.map((cat) => cat.catId));
          (this.jsData.catPhotos || []).forEach((cat) => {
            if (cats.length >= FULL_LEVEL) return;
            if (!cat || !cat.photoPath || used.has(cat.catId)) return;
            used.add(cat.catId);
            cats.push({
              level: cats.length + 1,
              catId: String(cat.catId || ""),
              name: cat.name || text_cfg.game.share_cat_default,
              photoPath: cat.photoPath,
            });
          });
        }
        const urls = await Promise.all(cats.map((cat) => signPhoto(cat.photoPath)));
        if (urls.some((url) => !url)) throw new Error("猫猫照片签名失败");
        allLevels = cats.map((cat, index) => ({
          level: cat.level,
          catId: cat.catId,
          name: cat.name,
          url: urls[index],
          photoPath: cat.photoPath,
        }));
        this.jsData.catPhotos = cats.map((cat) => ({
          catId: cat.catId,
          name: cat.name,
          photoPath: cat.photoPath,
        }));
      } catch (e) {
        console.warn("[merge] 恢复本局猫猫照片失败，沿用当前这组", e);
        allLevels = null;
      }
    }
    // 等签名期间可能已经开了新局，别把新局覆盖回旧局
    if (this.data.status !== "ready") return;
    if (!allLevels) {
      // 旧存档没记猫猫或恢复失败：沿用当前这组（含后台选好的 11–20 级照片）
      const photos = this.jsData.catPhotos || [];
      const urls = this.jsData.levelUrls || {};
      allLevels = photos.map((cat, index) => ({
        level: index + 1,
        catId: cat.catId,
        name: cat.name,
        url: urls[index + 1] || "",
        photoPath: cat.photoPath,
      }));
    }
    const catLevels = allLevels.slice(0, CAT_LEVEL_COUNT);
    this.jsData.levelUrls = allLevels.reduce((map, cat) => {
      map[cat.level] = cat.url;
      return map;
    }, {});

    let counter = Math.max(0, Math.floor(Number(saved.idCounter) || 0));
    const board = rawBoard.map((tile) => {
      if (!tile) return null;
      let id = Math.floor(Number(tile.id) || 0);
      if (!(id > 0)) id = ++counter;
      if (id > counter) counter = id;
      return { id, level: Math.floor(Number(tile.level)) };
    });
    const ms = Math.max(0, Math.round(Number(saved.ms) || 0));
    const seconds = Math.floor(ms / 1000);
    this.jsData.board = board;
    this.jsData.idCounter = counter;
    this.jsData.runId = String(saved.runId);
    this.jsData.accum = ms;
    this.jsData.startedAt = 0;
    this.jsData.running = false;
    this.jsData.finished = false;
    this.jsData.popIds = new Set();
    this.setData({
      status: "playing",
      target: 0,
      selectedTarget: 0,
      catLevels,
      moves,
      elapsed: seconds,
      elapsedText: formatTime(seconds),
      result: null,
    });
    this.renderTiles();
    this.resumeTimer();
    // 把本局猫猫记录写回存档：旧存档缺字段时也补齐，下次重进保持同一组
    this.saveLocalRun();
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
    const tile = { id: this.nextId(), level };
    this.jsData.board[pos] = tile;
    this.jsData.popIds.add(tile.id);
  },

  renderTiles() {
    const tiles = [];
    let topLevel = 0;
    this.jsData.board.forEach((tile, index) => {
      if (!tile) return;
      if (tile.level > topLevel) topLevel = tile.level;
      const row = Math.floor(index / SIZE);
      const col = index % SIZE;
      const left = GAP + col * (CELL + GAP);
      const top = GAP + row * (CELL + GAP);
      const color = colorOf(tile.level);
      // Lv.1–Lv.20 各有自己的照片；合到 Lv.20 以上时沿用 Lv.20 那只猫
      const url = this.jsData.levelUrls[tile.level] || this.jsData.levelUrls[FULL_LEVEL] || this.jsData.levelUrls[CAT_LEVEL_COUNT] || "";
      tiles.push({
        id: tile.id,
        level: tile.level,
        pop: this.jsData.popIds.has(tile.id),
        url,
        style: `left:${left}rpx;top:${top}rpx;width:${CELL}rpx;height:${CELL}rpx;background:${color.bg};color:${color.fg};z-index:${tile.level};`,
      });
    });
    this.jsData.popIds.clear();
    this.setData({ tiles, topLevel });
  },

  // 合成提示：在合并处往上飘一个 Lv.N，760ms 后自己清掉
  floatGains(merges) {
    const list = this.data.gains.slice();
    merges.forEach((merge) => {
      const row = Math.floor(merge.index / SIZE);
      const col = merge.index % SIZE;
      list.push({
        id: `${merge.index}_${this.nextId()}`,
        left: GAP + col * (CELL + GAP),
        top: GAP + row * (CELL + GAP),
        text: `Lv.${merge.level}`,
      });
    });
    this.setData({ gains: list });
    const ids = list.map((item) => item.id);
    this.jsData.gainTimers.push(setTimeout(() => {
      this.setData({ gains: this.data.gains.filter((item) => ids.indexOf(item.id) < 0) });
    }, 760));
  },

  clearGains() {
    this.jsData.gainTimers.forEach((timer) => clearTimeout(timer));
    this.jsData.gainTimers = [];
    if (this.data.gains.length) this.setData({ gains: [] });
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
    outcome.merges.forEach((merge) => {
      const tile = this.jsData.board[merge.index];
      if (tile) this.jsData.popIds.add(tile.id);
    });
    const moves = this.data.moves + 1;
    this.spawnTile();
    this.setData({ moves });
    this.renderTiles();
    if (outcome.merges.length) this.floatGains(outcome.merges);

    const target = this.data.target;
    if (target === 0) {
      // 无尽模式：棋盘填满才结算；每一步都把当前成绩覆盖上传到同一局
      if (!canMove(this.jsData.board)) {
        this.finish(false);
        return;
      }
      this.saveLocalRun();
      this.queueLiveUpload();
      return;
    }
    // 有限模式合到目标等级即过关，否则无路可走结束
    const won = this.jsData.board.some((tile) => tile && tile.level >= target);
    if (won) {
      this.finish(true);
      return;
    }
    if (!canMove(this.jsData.board)) this.finish(false);
  },

  // 走一步先把当前成绩记为待上传；合并窗口内又走了一步就覆盖成更新的记录，
  // 旧的直接丢掉不发。窗口到期才真正发，同一时刻最多一条请求在飞
  queueLiveUpload() {
    if (this.data.target !== 0 || !this.jsData.runId || !(this.data.moves > 0)) return;
    const topLevel = this.jsData.board.reduce((max, tile) => (
      tile && tile.level > max ? tile.level : max
    ), 0);
    const ms = Math.max(1, Math.round(this.elapsedMs()));
    const score = scoreOf("mergeInf", {
      ms,
      opDone: this.data.moves,
      progress: Math.min(1, topLevel / FULL_LEVEL),
    });
    this.jsData.livePending = {
      op: "submit",
      mode: "mergeInf",
      runId: this.jsData.runId,
      score,
      rounds: this.data.moves,
      seconds: Math.round(ms) / 1000,
      correct: 0,
    };
    if (this.jsData.liveTimer) clearTimeout(this.jsData.liveTimer);
    this.jsData.liveTimer = setTimeout(() => {
      this.jsData.liveTimer = null;
      this.flushLiveUpload();
    }, LIVE_COALESCE_MS);
  },

  flushLiveUpload() {
    if (this.jsData.liveTimer) {
      clearTimeout(this.jsData.liveTimer);
      this.jsData.liveTimer = null;
    }
    if (this.jsData.liveUploading) return this.jsData.liveTask;
    if (!this.jsData.livePending) return Promise.resolve();
    this.jsData.liveUploading = true;
    this.jsData.liveTask = (async () => {
      try {
        while (this.jsData.livePending) {
          const payload = this.jsData.livePending;
          this.jsData.livePending = null;
          try {
            const res = await gameOp(payload);
            if (!res || !res.ok) console.warn("[merge] 实时成绩上传失败", res && res.errMsg);
            else this.showSavedTip();
          } catch (e) {
            console.warn("[merge] 实时成绩上传异常", e);
          }
        }
      } finally {
        this.jsData.liveUploading = false;
        this.jsData.liveTask = null;
      }
    })();
    return this.jsData.liveTask;
  },

  // 已经动过的对局要二次确认，避免误触清掉当前进度
  confirmRestart(onConfirm) {
    wx.showModal({
      title: "重新开始？",
      content: this.data.target === 0 ? "将开始新的一局，本局进度不保留" : "本局将不被记录",
      cancelText: "取消",
      confirmText: "重新开始",
      success: (res) => {
        if (res.confirm) onConfirm();
      },
    });
  },

  onDifficulty(e) {
    const target = Number((e.currentTarget.dataset || {}).target);
    if (!LEVELS[target] || target === this.data.target) return;
    const apply = () => {
      this.setData({ target });
      this.startGame();
    };
    if (this.data.status === "playing" && this.data.moves > 0) {
      this.confirmRestart(apply);
      return;
    }
    apply();
  },

  restart() {
    if (this.data.status === "playing" && this.data.moves > 0) {
      this.confirmRestart(() => this.startGame());
      return;
    }
    this.startGame();
  },

  // ---------- 结算 ----------
  finish(won) {
    this.pauseTimer();
    this.jsData.finished = true;
    const target = this.data.target;
    if (target === 0) this.clearLocalRun();
    const moves = this.data.moves;
    const ms = Math.max(1, Math.round(this.jsData.accum));
    const topLevel = this.data.topLevel;
    // 没合到目标等级时按到达的等级折算，避免半途结束也算满分；
    // 无尽模式以 Lv.20 为满级折算进度
    const progress = target === 0
      ? Math.min(1, topLevel / FULL_LEVEL)
      : (won ? 1 : Math.min(1, topLevel / target));
    const score = scoreOf(modeOf(target), { ms, opDone: moves, progress });
    // 基准是开始页从云端取回的最佳；提交后服务端会回一份权威结果再校正
    const prev = this.data.best;
    const isNew = !prev || score > prev.score
      || (score === prev.score && ms < (Number(prev.ms) || Infinity));

    this.setData({
      status: "result",
      result: {
        won,
        target,
        score,
        moves,
        ms,
        msText: formatDuration(ms),
        topLevel,
        isNew,
      },
    });
    this.submitScore(target, score, moves, ms);
  },

  async submitScore(target, score, moves, ms) {
    try {
      // 无尽模式：先让还在路上的实时上传走完、丢掉没发出去的旧步骤，再提交最终成绩，
      // 否则旧步骤晚到会把最终分数覆盖回去
      if (target === 0 && this.jsData.runId) {
        if (this.jsData.liveTimer) clearTimeout(this.jsData.liveTimer);
        this.jsData.liveTimer = null;
        this.jsData.livePending = null;
        if (this.jsData.liveTask) await this.jsData.liveTask;
      }
      const payload = {
        op: "submit",
        mode: modeOf(target),
        score,
        rounds: moves,
        seconds: Math.round(ms) / 1000,
        correct: 0,
      };
      if (target === 0 && this.jsData.runId) payload.runId = this.jsData.runId;
      const res = await gameOp(payload);
      if (!res || !res.ok) {
        console.warn("[merge] 成绩提交失败", res && res.errMsg);
        return;
      }
      this.showSavedTip();
      const patch = {
        best: {
          score: res.best.score,
          ms: Math.round((Number(res.best.seconds) || 0) * 1000),
          moves: res.best.rounds,
        },
      };
      const result = this.data.result;
      if (result && result.ms === ms) patch["result.isNew"] = !!res.isNew;
      this.setData(patch);
    } catch (e) {
      console.warn("[merge] 成绩提交异常", e);
    }
  },

  // ---------- 成绩榜 ----------
  // 开始页直接把榜单铺在开始按钮下面，不再用弹层
  async loadRank() {
    const seq = (this.jsData.rankSeq = (this.jsData.rankSeq || 0) + 1);
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await gameOp({ op: "ranks", mode: modeOf(this.data.selectedTarget) });
      if (seq !== this.jsData.rankSeq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "榜单加载失败");
      const all = res.best || [];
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
      console.warn("[merge] 榜单加载失败", e);
      this.setData({ rankList: [], myRank: null, rankLoading: false, rankError: true });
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
