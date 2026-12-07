const { awardMetric } = require('./achievement.js')

// 只维护用户的关注列表。猫的关注人数由详情页按 user.followCats 实时统计，猫文档里不存计数。

module.exports = async (ctx) => {
  const openid = ctx.args.openid
  if (!openid || !ctx.args.updateCmd || !ctx.args.catId) {
    return false;
  }

  if (ctx.args.updateCmd == 'add') {
    const { result: cat } = await ctx.cloud.db.collection('cat').findOne({ _id: ctx.args.catId });
    if (!cat || cat.deleted) return false;
    await ctx.cloud.db.collection('user').updateOne({
      openid: openid
    }, {
      $addToSet: {
        followCats: ctx.args.catId
      }
    });
    await awardMetric(ctx.cloud.db, openid, 'follow');
  } else if (ctx.args.updateCmd == 'del') {
    await ctx.cloud.db.collection('user').updateOne({
      openid: openid
    }, {
      $pull: {
        followCats: ctx.args.catId
      }
    });
  } else {
    return false;
  }
  return true;
}
