// ============================================================
// 前端数据库只读代理
//
// 背景：EMAS 的小程序 SDK 允许前端直连数据库（权限规则在控制台配置）。
//       支付宝云的 Web SDK 在小程序端只有 callFunction 和文件存储，
//       没有数据库能力，所以前端那 145 处 db 查询必须经云函数中转。
//
// 安全约束（重要）：这个入口等于把数据库读权限交给任何能调云函数的人，
//       必须白名单 + 只读 + 限制条数，绝不能变成任意查询通道。
//       刻意不提供任何写操作——前端现有 145 处调用全都是读。
// ============================================================

const { DEFAULT_LIMIT, MAX_LIMIT } = require('./_adapter.js')

// 前端实际用到的集合，多一个都不放行
const ALLOWED_COLLECTIONS = new Set([
  'achievement',
  'adoption',
  'badge',
  'badge_def',
  'badge_rank',
  'cat',
  'comment',
  'feedback',
  'inter',
  'news',
  'photo',
  'photo_rank',
  'rating',
  'reward',
  'setting',
  'user',
])

const READ_OPS = new Set(['find', 'findOne', 'count', 'aggregate'])

// 即使在聚合里也不允许出现的阶段，避免被当成写通道或者注入脚本
const FORBIDDEN_PIPELINE_STAGES = new Set(['$out', '$merge', '$where', '$function', '$accumulator'])

function assertSafe(value, depth) {
  if (depth > 12 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach(v => assertSafe(v, depth + 1))
    return
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PIPELINE_STAGES.has(key)) {
      throw new Error(`[dbOp] forbidden operator: ${key}`)
    }
    assertSafe(value[key], depth + 1)
  }
}

function normalizeLimit(options) {
  const opts = Object.assign({}, options)
  const limit = typeof opts.limit === 'number' ? opts.limit : DEFAULT_LIMIT
  opts.limit = Math.max(0, Math.min(limit, MAX_LIMIT))
  return opts
}

async function runOne(ctx, task) {
  const collection = task && task.collection
  const op = task && task.op

  if (!ALLOWED_COLLECTIONS.has(collection)) {
    return { ok: false, errMsg: `collection not allowed: ${collection}` }
  }
  if (!READ_OPS.has(op)) {
    return { ok: false, errMsg: `operation not allowed: ${op}` }
  }

  try {
    const col = ctx.mpserverless.db.collection(collection)

    if (op === 'find') {
      assertSafe(task.query, 0)
      return { ok: true, result: (await col.find(task.query || {}, normalizeLimit(task.options))).result }
    }

    if (op === 'findOne') {
      assertSafe(task.query, 0)
      return { ok: true, result: (await col.findOne(task.query || {}, task.options)).result }
    }

    if (op === 'count') {
      assertSafe(task.query, 0)
      return { ok: true, result: (await col.count(task.query || {})).result }
    }

    // aggregate
    if (!Array.isArray(task.pipeline)) {
      return { ok: false, errMsg: 'pipeline must be an array' }
    }
    assertSafe(task.pipeline, 0)
    return { ok: true, result: (await col.aggregate(task.pipeline)).result }
  } catch (e) {
    console.log(`[dbOp] ${collection}.${op} failed:`, e && e.message)
    return { ok: false, errMsg: (e && e.message) || 'query failed' }
  }
}

/**
 * 批量执行。前端把同一时刻发出的多个只读查询合并成一次云函数调用，
 * 避免一屏十几个请求各走一次 HTTP。
 */
module.exports = async (ctx) => {
  const tasks = Array.isArray(ctx.args.tasks) ? ctx.args.tasks : []
  if (tasks.length === 0) {
    return { results: [] }
  }
  // 单次批量上限，防止被拿来刷
  const limited = tasks.slice(0, 20)
  const results = await Promise.all(limited.map(task => runOne(ctx, task)))
  return { results }
}
