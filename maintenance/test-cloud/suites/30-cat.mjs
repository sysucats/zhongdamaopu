// 猫：建改删、关系、关注、评分、统计与地图
import { expect, eq, includes, truthy, isArray } from '../lib/report.mjs'
import { SUITE_TAG } from '../lib/fixture.mjs'

export const name = '30 猫与关系'

export async function run({ client, fixture, report }) {
  let catA = null
  let catB = null
  const state = { rating: null, photo: null }

  await report.check('updateCat 拒绝空名字', async () => {
    const res = await client.unionOp('updateCat', { cat: { name: '   ' } })
    eq(res && res.result, false, '应被拒绝')
    includes(res && res.msg, '不能仅包含空格', '错误信息')
  })

  await report.check('updateCat 新建两只测试猫', async () => {
    catA = await fixture.createCat('A')
    catB = await fixture.createCat('B')
    truthy(catA._id && catB._id, '建猫失败')
    eq(catA.deleted, undefined, '新猫不应带 deleted')
    return catA._id + ' / ' + catB._id
  })

  await report.check('updateCat 更新名字', async () => {
    const newName = `__${SUITE_TAG}_改名A`
    const res = await client.unionOp('updateCat', { cat_id: catA._id, cat: { name: newName } })
    truthy(res, '更新无返回')
    const latest = await client.db.findOne('cat', { _id: catA._id })
    eq(latest.name, newName, '名字未更新')
  })

  await report.check('updateCat 写日期用 Date 而不是字符串', async () => {
    // 库里 create_time / update_time 是 date 类型，写成 ISO 字符串后
    // {$date} 范围查询会漏掉这条记录（统计页「本月新增」、榜单都会少算）
    for (const field of ['create_time', 'update_time']) {
      const n = await client.db.count('cat', { _id: catA._id, [field]: { $type: 'date' } })
      eq(n, 1, `${field} 应为 date 类型`)
    }
  })

  await report.check('catRelationOp 用可反向的规则建立关系', async () => {
    const setting = await client.db.findOne('setting', { _id: 'relation' })
    const rules = (setting && Array.isArray(setting.rules) && setting.rules) || []
    // 只挑能算出反向称呼的规则：mirror，或 mapped 且给了对应性别的称呼
    const rule = rules.find((r) => r.inverse || r.inverse_male || r.inverse_female || r.inverse_any)
    if (!rule) {
      report.skip('catRelationOp 建立关系', 'setting:relation 没有可反向的规则')
      return
    }
    const res = await client.unionOp('catRelationOp', {
      op: 'add',
      source_id: catA._id,
      target_id: catB._id,
      relation_name: rule.name,
    })
    eq(res && res.result, true, '建立关系失败: ' + JSON.stringify(res).slice(0, 200))
    const source = await client.db.findOne('cat', { _id: catA._id })
    const target = await client.db.findOne('cat', { _id: catB._id })
    const gotSource = (source.relations || []).some((r) => String(r.cat_id) === String(catB._id))
    const gotTarget = (target.relations || []).some((r) => String(r.cat_id) === String(catA._id))
    eq(gotSource, true, '源猫缺少关系')
    eq(gotTarget, true, '目标猫缺少反向关系')
    return rule.name
  })

  await report.check('catRelationOp 拒绝未定义的关系名', async () => {
    const res = await client.unionOp('catRelationOp', {
      op: 'add',
      source_id: catA._id,
      target_id: catB._id,
      relation_name: '__不存在的称呼',
    })
    eq(res && res.result, false, '应被拒绝')
  })

  await report.check('catRelationOp 拒绝与自己建立关系', async () => {
    const res = await client.unionOp('catRelationOp', {
      op: 'add',
      source_id: catA._id,
      target_id: catA._id,
      relation_name: '朋友',
    })
    eq(res && res.result, false, '应被拒绝')
  })

  await report.check('updateFollowCats 关注 / 取关', async () => {
    const added = await client.unionOp('updateFollowCats', { updateCmd: 'add', catId: catA._id })
    eq(added, true, '关注失败')
    let user = await client.db.findOne('user', { openid: 'o_test_maopu_suite' })
    expect((user.followCats || []).includes(catA._id), 'followCats 未写入')
    await client.unionOp('updateFollowCats', { updateCmd: 'del', catId: catA._id })
    user = await client.db.findOne('user', { openid: 'o_test_maopu_suite' })
    expect(!(user.followCats || []).includes(catA._id), 'followCats 未移除')
  })

  await report.check('updateCatRating 汇总评分', async () => {
    await client.db.insert('rating', { cat_id: catA._id, r1: 5, r2: 4, r3: 3, r4: 2, r5: 1, __suite: SUITE_TAG })
    const res = await client.unionOp('updateCatRating', { cat_id: catA._id })
    expect(!res || !res.__platformError, '平台报错: ' + (res && res.__platformError))
    const latest = await client.db.findOne('cat', { _id: catA._id })
    truthy(latest.rating && latest.rating.count >= 1, 'rating 未写入: ' + JSON.stringify(latest.rating))
    return `count=${latest.rating.count} avg=${latest.rating.avgScore}`
  })

  await report.check('getCatStats 返回统计结构', async () => {
    const res = await client.unionOp('getCatStats')
    eq(res && res.success, true, 'success 应为 true')
    for (const key of ['basic', 'rates', 'gender', 'month', 'campus', 'colour', 'events']) {
      expect(res.data && key in res.data, '缺字段 ' + key)
    }
  })

  await report.check('getCatLocations 返回数组', async () => {
    const res = await client.unionOp('getCatLocations')
    eq(res && res.success, true, 'success 应为 true')
    isArray(res.data, 'data 应为数组')
    return res.data.length + ' 个定位点'
  })

  await report.check('getCatTrajectory 返回测试猫的轨迹', async () => {
    state.photo = await fixture.createPhoto(catA._id)
    await client.db.update('photo', { _id: state.photo._id }, { verified: true, latitude: 23.11, longitude: 113.31 })
    const res = await client.unionOp('getCatTrajectory', { cat_id: catA._id })
    eq(res && res.success, true, 'success 应为 true')
    isArray(res.data, 'data 应为数组')
    expect(res.data.length >= 1, '至少应有一条轨迹')
  })

  await report.check('updateCat delete 是软删', async () => {
    const res = await client.unionOp('updateCat', { cat_id: catB._id, action: 'delete' })
    eq(res && res.result, true, '删除失败')
    const latest = await client.db.findOne('cat', { _id: catB._id })
    eq(latest.deleted, 1, '应为软删 deleted=1')
    catB = null // 已软删，交给 fixture 清理
  })
}
