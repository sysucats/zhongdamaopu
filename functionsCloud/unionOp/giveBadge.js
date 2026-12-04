module.exports = async (ctx) => {
  const {
    catId,
    badgeDef,
    openid
  } = ctx.args
  const {
    result: badge
  } = await ctx.cloud.db.collection('badge').findOne({
    badgeDef: badgeDef,
    _openid: openid,
    catId: null
  });
  if (!badge) {
    return {
      ok: false
    };
  }
  await ctx.cloud.db.collection('badge').updateOne({
    _id: badge._id
  }, {
    $set: {
      catId: catId,
      givenTime: new Date()
    }
  });
  return {
    ok: true
  };
}
