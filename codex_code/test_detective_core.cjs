// 猫谱侦探纯逻辑验收（detectiveCore.js）
'use strict'

const assert = require('assert')
const path = require('path')
const { createRunner } = require('./helpers/harness.cjs')
const core = require('../functionsCloud/unionOp/detectiveCore.js')

const r = createRunner('detective core')

function poolItem(id, campus, area, colour, gender, extra) {
  return Object.assign({
    id,
    name: '猫' + id,
    names: ['猫' + id],
    campus,
    fields: {
      campus: core.normalizeValue('campus', campus),
      area: core.normalizeValue('area', area),
      colour: core.normalizeValue('colour', colour),
      gender: core.normalizeValue('gender', gender),
    },
    avatarPath: 'https://x.myqcloud.com/a/' + id + '.jpg',
    photoPath: 'https://x.myqcloud.com/a/' + id + '.jpg',
    characteristics: '',
    habit: '',
    tutorial: '',
  }, extra || {})
}

r.test('字段归一化：去空白、性别枚举、空值不当作相同', () => {
  assert.strictEqual(core.normalizeValue('area', '  图书馆\u3000 '), '图书馆')
  assert.strictEqual(core.normalizeValue('gender', '公猫'), '公')
  assert.strictEqual(core.normalizeValue('gender', 'female'), '母')
  assert.strictEqual(core.normalizeValue('gender', '未知'), '')
  assert.strictEqual(core.normalizeValue('colour', '   '), '')
  assert.strictEqual(core.normalizeValue('area', null), '')
})

r.test('出题确定性与隔离：同校同日一致，不同日/不同校种子不同', () => {
  const pool = []
  const areas = ['食堂', '图书馆', '宿舍', '球场', '湖边']
  const colours = ['橘猫', '狸花', '白猫', '黑猫']
  const genders = ['公', '母']
  let n = 0
  for (const a of areas) for (const c of colours) {
    pool.push(poolItem('cat' + (++n), '南校园', a, c, genders[n % 2]))
  }
  const d1 = core.selectDaily(pool, '2026-12-24')
  const d1b = core.selectDaily(pool.slice().reverse(), '2026-12-24')
  assert.strictEqual(d1.insufficient, false)
  assert.strictEqual(d1.answerId, d1b.answerId)
  assert.deepStrictEqual(d1.candidates.map((c) => c.id), d1b.candidates.map((c) => c.id))
  assert.ok(d1.candidates.length >= 2)
  assert.ok(d1.candidates.every((c) => c.campus === '南校园'))
  // 全校只有一个校区时省略校区提示
  assert.strictEqual(d1.campus, '')
  assert.ok(d1.fields.length >= 1)
  // 答案的档案组合在候选里最多 3 只
  const key = d1.fields.map((f) => core.candidateById(d1, d1.answerId).fields[f]).join('|')
  const same = d1.candidates.filter((c) => d1.fields.map((f) => c.fields[f]).join('|') === key)
  assert.ok(same.length <= core.MAX_SAME_PROFILE, 'answer profile group=' + same.length)
  // 每天答案可不同（跨多天至少出现两种答案）
  const answers = new Set()
  for (let i = 0; i < 12; i++) {
    answers.add(core.selectDaily(pool, core.addDaysKey('2026-12-24', i)).answerId)
  }
  assert.ok(answers.size > 1)
})

r.test('出题池：少于 2 只 / 同档案超过 3 只 → 今日题库不足', () => {
  assert.strictEqual(core.selectDaily([poolItem('a', '南校园', '食堂', '橘猫', '公')], 's', '2026-12-24').insufficient, true)
  const four = ['a', 'b', 'c', 'd'].map((id) => poolItem(id, '南校园', '食堂', '橘猫', '公'))
  assert.strictEqual(core.selectDaily(four, 's', '2026-12-24').insufficient, true)
  const three = ['a', 'b', 'c'].map((id) => poolItem(id, '南校园', '食堂', '橘猫', '公'))
  assert.strictEqual(core.selectDaily(three, 's', '2026-12-24').insufficient, true)
  const mixed = three.concat([poolItem('d', '南校园', '图书馆', '白猫', '母')])
  const picked = core.selectDaily(mixed, 's', '2026-12-24')
  assert.strictEqual(picked.insufficient, false)
  assert.deepStrictEqual(picked.candidates.map((c) => c.id).sort(), ['a', 'b', 'c', 'd'])
  assert.ok(['a', 'b', 'c', 'd'].includes(picked.answerId))
})

r.test('出题池：字段缺失时退到资料完整子集 / 少启字段，无区分度字段不启用', () => {
  const pool = [
    poolItem('a', '南校园', '食堂', '橘猫', '公'),
    poolItem('b', '南校园', '图书馆', '橘猫', '公'),
    poolItem('c', '南校园', '图书馆', '', '公'), // colour 缺失
    poolItem('d', '南校园', '', '', '母'), // area/colour 缺失
  ]
  const picked = core.selectDaily(pool, 's', '2026-12-24')
  assert.strictEqual(picked.insufficient, false)
  // 完整三字段子集 a/b 都只有性别=公 → 无区分度，退到 area（都有值且有区分）
  assert.deepStrictEqual(picked.fields, ['area'])
  assert.deepStrictEqual(picked.candidates.map((c) => c.id).sort(), ['a', 'b'])
  const campusOnly = [
    poolItem('a', '南校园', '食堂', '橘猫', '公'),
    poolItem('b', '南校园', '食堂', '橘猫', '公'),
  ]
  const none = core.selectDaily(campusOnly, 's', '2026-12-24')
  assert.strictEqual(none.insufficient, true)
})

r.test('出题范围：全校所有校区同一池子，不按校区拆题，也不下发校区', () => {
  const make = (id, campus, area, colour, gender) => poolItem(id, campus, area, colour, gender)
  const multi = [
    make('n1', '南校园', '食堂', '橘猫', '公'),
    make('n2', '南校园', '图书馆', '白猫', '母'),
    make('n3', '南校园', '教学楼', '狸花', '公'),
    make('b1', '北校园', '食堂', '橘猫', '母'),
    make('b2', '北校园', '图书馆', '白猫', '公'),
    make('e1', '东校园', '宿舍', '三花', '母'),
  ]
  const seen = new Set()
  for (let i = 0; i < 6; i++) {
    const d = core.selectDaily(multi, core.addDaysKey('2026-12-24', i))
    assert.strictEqual(d.insufficient, false)
    assert.strictEqual(d.campus, '')
    assert.ok(d.fields.includes('campus'), '多校区时启用以校区作比较维度')
    assert.strictEqual(d.fields[0], 'campus')
    assert.strictEqual(d.candidates.length, multi.length)
    d.candidates.forEach((c) => {
      assert.ok(c.fields.campus)
      seen.add(c.campus)
    })
  }
  assert.deepStrictEqual(Array.from(seen).sort(), ['东校园', '北校园', '南校园'])
  const ans = core.selectDaily(multi, '2026-12-24')
  assert.ok(ans.answerId)
  // 只有一个校区时不启用校区维度（不浪费一列）
  const single = core.selectDaily([
    poolItem('s1', '南校园', '食堂', '橘猫', '公'),
    poolItem('s2', '南校园', '图书馆', '白猫', '母'),
  ], '2026-12-24')
  assert.strictEqual(single.insufficient, false)
  assert.strictEqual(single.fields.includes('campus'), false)
  // 猫缺校区资料时退回不带校区的层级，仍能出题
  const noCampus = [
    poolItem('x1', '', '食堂', '橘猫', '公'),
    poolItem('x2', '', '图书馆', '白猫', '母'),
  ]
  const nc = core.selectDaily(noCampus, '2026-12-24')
  assert.strictEqual(nc.insufficient, false)
  assert.deepStrictEqual(nc.fields, ['area', 'colour', 'gender'])
})

r.test('自动排除：按题库示例（大橘 ××✓ / 花花 ✓×✓）逐轮重算', () => {
  const candidates = [
    poolItem('daju', '南校园', '食堂', '橘猫', '公', { name: '大橘' }),
    poolItem('huahua', '南校园', '图书馆', '三花', '公', { name: '花花' }),
    poolItem('naigai', '南校园', '图书馆', '白猫', '公', { name: '奶盖' }),
    poolItem('xiaoxue', '南校园', '图书馆', '白猫', '母', { name: '小雪' }),
    poolItem('tangyuan', '南校园', '图书馆', '白猫', '公', { name: '汤圆' }),
  ]
  const daily = { fields: ['area', 'colour', 'gender'], answerId: 'naigai', candidates }
  const daju = core.candidateById(daily, 'daju')
  const g1 = { catId: 'daju', feedback: core.feedbackOf(daju.fields, core.candidateById(daily, 'naigai').fields, daily.fields) }
  assert.deepStrictEqual(g1.feedback, { area: false, colour: false, gender: true })
  let rem = core.remainingCandidates(daily, [g1]).map((c) => c.id)
  assert.deepStrictEqual(rem.sort(), ['huahua', 'naigai', 'tangyuan'])
  assert.ok(!rem.includes('xiaoxue'), '母猫小雪在第一次排除后已不可选')

  const huahua = core.candidateById(daily, 'huahua')
  const g2 = { catId: 'huahua', feedback: core.feedbackOf(huahua.fields, core.candidateById(daily, 'naigai').fields, daily.fields) }
  assert.deepStrictEqual(g2.feedback, { area: true, colour: false, gender: true })
  rem = core.remainingCandidates(daily, [g1, g2]).map((c) => c.id)
  assert.deepStrictEqual(rem.sort(), ['naigai', 'tangyuan'])
})

r.test('属性全同但 ID 不同：反馈全绿仍未破案，候选保留答案', () => {
  const candidates = [
    poolItem('ans', '南校园', '图书馆', '白猫', '公'),
    poolItem('twin', '南校园', '图书馆', '白猫', '公', { name: '双胞胎' }),
  ]
  const daily = { fields: ['area', 'colour', 'gender'], answerId: 'ans', candidates }
  const twin = core.candidateById(daily, 'twin')
  const fb = core.feedbackOf(twin.fields, core.candidateById(daily, 'ans').fields, daily.fields)
  assert.deepStrictEqual(fb, { area: true, colour: true, gender: true })
  assert.notStrictEqual('twin', daily.answerId)
  const rem = core.remainingCandidates(daily, [{ catId: 'twin', feedback: fb }]).map((c) => c.id)
  assert.deepStrictEqual(rem, ['ans'])
})

r.test('日界线：按学校时区 00:00 切换，23:59:59.999 仍算当天', () => {
  const tz = 'Asia/Shanghai'
  const before = new Date('2026-12-24T15:59:59.999Z') // 北京 23:59:59.999
  const after = new Date('2026-12-24T16:00:00.000Z') // 北京次日 00:00
  assert.strictEqual(core.dayKeyOf(before, tz), '2026-12-24')
  assert.strictEqual(core.dayKeyOf(after, tz), '2026-12-25')
  assert.strictEqual(core.dayKeyOf(before, 'America/Los_Angeles'), '2026-12-24')
  assert.strictEqual(core.dayKeyOf(after, 'America/Los_Angeles'), '2026-12-24')
  assert.strictEqual(core.addDaysKey('2026-12-31', 1), '2027-01-01')
  assert.strictEqual(core.dateLabelOf('2026-12-24'), '12月24日')
})

r.test('破案时刻显示：学校时区 24 小时制 HH:mm:ss（保留毫秒不影响显示）', () => {
  const tz = 'Asia/Shanghai'
  const t1 = Date.parse('2026-12-24T15:58:00.000Z') // 23:58:00
  const t2 = Date.parse('2026-12-23T16:02:00.000Z') // 次日 00:02:00
  assert.strictEqual(core.formatClock(t1, tz), '23:58:00')
  assert.strictEqual(core.formatClock(t2, tz), '00:02:00')
  assert.strictEqual(core.formatClock(t1 + 999, tz), '23:58:00')
})

r.test('排行案例：甲 2 步 / 乙 3 步 00:02 / 丙 3 步 09:12 → 甲、乙、丙', () => {
  const tz = 'Asia/Shanghai'
  const day = '2026-12-24'
  const mk = (id, openid, steps, iso, status) => ({
    _id: id, openid, nickname: openid, status: status || 'solved', steps,
    solvedAt: iso ? new Date(iso) : null,
  })
  const runs = [
    mk('r_bing', '丙', 3, '2026-12-24T01:12:00.000Z'), // 09:12
    mk('r_jia', '甲', 2, '2026-12-24T15:58:00.000Z'), // 23:58
    mk('r_yi', '乙', 3, '2026-12-23T16:02:00.000Z'), // 00:02 (用绝对时刻比较，只要同一天 key)
    mk('r_fail', '丁', 6, null, 'failed'),
  ]
  const board = core.buildLeaderboard(runs, '乙', tz)
  assert.deepStrictEqual(board.list.map((x) => [x.rank, x.nickname, x.steps, x.timeLabel]), [
    [1, '甲', 2, '23:58:00'],
    [2, '乙', 3, '00:02:00'],
    [3, '丙', 3, '09:12:00'],
  ])
  assert.strictEqual(board.list.every((x) => !('openid' in x)), true)
  assert.strictEqual(board.mine.rank, 2)
  assert.strictEqual(board.mine.state, 'ranked')
  assert.strictEqual(board.participants, 4)
  assert.strictEqual(board.solved, 3)
  assert.strictEqual(board.solveRate, 3 / 4)
  assert.strictEqual(Math.round(board.avgSteps * 100) / 100, 2.67)
})

r.test('排行边界：同毫秒按 _id 稳定、失败不上榜、第 51 名榜外、空榜统计为 null', () => {
  const tz = 'Asia/Shanghai'
  const same = new Date('2026-12-24T05:00:00.000Z')
  const tie = [
    { _id: 'run_b', openid: 'u2', nickname: '', status: 'solved', steps: 1, solvedAt: same },
    { _id: 'run_a', openid: 'u1', nickname: '阿一', status: 'solved', steps: 1, solvedAt: same },
  ]
  const b1 = core.buildLeaderboard(tie, 'u2', tz)
  assert.deepStrictEqual(b1.list.map((x) => x.nickname), ['阿一', '猫友u2'])
  assert.strictEqual(b1.list[1].isMe, true)

  const many = []
  for (let i = 0; i < 50; i++) {
    many.push({
      _id: 's' + String(i).padStart(3, '0'), openid: 'u' + i, nickname: '用户' + i,
      status: 'solved', steps: 1, solvedAt: new Date(same.getTime() + i),
    })
  }
  many.push({ _id: 's999', openid: 'me', nickname: '我', status: 'solved', steps: 2, solvedAt: new Date(same.getTime() + 1000) })
  many.push({ _id: 'f001', openid: 'failer', nickname: '没破案', status: 'failed', steps: 6, solvedAt: null })
  const b2 = core.buildLeaderboard(many, 'me', tz)
  assert.strictEqual(b2.list.length, 50)
  assert.strictEqual(b2.list.some((x) => x.nickname === '没破案'), false)
  assert.strictEqual(b2.mine.rank, 51)
  assert.strictEqual(b2.mine.state, 'out_of_top50')
  assert.strictEqual(b2.mine.inTop50, false)
  assert.strictEqual(b2.participants, 52)
  assert.strictEqual(b2.solved, 51)

  const failedMine = core.buildLeaderboard([{ _id: 'f1', openid: 'me', status: 'failed', steps: 6, solvedAt: null }], 'me', tz)
  assert.strictEqual(failedMine.mine.state, 'failed')
  assert.strictEqual(failedMine.mine.rank, null)
  assert.strictEqual(failedMine.list.length, 0)
  const empty = core.buildLeaderboard([], null, tz)
  assert.strictEqual(empty.participants, 0)
  assert.strictEqual(empty.solveRate, null)
  assert.strictEqual(empty.avgSteps, null)
})

r.test('个人累计与连续天数：今天未结束保留截至昨天，今天失败归零', () => {
  const today = '2026-12-24'
  const mkRun = (dayKey, status) => ({ dayKey, status, guesses: [{ catId: 'x', feedback: {} }] })
  // 12-22、12-23 连续破案，今天还没开始 → 连续 2 天
  const runs = [mkRun('2026-12-20', 'failed'), mkRun('2026-12-22', 'solved'), mkRun('2026-12-23', 'solved')]
  let p = core.computePersonal(runs, today)
  assert.strictEqual(p.participationDays, 3)
  assert.strictEqual(p.solvedDays, 2)
  assert.strictEqual(p.streakDays, 2)
  // 今天进行中未破案 → 仍保留 2
  assert.strictEqual(core.computePersonal(runs.concat([mkRun(today, 'playing')]), today).streakDays, 2)
  // 今天破案 → 3
  assert.strictEqual(core.computePersonal(runs.concat([mkRun(today, 'solved')]), today).streakDays, 3)
  // 今天失败 → 归零
  assert.strictEqual(core.computePersonal(runs.concat([mkRun(today, 'failed')]), today).streakDays, 0)
  // 重复进入不计：run 只有提交才存在；无 guesses 的脏记录不计参与
  const dirty = runs.concat([{ dayKey: '2026-12-21', status: 'playing', guesses: [] }])
  assert.strictEqual(core.computePersonal(dirty, today).participationDays, 3)
})

r.test('排名排序函数：步数 → solvedAt 毫秒 → _id', () => {
  const arr = [
    { _id: 'b', steps: 2, solvedAt: new Date(200), status: 'solved' },
    { _id: 'a', steps: 2, solvedAt: new Date(100), status: 'solved' },
    { _id: 'c', steps: 1, solvedAt: new Date(300), status: 'solved' },
    { _id: 'd', steps: 6, solvedAt: null, status: 'failed' },
  ]
  assert.deepStrictEqual(core.sortSolved(arr).map((x) => x._id), ['c', 'a', 'b'])
  assert.strictEqual(core.RANK_RULE_TEXT, '步数越少越靠前，同步数先破案者优先')
})

r.test('领养维度：adopt 归一化（0 未领养 / 1 已领养 / 2 寻找领养中），有区分度时参与比较', () => {
  assert.strictEqual(core.normalizeValue('adopt', 0), '未领养')
  assert.strictEqual(core.normalizeValue('adopt', 1), '已领养')
  assert.strictEqual(core.normalizeValue('adopt', 2), '寻找领养中')
  assert.strictEqual(core.normalizeValue('adopt', '2'), '寻找领养中')
  assert.strictEqual(core.normalizeValue('adopt', '未领养'), '未领养')
  assert.strictEqual(core.normalizeValue('adopt', undefined), '')
  assert.strictEqual(core.normalizeValue('adopt', 9), '')

  const withAdopt = (id, area, adopt) => poolItem(id, '南校园', area, '橘猫', '公', {
    fields: {
      area: core.normalizeValue('area', area),
      colour: core.normalizeValue('colour', '橘猫'),
      gender: core.normalizeValue('gender', '公'),
      adopt: core.normalizeValue('adopt', adopt),
    },
  })
  // 区域与领养状态都有区分度 → 两个维度都启用
  const mixed = [withAdopt('a', '食堂', 0), withAdopt('b', '图书馆', 0), withAdopt('c', '食堂', 0), withAdopt('d', '图书馆', 2)]
  const d1 = core.selectDaily(mixed, '2026-12-24')
  assert.strictEqual(d1.insufficient, false)
  assert.deepStrictEqual(d1.fields, ['area', 'adopt'])
  const ans = core.candidateById(d1, d1.answerId)
  const other = d1.candidates.find((c) => c.id !== ans.id)
  const fb = core.feedbackOf(other.fields, ans.fields, d1.fields)
  assert.strictEqual(Object.keys(fb).sort().join(), 'adopt,area')
  assert.ok(d1.candidates.every((c) => c.fields.adopt === '未领养' || c.fields.adopt === '寻找领养中'))

  // 其他维度无区分度时只剩领养维度
  const onlyAdopt = [withAdopt('x1', '食堂', 0), withAdopt('x2', '食堂', 0), withAdopt('x3', '食堂', 2), withAdopt('x4', '食堂', 2)]
  const d2 = core.selectDaily(onlyAdopt, '2026-12-24')
  assert.strictEqual(d2.insufficient, false)
  assert.deepStrictEqual(d2.fields, ['adopt'])
  // 全部同领养状态（且其他维度都同）→ 无区分度，题库不足
  const flat = [withAdopt('y1', '食堂', 0), withAdopt('y2', '食堂', 0)]
  assert.strictEqual(core.selectDaily(flat, '2026-12-24').insufficient, true)
})

r.test('反馈揭示：对上的属性直接揭示，错的随机揭示一条，其余未知', () => {
  const fields = ['area', 'colour', 'gender', 'adopt']
  const answer = { area: '食堂', colour: '橘猫', gender: '公', adopt: '未领养' }
  const guess = { area: '食堂', colour: '白猫', gender: '母', adopt: '未领养' }
  for (let i = 0; i < 20; i++) {
    const fb = core.revealFeedback(guess, answer, fields, 'seed-' + i)
    assert.strictEqual(fb.area, true)
    assert.strictEqual(fb.adopt, true)
    const wrongKeys = ['colour', 'gender'].filter((k) => fb[k] === false)
    assert.strictEqual(wrongKeys.length, 1)
    const other = wrongKeys[0] === 'colour' ? 'gender' : 'colour'
    assert.ok(!Object.prototype.hasOwnProperty.call(fb, other))
  }
  // 全部属性相同：完整全绿
  assert.deepStrictEqual(core.revealFeedback(guess, guess, fields, 'x'), {
    area: true, colour: true, gender: true, adopt: true,
  })
})

r.test('历史标记：前面揭示过的线索在后续猜测中不再显示问号', () => {
  const mk = (id, area, colour, gender) => ({ id, fields: { area, colour, gender } })
  const daily = {
    fields: ['area', 'colour', 'gender'],
    candidates: [
      mk('g1', '食堂', '白猫', '母'),
      mk('g2', '图书馆', '白猫', '母'),
      mk('g3', '食堂', '橘猫', '母'),
      mk('g4', '图书馆', '狸花', '公'),
    ],
  }
  const guesses = [
    // 第 1 行：区域 ✓、性别 ✓，花色揭示 白猫 ×（答案区域=食堂、性别=母，且不是白猫）
    { catId: 'g1', feedback: { area: true, colour: false, gender: true } },
    // 第 2 行：区域与已知答案不同 → ×；白猫是已揭示错误的花色 → ×；性别按已确认的母 → ✓
    { catId: 'g2', feedback: { area: false } },
    // 第 3 行：三项均与答案一致，直接全部揭示 ✓（其中花色确认答案=橘猫）
    { catId: 'g3', feedback: { area: true, colour: true, gender: true } },
    // 第 4 行：区域、花色都已有确认值 → ×；性别新揭示错误 → ×
    { catId: 'g4', feedback: { gender: false } },
  ]
  const rows = core.historyMarks(daily, guesses).map((marks) => marks.map((m) => m.state))
  assert.deepStrictEqual(rows, [
    ['ok', 'wrong', 'ok'],
    ['wrong', 'wrong', 'ok'],
    ['ok', 'ok', 'ok'],
    ['wrong', 'wrong', 'wrong'],
  ])
})

const failed = r.report()
process.exit(failed ? 1 : 0)
