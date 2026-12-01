// ============================================================
// 支付宝云登录态
//
// 为什么需要：EMAS 时平台帮我们做微信登录，云函数里 getInfo() 直接拿 openid。
// 支付宝云这边微信小程序只能通过 Web SDK（AK/SK 签名）调云函数，
// 平台侧没有微信用户身份，所以要用 wx.login 的 code 换一个自己签发的 session token。
//
// EMAS 的 getInfo() 一次网络请求就拿到 openid；这里第一次要 wx.login + 换 token，
// 之后走 storage 缓存，过期前不重复登录。
// ============================================================

const TOKEN_STORAGE_KEY = 'alipay-cloud-session'
// 提前 10 分钟续期，避免请求刚好卡在过期点上
const RENEW_AHEAD_MS = 10 * 60 * 1000

function readCache() {
  try {
    const cached = wx.getStorageSync(TOKEN_STORAGE_KEY)
    if (cached && cached.token && cached.openid && cached.expireAt) return cached
  } catch (e) { /* 忽略读取失败，当作未登录 */ }
  return null
}

function writeCache(session) {
  try { wx.setStorageSync(TOKEN_STORAGE_KEY, session) } catch (e) { /* 忽略 */ }
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({
      success(res) {
        if (res && res.code) resolve(res.code)
        else reject(new Error('wx.login 未返回 code'))
      },
      fail(err) { reject(err) },
    })
  })
}

function createAuth(sdk) {
  let session = readCache()
  let loginTask = null

  function isFresh(s) {
    return !!s && s.expireAt - RENEW_AHEAD_MS > Date.now()
  }

  async function doLogin() {
    const code = await wxLogin()
    const res = await sdk.callFunction({
      name: 'unionOp',
      data: { unionAction: 'login', code },
    })
    const payload = res && res.result
    if (!payload || !payload.success || !payload.token) {
      throw new Error((payload && payload.errMsg) || '登录失败')
    }
    session = {
      token: payload.token,
      openid: payload.openid,
      expireAt: payload.expire_at || (Date.now() + 7 * 86400000),
    }
    writeCache(session)
    return session
  }

  /**
   * 保证有可用登录态。并发调用会共享同一个登录任务。
   */
  function ensureLogin(force) {
    if (!force && isFresh(session)) return Promise.resolve(session)
    if (!loginTask) {
      loginTask = doLogin().finally(() => { loginTask = null })
    }
    return loginTask
  }

  function getToken() {
    return session && session.token
  }

  function getOpenid() {
    return session && session.openid
  }

  function clear() {
    session = null
    try { wx.removeStorageSync(TOKEN_STORAGE_KEY) } catch (e) { /* 忽略 */ }
  }

  return { ensureLogin, getToken, getOpenid, clear }
}

module.exports = { createAuth, TOKEN_STORAGE_KEY }
