const { LEVELS, loadLevelWeights, loadBadgeLevelDict, getLevelWeights, toRates } = require('./badgeProbs.js');

// 返回当前的抽取配置（公开、只读）：
//   {
//     ok: true,
//     weights: { S: 1, A: 9, B: 30, C: 60 },      // 配置的权重（管理页回填用）
//     levels: ['A', 'B', 'C'],                     // 已有徽章定义的等级
//     probs: [{ level: 'A', rate: 9.09 }, ...],    // 实际生效的概率（百分比，两位小数）
//   }
// 与 getBadge 的抽取逻辑一致：没有徽章定义或权重为 0 的等级不参与，剩下的按权重折算。
module.exports = async (ctx) => {
  const [weights, badgeLevelDict] = await Promise.all([
    loadLevelWeights(ctx),
    loadBadgeLevelDict(ctx),
  ]);
  return {
    ok: true,
    weights,
    levels: LEVELS.filter(level => badgeLevelDict[level] !== undefined),
    probs: toRates(getLevelWeights(LEVELS, badgeLevelDict, weights)),
  };
}
