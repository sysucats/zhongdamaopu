const { createInternalCtx } = require('./_helper.js');
const isManager = require('./isManager.js');
const { LEVELS, SETTING_ID, normalizeWeights, loadBadgeLevelDict, getLevelWeights, toRates } = require('./badgeProbs.js');

// 保存各等级抽取概率（徽章管理页用），权限与编辑徽章定义一致：管理员等级 ≥ 2
//   入参：{ weights: { S, A, B, C } }，各等级的百分比
//   规则：四项合计 100；还没有徽章的等级只能是 0，保证扭蛋页显示的就是管理员填的数
//   返回：{ ok: true, weights, probs } 或 { ok: false, msg }
module.exports = async (ctx) => {
  const openid = ctx.args.openid;
  if (!openid || !await isManager(createInternalCtx(ctx, { openid, req: 2 }))) {
    return { ok: false, msg: '需要管理员等级 ≥ 2' };
  }

  const checked = normalizeWeights(ctx.args.weights);
  if (!checked.ok) {
    return checked;
  }
  const weights = checked.weights;

  const sum = Math.round(LEVELS.reduce((acc, level) => acc + weights[level], 0) * 10) / 10;
  if (sum !== 100) {
    return { ok: false, msg: `合计 ${sum}%，需要正好 100%` };
  }
  const badgeLevelDict = await loadBadgeLevelDict(ctx);
  const emptyFilled = LEVELS.find(level => badgeLevelDict[level] === undefined && weights[level] > 0);
  if (emptyFilled) {
    return { ok: false, msg: `还没有 ${emptyFilled} 级徽章，用户抽不到，请填 0 或先添加徽章` };
  }
  const probs = toRates(getLevelWeights(LEVELS, badgeLevelDict, weights));

  await ctx.cloud.db.collection('setting').updateOne({ _id: SETTING_ID }, {
    $set: { weights, updated_at: new Date() }
  }, { upsert: true });

  return { ok: true, weights, probs };
}
