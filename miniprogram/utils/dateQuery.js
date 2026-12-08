// 数据库日期范围查询的公共写法
//
// photo.create_date / comment.create_date / cat.create_time / cat.mphoto 在库里
// 都是 date 类型，但查询条件直接传 Date 对象或 ISO 字符串时，服务端会按 string
// 比较，类型不匹配 → 静默返回 0 条（不报错，最难查）。
// 必须写成 MongoDB Extended JSON 的 {$date: <ISO>} 形式。
export function dateValue(d) {
  const t = d instanceof Date ? d : new Date(d);
  return { $date: t.toISOString() };
}

export const gt = d => ({ $gt: dateValue(d) });
export const gte = d => ({ $gte: dateValue(d) });
export const lt = d => ({ $lt: dateValue(d) });
export const lte = d => ({ $lte: dateValue(d) });

// 反过来，库里的 date 字段读到前端是 ISO 字符串，不是 Date 对象。
// 直接相减或 Math.max 会得到 NaN，排序就整个失效。比较前先转成毫秒，缺失或非法给 0。
export function toTime(d) {
  const t = d ? new Date(d).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}
