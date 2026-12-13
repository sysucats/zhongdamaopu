// ============================================================
// testRunner —— 开发期测试辅助云函数
//
// 只做两件事，给 maintenance/test-cloud/run.mjs 用：
//   1. issueSession / revokeSession：签发、回收测试登录态。
//      正常登录要 wx.login 的 code，本地拿不到；测试需要 token 才能调需要身份的 action。
//   2. db：受限的数据库读写，用于准备 fixture 和断言结果。
//
// 这个函数不在 npm run deploy 的部署清单里，生产环境不该存在。
// 部署见 maintenance/test-cloud/README.md。
//
// 返回一律是 JSON 字符串：cpt 的 invoke 解析复杂对象时会崩（Go nil pointer），
// 本地用 Web SDK 调用也一样按字符串解，避免平台返回结构变化影响测试脚本。
// ============================================================

const crypto = require('crypto')

const TEST_KEY = process.env.TEST_KEY || 'maopu-dev-test'
const VERSION = 'v1'
const SESSION_COLLECTION = 'session'
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000

let sdkInstance = null
function sdk() {
  if (sdkInstance) return sdkInstance
  const mod = require('@alipay/faas-server-sdk')
  sdkInstance = mod.default || mod
  sdkInstance.init()
  return sdkInstance
}

function ok(data) {
  return JSON.stringify(Object.assign({ ok: true }, data || {}))
}

function fail(msg) {
  return JSON.stringify({ ok: false, errMsg: String(msg || 'unknown error') })
}

function checkKey(event) {
  if (event.key !== TEST_KEY) return false
  return true
}

async function dbAction(payload) {
  const db = sdk().database()
  const name = payload.collection
  if (!name) throw new Error('missing collection')
  const col = db.collection(name)
  const filter = payload.filter || {}
  const op = payload.op

  if (op === 'find') {
    let q = col.where(filter)
    if (payload.projection) q = q.field(payload.projection)
    for (const field of Object.keys(payload.sort || {})) {
      q = q.orderBy(field, payload.sort[field] === -1 ? 'desc' : 'asc')
    }
    if (payload.skip) q = q.skip(payload.skip)
    const limit = Math.min(Number(payload.limit) || 50, 1000)
    const rows = await q.limit(limit).get()
    return ok({ rows: rows || [] })
  }

  if (op === 'findOne') {
    const rows = await col.where(filter).limit(1).get()
    return ok({ row: (rows && rows[0]) || null })
  }

  if (op === 'count') {
    const res = await col.where(filter).count()
    return ok({ total: (res && res.total) || 0 })
  }

  if (op === 'insert') {
    if (!payload.doc) throw new Error('missing doc')
    const res = await col.add({ data: payload.doc })
    return ok({ _id: (res && res._id) || payload.doc._id || null })
  }

  if (op === 'update') {
    if (!payload.update) throw new Error('missing update')
    const res = await col.where(filter).update({ data: payload.update })
    return ok({ count: (res && res.count) || 0 })
  }

  if (op === 'remove') {
    // 安全阀：不带 filter 的 remove 等于清空集合，直接拒绝。
    // 测试允许留下垃圾数据，但不允许把库清空导致下一轮没法跑。
    if (!payload.filter || Object.keys(payload.filter).length === 0) {
      throw new Error('refuse to remove without filter')
    }
    const res = await col.where(filter).remove()
    return ok({ count: (res && res.count) || 0 })
  }

  throw new Error('unknown db op: ' + op)
}

exports.main = async (event) => {
  const e = (event && typeof event === 'object') ? event : {}

  if (e.action === 'ping') {
    return JSON.stringify({
      ok: true,
      version: VERSION,
      env: process.env.ENV_ID || null,
      // 运行时信息：排查平台 Node 版本用（云函数不能直连终端，只能这样问）
      node: process.version,
      platform: process.platform + '/' + process.arch,
    })
  }

  if (!checkKey(e)) {
    return fail('bad test key')
  }

  try {
    if (e.action === 'issueSession') {
      const openid = String(e.openid || '').trim()
      if (!openid) throw new Error('missing openid')
      const token = 'test_' + crypto.randomBytes(20).toString('hex')
      const now = Date.now()
      const db = sdk().database()
      await db.collection(SESSION_COLLECTION).add({
        data: {
          _id: token,
          openid,
          create_at: new Date(now),
          expire_at: new Date(now + SESSION_TTL_MS),
        },
      })
      return ok({ token, openid, expire_at: now + SESSION_TTL_MS })
    }

    if (e.action === 'revokeSession') {
      if (!e.token) throw new Error('missing token')
      const db = sdk().database()
      const res = await db.collection(SESSION_COLLECTION).where({ _id: String(e.token) }).remove()
      return ok({ removed: (res && res.count) || 0 })
    }

    if (e.action === 'db') {
      return await dbAction(e)
    }

    return fail('unknown action: ' + e.action)
  } catch (err) {
    return fail((err && err.message) || err)
  }
}
