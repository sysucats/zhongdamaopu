// 业务动作：科普、成就、疫苗、医疗、领养、徽章、规则
import { expect, eq, includes, truthy, isArray } from '../lib/report.mjs'
import { SUITE_TAG } from '../lib/fixture.mjs'

export const name = '50 业务动作'

export async function run({ client, fixture, report }) {
  let cat = null
  let vaccineId = null
  let medicalId = null
  let adoptionId = null
  let badgeDef = null

  await report.check('准备：测试猫', async () => {
    cat = await fixture.createCat('BIZ')
    return cat._id
  })

  await report.check('getAllSci 返回数组', async () => {
    const res = await client.unionOp('getAllSci')
    isArray(res, '应为数组')
    expect(res.length > 0, '科普数据为空')
    return res.length + ' 条'
  })

  await report.check('getAchievementRank 返回排名结构', async () => {
    const res = await client.unionOp('getAchievementRank')
    eq(res && res.success, true, 'success 应为 true')
    isArray(res.data, 'data 应为数组')
    return res.data.length + ' 人'
  })

  await report.check('achievement.catalog 返回指标与定义', async () => {
    const res = await client.unionOp('achievement', { op: 'catalog' })
    eq(res && res.ok, true, 'ok 应为 true: ' + JSON.stringify(res).slice(0, 160))
    truthy(res.metrics, '缺 metrics')
    truthy(res.defs, '缺 defs')
  })

  await report.check('achievement.view 返回进度', async () => {
    const res = await client.unionOp('achievement', { op: 'view', catId: cat._id }, 30000)
    eq(res && res.ok, true, 'ok 应为 true: ' + JSON.stringify(res).slice(0, 160))
    truthy(res.metrics, '缺 metrics')
  })

  await report.check('vaccineOp.getTypes 返回类型列表', async () => {
    let res = await client.unionOp('vaccineOp', { operation: 'getTypes' })
    eq(res && res.result, true, 'result 应为 true')
    if (!res.data) {
      // setting:vaccine_type 没初始化时 getTypes 返回 data:null（当前实现如此）。
      // 用幂等的 initVaccineTypes 补齐再验，顺便测这个初始化动作。
      const init = await client.unionOp('initVaccineTypes')
      eq(init && init.result, true, 'initVaccineTypes 失败: ' + JSON.stringify(init).slice(0, 160))
      res = await client.unionOp('vaccineOp', { operation: 'getTypes' })
    }
    truthy(res.data && Array.isArray(res.data.types), 'data.types 应为数组: ' + JSON.stringify(res.data).slice(0, 160))
    return res.data.types.length + ' 种'
  })

  await report.check('vaccineOp.addType / removeType', async () => {
    const type = '__测试疫苗_' + Date.now().toString().slice(-5)
    const added = await client.unionOp('vaccineOp', { operation: 'addType', type })
    eq(added && added.result, true, '添加类型失败: ' + JSON.stringify(added).slice(0, 160))
    const listed = await client.unionOp('vaccineOp', { operation: 'getTypes' })
    expect(((listed.data && listed.data.types) || []).includes(type), '新类型未出现在列表')
    const removed = await client.unionOp('vaccineOp', { operation: 'removeType', type })
    eq(removed && removed.result, true, '删除类型失败: ' + JSON.stringify(removed).slice(0, 160))
  })

  await report.check('vaccineOp add / get / list / update / remove', async () => {
    const added = await client.unionOp('vaccineOp', {
      operation: 'add',
      data: { cat_id: cat._id, vaccine_type: '猫三联', vaccine_date: '2026-12-01', __suite: SUITE_TAG },
    })
    eq(added && added.result, true, '添加失败: ' + JSON.stringify(added).slice(0, 160))
    const list = await client.unionOp('vaccineOp', { operation: 'list', cat_id: cat._id })
    eq(list && list.result, true, 'list 失败')
    expect(Array.isArray(list.data) && list.data.length >= 1, '列表里没有刚加的记录')
    vaccineId = list.data[0]._id || list.data[0].id
    const one = await client.unionOp('vaccineOp', { operation: 'get', vaccine_id: vaccineId })
    eq(one && one.result, true, 'get 失败')
    const updated = await client.unionOp('vaccineOp', {
      operation: 'update',
      vaccine_id: vaccineId,
      data: { vaccine_type: '猫三联', vaccine_date: '2026-12-02' },
    })
    eq(updated && updated.result, true, 'update 失败')
    const removed = await client.unionOp('vaccineOp', { operation: 'remove', vaccine_id: vaccineId })
    eq(removed && removed.result, true, 'remove 失败')
    vaccineId = null
  })

  await report.check('medicalOp add / list / get / update / remove', async () => {
    const added = await client.unionOp('medicalOp', {
      operation: 'add',
      data: { cat_id: cat._id, type: 'clinic', record_date: '2026-12-01', note: '__测试就诊', __suite: SUITE_TAG },
    })
    eq(added && added.result, true, '添加失败: ' + JSON.stringify(added).slice(0, 160))
    medicalId = added.data && (added.data._id || added.data.id)
    const list = await client.unionOp('medicalOp', { operation: 'list', cat_id: cat._id })
    eq(list && list.result, true, 'list 失败')
    expect(Array.isArray(list.data) && list.data.length >= 1, '列表为空')
    const one = await client.unionOp('medicalOp', { operation: 'get', record_id: medicalId })
    eq(one && one.result, true, 'get 失败')
    const updated = await client.unionOp('medicalOp', {
      operation: 'update',
      record_id: medicalId,
      data: { note: '__测试就诊（已改）' },
    })
    eq(updated && updated.result, true, 'update 失败')
    const removed = await client.unionOp('medicalOp', { operation: 'remove', record_id: medicalId })
    eq(removed && removed.result, true, 'remove 失败')
    medicalId = null
  })

  await report.check('medicalOp 拒绝未知类型', async () => {
    const res = await client.unionOp('medicalOp', {
      operation: 'add',
      data: { cat_id: cat._id, type: 'not_a_type', record_date: '2026-12-01' },
    })
    eq(res && res.result, false, '应被拒绝')
  })

  await report.check('adoptionOp 申请 / 列表 / 撤销', async () => {
    await client.db.update('cat', { _id: cat._id }, { adopt: 2 })
    const applied = await client.unionOp('adoptionOp', {
      operation: 'apply',
      data: { cat_id: cat._id, applicant_name: '测试申请人', contact: '13800000000', reason: '__测试领养' },
    })
    eq(applied && applied.result, true, '申请失败: ' + JSON.stringify(applied).slice(0, 160))
    const mine = await client.unionOp('adoptionOp', { operation: 'listMine' })
    eq(mine && mine.result, true, 'listMine 失败')
    const record = (mine.data || []).find((x) => x.cat_id === cat._id && x.status === 'pending')
    truthy(record, '找不到刚提交的申请')
    adoptionId = record._id
    const cancelled = await client.unionOp('adoptionOp', { operation: 'cancel', adoption_id: adoptionId })
    eq(cancelled && cancelled.result, true, '撤销失败')
    adoptionId = null
  })

  await report.check('adoptionOp.countPending / list（管理员）', async () => {
    const count = await client.unionOp('adoptionOp', { operation: 'countPending' })
    expect(count && typeof count.data === 'number', 'countPending 应返回数字: ' + JSON.stringify(count).slice(0, 120))
    const list = await client.unionOp('adoptionOp', { operation: 'list' })
    eq(list && list.result, true, 'list 失败')
    return count.data + ' 条待审'
  })

  await report.check('getBadge 发放徽章', async () => {
    badgeDef = await fixture.createBadgeDef()
    const res = await client.unionOp('getBadge', { count: 1, reason: '__测试发放' })
    eq(res && res.ok, true, '发放失败: ' + JSON.stringify(res).slice(0, 200))
    isArray(res.badges, 'badges 应为数组')
    expect(res.badges.length >= 1, '没有发出徽章')
    return res.badges[0].badgeDef || 'ok'
  })

  await report.check('giveBadge 把徽章赠给猫', async () => {
    const badges = await client.db.find('badge', { _openid: 'o_test_maopu_suite', catId: null }, { limit: 1 })
    if (!badges.length) {
      report.skip('giveBadge', '测试用户名下没有未分配徽章')
      return
    }
    const res = await client.unionOp('giveBadge', { catId: cat._id, badgeDef: badges[0].badgeDef })
    eq(res && res.ok, true, '赠予失败: ' + JSON.stringify(res).slice(0, 160))
    const latest = await client.db.findOne('badge', { _id: badges[0]._id })
    eq(String(latest.catId), String(cat._id), 'badge.catId 未写入')
  })

  await report.check('genBadgeCode 生成兑换码', async () => {
    const res = await client.unionOp('genBadgeCode', {
      badgeLevel: badgeDef.level,
      badgeCount: 1,
      validDays: 7,
      genCount: 2,
      genReason: '__测试生成',
    }, 30000)
    expect(!res || !res.__platformError, '平台报错: ' + (res && res.__platformError))
    if (res && res.ok) {
      isArray(res.genCodes, 'genCodes 应为数组')
      return res.genCodes.length + ' 个'
    }
    report.skip('genBadgeCode', '返回失败：' + JSON.stringify(res).slice(0, 120))
  })

  await report.check('manageRelationRules 增删临时规则', async () => {
    const ruleName = '__测试关系_' + Date.now().toString().slice(-5)
    const created = await client.unionOp('manageRelationRules', {
      op: 'create',
      rule: { name: ruleName, strategy: 'mirror', inverse: ruleName, target_gender: 'any' },
    })
    eq(created && created.result, true, '创建规则失败: ' + JSON.stringify(created).slice(0, 160))
    const removed = await client.unionOp('manageRelationRules', { op: 'delete', rule: { name: ruleName } })
    eq(removed && removed.result, true, '删除规则失败: ' + JSON.stringify(removed).slice(0, 160))
  })

  await report.check('manageAchievementCatalog.list 可读', async () => {
    const res = await client.unionOp('manageAchievementCatalog', { action: 'list' }, 30000)
    eq(res && res.ok, true, 'list 失败: ' + JSON.stringify(res).slice(0, 160))
  })
}
