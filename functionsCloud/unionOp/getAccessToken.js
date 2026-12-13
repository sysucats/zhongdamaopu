const { getMp } = require('./config.js')
const cache = require('./cache.js')

const CACHE_KEY = 'wxAccessToken'

// 小程序全局 access_token（订阅消息、二维码用）。走 stable_token 接口。
module.exports = async (ctx) => {
  const { appid, secret } = getMp()

  const record = await cache.read(ctx, CACHE_KEY)
  if (record && Math.floor(Date.now() / 1000) < record.expiredAt - 300) {
    return record.accessToken
  }

  try {
    const result = await ctx.httpclient.request('https://api.weixin.qq.com/cgi-bin/stable_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: {
        appid,
        secret,
        grant_type: 'client_credential',
        force_refresh: false,
      },
      dataType: 'json',
      timeout: 10000,
    })

    if (result.status !== 200) {
      throw new Error(`HTTP错误: ${result.status}`)
    }
    if (result.data.errcode && result.data.errcode !== 0) {
      throw new Error(`微信接口错误: ${result.data.errcode} - ${result.data.errmsg}`)
    }
    if (!result.data.access_token) {
      throw new Error('获取到的 access_token 为空')
    }

    const data = {
      accessToken: result.data.access_token,
      expiredAt: Math.floor(Date.now() / 1000) + result.data.expires_in,
    }
    await cache.write(ctx, CACHE_KEY, data, result.data.expires_in)

    return data.accessToken
  } catch (error) {
    if (record && Math.floor(Date.now() / 1000) < record.expiredAt) {
      console.log('获取新 token 失败，使用缓存 token')
      return record.accessToken
    }
    throw error
  }
}
