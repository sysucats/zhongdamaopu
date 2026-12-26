// ============================================================
// 登录态 / 身份解析
//
// 为什么要自己做：微信小程序只能通过 Web SDK（AK/SK 签名）调用云函数，
// 平台侧没有微信用户身份，必须自己用 wx.login 的 code 换 openid。
//
// 流程：小程序 wx.login → code → 本函数 → jscode2session → openid
//       → 生成 session token → 存 session 集合 → 返回给小程序
//       → 之后每次调用云函数带上 __token，后端据此识别身份
//
// 注意：session_key 不下发给前端，只在服务端需要时重新换。
// ============================================================

const crypto = require('crypto')
const { getMp } = require('./config.js')
const { lt } = require('./dateQuery.js')

const SESSION_COLLECTION = 'session'
// token 有效期 7 天，小程序端到期会静默重登
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000
// 进程内缓存，避免每次调用都查库（云函数实例复用期内存活）
const MEMO_TTL_MS = 5 * 60 * 1000
const memo = new Map()

let tokenSeq = 0
function issueToken() {
  // 不能只靠 crypto.randomBytes：云函数实例从快照恢复时，冷启动首个随机数可能和历史值重复，
  // 用它当 _id 写 session 会撞「document is already exists」（每次清缓存首次登录必报的根因）。
  // 混入时间戳 + 进程号 + 自增序号，即使随机部分重复也不会撞。
  tokenSeq = (tokenSeq + 1) % 0x7fffffff
  return Date.now().toString(36) + process.pid.toString(36) + tokenSeq.toString(36) + crypto.randomBytes(16).toString('hex')
}

/**
 * 用 wx.login 的 code 换 openid，并签发 session token
 */
async function login(ctx) {
  const code = ctx.args && ctx.args.code
  if (!code) {
    return { success: false, errMsg: 'missing code' }
  }

  const { appid, secret } = getMp()
  const url = 'https://api.weixin.qq.com/sns/jscode2session'
    + `?appid=${encodeURIComponent(appid)}`
    + `&secret=${encodeURIComponent(secret)}`
    + `&js_code=${encodeURIComponent(code)}`
    + '&grant_type=authorization_code'

  const res = await ctx.httpclient.request(url, { method: 'GET', dataType: 'json', timeout: 10000 })
  const data = res.data || {}
  if (!data.openid) {
    console.log('[auth] jscode2session failed:', data.errcode, data.errmsg)
    return { success: false, errMsg: data.errmsg || 'jscode2session failed', errCode: data.errcode }
  }

  const now = Date.now()
  let token
  for (let attempt = 0; ; attempt++) {
    token = issueToken()
    try {
      await ctx.cloud.db.collection(SESSION_COLLECTION).insertOne({
        _id: token,
        openid: data.openid,
        create_at: new Date(now),
        expire_at: new Date(now + SESSION_TTL_MS),
      })
      break
    } catch (e) {
      // 万一还是撞了 _id（如某个实例随机串与历史重复），换个 token 重试，最多 3 次
      console.warn('[auth] session insert retry:', (e && e.message) || e)
      if (attempt >= 2) throw e
    }
  }
  memo.set(token, { openid: data.openid, expireAt: now + SESSION_TTL_MS, memoAt: now })

  // 顺手清理过期会话（不做定时任务，靠登录时的低概率触发即可）
  if (Math.random() < 0.05) {
    cleanupExpired(ctx).catch(e => console.log('[auth] cleanup failed:', e && e.message))
  }

  return {
    success: true,
    openid: data.openid,
    token,
    expire_at: now + SESSION_TTL_MS,
  }
}

async function cleanupExpired(ctx) {
  await ctx.cloud.db.collection(SESSION_COLLECTION)
    .deleteMany({ expire_at: lt(new Date()) })
}

/**
 * token → openid。失败返回 null（调用方按未登录处理）
 */
async function resolveOpenid(ctx, token) {
  if (!token) return null

  const now = Date.now()
  const hit = memo.get(token)
  if (hit && hit.memoAt + MEMO_TTL_MS > now && hit.expireAt > now) {
    return hit.openid
  }

  try {
    const { result } = await ctx.cloud.db.collection(SESSION_COLLECTION).findOne({ _id: token })
    if (!result) return null

    const expireAt = new Date(result.expire_at).getTime()
    if (!Number.isFinite(expireAt) || expireAt <= now) {
      memo.delete(token)
      return null
    }

    memo.set(token, { openid: result.openid, expireAt, memoAt: now })
    return result.openid
  } catch (e) {
    console.log('[auth] resolveOpenid failed:', e && e.message)
    return null
  }
}

module.exports = {
  login,
  resolveOpenid,
  SESSION_COLLECTION,
}
