// 徽章抽取概率：等级权重只在这里读写，getBadge（抽取）、getBadgeProbs（展示）、setBadgeWeights（管理）共用
//
// 存在 setting 集合的 { _id: 'badge_weights', weights: { S, A, B, C } }。管理员在「徽章管理」页
// 直接填各等级百分比（合计 100），抽取时按比例使用；没配置过就用 DEFAULT_LEVEL_WEIGHTS。
// 没有徽章的等级不参与抽取，剩下的按比例摊开，getBadgeProbs 返回的就是摊开后的实际概率。

// 等级顺序即展示顺序
const LEVELS = ['S', 'A', 'B', 'C'];

const DEFAULT_LEVEL_WEIGHTS = {
  S: 1,
  A: 9,
  B: 30,
  C: 60
};

const SETTING_ID = 'badge_weights';

// 校验并整理权重：每个等级都是非负数，至少一个大于 0
function normalizeWeights(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, msg: '概率格式不对' };
  }
  let weights = {};
  for (const level of LEVELS) {
    const value = Number(input[level]);
    if (input[level] === '' || input[level] === null || !Number.isFinite(value) || value < 0) {
      return { ok: false, msg: `请填写 ${level} 级的概率` };
    }
    weights[level] = value;
  }
  if (!LEVELS.some(level => weights[level] > 0)) {
    return { ok: false, msg: '至少要有一个等级的概率大于 0' };
  }
  return { ok: true, weights };
}

// 读取当前生效的权重；没配置或配置不合法时用默认值
async function loadLevelWeights(ctx) {
  const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: SETTING_ID });
  const checked = normalizeWeights(result && result.weights);
  return checked.ok ? checked.weights : { ...DEFAULT_LEVEL_WEIGHTS };
}

// 读出全部徽章定义，按等级分组：{ S: [def, ...], A: [...] }
async function loadBadgeLevelDict(ctx) {
  const {
    result: badgeDefCount
  } = await ctx.cloud.db.collection('badge_def').count({});
  let badgeDef = [];
  while (badgeDef.length < badgeDefCount) {
    const {
      result: tmp
    } = await ctx.cloud.db.collection('badge_def').find({}, {
      skip: badgeDef.length
    });
    if (!tmp || !tmp.length) {
      break;
    }
    badgeDef = badgeDef.concat(tmp);
  }

  let badgeLevelDict = {};
  for (const b of badgeDef) {
    if (badgeLevelDict[b.level] === undefined) {
      badgeLevelDict[b.level] = [];
    }
    badgeLevelDict[b.level].push(b);
  }
  return badgeLevelDict;
}

// 在给定等级里，跳过没有任何徽章定义或权重为 0 的等级，返回参与抽取的 { 等级: 权重 }
function getLevelWeights(levels, badgeLevelDict, weights) {
  let res = {};
  for (const key of levels) {
    if (badgeLevelDict[key] === undefined || !(weights[key] > 0)) {
      continue;
    }
    res[key] = weights[key];
  }
  return res;
}

// 把参与抽取的权重折算成百分比（保留两位小数），按 LEVELS 顺序
function toRates(levelWeights) {
  const total = Object.values(levelWeights).reduce((acc, cur) => acc + cur, 0);
  if (!total) {
    return [];
  }
  return LEVELS.filter(level => levelWeights[level] !== undefined).map(level => ({
    level,
    rate: Math.round(levelWeights[level] / total * 10000) / 100
  }));
}

module.exports = {
  LEVELS,
  DEFAULT_LEVEL_WEIGHTS,
  SETTING_ID,
  normalizeWeights,
  loadLevelWeights,
  loadBadgeLevelDict,
  getLevelWeights,
  toRates,
};
