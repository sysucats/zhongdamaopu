const MAX_LIMIT = 100

// 取全部科普问答。前端把这个返回值直接当数组用（qnas[index]），
// 所以必须返回扁平数组，不能包成 { data: [...] }。
module.exports = async (ctx) => {
  const {
    result: total
  } = await ctx.mpserverless.db.collection('science').count({});

  const batchTimes = Math.ceil((total || 0) / MAX_LIMIT);
  const all = [];

  for (let i = 0; i < batchTimes; i++) {
    const {
      result
    } = await ctx.mpserverless.db.collection('science').find({}, {
      skip: i * MAX_LIMIT,
      limit: MAX_LIMIT
    });
    if (Array.isArray(result)) all.push(...result);
  }

  return all;
}
