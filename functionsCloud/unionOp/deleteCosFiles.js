const { getOss } = require('./config.js')

// 删除照片对应的 COS 对象（只处理当前桶的 URL）
module.exports = async (ctx) => {
  const COS = require('cos-nodejs-sdk-v5')
  const photoUrls = ctx.args.photoUrls || []
  const { endpoint, bucket, region, secretId, secretKey } = getOss()

  const cos = new COS({ SecretId: secretId, SecretKey: secretKey })
  const results = []

  for (const url of photoUrls) {
    if (!url.includes(endpoint)) continue

    const fileName = decodeURIComponent(new URL(url).pathname.slice(1))
    const result = { url, fileName, success: false, error: null }
    try {
      result.response = await new Promise((resolve, reject) => {
        cos.deleteObject({ Bucket: bucket, Region: region, Key: fileName }, (err, data) => {
          if (err) reject(err)
          else resolve(data)
        })
      })
      result.success = true
    } catch (err) {
      result.error = err.message || 'Unknown error'
    }
    results.push(result)
  }

  return { success: true, results }
}
