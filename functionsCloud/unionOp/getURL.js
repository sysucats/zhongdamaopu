const { getOss } = require('./config.js')

// 生成 COS 直传用的 presigned POST 表单（前端上传照片走这个）
module.exports = async (ctx) => {
  const Minio = require('minio')
  const { fileName } = ctx.args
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
