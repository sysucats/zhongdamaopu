// miniprogram/pages/joy/joy.js —— 猫乐园：公告 / 科普入口 + 小游戏
import { text as text_cfg } from "../../config";
import { showTab } from "../../utils/page";
import { gameOp, detectiveOp } from "../../utils/cloudApi";

// 六个小游戏都在 pages/game 分包里，成绩存在云端 game_record。
// modes 列出该游戏的全部模式，取其中最高的一局展示。
const GAMES = [
  {
    // 每日一题，成绩不进 game_record / 总榜，猫乐园里单独显示今日状态
    id: "detective",
    title: "猫谱侦探",
    desc: text_cfg.game.desc_detective,
    icon: "/pages/public/images/info/btn/detective.svg",
    path: "/pages/game/detective/detective",
    modes: [],
    statLabel: "",
  },
  {
    id: "eagleEye",
    title: "火眼金睛",
    desc: "换个角度，还认得它吗？",
    icon: "/pages/public/images/info/btn/eagleEye.svg",
    path: "/pages/game/eagleEye/eagleEye",
    modes: ["eye10Random", "eye10Colour", "eye60Random", "eye60Colour"],
    statLabel: "最高分",
  },
  {
    id: "guess",
    title: "猜猜我是谁",
    desc: text_cfg.game.desc_guess,
    icon: "/pages/public/images/info/btn/guess.svg",
    path: "/pages/game/guess/guess",
    modes: ["sprint", "challenge"],
    statLabel: "最高分",
  },
  {
    id: "puzzle",
    title: "猫咪拼图",
    desc: text_cfg.game.desc_puzzle,
    icon: "/pages/public/images/info/btn/puzzle.svg",
    path: "/pages/game/puzzle/puzzle",
    modes: ["puzzle3", "puzzle4", "puzzle5"],
    statLabel: "最高分",
  },
  {
    id: "memory",
    title: "记忆翻牌",
    desc: text_cfg.game.desc_memory,
    icon: "/pages/public/images/info/btn/memory.svg",
    path: "/pages/game/memory/memory",
    modes: ["memory6", "memory8", "memory12"],
    statLabel: "最高分",
  },
  {
    id: "merge",
    title: "合成咪",
    desc: text_cfg.game.desc_merge,
    icon: "/pages/public/images/info/btn/merge.svg",
    path: "/pages/game/merge/merge",
    modes: ["merge5", "merge8", "merge10", "mergeInf"],
    statLabel: "最高分",
  },
];

// 侦探今日状态：未开始 / 已猜 n 次 / n 步破案 / 已揭晓
function detectiveStatusText(state) {
  if (!state || state.insufficient || state.paused) return "未开始";
  if (state.status === "solved") return `${state.attemptsUsed} 步破案`;
  if (state.status === "failed") return "已揭晓";
  if (state.attemptsUsed > 0) return `已猜 ${state.attemptsUsed} 次`;
  return "未开始";
}

const share_text = text_cfg.app_name + " · 猫乐园";

// 从「各模式最好一局」里挑出这个游戏最高的一条
function bestText(modes, list) {
  let best = 0;
  (list || []).forEach((mode) => {
    const row = modes[mode];
    if (row && row.score > best) best = row.score;
  });
  return best > 0 ? best + " 分" : "还没玩过";
}

Page({
  data: {
    games: [],
    rankList: [],
    myRank: null,
    rankLoading: true,
    rankError: false,
  },

  onLoad() {
    this.setData({
      games: GAMES.map(game => ({
        ...game,
        statValue: game.id === "detective" ? "未开始" : "还没玩过",
        plays: null,
      })),
    });
  },

  async onShow() {
    showTab(this);
    this.refreshBestScores();
    this.loadTotalRank();
  },

  // 每次回到本页（含从游戏里退出）都从云上重新读一次，不在本地存分
  async refreshBestScores() {
    const jsData = this.jsData || (this.jsData = {});
    if (jsData.fetching) return;
    jsData.fetching = true;
    const seq = (jsData.seq || 0) + 1;
    jsData.seq = seq;

    try {
      const [res, detRes] = await Promise.all([
        gameOp({ op: "myBest" }).catch(() => null),
        detectiveOp({ op: "today" }).catch(() => null),
      ]);
      // 连点 tab 可能连发几次请求，只认最后一次
      if (jsData.seq !== seq) return;
      const modes = (res && res.modes) || {};
      const detState = detRes && detRes.ok && detRes.state ? detRes.state : null;
      const detText = detectiveStatusText(detState);
      this.setData({
        games: this.data.games.map(game => ({
          ...game,
          statValue: game.id === "detective" ? detText : bestText(modes, game.modes),
        })),
      });
    } catch (e) {
      console.warn("[joy] 读取最佳成绩失败", e);
    } finally {
      jsData.fetching = false;
    }
  },

  // 六个游戏共用一张综合排行榜，铺在卡片下面
  async loadTotalRank() {
    const jsData = this.jsData || (this.jsData = {});
    const seq = (jsData.rankSeq || 0) + 1;
    jsData.rankSeq = seq;
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await gameOp({ op: "ranks", mode: "total" });
      if (jsData.rankSeq !== seq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || "榜单加载失败");
      const playsByGame = res.playsByGame || {};
      this.setData({
        rankList: (res.total || []).slice(0, 10),
        myRank: res.totalMine || null,
        games: this.data.games.map(game => ({
          ...game,
          plays: playsByGame[game.id] == null ? game.plays : Number(playsByGame[game.id]) || 0,
        })),
        rankLoading: false,
      });
    } catch (e) {
      if (jsData.rankSeq !== seq) return;
      console.warn("[joy] 综合排行榜加载失败", e);
      this.setData({ rankList: [], myRank: null, rankLoading: false, rankError: true });
    }
  },

  goNewsList() {
    wx.navigateTo({ url: "/pages/joy/newsList/newsList" });
  },

  goScience() {
    wx.navigateTo({ url: "/pages/joy/sciDetail/sciDetail?cate=0" });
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
    return {
      title: share_text,
      path: "/pages/joy/joy",
    };
  },

  onShareTimeline() {
    return { title: share_text };
  },
});
