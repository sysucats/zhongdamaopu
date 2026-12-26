// 云函数配置：全部来自环境变量（控制台 → 云函数 → 环境变量，或 cloudbaserc.json）
//
// 必填
//   MP_APPID / MP_SECRET                     小程序 AppID 与 AppSecret（登录、订阅消息、二维码）
//   OSS_ENDPOINT / OSS_BUCKET                 COS 地域域名与桶名
//   OSS_SECRET_ID / OSS_SECRET_KEY            腾讯云子账号密钥
// 可选
//   OSS_PORT                                  COS 端口，默认 443

function required(name) {
  const value = process.env[name]
  if (!value) throw new Error('缺少环境变量 ' + name)
  return value
}

function getMp() {
  return { appid: required('MP_APPID'), secret: required('MP_SECRET') }
}

function hasOss() {
  const { OSS_ENDPOINT, OSS_BUCKET, OSS_SECRET_ID, OSS_SECRET_KEY } = process.env
  return !!(OSS_ENDPOINT && OSS_BUCKET && OSS_SECRET_ID && OSS_SECRET_KEY)
}

function getOss() {
  const endpoint = required('OSS_ENDPOINT')
  return {
    endpoint,
    bucket: required('OSS_BUCKET'),
    port: Number(process.env.OSS_PORT || 443),
    secretId: required('OSS_SECRET_ID'),
    secretKey: required('OSS_SECRET_KEY'),
    region: endpoint.split('.')[1],
  }
}

module.exports = { getMp, getOss, hasOss }
