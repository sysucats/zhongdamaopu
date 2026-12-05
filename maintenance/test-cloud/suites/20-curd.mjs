// 通用增删改查：curdOp 的权限、字段裁剪、软删语义
import { expect, eq, includes, truthy } from '../lib/report.mjs'

export const name = '20 通用增删改查'

export async function run({ client, fixture, report }) {
  const created = { comment: null, photo: null, setting: '__test_setting' }
  let cat = null

  await report.check('准备：建一只测试猫', async () => {
    cat = await fixture.createCat('CRUD')
    return cat._id
  })

  await report.check('add comment 返回 insertedId', async () => {
    const res = await client.unionOp('curdOp', {
      operation: 'add',
      collection: 'comment',
      data: { cat_id: cat._id, content: '__测试便利贴', paper_color: 'yellow' },
    })
    expect(res && res.insertedId, '未返回 insertedId: ' + JSON.stringify(res).slice(0, 200))
    created.comment = res.insertedId
    return res.insertedId
  })

  await report.check('add comment 自动补作者与待审核标记', async () => {
    const doc = await client.db.findOne('comment', { _id: created.comment })
    eq(doc.needVerify, true, 'needVerify 应为 true')
    truthy(doc._openid, '应写入 _openid')
  })

  await report.check('add photo 只保留白名单字段并强制未审核', async () => {
    const res = await client.unionOp('curdOp', {
      operation: 'add',
      collection: 'photo',
      data: {
        cat_id: cat._id,
        photo_id: 'test_photo_curd_' + Date.now(),
        latitude: 23.1,
        longitude: 113.3,
        verified: true,          // 客户端传 true，服务端应强制改回 false
        hacker_field: 'should_be_dropped',
      },
    })
    expect(res && res.insertedId, '未返回 insertedId')
    created.photo = res.insertedId
    const doc = await client.db.findOne('photo', { _id: res.insertedId })
    eq(doc.verified, false, 'verified 应被强制为 false')
    eq(doc.hacker_field, undefined, '白名单外字段应被丢弃')
    return res.insertedId
  })

  await report.check('update comment 修改内容', async () => {
    const res = await client.unionOp('curdOp', {
      operation: 'update',
      collection: 'comment',
      item_id: created.comment,
      data: { content: '__测试便利贴（已改）' },
    })
    expect(res && (res.nModified === 1 || res.n === 1 || res.updated === 1), '影响行数异常: ' + JSON.stringify(res))
    const doc = await client.db.findOne('comment', { _id: created.comment })
    includes(doc.content, '已改', '内容未更新')
  })

  await report.check('remove comment 是软删（deleted=true）', async () => {
    const res = await client.unionOp('curdOp', {
      operation: 'remove',
      collection: 'comment',
      item_id: created.comment,
    })
    expect(res && (res.ok === 1 || res.n >= 1), '删除未生效: ' + JSON.stringify(res))
    const doc = await client.db.findOne('comment', { _id: created.comment })
    eq(doc.deleted, true, '应为软删')
  })

  await report.check('set 覆盖已存在记录', async () => {
    // curdOp 的 set 走 findOneAndUpdate 且没有 upsert：记录不存在时什么都不做，
    // 所以先塞一条，再验证覆盖。
    await client.db.insert('setting', { _id: created.setting, note: '__suite', value: 0 })
    const res = await client.unionOp('curdOp', {
      operation: 'set',
      collection: 'setting',
      item_id: created.setting,
      data: { note: '__suite', value: 1 },
    })
    truthy(res, 'set 无返回')
    const doc = await client.db.findOne('setting', { _id: created.setting })
    eq(doc.value, 1, '未覆盖')
  })

  await report.check('update setting 需要 99 级（当前用户是 99，应成功）', async () => {
    const res = await client.unionOp('curdOp', {
      operation: 'update',
      collection: 'setting',
      item_id: created.setting,
      data: { value: 2 },
    })
    expect(res && (res.ok === 1 || res.n >= 1), '更新失败: ' + JSON.stringify(res))
  })

  await report.check('remove 未知集合返回 unk req', async () => {
    const res = await client.unionOp('curdOp', { operation: 'read', collection: 'not_a_collection' })
    includes(res && res.errMsg, 'unk req', '错误信息')
  })

  await report.check('read 只对 badge_code / vaccine 开放', async () => {
    const okRes = await client.unionOp('curdOp', { operation: 'read', collection: 'badge_code', limit: 1 })
    expect(Array.isArray(okRes), 'badge_code read 应返回数组: ' + JSON.stringify(okRes).slice(0, 120))
    const badRes = await client.unionOp('curdOp', { operation: 'read', collection: 'cat' })
    includes(badRes && badRes.errMsg, 'unk req', 'cat 不应支持 read')
  })

  await report.check('inc popularity 生效', async () => {
    const before = await client.db.findOne('cat', { _id: cat._id })
    const res = await client.unionOp('curdOp', {
      operation: 'inc',
      collection: 'cat',
      item_id: cat._id,
      type: 'pop',
    })
    expect(res && (res.n >= 1 || res.ok === 1), 'inc 失败: ' + JSON.stringify(res))
    const after = await client.db.findOne('cat', { _id: cat._id })
    eq((after.popularity || 0), (before.popularity || 0) + 1, 'popularity 未 +1')
  })

  await report.check('update 不存在的记录返回 0 行', async () => {
    const res = await client.unionOp('curdOp', {
      operation: 'update',
      collection: 'comment',
      item_id: 'not_exists_' + Date.now(),
      data: { content: 'x' },
    })
    const n = res && (res.n !== undefined ? res.n : res.updated)
    eq(n, 0, '应为 0 行')
  })

  // 收尾：删掉本轮创建的记录
  if (created.comment) await client.db.remove('comment', { _id: created.comment })
  if (created.photo) await client.db.remove('photo', { _id: created.photo })
  await client.db.remove('setting', { _id: created.setting })
}
