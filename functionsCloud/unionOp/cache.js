// 跨实例共享的短期缓存（access_token、COS 临时凭证），一条 key 一个文档。
// 存库而不是存内存，是因为云函数多实例并行，各自持有会互相踢掉。

const COLLECTION = 'cache'
const memory = new Map()

async function read(ctx, key) {
  const now = Date.now()
  const hit = memory.get(key)
  if (hit && hit.expiredAt > now) return hit.value

  const { result } = await ctx.cloud.db.collection(COLLECTION).findOne({ _id: key })
  if (!result) return null

  const expiredAt = new Date(result.expired_at).getTime()
  if (!Number.isFinite(expiredAt) || expiredAt <= now) return null

  memory.set(key, { value: result.value, expiredAt })
  return result.value
}

async function write(ctx, key, value, ttlSeconds) {
  const expiredAt = Date.now() + ttlSeconds * 1000
  memory.set(key, { value, expiredAt })
  await ctx.cloud.db.collection(COLLECTION).findOneAndUpdate(
    { _id: key },
    { $set: { value, expired_at: new Date(expiredAt) } },
    { upsert: true }
  )
  return value
}

module.exports = { read, write }
