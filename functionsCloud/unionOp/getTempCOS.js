const { getOss, hasOss } = require('./config.js')
const cache = require('./cache.js')

const CACHE_KEY = 'tempCOSToken'

// COS 临时凭证（前端直传照片用），默认缓存 1 小时；带 triggerName 时强制续期。
module.exports = async (ctx) => {
  const { triggerName } = ctx.args || {}

  if (!hasOss()) return null

  const record = await cache.read(ctx, CACHE_KEY)
  if (!triggerName && record && Math.floor(Date.now() / 1000) < record.expiredAt) {
    return record.tempCOSToken
  }

  const { region, bucket, secretId, secretKey } = getOss()
  const tempCOSToken = await getFederationToken(secretId, secretKey, region, bucket)

  await cache.write(ctx, CACHE_KEY, {
    tempCOSToken,
    expiredAt: Math.floor(Date.now() / 1000) + 3600,
  }, 3600)

  return tempCOSToken
}

async function getFederationToken(secretId, secretKey, region, bucket) {
  const tencentcloud = require('tencentcloud-sdk-nodejs')
  const { Client: StsClient } = tencentcloud.sts.v20180813
  const bucketSegments = bucket.split('-')
  const uid = bucketSegments[bucketSegments.length - 1]

  const client = new StsClient({
    credential: { secretId, secretKey },
    region,
    profile: { httpProfile: { endpoint: 'sts.tencentcloudapi.com' } },
  })

  return client.GetFederationToken({
    Name: 'GetFederationToken',
    Policy: `{"version":"2.0","statement":[{"effect":"allow","action":["name/cos:GetObject"],"resource":["qcs::cos:${region}:uid/${uid}:${bucket}/*"]}]}`,
    DurationSeconds: 7200,
  })
}
