// miniprogram/pages/joy/joy.js —— 猫乐园：公告 / 科普入口 + 小游戏
import { text as text_cfg } from "../../config";
import { showTab, getNavBottom, syncTabBarScroll } from "../../utils/page";
import { gameOp, detectiveOp } from "../../utils/cloudApi";

// 六个小游戏都在 pages/game 分包里，成绩存在云端 game_record。
// modes 列出该游戏的全部模式（key 与云端 mode 一致，label 用于卡片展示），每个模式展示各自最好的一局。
const GAMES = [
  {
    // 每日一题，成绩不进 game_record / 总榜，猫乐园里单独显示今日状态
    id: "detective",
    title: "猫谱侦探",
    desc: text_cfg.game.desc_detective,
    icon: "/pages/public/images/info/btn/detective.svg",
    path: "/pages/game/detective/detective",
    modes: [],
  },
  {
    id: "eagleEye",
    title: "火眼金睛",
    desc: "换个角度，还认得它吗？",
    icon: "/pages/public/images/info/btn/eagleEye.svg",
    path: "/pages/game/eagleEye/eagleEye",
    modes: [
      { key: "eye10Colour", label: "10题" },
      { key: "eye60Colour", label: "60秒" },
    ],
  },
  {
    id: "guess",
    title: "猜猜我是谁",
    desc: text_cfg.game.desc_guess,
    icon: "/pages/public/images/info/btn/guess.svg",
    path: "/pages/game/guess/guess",
    modes: [
      { key: "sprint", label: "限时赛" },
      { key: "challenge", label: "闯关模式" },
    ],
  },
  {
    id: "puzzle",
    title: "猫咪拼图",
    desc: text_cfg.game.desc_puzzle,
    icon: "/pages/public/images/info/btn/puzzle.svg",
    path: "/pages/game/puzzle/puzzle",
    modes: [
      { key: "puzzle3", label: "3×3" },
      { key: "puzzle4", label: "4×4" },
      { key: "puzzle5", label: "5×5" },
    ],
  },
  {
    id: "memory",
    title: "记忆翻牌",
    desc: text_cfg.game.desc_memory,
    icon: "/pages/public/images/info/btn/memory.svg",
    path: "/pages/game/memory/memory",
    modes: [
      { key: "memory6", label: "6 对" },
      { key: "memory8", label: "8 对" },
      { key: "memory12", label: "12 对" },
    ],
  },
  {
    id: "merge",
    title: "合成咪",
    desc: text_cfg.game.desc_merge,
    icon: "/pages/public/images/info/btn/merge.svg",
    path: "/pages/game/merge/merge",
    modes: [
      { key: "merge5", label: "Lv.5" },
      { key: "merge8", label: "Lv.8" },
      { key: "merge10", label: "Lv.10" },
      { key: "mergeInf", label: "无尽" },
    ],
  },
];

// 侦探有历史最高分就显示最高分，没有就退回今日状态；今天还没分出结果时在旁边提醒「今日未挑战」
function buildRecords(game, modes, detText, detBest, detNoToday) {
  if (game.id === "detective") {
    const n = Number(detBest);
    if (detBest !== null && detBest !== undefined && Number.isFinite(n)) {
      const list = [{ key: "best", label: "最高分", text: `${n} 分` }];
      if (detNoToday) list.push({ key: "today-miss", label: "", text: "今日未挑战", hot: true });
      return list;
    }
    return [{ key: "today", label: "今日", text: detText }];
  }
  return game.modes.map((m) => {
    const row = modes[m.key];
    return {
      key: m.key,
      label: m.label,
      text: row ? `${Number(row.score) || 0} 分` : "未玩",
    };
  });
}

// 侦探今日状态：今日得分 / 未开始 / 已猜 n 次；结算后云端会带回 score
function detectiveStatusText(state) {
  if (!state || state.insufficient || state.paused) return "未开始";
  const score = Number(state.score);
  if ((state.status === "solved" || state.status === "failed") && state.score !== null && state.score !== undefined && Number.isFinite(score)) {
    return `${score} 分`;
  }
  if (state.status === "solved") return `${state.attemptsUsed} 步破案`;
  if (state.status === "failed") return "已揭晓";
  if (state.attemptsUsed > 0) return `已猜 ${state.attemptsUsed} 次`;
  return "未开始";
}

const share_text = text_cfg.app_name + " · 猫乐园";
// 综合排行榜一次铺多少条，滑到底再续下一页
const RANK_PAGE = 10;

Page({
  data: {
    games: [],
    rankList: [],
    myRank: null,
    rankLoading: true,
    rankError: false,
    navBottom: 0,
    navCollapsed: false,
  },

  onLoad() {
    this.setData({
      navBottom: getNavBottom(),
      games: GAMES.map(game => ({
        ...game,
        records: buildRecords(game, {}, "未开始", null, false),
        plays: null,
      })),
    });
  },

  async onShow() {
    showTab(this);
    this.refreshBestScores();
    this.loadTotalRank();
  },

  // 页面滚动时收放底栏：往下滑收成小图标，往上滑回到顶部恢复
  onPageScroll(e) {
    syncTabBarScroll(this, e.scrollTop);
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
      const detBest = detRes && detRes.ok ? detRes.bestScore : null;
      // 今天已结算（破案或揭晓）才算今天有分
      const detTodayScored = !!(detState && (detState.status === "solved" || detState.status === "failed")
        && detState.score !== null && detState.score !== undefined
        && Number.isFinite(Number(detState.score)));
      this.setData({
        games: this.data.games.map(game => ({
          ...game,
          records: buildRecords(game, modes, detText, detBest, !detTodayScored),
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
      const all = res.total || [];
      jsData.rankAll = all;
      jsData.rankShown = Math.min(RANK_PAGE, all.length);
      this.setData({
        rankList: all.slice(0, jsData.rankShown),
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
      jsData.rankAll = [];
      jsData.rankShown = 0;
      this.setData({ rankList: [], myRank: null, rankLoading: false, rankError: true });
    }
  },

  // 滑到底把榜单接下来的几条接着铺上
  onReachBottom() {
    const jsData = this.jsData || (this.jsData = {});
    const all = jsData.rankAll || [];
    if (!jsData.rankShown || jsData.rankShown >= all.length) return;
    const next = all.slice(jsData.rankShown, jsData.rankShown + RANK_PAGE);
    if (!next.length) return;
    jsData.rankShown += next.length;
    this.setData({ rankList: this.data.rankList.concat(next) });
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
