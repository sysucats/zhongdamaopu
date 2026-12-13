const { gt, lt } = require('./dateQuery.js');

module.exports = async (ctx) => {
  const MAX_LIMIT = 100;
  const today = new Date();
  // 北京时间当月 1 号 0 点。云端 TZ 是 UTC，直接 new Date(y, m, 1) 得到的是 UTC 月初，
  // 会让每月 1 号 0-8 点（北京时间）拍的照片被算进上个月的榜。
  const bj = new Date(today.getTime() + 8 * 3600 * 1000);
  const firstDay = new Date(Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), 1) - 8 * 3600 * 1000);

  const {
    result: countResult
  } = await ctx.cloud.db.collection('photo').count({
    mdate: gt(firstDay),
    verified: true
  });

  const batchTimes = Math.ceil(countResult / MAX_LIMIT);
  const photosPromises = [];

  // 添加投影设置只返回_openid字段
  const queryOptions = {
    projection: {
      _openid: 1,
      _id: 0
    } // 只获取_openid，禁止获取_id
  };

  for (let i = 0; i < batchTimes; i++) {
    photosPromises.push(
      ctx.cloud.db.collection('photo').find({
        mdate: gt(firstDay),
        verified: true
      }, {
        ...queryOptions,
        skip: i * MAX_LIMIT,
        limit: MAX_LIMIT
      }).then(res => res.result)
    );
  }

  const all_promise = await Promise.all(photosPromises);
  const all_photos = all_promise.flat();

  if (!all_photos.length) {
    // 本月还没有已审核照片：仍然写一条空榜。
    // 原先这里直接 return，一条记录都不写，前端读 photo_rank 拿到空数组，
    // 连「更新时间」都显示不出来，看起来就像定时任务没跑过。
    await ctx.cloud.db.collection('photo_rank').insertOne({
      stat: {},
      mdate: today
    });
    await removeOld();
    return {
      all_photos: [],
      stat: {}
    };
  }

  const stat = getStat(all_photos);

  await ctx.cloud.db.collection('photo_rank').insertOne({
    stat,
    mdate: today
  });

  await removeOld();

  return ;

  function getStat(photos) {
    const stat = {};
    for (const ph of photos) {
      const key = ph._openid;
      if (!key) continue;

      if (stat[key] === undefined) {
        stat[key] = {
          count: 1
        }
      } else {
        stat[key].count++;
      }
    }
    return stat;
  }

  async function removeOld() {
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);

    await ctx.cloud.db.collection('photo_rank').deleteMany({
      mdate: lt(weekAgo)
    });
  }
}
