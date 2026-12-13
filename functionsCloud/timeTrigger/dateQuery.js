// 支付宝云数据库的日期范围查询
//
// 坑：photo.mdate / badge.givenTime / cat.mphoto 等在库里都是 date 类型，
// 但 faas-server-sdk 的查询条件如果直接传 Date 实例或 ISO 字符串，服务端会按
// string 去比较，与 date 类型不匹配，**静默返回 0 条**（不报错，最难查）。
// 必须写成 MongoDB Extended JSON 的 {$date: <ISO 字符串>} 形式。
//
// 已验证：Date 对象 → 0 条；ISO 字符串 → 0 条；{$date: ISO} → 正确条数。
// 用到的地方：榜单计算、猫照片数水位、统计页本月新增、成就时段统计。

function dateValue(d) {
  const t = d instanceof Date ? d : new Date(d);
  return { $date: t.toISOString() };
}

const gt = d => ({ $gt: dateValue(d) });
const gte = d => ({ $gte: dateValue(d) });
const lt = d => ({ $lt: dateValue(d) });
const lte = d => ({ $lte: dateValue(d) });

module.exports = { dateValue, gt, gte, lt, lte };
