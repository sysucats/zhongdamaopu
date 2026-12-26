import { getEyePool, makeEyeQuestion, signEyePhoto, resetEyeSignCache } from '../../../utils/eye';
import { gameOp } from '../../../utils/cloudApi';
import { guessGain, FULL_SCORE, formatDuration } from '../../../utils/gameScore';

const OBSERVE_MS = 5000;
const MODES = {
  eye10Colour: { label: '10题', colour: true, timed: false },
  eye60Colour: { label: '60秒', colour: true, timed: true },
};
const modeConfig = key => MODES[key] || MODES.eye10Colour;

Page({
  data: {
    status: 'ready', mode: 'eye10Colour', modeLabel: '10题', isTen: true, isTimed: false,
    bestScore: 0, question: null, observeUrl: '', optionUrls: [], qIndex: 0, answered: false,
    answeredIndex: -1, feedbackCorrect: false, lastGain: 0, score: 0, correctCount: 0,
    answeredCount: 0, observeLeft: 5, totalLeft: 60, result: null, errorText: '',
    rankList: [], rankLoading: false, rankError: false, myRank: null,
  },
  jsData: { pool: [], recent: [], timer: null, totalTimer: null, deadline: 0, observeDeadline: 0, questionStart: 0, runStarted: 0, locked: false, seq: 0, spentMs: 0, rankSeq: 0 },

  onLoad() { this.loadRank(); this.preload(); },
  onUnload() { this.stopTimers(); },
  onShow() {
    if (this.data.status === 'observe') {
      if (modeConfig(this.data.mode).timed) this.startTotalTimer();
      const left = Math.max(0, this.jsData.observeDeadline - Date.now());
      if (!left) this.enterAnswer();
      else this.startObserveTimer(this.jsData.seq);
    } else if (this.data.status === 'playing' || this.data.status === 'feedback') {
      if (modeConfig(this.data.mode).timed) {
        if (Date.now() >= this.jsData.runStarted) this.finish();
        else this.startTotalTimer();
      }
    }
  },
  onHide() {},

  async preload() {
    try { this.jsData.pool = await getEyePool(); } catch (e) { console.warn('[eye] preload', e); }
  },

  selectMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!MODES[mode] || this.data.status === 'playing' || this.data.status === 'observe') return;
    const cfg = modeConfig(mode);
    this.setData({ mode, modeLabel: cfg.label, isTen: !cfg.timed, isTimed: cfg.timed });
    this.loadRank();
  },

  async startGame() {
    this.stopTimers();
    resetEyeSignCache();
    this.jsData.recent = [];
    this.jsData.locked = false;
    this.jsData.seq += 1;
    this.jsData.spentMs = 0;
    this.jsData.runStarted = 0;
    const cfg = modeConfig(this.data.mode);
    this.setData({ status: 'loading', score: 0, correctCount: 0, answeredCount: 0, qIndex: 0, result: null, errorText: '', totalLeft: 60 });
    try {
      this.jsData.pool = this.jsData.pool.length ? this.jsData.pool : await getEyePool();
      if (this.jsData.pool.length < 4) throw new Error('当前照片不足，暂时无法出题');
      await this.nextQuestion();
    } catch (e) {
      this.setData({ status: 'error', errorText: e.message || '照片加载失败，请稍后重试' });
    }
  },

  async nextQuestion() {
    const cfg = modeConfig(this.data.mode);
    this.jsData.locked = false;
    const q = makeEyeQuestion(this.jsData.pool, cfg.colour, this.jsData.recent);
    if (!q) {
      this.stopTimers();
      this.setData({ status: 'error', errorText: '当前照片不足，稍后再试' });
      return;
    }
    this.jsData.recent.push(q.answerId);
    if (this.jsData.recent.length > 5) this.jsData.recent.shift();
    const seq = ++this.jsData.seq;
    this.setData({
      status: 'observe', question: q, qIndex: this.data.qIndex + 1, observeUrl: '', optionUrls: [],
      answered: false, answeredIndex: -1, feedbackCorrect: false, lastGain: 0, observeLeft: OBSERVE_MS / 1000,
    });
    if (cfg.timed) {
      if (!this.jsData.runStarted) this.jsData.runStarted = Date.now() + 60000;
      this.startTotalTimer();
    }
    try {
      const url = await signEyePhoto(q.observePath);
      if (seq !== this.jsData.seq || this.data.status !== 'observe') return;
      this.setData({ observeUrl: url });
      this.jsData.observeDeadline = Date.now() + OBSERVE_MS;
      this.startObserveTimer(seq);
    } catch (e) {
      if (seq !== this.jsData.seq) return;
      this.stopTimers();
      this.setData({ status: 'error', errorText: '观察图加载失败，请重试' });
    }
  },

  startObserveTimer(seq) {
    if (this.jsData.timer) clearInterval(this.jsData.timer);
    this.jsData.timer = setInterval(() => {
      if (seq !== this.jsData.seq || this.data.status !== 'observe') return;
      const left = Math.max(0, this.jsData.observeDeadline - Date.now());
      this.setData({ observeLeft: Math.ceil(left / 1000) });
      if (!left) {
        this.stopObserveTimer();
        this.enterAnswer();
      }
    }, 100);
  },

  async enterAnswer() {
    if (this.data.status !== 'observe') return;
    this.stopObserveTimer();
    const cfg = modeConfig(this.data.mode);
    if (cfg.timed) {
      const left = Math.max(0, this.jsData.runStarted - Date.now());
      if (!left) return this.finish();
      this.setData({ totalLeft: Math.ceil(left / 1000) });
      this.startTotalTimer();
    }
    const q = this.data.question;
    try {
      const urls = await Promise.all(q.options.map(o => signEyePhoto(o.path)));
      if (this.data.status !== 'observe') return;
      if (cfg.timed && Date.now() >= this.jsData.runStarted) return this.finish();
      this.jsData.questionStart = Date.now();
      this.setData({ status: 'playing', optionUrls: urls });
    } catch (e) {
      this.stopTimers();
      this.setData({ status: 'error', errorText: '选项照片加载失败，请重试' });
    }
  },

  startTotalTimer() {
    const cfg = modeConfig(this.data.mode);
    if (!cfg.timed || !this.jsData.runStarted) return;
    if (this.jsData.totalTimer) clearInterval(this.jsData.totalTimer);
    this.setData({ totalLeft: Math.ceil(Math.max(0, this.jsData.runStarted - Date.now()) / 1000) });
    this.jsData.totalTimer = setInterval(() => {
      if (!modeConfig(this.data.mode).timed) return this.stopTotalTimer();
      const left = Math.max(0, this.jsData.runStarted - Date.now());
      this.setData({ totalLeft: Math.ceil(left / 1000) });
      if (!left) {
        this.stopTimers();
        this.finish();
      }
    }, 100);
  },

  skipObserve() { this.enterAnswer(); },

  onAnswer(e) {
    if (this.data.status !== 'playing' || this.jsData.locked) return;
    const idx = Number(e.currentTarget.dataset.index);
    const q = this.data.question;
    const opt = q && q.options && q.options[idx];
    if (!opt) return;
    const cfg = modeConfig(this.data.mode);
    if (cfg.timed && Date.now() >= this.jsData.runStarted) {
      this.stopTimers();
      return this.finish();
    }
    this.jsData.locked = true;
    const ms = Math.max(0, Date.now() - this.jsData.questionStart);
    this.jsData.spentMs += ms;
    const correct = !!opt.correct;
    const streak = correct ? this.data.correctCount + 1 : 1;
    const gain = Math.min(FULL_SCORE - this.data.score, guessGain(cfg.timed ? 'challenge' : 'sprint', { correct, leftMs: Math.max(0, 10000 - ms), limitMs: 10000, streak, rounds: cfg.timed ? 20 : 10 }));
    this.stopObserveTimer();
    this.setData({
      answered: true, answeredIndex: idx, feedbackCorrect: correct, lastGain: gain,
      score: this.data.score + gain, correctCount: this.data.correctCount + (correct ? 1 : 0),
      answeredCount: this.data.answeredCount + 1, status: 'feedback',
    });
    if (cfg.timed) setTimeout(() => this.nextAfterFeedback(), 400);
  },

  nextAfterFeedback() {
    if (this.data.status !== 'feedback') return;
    if (modeConfig(this.data.mode).timed && Date.now() >= this.jsData.runStarted) return this.finish();
    if (!modeConfig(this.data.mode).timed && this.data.qIndex >= 10) return this.finish();
    this.nextQuestion();
  },
  nextQuestionTap() { this.nextAfterFeedback(); },

  finish() {
    if (this.data.status === 'result') return;
    this.stopTimers();
    const total = this.data.answeredCount;
    const elapsed = this.jsData.runStarted ? Math.min(60, (Date.now() - (this.jsData.runStarted - 60000)) / 1000) : this.jsData.spentMs / 1000;
    const cfg = modeConfig(this.data.mode);
    const result = {
      modeLabel: cfg.label, score: this.data.score, correct: this.data.correctCount, total,
      accuracy: total ? Math.round(this.data.correctCount * 100 / total) + '%' : '—',
      duration: formatDuration(elapsed * 1000), isNew: false,
    };
    this.setData({ status: 'result', result });
    if (this.data.score > 0) this.submitResult(result, elapsed);
    this.loadRank();
  },

  async submitResult(result, seconds) {
    try {
      const res = await gameOp({ op: 'submit', mode: this.data.mode, score: result.score, rounds: modeConfig(this.data.mode).timed ? result.total : 10, correct: result.correct, seconds: Math.min(60, seconds) });
      if (res && res.ok && res.best) {
        result.isNew = !!res.isNew;
        this.setData({ result, bestScore: res.best.score || this.data.bestScore });
      }
    } catch (e) { console.warn('[eye] submit', e); }
  },

  stopObserveTimer() {
    if (this.jsData.timer) clearInterval(this.jsData.timer);
    this.jsData.timer = null;
  },
  stopTotalTimer() {
    if (this.jsData.totalTimer) clearInterval(this.jsData.totalTimer);
    this.jsData.totalTimer = null;
  },
  stopTimers() {
    this.stopObserveTimer();
    this.stopTotalTimer();
  },

  retry() { this.startGame(); },
  backReady() { this.stopTimers(); this.setData({ status: 'ready' }); this.loadRank(); },

  async loadRank() {
    const seq = ++this.jsData.rankSeq;
    this.setData({ rankLoading: true, rankError: false });
    try {
      const res = await gameOp({ op: 'ranks', mode: this.data.mode });
      if (seq !== this.jsData.rankSeq) return;
      if (!res || !res.ok) throw new Error('榜单加载失败');
      this.setData({ rankList: res.best || [], myRank: res.mine || null, bestScore: res.mine ? res.mine.value : 0, rankLoading: false });
    } catch (e) {
      if (seq !== this.jsData.rankSeq) return;
      this.setData({ rankLoading: false, rankError: true });
    }
  },

  onShareAppMessage() {
    return { title: '火眼金睛｜换个角度，还认得它吗？', path: '/pages/game/eagleEye/eagleEye' };
  },
});
