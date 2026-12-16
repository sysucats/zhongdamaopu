const { getOss } = require('./config.js')
const { PREFIX } = require('./shareCover.js')

// 生成 COS 直传用的 presigned POST 表单（前端上传照片走这个）
module.exports = async (ctx) => {
  const Minio = require('minio')
  const { fileName } = ctx.args
  // 缺参数直接回业务错误：不加这道判断，setKey(undefined) 会抛同步异常，
  // 客户端只会看到一个看不懂的「函数执行失败」，排查成本很高
  if (typeof fileName !== 'string' || !fileName) return { errMsg: 'missing fileName', ok: false }
  if (fileName.replace(/^\/+/, '').startsWith(PREFIX)) {
    return { errMsg: 'reserved upload path', ok: false }
  }
  const { endpoint, port, bucket, secretId, secretKey } = getOss()

  const client = new Minio.Client({
    endPoint: endpoint,
    port,
    useSSL: true,
    accessKey: secretId,
    secretKey,
    pathStyle: false,
  })

  const policy = client.newPostPolicy()
  policy.setBucket(bucket)
  policy.setKey(fileName)
  const expires = new Date()
  expires.setSeconds(24 * 60 * 60 * 10)
  policy.setExpires(expires)

  return new Promise((resolve, reject) => {
    client.presignedPostPolicy(policy, (err, data) => {
      if (err) reject(err)
      else resolve(data)
    })
  })
}
