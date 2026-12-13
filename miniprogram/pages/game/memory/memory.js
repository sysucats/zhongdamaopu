// pages/game/memory/memory.js —— 记忆翻牌：翻开两张，找出同一只猫
import { text as text_cfg } from "../../../config";
import { getPuzzlePool, signPhoto, resetSignCache } from "../../../utils/guess";
import { shuffle, shareTo } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";
import { scoreOf, formatDuration, formatClock } from "../../../utils/gameScore";

const BOARD_WIDTH = 660;
const GAP = 12;
const FLIP_BACK_MS = 750;

// 三档难度：对数越多，牌越多。cols/rows 用于排布棋盘。
const LEVELS = {
  6: { pairs: 6, cols: 3, rows: 4, title: "轻松", desc: "6 对猫猫 · 12 张牌" },
  8: { pairs: 8, cols: 4, rows: 4, title: "进阶", desc: "8 对猫猫 · 16 张牌" },
  12: { pairs: 12, cols: 4, rows: 6, title: "高手", desc: "12 对猫猫 · 24 张牌" },
};

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return m > 0 ? `${m}分${rest}秒` : `${rest}秒`;
}

function cellSize(cols) {
  return Math.floor((BOARD_WIDTH - (cols - 1) * GAP) / cols);
}

Page({
  data: {
    gameText: text_cfg.game,
    status: "ready", // ready | loading | playing | result | error
    errorText: "",
    pairs: 6,
    selectedPairs: 6,
    cols: 3,
    rows: 4,
    cell: 212,
    boardWidth: BOARD_WIDTH,
    gap: GAP,
    cards: [],
    matchedPairs: 0,
    moves: 0,
    elapsed: 0,
    elapsedText: "0秒",
    best: null,
    result: null,
    rankType: "best",
    rankError: false, // best 单次最高 / total 总分榜
    rankList: [],
    rankLoading: false,
    myRank: null,
  },

  jsData: {
    cats: [],
    first: -1,
    second: -1,
    locked: false,
    accum: 0,
    startedAt: 0,
    running: false,
    flipTimer: null,
    rankSeq: 0, // 连点难度时丢弃过期榜单响应
  },

  onLoad() {
    this.loadRank();
  },

  onShow() {
    if (this.data.status === "playing") this.resumeTimer();
  },

  onHide() {
    this.pauseTimer();
  },

  onUnload() {
    this.pauseTimer();
    this.clearFlipTimer();
  },

  // ---------- 开始页 ----------
  onReadyDifficulty(e) {
    const pairs = Number((e.currentTarget.dataset || {}).pairs);
    if (!LEVELS[pairs]) return;
    this.setData({ selectedPairs: pairs });
    this.loadRank();
  },

  startFromReady() {
    const pairs = this.data.selectedPairs;
    const level = LEVELS[pairs];
    this.setData({ pairs, cols: level.cols, rows: level.rows, cell: cellSize(level.cols) });
    this.startGame();
  },

  // avoidIds：换一组猫猫时尽量避开上一组
  async startGame(avoidIds) {
    this.pauseTimer();
    this.clearFlipTimer();
    this.jsData.first = -1;
    this.jsData.second = -1;
    this.jsData.locked = false;
    this.jsData.cats = [];
    this.jsData.accum = 0;

    const pairs = this.data.pairs;
    const level = LEVELS[pairs];
    this.setData({
      status: "loading",
      errorText: "",
      cards: [],
      matchedPairs: 0,
      moves: 0,
      elapsed: 0,
      elapsedText: "0秒",
      result: null,
    });
    resetSignCache();

    try {
      const pool = await getPuzzlePool();
      if (!pool || pool.length < pairs) throw new Error("可用于翻牌的精选猫照还不够，稍后再试");

      let candidates = pool;
      if (Array.isArray(avoidIds) && avoidIds.length) {
        const others = pool.filter((item) => avoidIds.indexOf(item.catId) < 0);
        if (others.length >= pairs) candidates = others;
      }
      const cats = shuffle(candidates).slice(0, pairs);
      const urls = await Promise.all(cats.map((cat) => signPhoto(cat.photoPath)));
      if (urls.some((url) => !url)) throw new Error("照片地址获取失败");

      const cards = [];
      cats.forEach((cat, catIndex) => {
        for (let copy = 0; copy < 2; copy++) {
          cards.push({
            uid: `${cat.catId}_${copy}_${catIndex}`,
            catId: cat.catId,
            name: cat.name || text_cfg.game.share_cat_default,
            url: urls[catIndex],
            faceUp: false,
            matched: false,
          });
        }
      });

      this.jsData.cats = cats;
      this.setData({
        status: "playing",
        cols: level.cols,
        rows: level.rows,
        cell: cellSize(level.cols),
        cards: shuffle(cards),
      });
      this.resumeTimer();
    } catch (e) {
      console.error("[memory] 加载照片失败", e);
      this.setData({
        status: "error",
        errorText: (e && e.message) || "照片加载失败，请稍后再试",
      });
    }
  },

  // ---------- 翻牌 ----------
  flipCard(e) {
    const index = Number((e.currentTarget.dataset || {}).index);
    const cards = this.data.cards;
    if (!Number.isInteger(index) || index < 0 || index >= cards.length) return;

    // 已经配成对的牌随时能翻出来看这只猫的档案，不消耗翻牌次数
    if (cards[index].matched) {
      if (cards[index].catId) {
        wx.navigateTo({ url: `/pages/genealogy/detailCat/detailCat?cat_id=${cards[index].catId}` });
      }
      return;
    }

    if (this.data.status !== "playing" || this.jsData.locked) return;
    if (cards[index].faceUp) return;

    cards[index].faceUp = true;

    if (this.jsData.first < 0) {
      this.jsData.first = index;
      this.setData({ cards });
      return;
    }

    const first = this.jsData.first;
    this.jsData.second = index;
    this.jsData.locked = true;
    this.setData({ cards, moves: this.data.moves + 1 });

    if (cards[first].catId === cards[index].catId) {
      cards[first].matched = true;
      cards[index].matched = true;
      const matchedPairs = this.data.matchedPairs + 1;
      this.jsData.first = -1;
      this.jsData.second = -1;
      this.jsData.locked = false;
      this.setData({ cards, matchedPairs });
      if (matchedPairs === this.data.pairs) this.finish();
      return;
    }

    this.jsData.flipTimer = setTimeout(() => {
      const current = this.data.cards.slice();
      if (current[first]) current[first].faceUp = false;
      if (current[index]) current[index].faceUp = false;
      this.jsData.first = -1;
      this.jsData.second = -1;
      this.jsData.locked = false;
      this.jsData.flipTimer = null;
      this.setData({ cards: current });
    }, FLIP_BACK_MS);
  },

  clearFlipTimer() {
    if (this.jsData.flipTimer) clearTimeout(this.jsData.flipTimer);
    this.jsData.flipTimer = null;
  },

  finish() {
    this.pauseTimer();
    const pairs = this.data.pairs;
    const moves = this.data.moves;
    const ms = Math.max(1, Math.round(this.jsData.accum));
    const score = scoreOf(`memory${pairs}`, { ms, opDone: moves });
    // 基准是开始页从云端取回的最佳；提交后服务端会回一份权威结果再校正
    const prev = this.data.best;
    const isNew = !prev || score > prev.score
      || (score === prev.score && ms < (Number(prev.ms) || Infinity));

    this.setData({
      status: "result",
      result: {
        moves,
        ms,
        msText: formatDuration(ms),
        score,
        isNew,
      },
    });
    this.submitScore(pairs, score, moves, ms);
  },

  // rounds 传本局实际翻牌次数，榜单同分时次数少者排前面
  async submitScore(pairs, score, moves, ms) {
    try {
      const res = await gameOp({
        op: "submit",
        mode: "memory" + pairs,
        score,
        rounds: moves,
        seconds: Math.round(ms) / 1000,
        correct: pairs,
      });
      if (!res || !res.ok) {
        console.warn("[memory] 成绩提交失败", res && res.errMsg);
        return;
      }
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
      console.warn("[memory] 成绩提交异常", e);
    }
  },

  restart() {
    this.startGame();
  },

  // 换一组猫猫：保留难度，尽量避开这一组
  changeCats() {
    if (this.data.status !== "playing" && this.data.status !== "result") return;
    this.startGame(this.jsData.cats.map((cat) => cat.catId));
  },

  onDifficulty(e) {
    const pairs = Number((e.currentTarget.dataset || {}).pairs);
    if (!LEVELS[pairs] || pairs === this.data.pairs) return;
    const apply = () => {
      const level = LEVELS[pairs];
      this.setData({ pairs, cols: level.cols, rows: level.rows, cell: cellSize(level.cols) });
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

  // ---------- 成绩榜 ----------
  // 开始页直接把榜单铺在开始按钮下面，不再用弹层
  async loadRank() {
    const seq = (this.jsData.rankSeq = (this.jsData.rankSeq || 0) + 1);
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await gameOp({ op: "ranks", mode: 'memory' + this.data.selectedPairs });
      if (seq !== this.jsData.rankSeq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "榜单加载失败");
      const all = res[this.data.rankType] || [];
      // 页面上只铺前十，自己不在前十时单独补一行
      const list = all.slice(0, 10).map((item) => Object.assign({}, item, {
        roundsText: item.rounds
          ? `${item.rounds} 次` + (item.seconds > 0 ? `·${formatClock(item.seconds * 1000)}` : "")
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
      console.warn("[memory] 榜单加载失败", e);
      this.setData({ rankList: [], myRank: null, rankLoading: false, rankError: true });
    }
  },

  onRankType(e) {
    const type = (e.currentTarget.dataset || {}).type;
    if (type !== "best" && type !== "total") return;
    this.setData({ rankType: type }, () => this.loadRank());
  },

  // ---------- 计时 ----------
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
      score ? `我在${text_cfg.app_name}记忆翻牌拿了 ${score} 分，来挑战？` : `来${text_cfg.app_name}玩记忆翻牌，看看你记不记得校园猫猫`,
      "/pages/game/memory/memory"
    );
  },

  onShareTimeline() {
    return { title: `${text_cfg.app_name} · 记忆翻牌` };
  },
});
