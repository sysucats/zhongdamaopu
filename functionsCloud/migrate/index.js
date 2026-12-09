// 数据导入专用云函数
//
// 只在迁移期间部署，导完删除（README 有步骤）。刻意做成独立函数而不是塞进
// unionOp：迁移代码不该常驻业务函数，删掉就等于彻底关闭写入口。
//
// 鉴权：同目录 secret.js（由 maintenance/migrate/run.mjs 运行时生成，
// .gitignore 忽略）。文件不存在 = 函数整体禁用，所以正常部署上去的这个函数
// 是打不开的，任何人都调不动。
//
// 支持的操作：
//   ping                                    自检
//   count    { collection }                  统计条数
//   truncate { collection, keepIds? }        清空集合（导入前用），keepIds 里的文档保留
//   count / sample / truncate 的 keepIds 都表示「以新库为准，不计入、不读取、不删除」
//   insert   { collection, docs }            批量写入（$date 会被还原成 Date）

const MAX_DOCS = 1000

// 允许写入的集合。改动这里要同步 maintenance/migrate/schema.mjs。
const COLLECTIONS = new Set([
  'achievement', 'achievement_def', 'achievement_material', 'adoption',
  'badge', 'badge_code', 'badge_def', 'badge_rank',
  'cat', 'comment', 'feedback', 'inter', 'medical', 'news',
  'photo', 'photo_check_log', 'photo_rank',
  'rating', 'reward', 'science', 'setting', 'user', 'vaccine',
])

// 只允许清空、不允许写入的集合（不希望这些数据再进库）
const PURGE_ONLY = new Set(['app_secret'])

let SECRET = null
try {
  SECRET = require('./secret.js').secret
} catch (e) {
  SECRET = null
}

let db = null
function getDb() {
  if (db) return db
  const sdk = require('@alipay/faas-server-sdk')
  const client = sdk.default || sdk
  client.init()
  db = client.database()
  return db
}

// JSON 里 Date 用 {"$date":"ISO"} 表示，写入前还原成真正的 Date 对象
function revive(v) {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(revive)
  if (typeof v.$date === 'string') return new Date(v.$date)
  if (typeof v.$binary === 'string') return Buffer.from(v.$binary, 'base64')
  const out = {}
  for (const k of Object.keys(v)) out[k] = revive(v[k])
  return out
}

exports.main = async function (event) {
  const args = event || {}
  if (!SECRET) return { ok: false, errMsg: 'migration disabled（缺少 secret.js）' }
  if (args.__secret !== SECRET) return { ok: false, errMsg: 'bad secret' }

  const op = args.op
  if (op === 'ping') {
    return { ok: true, version: 'v2', node: process.version, collections: COLLECTIONS.size }
  }

  const collection = args.collection
  if (!COLLECTIONS.has(collection) && !PURGE_ONLY.has(collection)) {
    return { ok: false, errMsg: 'collection not allowed: ' + collection }
  }
  if (PURGE_ONLY.has(collection) && op === 'insert') {
    return { ok: false, errMsg: 'collection is purge-only: ' + collection }
  }
  const col = getDb().collection(collection)

  try {
    // 平台不接受空条件，_id 存在等价于全量
    const all = { _id: { $exists: true } }
    // keepIds：以新库为准的文档，count / truncate 都把它们排除在外
    const keepIds = Array.isArray(args.keepIds) ? args.keepIds.filter((id) => typeof id === 'string' && id) : []
    const scope = keepIds.length ? { _id: { $nin: keepIds } } : all

    if (op === 'count') {
      const res = await col.where(scope).count()
      return { ok: true, total: (res && res.total) || 0 }
    }

    if (op === 'sample') {
      const limit = Math.min(Number(args.limit) || 1, 10)
      const rows = await col.where(scope).limit(limit).get()
      return { ok: true, docs: rows || [] }
    }

    if (op === 'truncate') {
      const before = await col.where(scope).count()
      await col.where(scope).remove()
      const after = await col.where(scope).count()
      return { ok: true, removed: ((before && before.total) || 0) - ((after && after.total) || 0) }
    }

    if (op === 'insert') {
      const docs = Array.isArray(args.docs) ? args.docs : []
      if (!docs.length) return { ok: true, inserted: 0 }
      if (docs.length > MAX_DOCS) return { ok: false, errMsg: `too many docs: ${docs.length} > ${MAX_DOCS}` }
      const payload = docs.map(revive)
      const res = await col.add({ data: payload })
      const ids = (res && res._ids) || []
      return { ok: true, inserted: payload.length, ids: ids.length }
    }

    return { ok: false, errMsg: 'unknown op: ' + op }
  } catch (e) {
    return { ok: false, errMsg: (e && e.message) || String(e) }
  }
}
