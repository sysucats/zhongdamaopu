import { text as text_cfg } from "../../../config";
// pages/game/index/index.js —— 猫乐园：小游戏大厅
import { shareTo } from "../../../utils/utils";

const GUESS_BEST_KEY = "guessCatBestScore";
const PUZZLE_BEST_KEY = "catSwapPuzzleBest_3";
const MEMORY_BEST_KEY = "catMemoryBest_6";
const MERGE_BEST_KEY = "catMergeBest_5";

const GAMES = [
  {
    id: "guess",
    title: "猜猜我是谁",
    desc: text_cfg.game.desc_guess,
    icon: "/pages/public/images/info/btn/game.svg",
    path: "/pages/game/guess/guess",
    tag: "已上线",
    statLabel: "最高分",
  },
  {
    id: "puzzle",
    title: "猫咪拼图",
    desc: text_cfg.game.desc_puzzle,
    icon: "/pages/public/images/info/btn/puzzle.svg",
    path: "/pages/game/puzzle/puzzle",
    tag: "已上线",
    statLabel: "3×3 最佳",
  },
  {
    id: "memory",
    title: "记忆翻牌",
    desc: text_cfg.game.desc_memory,
    icon: "/pages/public/images/info/btn/memory.svg",
    path: "/pages/game/memory/memory",
    tag: "已上线",
    statLabel: "6 对最佳",
  },
  {
    id: "merge",
    title: "合成咪",
    desc: "滑动合并猫猫，一路合成咪5、咪8、咪10",
    icon: "/pages/public/images/info/btn/merge.svg",
    path: "/pages/game/merge/merge",
    tag: "已上线",
    statLabel: "Lv.5 最佳",
  },
];

Page({
  data: {
    gameText: text_cfg.game,
    games: [],
  },

  onLoad() {
    this.setData({ games: GAMES });
  },

  onShow() {
    this.refreshBestScores();
  },

  // 四个游戏的最佳成绩都存在本地，返回大厅时重新读一次
  refreshBestScores() {
    let guessBest = 0;
    let puzzleBest = null;
    let memoryBest = null;
    let mergeBest = null;
    try {
      mergeBest = wx.getStorageSync(MERGE_BEST_KEY) || null;
    } catch (e) {
      mergeBest = null;
    }
    try {
      memoryBest = wx.getStorageSync(MEMORY_BEST_KEY) || null;
    } catch (e) {
      memoryBest = null;
    }
    try {
      guessBest = Number(wx.getStorageSync(GUESS_BEST_KEY)) || 0;
    } catch (e) {
      guessBest = 0;
    }
    try {
      puzzleBest = wx.getStorageSync(PUZZLE_BEST_KEY) || null;
    } catch (e) {
      puzzleBest = null;
    }

    const games = this.data.games.map((game) => {
      if (game.id === "guess") {
        return Object.assign({}, game, {
          statValue: guessBest > 0 ? String(guessBest) : "还没玩过",
        });
      }
      if (game.id === "puzzle") {
        return Object.assign({}, game, {
          statValue: puzzleBest && puzzleBest.moves ? `${puzzleBest.moves}步` : "还没玩过",
        });
      }
      if (game.id === "memory") {
        return Object.assign({}, game, {
          statValue: memoryBest && memoryBest.moves ? `${memoryBest.moves}次` : "还没玩过",
        });
      }
      if (game.id === "merge") {
        return Object.assign({}, game, {
          statValue: mergeBest && mergeBest.score ? `${mergeBest.score}分` : "还没玩过",
        });
      }
      return game;
    });
    this.setData({ games });
  },

  openGame(e) {
    const path = (e.currentTarget.dataset || {}).path;
    if (!path) return;
    wx.navigateTo({
      url: path,
      fail: (err) => {
        console.warn("[game] 打开小游戏失败", err);
        wx.showToast({ title: "暂时进不去，稍后再试", icon: "none" });
      },
    });
  },

  onShareAppMessage() {
    return shareTo(`来${text_cfg.app_name}的猫乐园陪猫猫玩一会儿`, "/pages/game/index/index");
  },

  onShareTimeline() {
    return { title: `${text_cfg.app_name} · 猫乐园` };
  },
});
