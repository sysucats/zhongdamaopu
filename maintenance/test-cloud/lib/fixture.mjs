// 测试数据准备与清理
//
// 原则：
//   1. 只用测试用户（TEST_OPENID），不碰真实用户。
//   2. 所有新建记录带 __suite 标记，收尾按标记删除；不做任何「清空集合」。
//   3. 前置数据缺失时给用例返回 null，让用例自己 skip，而不是让整轮崩掉。

import { TEST_OPENID } from './cloud.mjs'

export const SUITE_TAG = 'test-cloud-suite'

export function createFixture(client) {
  const state = { cats: [], photos: [], others: [] }

  async function ensureUser(manager = 99) {
    let user = await client.db.findOne('user', { openid: TEST_OPENID })
    if (!user) {
      await client.unionOp('userOp', { op: 'get' })
      user = await client.db.findOne('user', { openid: TEST_OPENID })
    }
    if (!user) throw new Error('测试用户创建失败（userOp.get 没返回记录）')
    if (user.manager !== manager) {
      await client.db.update('user', { openid: TEST_OPENID }, { manager })
      user = await client.db.findOne('user', { openid: TEST_OPENID })
    }
    return user
  }

  async function createCat(suffix = 'A') {
    const name = `__${SUITE_TAG}_猫${suffix}`
    const res = await client.unionOp('updateCat', {
      cat: {
        name,
        gender: '公',
        campus: '测试校区',
        area: '测试区域',
        colour: '测试花色',
        sterilized: 0,
        __suite: SUITE_TAG,
      },
    })
    const id = res && (res.insertedId || (res.result && res.result.insertedId))
    const cat = id
      ? await client.db.findOne('cat', { _id: id })
      : await client.db.findOne('cat', { name })
    if (!cat) throw new Error('建猫失败: ' + JSON.stringify(res).slice(0, 200))
    state.cats.push(cat._id)
    return cat
  }

  async function createPhoto(catId) {
    const doc = {
      cat_id: catId,
      photo_id: `test_photo_${Date.now()}`,
      verified: true,
      best: false,
      latitude: 23.1,
      longitude: 113.3,
      shooting_date: new Date().toISOString().slice(0, 10),
      photo_process_retry: 3, // 避免定时器把测试照片真的拉去压缩上传
      __suite: SUITE_TAG,
    }
    const id = await client.db.insert('photo', doc)
    state.photos.push(id)
    return Object.assign({ _id: id }, doc)
  }

  async function createBadgeDef() {
    const doc = { name: `__${SUITE_TAG}_徽章`, level: 'S', __suite: SUITE_TAG }
    const id = await client.db.insert('badge_def', doc)
    return Object.assign({ _id: id }, doc)
  }

  async function cleanup() {
    const removed = {}

    // badge 记录挂在 catId 上，本身没有 __suite 标记，直接按标记删不掉。
    // 先记下测试猫的 id，删完猫之后再清这些猫身上的徽章，
    // 否则会在 badge_rank 里留下指向已删猫的孤儿记录（前端渲染会因此报错）。
    let suiteCatIds = []
    try {
      const cats = await client.db.find('cat', { __suite: SUITE_TAG }, { limit: 200, projection: { _id: 1 } })
      suiteCatIds = cats.map((c) => c._id)
    } catch { /* 查不到就跳过徽章清理 */ }

    for (const collection of ['cat', 'photo', 'badge_def', 'comment', 'adoption', 'medical', 'vaccine', 'rating']) {
      try {
        removed[collection] = await client.db.remove(collection, { __suite: SUITE_TAG })
      } catch (err) {
        removed[collection] = 'ERR ' + (err && err.message)
      }
    }

    if (suiteCatIds.length) {
      try {
        removed.badge = await client.db.remove('badge', { catId: { $in: suiteCatIds } })
      } catch (err) {
        removed.badge = 'ERR ' + (err && err.message)
      }
    }

    // 这几类记录带的是测试 openid 而不是 __suite 标记，按标记删不掉。
    // 不补的话跑一轮测试生产库就多几条：测试用户、他触发的成就、
    // 他生成的兑换码、他提交的领养申请。
    for (const [collection, filter] of [
      ['user', { openid: TEST_OPENID }],
      ['achievement', { openid: TEST_OPENID }],
      ['badge_code', { genOpenid: TEST_OPENID }],
      ['adoption', { applicant_openid: TEST_OPENID }],
    ]) {
      try {
        const n = await client.db.remove(collection, filter)
        if (n) removed[collection] = (removed[collection] || 0) + n
      } catch (err) {
        removed[collection] = 'ERR ' + (err && err.message)
      }
    }

    try {
      await client.db.remove('session', { openid: TEST_OPENID })
    } catch { /* session 可能已被清理 */ }
    return removed
  }

  return { ensureUser, createCat, createPhoto, createBadgeDef, cleanup, state }
}
