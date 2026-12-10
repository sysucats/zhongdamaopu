// pages/game/guess/guess.js —— 猜猜我是谁（限时赛 / 闯关 + 成绩榜）
import { text as text_cfg } from "../../../config";
import { getGlobalSettings } from "../../../utils/page";
import { getPool, makeQuestion, memoryNote, signPhoto, resetSignCache } from "../../../utils/guess";
import { shareTo } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";

const BEST_KEY = {
  sprint: 'guessCatBestScore',       // 沿用旧 key，老玩家最高分不丢
  challenge: 'guessCatBestScore_challenge',
};
const DEFAULT_ROUNDS = 10;
const LIMIT_SECONDS = 10;
const MODE_LABEL = { sprint: '限时赛', challenge: '闯关模式' };

function formatType(mode) {
  return MODE_LABEL[mode] || '限时赛';
}

Page({
  data: {
    gameText: text_cfg.game,
    status: 'ready', // ready | loading | playing | result | error
    errorText: '',
    mode: 'sprint', // sprint | challenge
    modeLabel: '限时赛',
    rounds: DEFAULT_ROUNDS,
    qIndex: 0,
    question: null,
    photoUrl: '',
    imageLoading: true,
    imageError: false,
    score: 0,
    streak: 0,
    bestScore: 0,
    sprintBest: 0,
    challengeBest: 0,
    correctCount: 0,
    answered: false,
    timeout: false,
    answeredIndex: -1,
    feedback: '',
    feedbackCorrect: false,
    lastGain: 0,
    memoryNote: null, // 揭晓后可能出现：去喵星 / 失踪猫咪的纪念文字
    result: null,
    timeLeft: LIMIT_SECONDS,
    timePercent: 100,
    // 榜单弹层
    showRank: false,
    rankMode: 'sprint',
    rankType: 'best', // best | total
    rankList: [],
    rankLoading: false,
    myRank: null,
  },

  jsData: {
    pool: [],
    recent: [],
    currentQuestion: null,
    signing: 0,
    timer: null,
    deadline: 0,
    lastSecond: -1,
  },

  async onLoad() {
    let rounds = DEFAULT_ROUNDS;
    try {
      const setting = (await getGlobalSettings('game', { nocache: true })) || {};
      const n = Number(setting.roundCount);
      if (Number.isFinite(n) && n > 0) rounds = Math.max(3, Math.min(30, Math.floor(n)));
    } catch (e) {
      console.warn('[guess] 读取游戏设置失败，使用默认题数', e);
    }

    this.setData({ rounds });
    this.loadAllBest();
  },

  loadAllBest() {
    let sprint = 0;
    let challenge = 0;
    try {
      sprint = Number(wx.getStorageSync(BEST_KEY.sprint)) || 0;
      challenge = Number(wx.getStorageSync(BEST_KEY.challenge)) || 0;
    } catch (e) {
      sprint = 0;
      challenge = 0;
    }
    this.setData({ sprintBest: sprint, challengeBest: challenge, bestScore: sprint });
  },

  // 开始页：选模式，不直接开局
  onReadyMode(e) {
    const mode = (e.currentTarget.dataset || {}).mode;
    if (mode !== 'sprint' && mode !== 'challenge') return;
    this.setData({
      mode,
      modeLabel: formatType(mode),
      bestScore: mode === 'sprint' ? this.data.sprintBest : this.data.challengeBest,
    });
  },

  startFromReady() {
    this.startGame(this.data.mode);
  },

  onHide() {
    this.stopTimer();
  },

  onUnload() {
    this.stopTimer();
  },

  loadBest(mode) {
    let best = 0;
    try {
      best = Number(wx.getStorageSync(BEST_KEY[mode] || BEST_KEY.sprint)) || 0;
    } catch (e) {
      best = 0;
    }
    this.setData({ bestScore: best });
  },

  async startGame(mode) {
    const nextMode = mode || this.data.mode;
    this.stopTimer();
    this.jsData.currentQuestion = null;
    this.jsData.recent = [];
    this.setData({
      status: 'loading',
      errorText: '',
      mode: nextMode,
      modeLabel: formatType(nextMode),
      score: 0,
      streak: 0,
      correctCount: 0,
      qIndex: 0,
      question: null,
      photoUrl: '',
      imageLoading: true,
      imageError: false,
      answered: false,
      timeout: false,
      answeredIndex: -1,
      feedback: '',
      feedbackCorrect: false,
      lastGain: 0,
      memoryNote: null,
      result: null,
      timeLeft: LIMIT_SECONDS,
      timePercent: 100,
    });
    this.loadBest(nextMode);
    resetSignCache();

    try {
      const pool = await getPool();
      if (pool.length < 4) throw new Error('可用于出题的猫咪不足 4 只');
      this.jsData.pool = pool;
      await this.nextQuestion();
    } catch (e) {
      console.error('[guess] 加载题库失败', e);
      this.setData({
        status: 'error',
        errorText: (e && e.message) || '题库加载失败，请稍后重试',
      });
    }
  },

  onModeChange(e) {
    const mode = (e.currentTarget.dataset || {}).mode;
    if (mode !== 'sprint' && mode !== 'challenge') return;
    if (mode === this.data.mode) return;

    const apply = () => this.startGame(mode);
    if (this.data.status === 'playing' && (this.data.qIndex > 1 || this.data.score > 0)) {
      wx.showModal({
        title: '切换模式？',
        content: '当前这局会重新开始。',
        confirmText: '重新开始',
        success: (res) => { if (res.confirm) apply(); },
      });
      return;
    }
    apply();
  },

  async nextQuestion() {
    const question = makeQuestion(this.jsData.pool, this.jsData.recent);
    if (!question) {
      this.finish();
      return;
    }

    this.jsData.recent.push(question.answer.name);
    if (this.jsData.recent.length > 4) this.jsData.recent.shift();
    this.jsData.currentQuestion = question;

    this.setData({
      status: 'playing',
      question,
      qIndex: this.data.qIndex + 1,
      photoUrl: '',
      imageLoading: true,
      imageError: false,
      answered: false,
      timeout: false,
      answeredIndex: -1,
      feedback: '',
      feedbackCorrect: false,
      lastGain: 0,
      memoryNote: memoryNote(question.answer),
      timeLeft: LIMIT_SECONDS,
      timePercent: 100,
    });
    this.startTimer();

    const token = ++this.jsData.signing;
    try {
      const url = await signPhoto(question.photoPath);
      // 用户可能已经点了下一题，旧请求回来时不能覆盖新照片
      if (token !== this.jsData.signing || this.jsData.currentQuestion !== question) return;
      this.setData({ photoUrl: url, imageLoading: false, imageError: false });
    } catch (e) {
      if (token !== this.jsData.signing) return;
      console.warn('[guess] 签名照片失败', e);
      this.setData({ photoUrl: '', imageLoading: false, imageError: true });
    }
  },

  // 每题 10 秒，超时按答错处理且不得分
  startTimer() {
    this.stopTimer();
    this.jsData.deadline = Date.now() + LIMIT_SECONDS * 1000;
    this.jsData.lastSecond = LIMIT_SECONDS;
    this.setData({ timeLeft: LIMIT_SECONDS, timePercent: 100 });
    this.jsData.timer = setInterval(() => {
      if (this.data.status !== 'playing' || this.data.answered) return;
      const left = Math.max(0, this.jsData.deadline - Date.now());
      const seconds = Math.ceil(left / 1000);
      if (seconds !== this.jsData.lastSecond) {
        this.jsData.lastSecond = seconds;
        this.setData({ timeLeft: seconds, timePercent: Math.round((left / (LIMIT_SECONDS * 1000)) * 100) });
      }
      if (left <= 0) this.onTimeout();
    }, 100);
  },

  stopTimer() {
    if (this.jsData.timer) clearInterval(this.jsData.timer);
    this.jsData.timer = null;
  },

  onTimeout() {
    if (this.data.status !== 'playing' || this.data.answered) return;
    this.stopTimer();
    const question = this.data.question;
    this.setData({
      answered: true,
      timeout: true,
      answeredIndex: -1,
      feedbackCorrect: false,
      feedback: `时间到！这是「${question ? question.answer.name : '这只猫猫'}」`,
      lastGain: 0,
      streak: 0,
      timeLeft: 0,
      timePercent: 0,
    });
    // 闯关模式超时即失败，给一点时间看清答案再结算；
    // 遇到纪念题目时留给人读完文字，由玩家自己点「查看成绩」
    if (this.data.mode === 'challenge' && !this.data.memoryNote) {
      setTimeout(() => {
        if (this.data.status === 'playing' && this.data.answered && this.data.timeout) this.finish();
      }, 1200);
    }
  },

  async retryPhoto() {
    const question = this.jsData.currentQuestion;
    if (!question) return;
    const token = ++this.jsData.signing;
    this.setData({ imageLoading: true, imageError: false });
    try {
      const url = await signPhoto(question.photoPath, true);
      if (token !== this.jsData.signing) return;
      this.setData({ photoUrl: url, imageLoading: false, imageError: false });
    } catch (e) {
      if (token !== this.jsData.signing) return;
      this.setData({ imageLoading: false, imageError: true });
    }
  },

  onImageLoaded() {
    this.setData({ imageLoading: false, imageError: false });
  },

  onImageError() {
    this.setData({ imageLoading: false, imageError: true });
  },

  onAnswer(e) {
    if (this.data.status !== 'playing' || this.data.answered) return;
    const index = Number(e.currentTarget.dataset.index);
    const question = this.data.question;
    const option = question && question.options[index];
    if (!option) return;

    this.stopTimer();
    const correct = option.correct === true;
    const streak = correct ? this.data.streak + 1 : 0;
    // 答对 10 分；剩余时间越多分越高（最多 +10）；连对少量加成（最多 +8）
    const leftMs = Math.max(0, this.jsData.deadline - Date.now());
    const speed = correct ? Math.min(LIMIT_SECONDS, Math.ceil(leftMs / 1000)) : 0;
    const chain = correct ? Math.min(streak - 1, 4) * 2 : 0;
    const gain = correct ? 10 + speed + chain : 0;

    this.setData({
      answered: true,
      timeout: false,
      answeredIndex: index,
      feedbackCorrect: correct,
      feedback: correct
        ? `答对啦！这是「${question.answer.name}」+${speed} 速度分`
        : `答错啦，这是「${question.answer.name}」`,
      lastGain: gain,
      score: this.data.score + gain,
      streak,
      correctCount: this.data.correctCount + (correct ? 1 : 0),
    });

    // 闯关：答对自动进入下一关，答错短暂停留后结算。
    // 纪念题目不自动跳，留时间读完那句话，由玩家点按钮继续。
    if (this.data.mode === 'challenge' && !this.data.memoryNote) {
      const at = this.data.qIndex;
      setTimeout(() => {
        if (this.data.status !== 'playing' || !this.data.answered || this.data.qIndex !== at) return;
        if (this.data.feedbackCorrect) this.nextQuestion();
        else this.finish();
      }, correct ? 900 : 1200);
    }
  },

  onNext() {
    if (!this.data.answered) return;
    const mode = this.data.mode;
    if (mode === 'challenge') {
      // 闯关只有答对才能继续（答错/超时已自动结算）
      if (this.data.feedbackCorrect) this.nextQuestion();
      return;
    }
    if (this.data.qIndex >= this.data.rounds) {
      this.finish();
    } else {
      this.nextQuestion();
    }
  },

  async finish() {
    if (this.data.status !== 'playing') return;
    this.stopTimer();
    const mode = this.data.mode;
    const total = Math.max(1, this.data.qIndex);
    const score = this.data.score;
    const oldBest = Number(this.data.bestScore) || 0;
    const best = Math.max(oldBest, score);

    if (score > oldBest) {
      try {
        wx.setStorageSync(BEST_KEY[mode] || BEST_KEY.sprint, best);
      } catch (e) {
        console.warn('[guess] 保存最高分失败', e);
      }
    }

    this.setData({
      status: 'result',
      bestScore: best,
      result: {
        mode,
        modeLabel: formatType(mode),
        score,
        correct: this.data.correctCount,
        total,
        acc: Math.round((this.data.correctCount / total) * 100),
        failed: mode === 'challenge' && !this.data.feedbackCorrect,
      },
    });

    // 提交云端榜单，失败不影响本地成绩展示
    try {
      await gameOp({
        op: 'submit',
        mode,
        score,
        rounds: total,
        correct: this.data.correctCount,
      });
    } catch (e) {
      console.warn('[guess] 上传成绩失败', e);
    }
  },

  retry() {
    this.startGame(this.data.mode);
  },

  viewCat() {
    if (!this.data.answered) return;
    const question = this.data.question;
    if (!question || !question.answer || !question.answer.catId) return;
    wx.navigateTo({
      url: `/pages/genealogy/detailCat/detailCat?cat_id=${question.answer.catId}`,
    });
  },

  // ---------- 成绩榜 ----------
  async openRank() {
    this.setData({ showRank: true, rankMode: this.data.mode, rankType: 'best', rankList: [], myRank: null });
    await this.loadRank();
  },

  closeRank() {
    this.setData({ showRank: false });
  },

  stopPropagation() {},

  onRankMode(e) {
    const mode = (e.currentTarget.dataset || {}).mode;
    if (mode !== 'sprint' && mode !== 'challenge') return;
    this.setData({ rankMode: mode }, () => this.loadRank());
  },

  onRankType(e) {
    const type = (e.currentTarget.dataset || {}).type;
    if (type !== 'best' && type !== 'total') return;
    this.setData({ rankType: type }, () => this.loadRank());
  },

  async loadRank() {
    this.setData({ rankLoading: true });
    try {
      const res = await gameOp({ op: 'ranks', mode: this.data.rankMode });
      if (!res || !res.ok) throw new Error((res && res.errMsg) || '榜单加载失败');
      const list = res[this.data.rankType] || [];
      const mine = list.find((item) => item.isMe) || null;
      this.setData({ rankList: list, myRank: mine, rankLoading: false });
    } catch (e) {
      console.warn('[guess] 榜单加载失败', e);
      this.setData({ rankList: [], myRank: null, rankLoading: false });
      wx.showToast({ title: '榜单暂时打不开', icon: 'none' });
    }
  },

  onShareAppMessage() {
    const score = this.data.status === 'result' && this.data.result
      ? this.data.result.score
      : this.data.score;
    return shareTo(
      `我在${text_cfg.app_name}${formatType(this.data.mode)}拿了 ${score} 分，来挑战？`,
      '/pages/game/guess/guess'
    );
  },

  onShareTimeline() {
    return { title: `${text_cfg.app_name} · 猜猜我是谁` };
  },
});
