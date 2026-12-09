// 数据导入的策略与类型契约
//
// 这里只写「规则」，不写数据。导入、校验、清库都从这里取判定，
// 避免同一套规则散落在几个脚本里各写一遍。

// 明确不导入的集合。没列在这里的都导。
// purge: true 表示清库时一并清掉云端已有数据（不导 = 库里的旧值也没意义）
export const SKIP = {
  app_secret: {
    purge: true,
    why: '含 MP_SECRET / OSS_SECRET_KEY 等明文密钥；代码已改读环境变量，导入等于把密钥写进库',
  },
  badge_rank: {
    purge: true,
    why: '由 timeTrigger 定时重算，导入的排行榜立刻就会过期',
  },
  photo_rank: {
    purge: true,
    why: '同 badge_rank',
  },
}

// 以新库为准、原样保留的文档：只在新库里配置过的东西（例如友链中心的账号、密钥和
// 展示设置）。清库时不删，源库里的同名文档不导，计数和校验都不算它们。
// 这些文档可能含私钥，脚本只按 _id 圈定范围，从不把内容读到本机。
export const KEEP_TARGET = {
  setting: {
    ids: ['friendLink', 'hubAccount', 'hubConfig', 'hubDailyGate', 'hubState'],
    why: '友链展示配置与友链中心账号、密钥只在新库里配置过，以新库为准',
  },
}

export function keepIdsOf(name) {
  return KEEP_TARGET[name] ? KEEP_TARGET[name].ids : undefined
}

// 文档级过滤：源库里不该存在的脏数据，extract 阶段直接丢掉，不进 ndjson
//
// 键是集合名，drop 返回 true 的文档丢弃。条数、校验都按过滤后的算。
// 合法的文档 id：备份里的 ObjectId，或只含字母数字的字符串（照片 _id 两种都有）
function isPlainId(v) {
  if (v && typeof v === 'object' && typeof v.toHexString === 'function') return true
  return typeof v === 'string' && /^[0-9A-Za-z_-]+$/.test(v)
}

export const DOC_FILTERS = {
  setting: {
    drop: (doc) => KEEP_TARGET.setting.ids.includes(doc._id),
    why: '新库里已有、以新库为准的文档（见 KEEP_TARGET）',
  },
  // 点赞记录的 type / count 只会由代码写成数字，item_id 是照片 _id（只含字母数字）。
  // 不符合的全是接口扫描器写进来的注入探测载荷（如 "' union select 1-- "），
  // 载荷有的在 type / count 里，有的在 item_id 里
  inter: {
    drop: (doc) => typeof doc.type === 'string' || typeof doc.count === 'string'
      || !isPlainId(doc.item_id),
    why: 'type / count 为字符串或 item_id 不是合法 id 的扫描器注入载荷',
  },
}

// 字段级清洗：源库里同一个字段混着两种写法，导入时统一成新代码写的那种
//
// 键是「集合.字段路径」，值是转换函数。只在 extract 阶段生效，
// 转换后 types.json 里记的就是统一后的类型，校验也按统一后的来。
const BEIJING_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

export const FIELD_FIXES = {
  // 老前端写的是 "2026-09-16 10:19:33"（北京时间字符串，iOS 上 new Date 会 Invalid），
  // 新代码 api.getDate() 写的是 Date 对象。统一成 Date。
  'user.mapAccess.applyDate': (v) => {
    if (typeof v !== 'string' || !BEIJING_DATETIME.test(v)) return v
    return new Date(v.replace(' ', 'T') + '+08:00')
  },
}

// 源库 bson 类型 → 云端允许出现的 bson 类型
// 左边是 mongodump 里的类型（extract 记进 types.json），右边是导入后应有的类型
export const TYPE_MAP = {
  ObjectId: ['string'],           // 主键和外键统一转成 hex 字符串
  Date: ['date'],
  number: ['int', 'long', 'double', 'decimal'],
  string: ['string'],
  boolean: ['bool'],
  object: ['object'],
  array: ['array'],
  Binary: ['object', 'binData'],
  Decimal: ['string', 'object'],
  Timestamp: ['object', 'timestamp'],
  RegExp: ['object', 'regex'],
}

// 视为空值的类型，校验时忽略（字段没值不算类型不一致）
export const EMPTY_TYPES = new Set(['missing', 'undefined', 'null'])

export function shouldImport(name) {
  return !SKIP[name]
}

export function shouldPurge(name) {
  return !SKIP[name] || SKIP[name].purge === true
}

// 源字段类型集合 → 云端允许的类型集合
export function allowedCloudTypes(sourceTypes) {
  const out = new Set()
  for (const t of sourceTypes || []) {
    for (const mapped of TYPE_MAP[t] || []) out.add(mapped)
  }
  return out
}
