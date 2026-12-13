// pages/game/guess/guess.js —— 猜猜我是谁（限时赛 / 闯关 + 成绩榜）
import { text as text_cfg } from "../../../config";
import { getGlobalSettings, loadFilter } from "../../../utils/page";
import { getPool, makeQuestion, memoryNote, signPhoto, resetSignCache } from "../../../utils/guess";
import { shareTo } from "../../../utils/utils";
import { gameOp } from "../../../utils/cloudApi";
import { guessGain, formatDuration, formatClock, ALL_CAMPUS_RATE, FULL_SCORE } from "../../../utils/gameScore";

const DEFAULT_ROUNDS = 10;
const LIMIT_SECONDS = 10;
const MODE_LABEL = { sprint: '限时赛', challenge: '闯关模式' };
const ALL_CAMPUS = '全部校区';
// 一个校区至少攒够这么多有照片的猫才开放，否则题目重复率太高
const MIN_CAMPUS_CATS = 10;

function formatType(mode) {
  return MODE_LABEL[mode] || '限时赛';
}

// 开始页那行"当前模式最佳"，跟其他三个游戏用同一句写法
function bestText(score) {
  return score > 0 ? `${score} 分` : '还没玩过';
}

Page({
  data: {
    gameText: text_cfg.game,
    status: 'ready', // ready | loading | playing | result | error
    errorText: '',
    mode: 'sprint', // sprint | challenge
    modeLabel: '限时赛',
    campusList: [], // 真实校区，不含「全部校区」
    campus: '', // 空串 = 全部校区
    campusLabel: ALL_CAMPUS,
    campusNote: '', // 校区选项下方那行说明
    rounds: DEFAULT_ROUNDS,
    qIndex: 0,
    question: null,
    photoUrl: '',
    imageLoading: true,
    imageError: false,
    score: 0,
    streak: 0,
    bestScore: 0,
    readyBest: '',
    correctCount: 0,
    answered: false,
    timeout: false,
    answeredIndex: -1,
    feedback: '',
    feedbackCorrect: false,
    lastGain: 0,
    memoryNote: null, // 揭晓后在照片左上浮出的那句标签（去喵星 / 走失）
    result: null,
    timeLeft: LIMIT_SECONDS,
    timePercent: 100,
    // 成绩榜（开始页与结算页内联展示）
    rankType: 'best', // best | total
    rankList: [],
    rankLoading: false,
    rankError: false,
    myRank: null,
  },

  jsData: {
    pool: [],
    campusNames: [], // 档案里配置的校区名
    campusCount: {}, // 各校区可出题猫数，开始页说明行与可选项判定用
    recent: [],
    currentQuestion: null,
    signing: 0,
    timer: null,
    deadline: 0,
    lastSecond: -1,
    questionStartMs: 0, // 本题开始作答的时刻
    spentMs: 0, // 本局累计答题用时（各题之和，不含题间自动跳转的停顿）
    cloudBest: {}, // 各模式从云端读回的最佳：{ sprint: {score,rounds,seconds} | null }
    rankSeq: 0, // 快速切模式时丢弃过期榜单响应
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
    this.buildCampusNote();
    this.loadCampusList();
    this.warmPool();
    this.loadRank();
  },

  // 校区说明行：把倍率的主语补全，顺带报出该范围能出题的猫只数
  buildCampusNote() {
    const campus = this.data.campus;
    const key = campus || ALL_CAMPUS;
    const n = this.jsData.campusCount[key] || 0;
    const note = campus
      ? `${campus} · ${n > 0 ? `${n} 只猫可出题` : '只从本校区出题'}`
      : `全部校区 · ${n > 0 ? `${n} 只猫可出题，` : ''}答对得分 ×${ALL_CAMPUS_RATE}`;
    this.setData({ campusNote: note });
  },

  // 校区列表跟着猫猫档案走，没录入校区的猫不算在任何校区里；
  // 每个校区的猫只要等题库统计完才判定，统计前一律先给点
  rebuildCampus() {
    const names = this.jsData.campusNames || [];
    const counts = this.jsData.campusCount || {};
    const known = counts[ALL_CAMPUS] !== undefined;
    this.setData({
      campusList: names.map(name => {
        const count = counts[name] || 0;
        return { name, count, disabled: known && count < MIN_CAMPUS_CATS };
      }),
    });
  },

  // 提前把题库备好：说明行才报得出猫只数，点「开始游戏」也不用再等
  async warmPool() {
    try {
      const all = await getPool();
      const counts = {};
      all.forEach(item => {
        if (item.campus) counts[item.campus] = (counts[item.campus] || 0) + 1;
      });
      counts[ALL_CAMPUS] = all.length;
      this.jsData.campusCount = counts;
      this.rebuildCampus();
      this.buildCampusNote();
    } catch (e) {
      console.warn('[guess] 预加载题库失败', e);
    }
  },

  async loadCampusList() {
    try {
      const filter = (await loadFilter()) || {};
      const campuses = Array.isArray(filter.campuses) ? filter.campuses : [];
      this.jsData.campusNames = campuses.filter(name => name && name !== ALL_CAMPUS);
      this.rebuildCampus();
    } catch (e) {
      console.warn('[guess] 读取校区列表失败', e);
    }
  },

  onCampusChange(e) {
    const campus = (e.currentTarget.dataset || {}).campus || '';
    if (campus === this.data.campus) return;
    // 以最新统计为准，避免题库统计落地前的一瞬间点进猫不够的校区
    const counts = this.jsData.campusCount || {};
    if (campus && counts[ALL_CAMPUS] !== undefined && (counts[campus] || 0) < MIN_CAMPUS_CATS) {
      const n = counts[campus] || 0;
      wx.showToast({ title: `「${campus}」只有 ${n} 只猫，凑不满 ${MIN_CAMPUS_CATS} 只`, icon: 'none' });
      return;
    }
    this.setData({
      campus,
      campusLabel: campus || ALL_CAMPUS,
    });
    this.buildCampusNote();
  },

  // 最佳分只在云端，这里只负责把本模式那份显示出来
  applyCloudBest(mode) {
    const m = mode || this.data.mode;
    const cached = this.jsData.cloudBest[m];
    const score = cached ? Number(cached.score) || 0 : 0;
    this.setData({ bestScore: score, readyBest: bestText(score) });
  },

  // 开始页：选模式，不直接开局
  onReadyMode(e) {
    const mode = (e.currentTarget.dataset || {}).mode;
    if (mode !== 'sprint' && mode !== 'challenge') return;
    this.setData({ mode, modeLabel: formatType(mode) });
    this.applyCloudBest(mode);
    this.loadRank();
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

  async startGame(mode) {
    const nextMode = mode || this.data.mode;
    this.stopTimer();
    this.jsData.currentQuestion = null;
    this.jsData.recent = [];
    this.jsData.spentMs = 0;
    this.jsData.questionStartMs = 0;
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
    this.applyCloudBest(nextMode);
    resetSignCache();

    try {
      const all = await getPool();
      const campus = this.data.campus;
      const pool = campus ? all.filter(item => item.campus === campus) : all;
      if (pool.length < MIN_CAMPUS_CATS) {
        throw new Error(campus
          ? `「${campus}」的猫猫还凑不满 ${MIN_CAMPUS_CATS} 只，换个校区吧`
          : `猫猫还凑不满 ${MIN_CAMPUS_CATS} 只，过会儿再来`);
      }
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
    this.jsData.questionStartMs = Date.now();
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
    this.jsData.spentMs += LIMIT_SECONDS * 1000;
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
    // 纪念题目仍不自动结算，让玩家看一眼照片上的那句话，由自己点「查看成绩」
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
    const spent = Math.min(LIMIT_SECONDS * 1000, Date.now() - (this.jsData.questionStartMs || Date.now()));
    this.jsData.spentMs += spent;
    const correct = option.correct === true;
    const streak = correct ? this.data.streak + 1 : 0;
    // 每题按「本局题数均分 1000」定上限；全部校区题库更大，单题给到满分口径
    const leftMs = Math.max(0, this.jsData.deadline - Date.now());
    const raw = guessGain(this.data.mode, {
      correct,
      leftMs,
      limitMs: LIMIT_SECONDS * 1000,
      streak,
      rounds: this.data.rounds,
      campusRate: this.data.campus ? 1 : ALL_CAMPUS_RATE,
    });
    // 满分 1000，最后一题超出部分不再计入，飘分也按实际加的分显示
    const gain = Math.min(raw, Math.max(0, FULL_SCORE - this.data.score));

    this.setData({
      answered: true,
      timeout: false,
      answeredIndex: index,
      feedbackCorrect: correct,
      feedback: correct
        ? `答对啦！这是「${question.answer.name}」`
        : `答错啦，这是「${question.answer.name}」`,
      lastGain: gain,
      score: this.data.score + gain,
      streak,
      correctCount: this.data.correctCount + (correct ? 1 : 0),
    });

    // 闯关：答对自动进入下一关，答错短暂停留后结算。
    // 纪念题目不自动跳，让玩家看一眼照片上的标签，由自己点按钮继续。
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
    const ms = Math.max(1, Math.round(this.jsData.spentMs));
    const oldBest = Number(this.data.bestScore) || 0;
    const best = Math.max(oldBest, score);
    const isNew = score > oldBest && score > 0;

    this.setData({
      status: 'result',
      bestScore: best,
      result: {
        mode,
        modeLabel: formatType(mode),
        campusLabel: this.data.campus || ALL_CAMPUS,
        score,
        correct: this.data.correctCount,
        total,
        ms,
        msText: formatDuration(ms),
        acc: Math.round((this.data.correctCount / total) * 100),
        isNew,
        failed: mode === 'challenge' && !this.data.feedbackCorrect,
      },
    });

    // 提交云端成绩记录，失败不影响本地成绩展示
    try {
      const res = await gameOp({
        op: 'submit',
        mode,
        score,
        rounds: total,
        seconds: Math.round(ms) / 1000,
        correct: this.data.correctCount,
      });
      if (res && res.ok && res.best) {
        this.jsData.cloudBest[mode] = {
          score: res.best.score,
          rounds: res.best.rounds,
          seconds: res.best.seconds,
        };
        const patch = { bestScore: res.best.score };
        // 服务端算的「新纪录」才是准的：本地只是拿上次读到的分数猜的
        if (this.data.result && this.data.result.ms === ms) patch['result.isNew'] = !!res.isNew;
        this.setData(patch);
      } else {
        console.warn('[guess] 成绩提交失败', res && res.errMsg);
      }
    } catch (e) {
      console.warn('[guess] 上传成绩失败', e);
    }
    this.loadRank();
  },

  retry() {
    this.startGame(this.data.mode);
  },

  // 这个校区的猫不够出题时，别让「再试一次」一直撞同一堵墙
  backToReady() {
    if (this.data.status === 'playing') return;
    this.setData({ status: 'ready', errorText: '' });
    this.loadRank();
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
  // 开始页与结算页都直接把榜单铺在页面里，不再用弹层
  async loadRank() {
    const seq = (this.jsData.rankSeq = (this.jsData.rankSeq || 0) + 1);
    const mode = this.data.mode;
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await gameOp({ op: 'ranks', mode });
      if (seq !== this.jsData.rankSeq) return;
      if (!res || !res.ok) throw new Error((res && res.errMsg) || '榜单加载失败');
      const all = res[this.data.rankType] || [];
      const mine = res.mine || null;
      // 页面上只铺前十，自己不在前十时单独补一行
      const list = all.slice(0, 10).map((item) => Object.assign({}, item, {
        roundsText: item.rounds
          ? `${item.rounds} 题` + (item.seconds > 0 ? `·${formatClock(item.seconds * 1000)}` : '')
          : '',
      }));
      // 最佳分只认云端这一份，本地不留副本
      this.jsData.cloudBest[mode] = mine
        ? { score: mine.value, rounds: mine.rounds, seconds: mine.seconds }
        : null;
      this.setData({
        rankList: list,
        myRank: all.find((item) => item.isMe) || null,
        bestScore: mine ? mine.value : 0,
        readyBest: bestText(mine ? mine.value : 0),
        rankLoading: false,
      });
    } catch (e) {
      if (seq !== this.jsData.rankSeq) return;
      console.warn('[guess] 榜单加载失败', e);
      this.setData({ rankList: [], myRank: null, rankLoading: false, rankError: true });
    }
  },

  onRankType(e) {
    const type = (e.currentTarget.dataset || {}).type;
    if (type !== 'best' && type !== 'total') return;
    this.setData({ rankType: type }, () => this.loadRank());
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
