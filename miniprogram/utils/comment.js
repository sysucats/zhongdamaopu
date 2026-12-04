import { getCacheItem, setCacheItem, cacheTime } from "./cache";

function _commentCountKey(cat_id) {
  return `cat-comment-count-${cat_id}`;
}

// 获取猫的便利贴数量
async function getCatCommentCount(cat_id, options) {
  var cacheKey = _commentCountKey(cat_id);
  var cacheItem = getCacheItem(cacheKey, options);
  console.log("getCatCommentCount", cacheKey, cacheItem);
  if (cacheItem) {
    return cacheItem;
  }

  cacheItem = await _doGetCatCommentCount(cat_id);
  setCacheItem(cacheKey, cacheItem, cacheTime.commentCount);
  return cacheItem;
}

async function _doGetCatCommentCount(cat_id) {
  const app = getApp();
  if (cat_id === undefined) {
    return 0;
  }
  const counts = await getCatCommentCounts([cat_id]);
  return counts.get(cat_id) || 0;
}

// 便利贴口径：未删除、非待审核、不带图（与留言板展示一致）
// 一批 20 只猫、单批上限 1000 条，避免 $in 的结果被截断；各批并发查询
const COUNT_BATCH = 20;

// 批量统计便利贴数，返回 Map<cat_id, 数量>，没有便利贴的猫不在 Map 里
async function getCatCommentCounts(catIds) {
  const app = getApp();
  const ids = Array.from(new Set((catIds || []).filter(Boolean)));
  const tally = new Map();
  if (!ids.length) return tally;

  const batches = [];
  for (let i = 0; i < ids.length; i += COUNT_BATCH) {
    batches.push(ids.slice(i, i + COUNT_BATCH));
  }
  const results = await Promise.all(batches.map(batch =>
    app.mpServerless.db.collection('comment').find(
      { cat_id: { $in: batch }, deleted: { $ne: true }, needVerify: { $ne: true } },
      { projection: { cat_id: 1, photo_id: 1 }, limit: 1000 }
    )
  ));
  results.forEach(res => {
    // EMAS 客户端查询不认 $exists，带图评论在客户端排除
    ((res && res.result) || []).forEach(c => {
      if (!c || c.photo_id) return;
      tally.set(c.cat_id, (tally.get(c.cat_id) || 0) + 1);
    });
  });
  return tally;
}

module.exports = {
  getCatCommentCount,
  getCatCommentCounts,
}