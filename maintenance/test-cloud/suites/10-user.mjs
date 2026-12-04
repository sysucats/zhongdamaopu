// 用户与身份：注册、资料更新、权限、统计
import { expect, eq, includes, truthy } from '../lib/report.mjs'
import { TEST_OPENID } from '../lib/cloud.mjs'

export const name = '10 用户与身份'

export async function run({ client, fixture, report }) {
  let user = null

  await report.check('userOp.get 能创建/返回测试用户', async () => {
    user = await client.unionOp('userOp', { op: 'get' })
    truthy(user && user.openid === TEST_OPENID, '返回的 openid 不对: ' + JSON.stringify(user))
    return user._id
  })

  await report.check('重复 get 返回同一条记录', async () => {
    const again = await client.unionOp('userOp', { op: 'get' })
    eq(again._id, user._id, '_id 应保持一致')
  })

  await report.check('提权为管理员（测试前置）', async () => {
    user = await fixture.ensureUser(99)
    eq(user.manager, 99, 'manager 应为 99')
  })

  await report.check('userOp.update 能改昵称', async () => {
    const nick = '__测试昵称_' + Date.now().toString().slice(-6)
    const res = await client.unionOp('userOp', {
      op: 'update',
      user: { userInfo: { nickName: nick, avatarUrl: '' } },
    })
    truthy(res, 'update 应返回结果')
    const latest = await client.db.findOne('user', { openid: TEST_OPENID })
    eq(latest.userInfo && latest.userInfo.nickName, nick, '昵称未落库')
    return nick
  })

  await report.check('userOp.list 返回数组', async () => {
    const res = await client.unionOp('userOp', { op: 'list', keyword: '' })
    expect(res && Array.isArray(res.result), 'result 应为数组: ' + JSON.stringify(res).slice(0, 200))
    return res.result.length + ' 人'
  })

  await report.check('userOp.updateRole 不能改自己等级', async () => {
    const res = await client.unionOp('userOp', { op: 'updateRole', user: { manager: 0 } })
    eq(res && res.ok, false, '应被拒绝')
    includes(res && res.errMsg, 'your own', '错误信息')
  })

  await report.check('userOp.updateRole 能改别人的等级', async () => {
    const other = '__test_target_' + Date.now()
    await client.db.insert('user', { _id: 'wx_' + other, openid: other, manager: 0 })
    const res = await client.unionOp('userOp', { op: 'updateRole', user: { manager: 1, openid: other } })
    expect(res && (res.n >= 1 || res.ok === 1), '应更新成功: ' + JSON.stringify(res))
    const latest = await client.db.findOne('user', { openid: other })
    eq(latest.manager, 1, '目标用户等级未更新')
    await client.db.remove('user', { openid: other })
  })

  await report.check('isManager 分级判断', async () => {
    const two = await client.unionOp('isManager', { req: 2 })
    const hundred = await client.unionOp('isManager', { req: 100 })
    eq(two, true, 'req=2 应为 true')
    eq(hundred, false, 'req=100 应为 false')
  })

  await report.check('getUserStats 字段齐全', async () => {
    const res = await client.unionOp('getUserStats')
    for (const key of ['numUserPhotos', 'numUserComments', 'numUserLiked', 'numCats']) {
      expect(key in res, '缺字段 ' + key)
    }
    return `${res.numUserPhotos} 图 / ${res.numUserComments} 评`
  })
}
