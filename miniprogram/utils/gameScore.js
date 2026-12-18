// 四个小游戏的统一评分：所有模式单局满分都是 1000，跨游戏可以直接相加。
// 猜猫选单个校区时按 1/1.3 折算（题库窄，上限约 769），只有全部校区能到 1000。
//
// 分数 = 1000 × 完成度 × (0.62 × 操作效率 + 0.38 × 速度效率)
//   · 操作效率：操作数不超过「满分线」记 1，到「零分线」线性降到 0
//   · 速度效率：用时不超过「满分线」记 1，到「零分线」线性降到 0
// 各模式的满分线、零分线按难度定，所以上限一致，拿满分的难易不同。
// 单局保底 30 分，免得一局白玩。
//
// 时间一律用毫秒参与计算，结算界面展示到 0.01 秒。

const FULL_SCORE = 1000;
const OP_WEIGHT = 0.62;
const TIME_WEIGHT = 0.38;
const FLOOR = 30;

// fastMs / slowMs：速度效率的满分线、零分线（毫秒）
// opRef / opZero：操作数的满分线、零分线（拼图步数、翻牌次数、合成滑步数）
// 满分线取「熟练玩家」而非理论最优，普通表现落在 600 上下，拉开差距靠接近满分的程度。
const MODES = {
  puzzle3: { fastMs: 20000, slowMs: 70000, opRef: 10, opZero: 30 },
  puzzle4: { fastMs: 46000, slowMs: 160000, opRef: 18, opZero: 55 },
  puzzle5: { fastMs: 85000, slowMs: 290000, opRef: 30, opZero: 85 },
  memory6: { fastMs: 26000, slowMs: 90000, opRef: 9, opZero: 26 },
  memory8: { fastMs: 39000, slowMs: 135000, opRef: 12, opZero: 34 },
  memory12: { fastMs: 65000, slowMs: 225000, opRef: 18, opZero: 50 },
  merge5: { fastMs: 60000, slowMs: 200000, opRef: 50, opZero: 150 },
  merge8: { fastMs: 120000, slowMs: 400000, opRef: 120, opZero: 360 },
  merge10: { fastMs: 200000, slowMs: 660000, opRef: 240, opZero: 720 },
  // 无尽模式：没有过关线，progress 按「最高等级 / 20」折算（见 merge.js）
  mergeInf: { fastMs: 300000, slowMs: 1200000, opRef: 400, opZero: 1200 },
};

// 猜猫：每题单独结算，题数决定每题的分值上限
//   sprint 限时赛按本局题数（默认 10）均分；challenge 闯关以 20 题为满分线
const GUESS = {
  sprint: { questions: 10 },
  challenge: { questions: 20 },
};

// 全部校区的题库最大，同样答对一题给的分更多；单校区除以这个系数
const ALL_CAMPUS_RATE = 1.3;

const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));

// 落在 [满分线, 零分线] 区间里线性映射到 0~1
function linear(value, full, zero) {
  const v = Number(value) || 0;
  if (!(zero > full)) return v <= full ? 1 : 0;
  return clamp01((zero - v) / (zero - full));
}

// progress：只对合成咪有意义（没合到目标等级，按到达的等级折算）
function scoreOf(mode, { ms, opDone, progress = 1 }) {
  const conf = MODES[mode] || MODES.puzzle3;
  const opEff = linear(opDone, conf.opRef, conf.opZero);
  const timeEff = linear(ms, conf.fastMs, conf.slowMs);
  const quality = (OP_WEIGHT * opEff + TIME_WEIGHT * timeEff) * clamp01(progress);
  return Math.max(FLOOR, Math.min(FULL_SCORE, Math.round(FULL_SCORE * quality)));
}

// 猜猫单题得分：streak 传答对后的连对数，rounds 传本局题数，campusRate 传 1（单校区）或 1.3（全部校区）
function guessGain(mode, { correct, leftMs, limitMs, streak, rounds, campusRate = ALL_CAMPUS_RATE }) {
  if (!correct) return 0;
  const conf = GUESS[mode] || GUESS.sprint;
  const questions = mode === 'challenge'
    ? conf.questions
    : Math.max(1, Number(rounds) || conf.questions);
  const perCap = FULL_SCORE / questions;
  const speed = OP_WEIGHT + TIME_WEIGHT * clamp01(leftMs / (limitMs || 10000));
  // 连对加成最多 +12%，仍受每题上限约束
  const chain = 1 + Math.min(0.12, Math.max(0, (Number(streak) || 1) - 1) * 0.015);
  const gain = perCap * speed * chain * (Number(campusRate) || 1) / ALL_CAMPUS_RATE;
  return Math.max(1, Math.min(Math.round(perCap), Math.round(gain)));
}

// 用时展示：结算精确到 0.01 秒
function formatSeconds(ms) {
  return (Math.max(0, Number(ms) || 0) / 1000).toFixed(2);
}

// 榜单用的紧凑写法：0:41.37 / 1:12.37，比「1分12.37s」短且单位统一
function formatClock(ms) {
  const total = Math.max(0, Number(ms) || 0) / 1000;
  const m = Math.floor(total / 60);
  const rest = total - m * 60;
  return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(2)}`;
}

function formatDuration(ms) {
  const total = Math.max(0, Number(ms) || 0);
  const sec = total / 1000;
  if (sec < 60) return `${sec.toFixed(2)}秒`;
  const m = Math.floor(sec / 60);
  const rest = sec - m * 60;
  return `${m}分${rest.toFixed(2)}秒`;
}

export {
  FULL_SCORE,
  MODES,
  GUESS,
  OP_WEIGHT,
  TIME_WEIGHT,
  ALL_CAMPUS_RATE,
  linear,
  scoreOf,
  guessGain,
  formatSeconds,
  formatDuration,
  formatClock,
};
