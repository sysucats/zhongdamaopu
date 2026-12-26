// detectiveOp 集成测试：用内存数据库模拟 ctx.cloud.db，逐项验证任务书第 5/6/7 节
// 运行：node codex_code/test_detective_op.cjs
'use strict'

const assert = require('assert')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const { createFakeDb } = require('./helpers/fakeDb.cjs')
const { createRunner } = require('./helpers/harness.cjs')
const core = require(path.join(ROOT, 'functionsCloud/unionOp/detectiveCore.js'))
const op = require(path.join(ROOT, 'functionsCloud/unionOp/detectiveOp.js'))

const TZ = 'Asia/Shanghai'
const r = createRunner('detective op')

// ---------- 夹具 ----------

function catDoc(id, o) {
  return Object.assign({
    _id: id, name: '', nickname: '', campus: '南校园', area: '', colour: '', gender: '',
    characteristics: '', habit: '', tutorial: '',
  }, o || {})
}

function photoDoc(id) {
  return {
    _id: 'p_' + id, cat_id: id, verified: true, best: 0,
    photo_compressed: 'cloud://env/c_' + id + '.jpg',
    photo_id: 'cloud://env/p_' + id + '.jpg',
  }
}

function mkDb(cats, extra) {
  return createFakeDb(Object.assign({
    cat: cats || [],
    photo: (cats || []).map((c) => photoDoc(c._id)),
    user: [],
  }, extra || {}))
}

function gridCats(n, extra) {
  const areas = ['东区', '西区', '南区', '北区', '教学区', '生活区', '运动场']
  const colours = ['橘猫', '白猫', '狸花', '三花', '奶牛', '玳瑁', '玄猫']
  const out = []
  for (let i = 0; i < n; i++) {
    const id = 'cat' + String(i + 1).padStart(3, '0')
    out.push(catDoc(id, Object.assign({
      name: '猫' + String(i + 1).padStart(3, '0'),
      area: areas[i % 7],
      colour: colours[Math.floor(i / 7) % 7],
      gender: i % 2 === 0 ? '公' : '母',
      campus: '南校园',
    }, extra || {})))
  }
  return out
}

// 一个小程序就是一个学校：保留调用里的学校参数只为少改用例，实际不再按学校分维度
function setSchool() {}

function ctxOf(db, openid, args) {
  return { openid: openid || '', args: args || {}, cloud: { db } }
}

async function call(db, openid, args) {
  return op(ctxOf(db, openid, args))
}

function todayKey() {
  return core.dayKeyOf(new Date(), TZ)
}

async function today(db, openid) {
  const res = await call(db, openid, { op: 'today' })
  assert.strictEqual(res.ok, true, 'today failed: ' + JSON.stringify(res))
  return res.state
}

async function doGuess(db, openid, day, catId, requestId, version) {
  return call(db, openid, { op: 'guess', dayKey: day, catId, requestId, expectedVersion: version })
}

function allDocs(db) {
  return db.raw('detective') || []
}
function dailyDocsOf(db) {
  return allDocs(db).filter((d) => d.kind === 'daily')
}
function chunkDocsOf(db) {
  return allDocs(db).filter((d) => d.kind === 'chunk')
}

async function peekDaily(db, _school, day) {
  const meta = allDocs(db).find((d) => d.kind === 'daily' && d.dayKey === day)
  const id = meta ? meta._id : `detective_daily_${day}`
  assert.ok(meta, 'daily doc missing: ' + id)
  const cands = []
  for (let i = 0; i < (meta.chunkCount || 0); i++) {
    const row = allDocs(db).find((d) => d._id === `${id}_c${i}`)
    assert.ok(row, 'chunk missing ' + i)
    cands.push(...row.items)
  }
  return {
    _id: meta._id,
    fields: meta.fields,
    answerId: meta.answerId,
    candidateCount: meta.candidateCount,
    insufficient: !!meta.insufficient,
    candidates: cands,
  }
}

function runsOf(db) {
  return allDocs(db).filter((d) => d.kind === 'run')
}

function findRunDoc(db, _school, day, openid) {
  return runsOf(db).find((d) => d._id === `detective_run_${day}_${openid}`)
}

function idsOf(list) {
  return list.map((c) => c.id)
}

function wrongCandidates(daily, guesses, count) {
  const answer = core.candidateById(daily, daily.answerId)
  const rem = core.remainingCandidates(daily, guesses)
  const out = []
  for (const c of rem) {
    if (c.id === answer.id) continue
    out.push(c)
    if (out.length >= count) break
  }
  return out
}

// 贪心挑一只猜错后剩余候选最多的猫（用于构造尽量长的失败/成功路径）
function greedyWrong(daily, guesses) {
  const answer = core.candidateById(daily, daily.answerId)
  const rem = core.remainingCandidates(daily, guesses)
  let best = null
  let bestCnt = -1
  let bestFb = null
  rem.forEach((w) => {
    if (w.id === answer.id) return
    const fb = core.feedbackOf(w.fields, answer.fields, daily.fields)
    const cnt = core.remainingCandidates(daily, guesses.concat([{ catId: w.id, feedback: fb }])).length
    if (cnt > bestCnt) { bestCnt = cnt; best = w; bestFb = fb }
  })
  return { cat: best, feedback: bestFb, remainingAfter: bestCnt }
}

// ---------- 用例 ----------

;(async () => {

await r.testAsync('同校不同账号首次进入：同一答案同一份 daily，状态不泄露答案', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  const a = await today(db, 'openid_a', 'schoolA')
  const b = await today(db, 'openid_b', 'schoolA')

  assert.strictEqual(a.dayKey, day)
  assert.strictEqual(a.timezone, TZ)
  assert.strictEqual(a.status, 'playing')
  assert.strictEqual(a.attemptsUsed, 0)
  assert.strictEqual(a.attemptsLeft, 6)
  assert.strictEqual(a.maxAttempts, 6)
  assert.strictEqual(a.answer, null)
  assert.strictEqual(Object.prototype.hasOwnProperty.call(a, 'answerId'), false)
  assert.strictEqual(a.hints.length, 0)
  assert.strictEqual(a.history.length, 0)
  assert.deepStrictEqual(a.fieldDefs.map((d) => d.key).sort(), ['area', 'colour', 'gender'])
  assert.strictEqual(a.campus, '') // 全校只有一个校区，校区提示省略
  assert.strictEqual(a.candidates.length, 70)
  assert.strictEqual(a.totalCandidates, 70)
  assert.deepStrictEqual(idsOf(a.candidates), idsOf(b.candidates))
  assert.deepStrictEqual(a.fields, b.fields)
  a.candidates.forEach((c) => {
    assert.deepStrictEqual(Object.keys(c).sort(), ['adopt', 'area', 'avatarPath', 'campus', 'colour', 'eliminated', 'gender', 'id', 'name'])
    assert.strictEqual(c.eliminated, false)
  })

  const dailies = dailyDocsOf(db)
  assert.strictEqual(dailies.length, 1)
  assert.strictEqual(dailies[0]._id, op._internal.dailyDocId(day))
  assert.strictEqual(dailies[0].kind, 'daily')
  assert.strictEqual(dailies[0].ready, true)
  assert.strictEqual(dailies[0].chunkCount, 2)
  const chunks = chunkDocsOf(db)
  assert.strictEqual(chunks.length, 2)
  assert.strictEqual(chunks[0].items.length, 40)
  assert.strictEqual(chunks[1].items.length, 30)
  assert.deepStrictEqual(chunks[0].items.concat(chunks[1].items).map((c) => c.id).sort(), idsOf(a.candidates).sort())
  // 只读预览不建玩家记录
  assert.strictEqual(runsOf(db).length, 0)
})

await r.testAsync('已排除的猫仍可提交：消耗一次机会，反馈照常记录，重复提交仍被拒', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  await today(db, 'u1', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  const first = wrongCandidates(daily, [], 1)[0]
  const g1 = await doGuess(db, 'u1', day, first.id, 'r-out-1', 0, 'schoolA')
  assert.strictEqual(g1.ok, true)
  const run1 = findRunDoc(db, 'schoolA', day, 'u1')
  const remainingIds = new Set(core.remainingCandidates(daily, run1.guesses).map((c) => c.id))
  const outCat = daily.candidates.find((c) => !remainingIds.has(c.id) && c.id !== first.id && c.id !== daily.answerId)
  assert.ok(outCat, '应有已被排除但未猜过的候选')
  const g2 = await doGuess(db, 'u1', day, outCat.id, 'r-out-2', 1, 'schoolA')
  assert.strictEqual(g2.ok, true)
  assert.strictEqual(g2.state.status, 'playing')
  assert.strictEqual(g2.state.attemptsUsed, 2)
  assert.strictEqual(g2.state.attemptsLeft, 4)
  assert.strictEqual(g2.state.history.length, 2)
  assert.strictEqual(g2.state.history[1].catId, outCat.id)
  // 同一只不能重复提交
  const dup = await doGuess(db, 'u1', day, outCat.id, 'r-out-3', 2, 'schoolA')
  assert.strictEqual(dup.ok, false)
  assert.strictEqual(dup.code, 'INVALID_GUESS')
  assert.strictEqual(dup.state.attemptsUsed, 2)
})

await r.testAsync('DAY_CHANGED：旧 dayKey（含昨天/明天）不扣新局、不建记录', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  const st = await today(db, 'u1', 'schoolA')
  const catId = st.candidates[0].id
  for (const bad of [core.addDaysKey(day, -1), core.addDaysKey(day, 1), '2000-01-01', '', undefined]) {
    const res = await doGuess(db, 'u1', bad, catId, 'r-old-' + String(bad), 0, 'schoolA')
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.code, 'DAY_CHANGED', 'bad dayKey ' + bad + ' -> ' + JSON.stringify(res))
    assert.strictEqual(res.today, day)
  }
  assert.strictEqual(runsOf(db).length, 0)
  const after = await today(db, 'u1', 'schoolA')
  assert.strictEqual(after.attemptsUsed, 0)
  assert.strictEqual(after.version, 0)
})

await r.testAsync('未登录 / 参数缺失 / 非法 ID：拒绝且不扣次', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  const st = await today(db, 'u1', 'schoolA')
  const catId = st.candidates[0].id

  const noLogin = await call(db, '', { op: 'guess', dayKey: day, catId, requestId: 'r1', expectedVersion: 0 })
  assert.strictEqual(noLogin.ok, false)
  assert.strictEqual(noLogin.code, 'NEED_LOGIN')
  assert.strictEqual(noLogin.needLogin, true)

  const noReq = await doGuess(db, 'u1', day, catId, '', 0, 'schoolA')
  assert.strictEqual(noReq.code, 'BAD_REQUEST')
  const noVer = await doGuess(db, 'u1', day, catId, 'r-no-ver', 'abc', 'schoolA')
  assert.strictEqual(noVer.code, 'BAD_REQUEST')
  const negVer = await doGuess(db, 'u1', day, catId, 'r-neg', -1, 'schoolA')
  assert.strictEqual(negVer.code, 'BAD_REQUEST')
  const unknownCat = await doGuess(db, 'u1', day, 'cat_not_exist', 'r-unknown', 0, 'schoolA')
  assert.strictEqual(unknownCat.ok, false)
  assert.strictEqual(unknownCat.code, 'INVALID_GUESS')
  const emptyCat = await doGuess(db, 'u1', day, '', 'r-empty', 0, 'schoolA')
  assert.strictEqual(emptyCat.code, 'BAD_REQUEST')

  const longReq = await doGuess(db, 'u1', day, catId, 'x'.repeat(81), 0, 'schoolA')
  assert.strictEqual(longReq.code, 'BAD_REQUEST')

  // 以上全部不落库
  assert.strictEqual(runsOf(db).length, 0)
  assert.strictEqual((await today(db, 'u1', 'schoolA')).attemptsUsed, 0)
  // 匿名 today 允许预览，但不建记录、不含个人信息
  const anon = await today(db, '', 'schoolA')
  assert.strictEqual(anon.hasOpenid, false)
  assert.strictEqual(anon.answer, null)
  assert.strictEqual(runsOf(db).length, 0)
})

await r.testAsync('1 步成功：命中即结算、再次进入恢复结果、补交被拒', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  await today(db, 'u1', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  const answer = daily.answerId

  const res = await doGuess(db, 'u1', day, answer, 'r-hit', 0, 'schoolA')
  assert.strictEqual(res.ok, true)
  assert.strictEqual(res.duplicate, false)
  const st = res.state
  assert.strictEqual(st.status, 'solved')
  assert.strictEqual(st.attemptsUsed, 1)
  assert.strictEqual(st.attemptsLeft, 5)
  assert.strictEqual(st.version, 1)
  assert.strictEqual(st.answer.id, answer)
  assert.strictEqual(st.answer.photoPath, daily.candidates.find((c) => c.id === answer).photoPath)
  assert.strictEqual(typeof st.solvedAt, 'number')
  assert.ok(Math.abs(st.solvedAt - Date.now()) < 5000)
  assert.match(st.solvedTimeLabel, /^\d{2}:\d{2}:\d{2}$/)
  assert.strictEqual(st.remainingCount, 0)
  // 选项池始终返回全部候选，结算后全部标记为已排除
  assert.strictEqual(st.candidates.length, daily.candidates.length)
  assert.ok(st.candidates.every((c) => c.eliminated === true))
  assert.strictEqual(st.hints.length, 0)
  assert.strictEqual(st.history.length, 1)
  assert.strictEqual(st.history[0].step, 1)
  assert.strictEqual(st.history[0].catId, answer)
  assert.ok(st.history[0].marks.every((m) => m.ok === true))

  // 落库时间来自服务器：Date 实例
  const run = findRunDoc(db, 'schoolA', day, 'u1')
  assert.ok(run.solvedAt instanceof Date)
  assert.strictEqual(run.openid, 'u1')
  assert.strictEqual(run.steps, 1)

  // 再次进入直接恢复
  const again = await today(db, 'u1', 'schoolA')
  assert.strictEqual(again.status, 'solved')
  assert.strictEqual(again.answer.id, answer)
  assert.strictEqual(again.attemptsUsed, 1)

  // 结算后不可补交/重开
  const other = daily.candidates.find((c) => c.id !== answer).id
  const late = await doGuess(db, 'u1', day, other, 'r-late', 1, 'schoolA')
  assert.strictEqual(late.ok, false)
  assert.strictEqual(late.code, 'ENDED')
  assert.strictEqual(late.state.attemptsUsed, 1)

  // 榜单
  const ranks = await call(db, 'u1', { op: 'ranks' })
  assert.strictEqual(ranks.ok, true)
  assert.strictEqual(ranks.rule, '步数越少越靠前，同步数先破案者优先')
  assert.strictEqual(ranks.list.length, 1)
  assert.strictEqual(ranks.list[0].rank, 1)
  assert.strictEqual(ranks.list[0].steps, 1)
  assert.strictEqual(ranks.list[0].isMe, true)
  assert.strictEqual(Object.prototype.hasOwnProperty.call(ranks.list[0], 'openid'), false)
  assert.strictEqual(ranks.participants, 1)
  assert.strictEqual(ranks.solved, 1)
  assert.strictEqual(ranks.solveRate, 1)
  assert.strictEqual(ranks.avgSteps, 1)
  assert.strictEqual(ranks.mine.state, 'ranked')
  assert.strictEqual(ranks.mine.rank, 1)
  assert.strictEqual(ranks.mine.inTop50, true)
  assert.deepStrictEqual(ranks.personal, { participationDays: 1, solvedDays: 1, streakDays: 1 })
})

await r.testAsync('requestId 幂等：断网重试不重复扣次，旧版本被版本冲突拦住', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  await today(db, 'u1', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  const wrongs = wrongCandidates(daily, [], 2)
  assert.strictEqual(wrongs.length, 2)

  const first = await doGuess(db, 'u1', day, wrongs[0].id, 'r-idem', 0, 'schoolA')
  assert.strictEqual(first.ok, true)
  assert.strictEqual(first.duplicate, false)
  assert.strictEqual(first.state.attemptsUsed, 1)
  assert.strictEqual(first.state.version, 1)

  // 同 requestId 重发（仍带旧 expectedVersion）：按重复处理，不再扣次
  const retry = await doGuess(db, 'u1', day, wrongs[0].id, 'r-idem', 0, 'schoolA')
  assert.strictEqual(retry.ok, true)
  assert.strictEqual(retry.duplicate, true)
  assert.strictEqual(retry.state.attemptsUsed, 1)
  assert.strictEqual(retry.state.version, 1)

  // 换 requestId 但版本过期：拒绝
  const nextCat = first.state.candidates.find((c) => !c.eliminated && c.id !== daily.answerId) || first.state.candidates[0]
  const stale = await doGuess(db, 'u1', day, nextCat.id, 'r-other', 0, 'schoolA')
  assert.strictEqual(stale.ok, false)
  assert.strictEqual(stale.code, 'VERSION_CONFLICT')
  assert.strictEqual(stale.state.attemptsUsed, 1)

  // 正确版本继续
  const second = await doGuess(db, 'u1', day, nextCat.id, 'r-next', 1, 'schoolA')
  assert.strictEqual(second.ok, true)
  assert.strictEqual(second.duplicate, false)
  assert.strictEqual(second.state.attemptsUsed, 2)
  assert.strictEqual(second.state.version, 2)

  const run = findRunDoc(db, 'schoolA', day, 'u1')
  assert.strictEqual(run.guesses.length, 2)
  assert.deepStrictEqual(run.guesses.map((g) => g.requestId), ['r-idem', 'r-next'])
  assert.strictEqual(run.guesses[0].catId, wrongs[0].id)
  assert.strictEqual(run.guesses[1].catId, nextCat.id)

  // 换设备（同 openid 再读）：进度完整恢复
  const otherDevice = await today(db, 'u1', 'schoolA')
  assert.strictEqual(otherDevice.attemptsUsed, 2)
  assert.strictEqual(otherDevice.history.length, 2)
  assert.strictEqual(otherDevice.version, 2)
})

await r.testAsync('并发：双击/多端同版本只有一次生效，同 requestId 并发视为重复', async () => {
  // 场景 A：首猜并发（不同 requestId，同版本 0）
  const dbA = mkDb(gridCats(70))
  const day = todayKey()
  await today(dbA, 'u-a', 'schoolA')
  const dailyA = await peekDaily(dbA, 'schoolA', day)
  const wA = wrongCandidates(dailyA, [], 2)
  const pairA = await Promise.all([
    doGuess(dbA, 'u-a', day, wA[0].id, 'r-a1', 0, 'schoolA'),
    doGuess(dbA, 'u-a', day, wA[1].id, 'r-a2', 0, 'schoolA'),
  ])
  const okA = pairA.filter((x) => x.ok === true)
  assert.strictEqual(okA.length, 1, JSON.stringify(pairA.map((x) => [x.ok, x.code, x.duplicate])))
  const conflictA = pairA.find((x) => x.ok === false)
  assert.strictEqual(conflictA.code, 'VERSION_CONFLICT')
  assert.strictEqual(findRunDoc(dbA, 'schoolA', day, 'u-a').guesses.length, 1)

  // 场景 B：同 requestId 并发（重试风暴）
  const pairB = await Promise.all([
    doGuess(dbA, 'u-b', day, wA[0].id, 'r-same', 0, 'schoolA'),
    doGuess(dbA, 'u-b', day, wA[0].id, 'r-same', 0, 'schoolA'),
  ])
  assert.strictEqual(pairB.filter((x) => x.ok === true).length, 2, JSON.stringify(pairB.map((x) => [x.ok, x.duplicate, x.code])))
  assert.strictEqual(pairB.filter((x) => x.duplicate === true).length, 1)
  assert.strictEqual(findRunDoc(dbA, 'schoolA', day, 'u-b').guesses.length, 1)

  // 场景 C：已有进度后并发提交（更新路径，版本 1）
  await doGuess(dbA, 'u-c', day, wA[0].id, 'r-c0', 0, 'schoolA')
  const ansA = core.candidateById(dailyA, dailyA.answerId)
  const fb0 = core.feedbackOf(wA[0].fields, ansA.fields, dailyA.fields)
  const cTarget = wrongCandidates(dailyA, [{ catId: wA[0].id, feedback: fb0 }], 1)[0]
  const pairC = await Promise.all([
    doGuess(dbA, 'u-c', day, cTarget.id, 'r-c1', 1, 'schoolA'),
    doGuess(dbA, 'u-c', day, cTarget.id, 'r-c2', 1, 'schoolA'),
  ])
  assert.strictEqual(pairC.filter((x) => x.ok === true).length, 1, JSON.stringify(pairC.map((x) => [x.ok, x.code, x.duplicate])))
  assert.strictEqual(pairC.find((x) => x.ok === false).code, 'VERSION_CONFLICT')
  assert.strictEqual(findRunDoc(dbA, 'schoolA', day, 'u-c').guesses.length, 2)
})

await r.testAsync('6 步失败：每轮排除正确，第 6 步未中判失败并展示答案，不上榜', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  await today(db, 'u-fail', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  const answer = core.candidateById(daily, daily.answerId)
  let guesses = []
  let version = 0
  let last = null
  const seenOk = {}
  const seenWrong = {}

  for (let step = 1; step <= 6; step++) {
    const pick = greedyWrong(daily, guesses)
    assert.ok(pick.cat, '第 ' + step + ' 步找不到可猜错项')
    const prevRemain = core.remainingCandidates(daily, guesses)
    const res = await doGuess(db, 'u-fail', day, pick.cat.id, 'rf-' + step, version, 'schoolA')
    assert.strictEqual(res.ok, true, 'step ' + step + ': ' + JSON.stringify(res))
    if (step < 6) {
      assert.strictEqual(res.state.status, 'playing', 'step ' + step)
      assert.strictEqual(res.state.answer, null)
    } else {
      last = res.state
    }
    version += 1
    const revealed = core.revealFeedback(pick.cat.fields, answer.fields, daily.fields, `${day}|${daily.answerId}|${pick.cat.id}|${step}`)
    guesses = guesses.concat([{ catId: pick.cat.id, feedback: revealed }])

    const expected = core.remainingCandidates(daily, guesses)
    assert.strictEqual(res.state.candidates.length, daily.candidates.length, 'step ' + step + ' 选项池不缩减')
    assert.deepStrictEqual(idsOf(res.state.candidates.filter((c) => !c.eliminated)), idsOf(expected), 'step ' + step + ' remaining mismatch')
    assert.strictEqual(res.state.remainingCount, expected.length)
    assert.ok(idsOf(expected).includes(answer.id), 'answer must remain in candidates')
    const lastHist = res.state.history[res.state.history.length - 1]
    assert.strictEqual(lastHist.step, step)
    assert.strictEqual(lastHist.eliminated, prevRemain.length - 1 - expected.length)
    const expectedStates = daily.fields.map((f) => {
      const gv = pick.cat.fields[f] || ''
      if (Object.prototype.hasOwnProperty.call(revealed, f)) return revealed[f] ? 'ok' : 'wrong'
      if (Object.prototype.hasOwnProperty.call(seenOk, f)) return gv && gv === seenOk[f] ? 'ok' : 'wrong'
      if (gv && (seenWrong[f] || []).includes(gv)) return 'wrong'
      return 'unknown'
    })
    assert.deepStrictEqual(lastHist.marks.map((m) => m.state), expectedStates)
    daily.fields.forEach((f) => {
      const gv = pick.cat.fields[f] || ''
      if (!gv) return
      if (revealed[f] === true) seenOk[f] = gv
      else if (revealed[f] === false) (seenWrong[f] || (seenWrong[f] = [])).push(gv)
    })
    assert.strictEqual(res.state.attemptsUsed, step)
    assert.strictEqual(res.state.attemptsLeft, 6 - step)
    assert.strictEqual(res.state.hints.length, 0)
  }

  assert.ok(last)
  assert.strictEqual(last.status, 'failed')
  assert.strictEqual(last.attemptsUsed, 6)
  assert.strictEqual(last.attemptsLeft, 0)
  assert.strictEqual(last.answer.id, answer.id)
  assert.strictEqual(last.solvedAt, null)
  assert.strictEqual(last.hints.length, 0)
  assert.strictEqual(last.remainingCount, last.candidates.filter((c) => !c.eliminated).length)
  assert.ok(last.remainingCount >= 1)
  assert.ok(last.candidates.find((c) => c.id === answer.id && !c.eliminated))

  // 失败后不可再猜
  const more = await doGuess(db, 'u-fail', day, answer.id, 'rf-7', version, 'schoolA')
  assert.strictEqual(more.ok, false)
  assert.strictEqual(more.code, 'ENDED')
  assert.strictEqual(more.state.attemptsUsed, 6)

  // 再次进入展示答案，状态保持失败
  const reopen = await today(db, 'u-fail', 'schoolA')
  assert.strictEqual(reopen.status, 'failed')
  assert.strictEqual(reopen.answer.id, answer.id)

  // 榜单：参与者 +1，成功数不变，平均步数暂无，失败者不上榜
  const ranks = await call(db, 'u-fail', { op: 'ranks' })
  assert.strictEqual(ranks.participants, 1)
  assert.strictEqual(ranks.solved, 0)
  assert.strictEqual(ranks.solveRate, 0)
  assert.strictEqual(ranks.avgSteps, null)
  assert.deepStrictEqual(ranks.list, [])
  assert.strictEqual(ranks.mine.state, 'failed')
  assert.strictEqual(ranks.mine.rank, null)
  assert.strictEqual(ranks.mine.inTop50, false)
  assert.deepStrictEqual(ranks.personal, { participationDays: 1, solvedDays: 0, streakDays: 0 })
})

await r.testAsync('6 步成功：第 6 步命中优先于失败，结算与个人统计正确', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  await today(db, 'u-six', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  let guesses = []
  let version = 0
  for (let step = 1; step <= 5; step++) {
    const pick = greedyWrong(daily, guesses)
    assert.ok(pick.cat, '第 ' + step + ' 步找不到可猜错项')
    const res = await doGuess(db, 'u-six', day, pick.cat.id, 'rs-' + step, version, 'schoolA')
    assert.strictEqual(res.ok, true)
    version += 1
    guesses = guesses.concat([{ catId: pick.cat.id, feedback: pick.feedback }])
    assert.strictEqual(res.state.status, 'playing')
  }
  const sixth = await doGuess(db, 'u-six', day, daily.answerId, 'rs-6', version, 'schoolA')
  assert.strictEqual(sixth.ok, true)
  const st = sixth.state
  assert.strictEqual(st.status, 'solved')
  assert.strictEqual(st.attemptsUsed, 6)
  assert.strictEqual(st.attemptsLeft, 0)
  assert.strictEqual(st.answer.id, daily.answerId)
  assert.strictEqual(typeof st.solvedAt, 'number')
  assert.strictEqual(st.history.length, 6)
  assert.strictEqual(st.hints.length, 0)

  const ranks = await call(db, 'u-six', { op: 'ranks' })
  assert.strictEqual(ranks.solved, 1)
  assert.strictEqual(ranks.avgSteps, 6)
  assert.strictEqual(ranks.mine.state, 'ranked')
  assert.strictEqual(ranks.mine.steps, 6)
  assert.strictEqual(ranks.personal.solvedDays, 1)
  assert.strictEqual(ranks.personal.streakDays, 1)
})

await r.testAsync('线索只走笔记表：猜错过程不下发任何提示、图片或答案原图路径', async () => {
  const db = mkDb(gridCats(70))
  const day = todayKey()
  await today(db, 'u-hint', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  const answerCat = daily.candidates.find((c) => c.id === daily.answerId)
  let guesses = []
  let version = 0
  for (let step = 1; step <= 6; step++) {
    const pick = greedyWrong(daily, guesses)
    const res = await doGuess(db, 'u-hint', day, pick.cat.id, 'rh-' + step, version, 'schoolA')
    assert.strictEqual(res.ok, true)
    version += 1
    guesses = guesses.concat([{ catId: pick.cat.id, feedback: pick.feedback }])
    const st = res.state
    assert.deepStrictEqual(st.hints, [], 'step ' + step + ' 不应下发提示')
    const lastHist = st.history[st.history.length - 1]
    assert.strictEqual(lastHist.step, step)
    assert.strictEqual(lastHist.marks.length, daily.fields.length)
    const blob = JSON.stringify(st)
    assert.ok(!blob.includes('data:image/'), '不应带裁剪图')
    assert.strictEqual(Object.prototype.hasOwnProperty.call(st, 'answerId'), false)
    if (st.status === 'playing') {
      assert.strictEqual(st.answer, null)
      assert.ok(st.initialClue && st.initialClue.photoPath, '作答后仍返回初始线索（前端继续展示）')
    } else {
      assert.strictEqual(st.answer.id, daily.answerId)
      break
    }
  }
})

await r.testAsync('属性全同但 ID 不同：反馈全绿仍未破案，文案“档案一样，再看看照片”，同档案最多 3 只', async () => {
  const cats = []
  ;['x1', 'x2', 'x3'].forEach((id) => cats.push(catDoc(id, { name: id === 'x3' ? '大福' : '团子', area: '食堂', colour: '橘猫', gender: '公' })))
  ;['y1', 'y2', 'y3', 'y4'].forEach((id) => cats.push(catDoc(id, { name: '花' + id, area: '图书馆', colour: '白猫', gender: '母' })))
  const db = mkDb(cats)
  const day = todayKey()
  const st0 = await today(db, 'u-same', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  assert.deepStrictEqual(daily.fields, ['area', 'colour', 'gender'])
  assert.strictEqual(daily.candidates.length, 7)
  assert.ok(['x1', 'x2', 'x3'].includes(daily.answerId), '答案必须来自同档案 ≤3 只的组合：' + daily.answerId)
  assert.strictEqual(st0.totalCandidates, 7)

  const twins = ['x1', 'x2', 'x3'].filter((id) => id !== daily.answerId)
  const r1 = await doGuess(db, 'u-same', day, twins[0], 'r-t1', 0, 'schoolA')
  assert.strictEqual(r1.ok, true)
  assert.strictEqual(r1.state.status, 'playing')
  assert.strictEqual(r1.state.attemptsUsed, 1)
  assert.ok(r1.state.history[0].marks.every((m) => m.ok === true), '属性应全绿')
  assert.strictEqual(r1.state.guessNote, '档案一样，再看看照片')
  assert.strictEqual(r1.state.remainingCount, 2, '全绿反馈只移除已猜的 1 只')
  assert.strictEqual(r1.state.candidates.find((c) => c.id === twins[0]).eliminated, true)
  assert.strictEqual(r1.state.candidates.find((c) => c.id === daily.answerId).eliminated, false)

  // 同名不同 ID：猜另一只同名猫也不算命中
  const r2 = await doGuess(db, 'u-same', day, twins[1], 'r-t2', 1, 'schoolA')
  assert.strictEqual(r2.state.status, 'playing')
  assert.strictEqual(r2.state.guessNote, '档案一样，再看看照片')
  assert.strictEqual(r2.state.remainingCount, 1)
  assert.deepStrictEqual(idsOf(r2.state.candidates.filter((c) => !c.eliminated)), [daily.answerId])

  const r3 = await doGuess(db, 'u-same', day, daily.answerId, 'r-t3', 2, 'schoolA')
  assert.strictEqual(r3.state.status, 'solved')
  assert.strictEqual(r3.state.attemptsUsed, 3)
  assert.strictEqual(r3.state.answer.id, daily.answerId)
})

await r.testAsync('今日题库不足：不足 2 只或无区分度，不扣次、不建记录', async () => {
  const day = todayKey()
  const dbOne = mkDb(gridCats(1))
  const one = await today(dbOne, 'u1', 'schoolA')
  assert.strictEqual(one.insufficient, true)
  assert.strictEqual(one.status, 'playing')
  assert.strictEqual(one.candidates.length, 0)
  assert.strictEqual(one.totalCandidates, 0)
  assert.strictEqual(one.attemptsUsed, 0)
  assert.strictEqual(one.paused, false)
  const g1 = await doGuess(dbOne, 'u1', day, 'cat001', 'r-ins-1', 0, 'schoolA')
  assert.strictEqual(g1.ok, false)
  assert.strictEqual(g1.code, 'INSUFFICIENT')
  assert.strictEqual(g1.state.attemptsUsed, 0)
  assert.strictEqual(runsOf(dbOne).length, 0)
  const rk1 = await call(dbOne, 'u1', { op: 'ranks' })
  assert.strictEqual(rk1.participants, 0)
  assert.strictEqual(rk1.solveRate, null)
  assert.strictEqual(rk1.avgSteps, null)

  // 两只完全同档案、只有一个取值 → 无区分度
  const dbTwo = mkDb([
    catDoc('a', { name: 'A', area: '食堂', colour: '橘猫', gender: '公' }),
    catDoc('b', { name: 'B', area: '食堂', colour: '橘猫', gender: '公' }),
  ])
  const two = await today(dbTwo, 'u1', 'schoolA')
  assert.strictEqual(two.insufficient, true)
  assert.strictEqual(dailyDocsOf(dbTwo)[0].insufficient, true)
})

await r.testAsync('资料撤回 / 隐藏 / 领养 / 失踪 / 去喵星：当日题暂停且不另发第二题', async () => {
  const day = todayKey()
  const flags = [
    ['deleted', 1],
    ['adopt', 1],
    ['to_star', true],
    ['missing', true],
  ]
  for (const [key, val] of flags) {
    const db = mkDb(gridCats(70))
    const st = await today(db, 'u1', 'schoolA')
    assert.strictEqual(st.paused, false)
    const daily = await peekDaily(db, 'schoolA', day)
    const targetId = daily.candidates[10].id
    const cat = db.raw('cat').find((c) => c._id === targetId)
    cat[key] = val

    const paused = await today(db, 'u1', 'schoolA')
    assert.strictEqual(paused.paused, true, 'flag ' + key)
    assert.strictEqual(paused.pausedReason, '今日题目资料有调整，暂停开放')
    const res = await doGuess(db, 'u1', day, daily.answerId, 'r-pause-' + key, 0, 'schoolA')
    assert.strictEqual(res.ok, false, 'flag ' + key)
    assert.strictEqual(res.code, 'PAUSED')
    assert.strictEqual(res.state.paused, true)
    assert.strictEqual(runsOf(db).length, 0, 'flag ' + key + ' 不应扣次')
    assert.strictEqual(dailyDocsOf(db).length, 1, 'flag ' + key + ' 不应另发新题')
    assert.strictEqual(dailyDocsOf(db)[0].paused, true)
  }
})

await r.testAsync('重复进入统计不增加：只看不猜不算参与', async () => {
  const db = mkDb(gridCats(70))
  await today(db, 'u-visit', 'schoolA')
  await today(db, 'u-visit', 'schoolA')
  await today(db, 'u-visit', 'schoolA')
  assert.strictEqual(runsOf(db).length, 0)
  const ranks = await call(db, 'u-visit', { op: 'ranks' })
  assert.strictEqual(ranks.participants, 0)
  assert.strictEqual(ranks.solved, 0)
  assert.strictEqual(ranks.solveRate, null)
  assert.strictEqual(ranks.avgSteps, null)
  assert.deepStrictEqual(ranks.list, [])
  assert.strictEqual(ranks.mine.state, 'none')
  assert.deepStrictEqual(ranks.personal, { participationDays: 0, solvedDays: 0, streakDays: 0 })
})

await r.testAsync('空榜：零分母显示暂无数据，匿名看榜 mine 为空且不泄露 openid', async () => {
  const db = createFakeDb({ cat: [], photo: [], user: [] })
  setSchool('schoolA')
  const ranks = await call(db, '', { op: 'ranks' })
  assert.strictEqual(ranks.ok, true)
  assert.deepStrictEqual(ranks.list, [])
  assert.strictEqual(ranks.participants, 0)
  assert.strictEqual(ranks.solved, 0)
  assert.strictEqual(ranks.solveRate, null)
  assert.strictEqual(ranks.avgSteps, null)
  assert.strictEqual(ranks.mine, null)
  assert.strictEqual(ranks.personal, null)
  assert.strictEqual(ranks.rule, '步数越少越靠前，同步数先破案者优先')
  assert.match(ranks.dateLabel, /^\d{1,2}月\d{1,2}日$/)

  const stats = await call(db, '', { op: 'stats' })
  assert.strictEqual(stats.ok, true)
  assert.deepStrictEqual(stats.today, { participants: 0, solved: 0, solveRate: null, avgSteps: null })
  assert.strictEqual(stats.personal, null)
})

await r.testAsync('榜单：甲乙丙排序、同毫秒稳定、失败不上榜、第 51 名榜外、统计口径', async () => {
  const day = todayKey()
  const mk = (openid, o) => Object.assign({
    _id: `detective_run_${day}_${openid}`,
    kind: 'run', dayKey: day, openid,
    version: 1, guesses: [{ catId: 'cat001', requestId: 'r', at: new Date(), feedback: {}, eliminated: 0 }],
    status: 'playing', steps: 0, solvedAt: null, nickname: openid, avatarUrl: '',
    createdAt: new Date(), updatedAt: new Date(),
  }, o)
  const t3 = new Date('2026-12-24T02:00:00.500Z')
  const runs = [
    // 丙：2 步，后破案也排第一
    mk('o_bing', { status: 'solved', steps: 2, solvedAt: new Date('2026-12-24T05:00:00.000Z'), nickname: '丙' }),
    // 甲 / 乙：同 3 步、同毫秒，按 _id 升序
    mk('o_jia', { status: 'solved', steps: 3, solvedAt: t3, nickname: '甲' }),
    mk('o_yi', { status: 'solved', steps: 3, solvedAt: new Date(t3.getTime()), nickname: '乙' }),
    mk('o_fail', { status: 'failed', steps: 6, guesses: new Array(6).fill(0).map((_, i) => ({ catId: 'cat' + i, requestId: 'rf' + i })) }),
    mk('o_playing', { status: 'playing', steps: 1 }),
  ]
  // 47 位 4 步成功者（_id 排序都在 o_z51 之前，破案时间也更早）
  for (let i = 1; i <= 47; i++) {
    const oid = 'o_s' + String(i).padStart(2, '0')
    runs.push(mk(oid, { status: 'solved', steps: 4, solvedAt: new Date(t3.getTime() + i * 1000), nickname: '四步' + i }))
  }
  // 第 51 名：同样 4 步、更晚破案，只能排第 51
  runs.push(mk('o_z51', { status: 'solved', steps: 4, solvedAt: new Date(t3.getTime() + 100000), nickname: '第五十一名' }))

  // 历史记录：o_hist 昨天/前天破案，今天未动
  const y1 = core.addDaysKey(day, -1)
  const y2 = core.addDaysKey(day, -2)
  runs.push(
    mk('o_hist', { dayKey: y1, _id: `detective_run_${y1}_o_hist`, status: 'solved', steps: 2, solvedAt: new Date('2026-12-23T03:00:00Z') }),
    mk('o_hist', { dayKey: y2, _id: `detective_run_${y2}_o_hist`, status: 'solved', steps: 2, solvedAt: new Date('2026-12-22T03:00:00Z') })
  )

  const db = createFakeDb({ detective: runs, cat: [], photo: [], user: [] })
  setSchool('schoolA')

  const ranks = await call(db, 'o_z51', { op: 'ranks' })
  assert.strictEqual(ranks.ok, true)
  assert.strictEqual(ranks.list.length, 50)
  assert.strictEqual(ranks.solved, 51)
  assert.strictEqual(ranks.participants, 53)
  assert.strictEqual(ranks.solveRate, 51 / 53)
  assert.ok(Math.abs(ranks.avgSteps - (2 + 3 + 3 + 47 * 4 + 4) / 51) < 1e-9)
  const top = ranks.list
  assert.deepStrictEqual(top.slice(0, 3).map((x) => [x.rank, x.nickname, x.steps]), [[1, '丙', 2], [2, '甲', 3], [3, '乙', 3]])
  assert.strictEqual(top[0].isMe, false)
  assert.strictEqual(top.length, 50)
  assert.strictEqual(top[49].rank, 50)
  assert.ok(top.every((x) => x.nickname !== 'o_fail' && x.nickname !== 'o_playing'))
  top.forEach((x) => assert.strictEqual(Object.prototype.hasOwnProperty.call(x, 'openid'), false))
  assert.strictEqual(ranks.mine.state, 'out_of_top50')
  assert.strictEqual(ranks.mine.rank, 51)
  assert.strictEqual(ranks.mine.inTop50, false)
  assert.strictEqual(ranks.mine.steps, 4)
  assert.deepStrictEqual(ranks.personal, { participationDays: 1, solvedDays: 1, streakDays: 1 })
  assert.strictEqual(ranks.rule, '步数越少越靠前，同步数先破案者优先')

  // 个人视图：未破案 / 榜外 / 榜内 / 未参与
  const failView = await call(db, 'o_fail', { op: 'ranks' })
  assert.strictEqual(failView.mine.state, 'failed')
  assert.strictEqual(failView.mine.rank, null)
  const playView = await call(db, 'o_playing', { op: 'ranks' })
  assert.strictEqual(playView.mine.state, 'playing')
  const bingView = await call(db, 'o_bing', { op: 'ranks' })
  assert.strictEqual(bingView.mine.state, 'ranked')
  assert.strictEqual(bingView.mine.rank, 1)
  assert.strictEqual(bingView.list[0].isMe, true)
  const noneView = await call(db, 'o_newbie', { op: 'ranks' })
  assert.strictEqual(noneView.mine.state, 'none')

  // 个人连续天数：今天未开始保留截至昨天
  const histView = await call(db, 'o_hist', { op: 'ranks' })
  assert.deepStrictEqual(histView.personal, { participationDays: 2, solvedDays: 2, streakDays: 2 })
})

await r.testAsync('个人连续天数：今日失败归零、今日进行中保留截至昨天、今日破案计入今天', async () => {
  const day = todayKey()
  const y1 = core.addDaysKey(day, -1)
  const y2 = core.addDaysKey(day, -2)
  const y3 = core.addDaysKey(day, -3)
  const mk = (openid, dk, status) => ({
    _id: `detective_run_${dk}_${openid}`,
    kind: 'run', dayKey: dk, openid,
    version: 1, guesses: [{ catId: 'cat001', requestId: 'r' + dk, at: new Date(), feedback: {}, eliminated: 0 }],
    status, steps: 1, solvedAt: status === 'solved' ? new Date() : null, nickname: openid,
  })
  const db = createFakeDb({
    detective: [
      mk('u-failtoday', y1, 'solved'), mk('u-failtoday', y2, 'solved'), mk('u-failtoday', day, 'failed'),
      mk('u-playing', y1, 'solved'), mk('u-playing', y2, 'solved'), mk('u-playing', day, 'playing'),
      mk('u-solvedtoday', y1, 'solved'), mk('u-solvedtoday', day, 'solved'),
      mk('u-gap', y1, 'solved'), mk('u-gap', y3, 'solved'), mk('u-gap', day, 'playing'),
    ],
    cat: [], photo: [], user: [],
  })
  setSchool('schoolA')
  const a = await call(db, 'u-failtoday', { op: 'ranks' })
  assert.deepStrictEqual(a.personal, { participationDays: 3, solvedDays: 2, streakDays: 0 })
  const b = await call(db, 'u-playing', { op: 'ranks' })
  assert.deepStrictEqual(b.personal, { participationDays: 3, solvedDays: 2, streakDays: 2 })
  const c = await call(db, 'u-solvedtoday', { op: 'ranks' })
  assert.deepStrictEqual(c.personal, { participationDays: 2, solvedDays: 2, streakDays: 2 })
  const d = await call(db, 'u-gap', { op: 'ranks' })
  assert.deepStrictEqual(d.personal, { participationDays: 3, solvedDays: 2, streakDays: 1 })
})

await r.testAsync('候选超单页：出题池跨 >1000 条分页取完，快照分块写入并完整可读', async () => {
  const cats = gridCats(1002)
  // 加入 3 只独立档案的猫作为可出题答案；其余成组重复档案（>3）只当候选
  cats.push(catDoc('uniq1', { name: '独一', area: '天台', colour: '幻彩', gender: '公' }))
  cats.push(catDoc('uniq2', { name: '独二', area: '天台', colour: '流光', gender: '母' }))
  cats.push(catDoc('uniq3', { name: '独三', area: '钟楼', colour: '幻彩', gender: '母' }))
  const db = mkDb(cats)
  const day = todayKey()
  let catFindCalls = 0
  const origCollection = db.collection
  db.collection = (name) => {
    const col = origCollection(name)
    if (name !== 'cat') return col
    const origFind = col.find
    return Object.assign({}, col, {
      find(q, o) {
        catFindCalls++
        return origFind(q, o)
      },
    })
  }
  const res = await call(db, 'u-big', { op: 'today' })
  assert.strictEqual(res.ok, true)
  const st = res.state
  assert.strictEqual(st.totalCandidates, 1005)
  assert.strictEqual(st.candidates.length, 1005)
  assert.ok(catFindCalls >= 2, '应分页读取 cat 集合，实际 ' + catFindCalls + ' 次')
  const daily = await peekDaily(db, 'schoolA', day)
  assert.strictEqual(daily.candidates.length, 1005)
  const meta = allDocs(db).find((d) => d.kind === 'daily' && d.dayKey === day)
  assert.strictEqual(meta.chunkCount, Math.ceil(1005 / 40))
  assert.strictEqual(chunkDocsOf(db).length, meta.chunkCount)
  assert.ok(['uniq1', 'uniq2', 'uniq3'].includes(daily.answerId), '答案须来自 ≤3 只同档案组合')
  assert.strictEqual(new Set(idsOf(st.candidates)).size, 1005)
})

await r.testAsync('领养维度：入池带领养状态（已领养不入池），出题比较领养，揭晓答案带 adopt', async () => {
  const cats = []
  for (let i = 0; i < 6; i++) {
    cats.push(catDoc('ad' + i, { name: '养猫' + i, area: '食堂', colour: '橘猫', gender: '公', adopt: i % 2 === 0 ? 0 : 2 }))
  }
  cats.push(catDoc('gone', { name: '已领养猫', area: '食堂', colour: '橘猫', gender: '公', adopt: 1 }))
  const db = mkDb(cats)
  const day = todayKey()
  const st = await today(db, 'u-adopt', 'schoolA')
  assert.strictEqual(st.insufficient, false)
  assert.deepStrictEqual(st.fields, ['adopt'])
  assert.deepStrictEqual(st.fieldDefs.map((d) => [d.key, d.label]), [['adopt', '领养']])
  assert.ok(!idsOf(st.candidates).includes('gone'), '已领养的猫不进候选')
  const daily = await peekDaily(db, 'schoolA', day)
  assert.deepStrictEqual(
    daily.candidates.map((c) => c.fields.adopt).sort(),
    ['未领养', '未领养', '未领养', '寻找领养中', '寻找领养中', '寻找领养中'].sort()
  )
  const answer = core.candidateById(daily, daily.answerId)
  const wrong = daily.candidates.find((c) => c.id !== answer.id && c.fields.adopt !== answer.fields.adopt)
  assert.ok(wrong, '需要一只领养状态不同的猫来验证比较')
  const res = await doGuess(db, 'u-adopt', day, wrong.id, 'r-adopt-1', 0, 'schoolA')
  assert.strictEqual(res.ok, true)
  assert.strictEqual(res.state.history[0].marks.length, 1)
  assert.strictEqual(res.state.history[0].marks[0].key, 'adopt')
  assert.strictEqual(res.state.history[0].marks[0].ok, false)
  assert.strictEqual(res.state.candidates.find((c) => c.id === wrong.id).eliminated, true, '领养状态不同的候选应被排除')
  assert.strictEqual(res.state.candidates.find((c) => c.id === answer.id).eliminated, false)
  const hit = await doGuess(db, 'u-adopt', day, daily.answerId, 'r-adopt-2', 1, 'schoolA')
  assert.strictEqual(hit.state.status, 'solved')
  assert.strictEqual(hit.state.answer.adopt, answer.fields.adopt)
  assert.ok(hit.state.answer.adopt === '未领养' || hit.state.answer.adopt === '寻找领养中')
})

await r.testAsync('搜索筛选：按校区/区域、花色、性别、领养过滤，total 与命中一致', async () => {
  const cats = gridCats(70)
  cats.forEach((c, i) => { c.adopt = i % 3 })
  const db = mkDb(cats)
  const day = todayKey()
  await today(db, 'u-f')
  const daily = await peekDaily(db, 'schoolA', day)
  const expect = (pred) => daily.candidates.filter(pred).length

  const f1 = await call(db, 'u-f', { op: 'search', keyword: '猫', filters: { colours: ['橘猫'], genders: ['公'] } })
  assert.strictEqual(f1.ok, true)
  assert.strictEqual(f1.total, expect((c) => c.fields.colour === '橘猫' && c.fields.gender === '公'))
  assert.ok(f1.total > 0 && f1.total < daily.candidates.length)
  assert.ok(f1.list.every((c) => c.colour === '橘猫' && c.gender === '公'))

  const f2 = await call(db, 'u-f', { op: 'search', keyword: '猫', filters: { regions: [{ campus: '南校园', area: '东区' }] } })
  assert.strictEqual(f2.total, expect((c) => c.fields.area === '东区'))
  assert.ok(f2.total > 0)

  const f3 = await call(db, 'u-f', { op: 'search', keyword: '猫', filters: { regions: [{ campus: '北校园', area: '' }] } })
  assert.strictEqual(f3.total, 0)

  const f4 = await call(db, 'u-f', { op: 'search', keyword: '猫', filters: { adopts: ['已领养'] } })
  assert.strictEqual(f4.total, expect((c) => c.fields.adopt === '已领养'))
  assert.ok(f4.total > 0)

  // 与关键词同时生效：名字不匹配仍搜不到
  const f5 = await call(db, 'u-f', { op: 'search', keyword: '大橘', filters: { colours: ['橘猫'] } })
  assert.strictEqual(f5.total, 0)
})

await r.testAsync('搜索：只在当日候选快照里按正名/昵称匹配，返回排除标记，空词与上限', async () => {
  const cats = gridCats(40)
  cats[0].name = '大橘'
  cats[0].nickname = '橘子大人'
  const db = mkDb(cats)
  const day = todayKey()
  await today(db, 'u-s', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)

  const empty = await call(db, 'u-s', { op: 'search', keyword: '   ' })
  assert.strictEqual(empty.ok, true)
  assert.strictEqual(empty.total, 0)
  assert.deepStrictEqual(empty.list, [])

  const byName = await call(db, 'u-s', { op: 'search', keyword: '大橘' })
  assert.strictEqual(byName.ok, true)
  assert.strictEqual(byName.dayKey, day)
  assert.strictEqual(byName.total, 1)
  const hit = byName.list[0]
  assert.strictEqual(hit.id, 'cat001')
  assert.strictEqual(hit.name, '大橘')
  assert.strictEqual(hit.eliminated, false)
  assert.deepStrictEqual(Object.keys(hit).sort(), ['adopt', 'area', 'avatarPath', 'campus', 'colour', 'eliminated', 'gender', 'id', 'name'])
  assert.strictEqual(hit.campus, '南校园')
  assert.ok(!JSON.stringify(byName).includes('answerId'))
  assert.ok(!JSON.stringify(byName).includes('photoPath'))

  // 昵称也能搜到；未登录搜索不报错且无排除标记
  const byNick = await call(db, 'u-s', { op: 'search', keyword: '橘子' })
  assert.ok(byNick.list.some((c) => c.id === 'cat001'))
  const anon = await call(db, '', { op: 'search', keyword: '大橘' })
  assert.strictEqual(anon.ok, true)
  assert.strictEqual(anon.list[0].id, 'cat001')
  assert.strictEqual(anon.list[0].eliminated, false)

  // 命中数超过上限：total 是全部命中数，list 截到 30（其余 39 只名字都含“猫”）
  const wide = await call(db, 'u-s', { op: 'search', keyword: '猫' })
  assert.strictEqual(wide.total, 39)
  assert.strictEqual(wide.list.length, 30)
  assert.strictEqual(new Set(wide.list.map((c) => c.id)).size, 30)

  // 猜错一只后：被猜的猫标记 excluded，其余仍可选
  const wrong = wrongCandidates(daily, [], 1)[0]
  const g = await doGuess(db, 'u-s', day, wrong.id, 'r-s-1', 0, 'schoolA')
  assert.strictEqual(g.ok, true)
  const gone = await call(db, 'u-s', { op: 'search', keyword: wrong.name })
  const goneHit = gone.list.find((c) => c.id === wrong.id)
  assert.ok(goneHit, '已排除的猫仍应出现在搜索结果里（灰显）')
  assert.strictEqual(goneHit.eliminated, true)
  const ansCat = core.candidateById(daily, daily.answerId)
  const still = await call(db, 'u-s', { op: 'search', keyword: ansCat.name })
  const ansHit = still.list.find((c) => c.id === ansCat.id)
  assert.ok(ansHit)
  assert.strictEqual(ansHit.eliminated, false)

  // 候选快照里的猫都来自当日候选池，不会搜到池外的猫
  const outsider = catDoc('outsider', { name: '池外猫', area: '食堂', colour: '橘猫', gender: '公' })
  db.raw('cat').push(outsider)
  const none = await call(db, 'u-s', { op: 'search', keyword: '池外猫' })
  assert.strictEqual(none.total, 0)
  assert.deepStrictEqual(none.list, [])
})

await r.testAsync('校区：多校区时进入比较维度，笔记表/候选/答案/搜索都带校区', async () => {
  const campuses = ['南校园', '东校园', '北校园']
  const cats = gridCats(60).map((c, i) => Object.assign({}, c, { campus: campuses[i % 3] }))
  const db = mkDb(cats)
  const day = todayKey()
  const st = await today(db, 'u-campus', 'schoolA')
  assert.strictEqual(st.insufficient, false)
  assert.strictEqual(st.fields[0], 'campus')
  assert.strictEqual(st.fieldDefs[0].key, 'campus')
  assert.strictEqual(st.fieldDefs[0].label, '校区')
  assert.ok(st.candidates.every((c) => campuses.includes(c.campus)), '候选都带校区')
  assert.ok(new Set(st.candidates.map((c) => c.campus)).size > 1, '候选来自多个校区')

  const daily = await peekDaily(db, 'schoolA', day)
  const answer = core.candidateById(daily, daily.answerId)
  const wrong = daily.candidates.find((c) => c.id !== answer.id && c.fields.campus !== answer.fields.campus)
  assert.ok(wrong, '需要一只不同校区的猫来验证校区比较')
  const res = await doGuess(db, 'u-campus', day, wrong.id, 'cp-1', 0, 'schoolA')
  assert.strictEqual(res.ok, true)
  const mark = res.state.history[0].marks.find((m) => m.key === 'campus')
  assert.ok(mark, '笔记表应有校区列')
  assert.strictEqual(mark.label, '校区')
  assert.strictEqual(mark.value, wrong.fields.campus)
  assert.strictEqual(mark.ok, false, '校区不同应记 ×')
  // 与猜错猫同校区的候选被排除；答案仍在候选里（选项池不缩减，用 eliminated 标记）
  const left = res.state.candidates.filter((c) => !c.eliminated)
  assert.ok(left.every((c) => c.campus !== wrong.fields.campus), '同校区候选应被排除')
  assert.ok(left.some((c) => c.id === answer.id), '答案仍保留')
  assert.strictEqual(res.state.candidates.length, daily.candidates.length)
  assert.strictEqual(res.state.remainingCount, left.length)

  // 搜索结果的猫也带校区
  const kw = answer.name.slice(0, 2)
  const found = await call(db, 'u-campus', { op: 'search', keyword: kw })
  const hit = found.list.find((c) => c.id === answer.id)
  assert.ok(hit)
  assert.strictEqual(hit.campus, answer.fields.campus)

  // 命中后答案带校区
  const done = await doGuess(db, 'u-campus', day, daily.answerId, 'cp-2', 1, 'schoolA')
  assert.strictEqual(done.state.status, 'solved')
  assert.strictEqual(done.state.answer.campus, answer.fields.campus)
})

await r.testAsync('线索照片：从答案猫的精选照片里随机取一张，优先避开候选头像，同日固定', async () => {
  const cats = gridCats(70)
  const photos = []
  cats.forEach((c) => {
    photos.push(
      { _id: 'p_a_' + c._id, cat_id: c._id, verified: true, best: true, photo_compressed: 'cloud://env/a_' + c._id + '.jpg', photo_id: 'cloud://env/raw_a_' + c._id + '.jpg' },
      { _id: 'p_b_' + c._id, cat_id: c._id, verified: true, best: true, photo_compressed: 'cloud://env/b_' + c._id + '.jpg', photo_id: 'cloud://env/raw_b_' + c._id + '.jpg' },
      { _id: 'p_c_' + c._id, cat_id: c._id, verified: true, best: true, photo_compressed: 'cloud://env/c_' + c._id + '.jpg', photo_id: 'cloud://env/raw_c_' + c._id + '.jpg' },
      { _id: 'p_z_' + c._id, cat_id: c._id, verified: true, best: false, photo_compressed: 'cloud://env/z_' + c._id + '.jpg', photo_id: 'cloud://env/raw_z_' + c._id + '.jpg' }
    )
  })
  const db = createFakeDb({ cat: cats, photo: photos, user: [] })
  const day = todayKey()
  const st = await today(db, 'u-clue', 'schoolA')
  const daily = await peekDaily(db, 'schoolA', day)
  const answerCat = daily.candidates.find((c) => c.id === daily.answerId)
  const avatar = answerCat.avatarPath
  // 候选卡头像取精选里 _id 最大的 p_c_*
  assert.strictEqual(avatar, 'cloud://env/c_' + daily.answerId + '.jpg')
  const cluePath = st.initialClue.photoPath
  assert.ok(cluePath, '应有线索照片')
  assert.ok(cluePath !== avatar, '线索照片应避开候选卡头像')
  assert.ok(/\/(a|b)_/.test(cluePath), '应来自该猫其余精选照片: ' + cluePath)
  assert.ok(!cluePath.includes('/z_'), '非精选照片不参与')
  // 与候选卡头像、答案揭晓照片都不重复
  const allAvatars = daily.candidates.map((c) => c.avatarPath)
  assert.ok(!allAvatars.includes(cluePath), '不与任何候选头像重复')
  // 这天的线索照片写入快照，再次读取保持不变
  const metaDoc = allDocs(db).find((d) => d.kind === 'daily' && d.dayKey === day)
  assert.strictEqual(metaDoc.cluePhotoPath, cluePath)
  const st2 = await today(db, 'u-clue-2', 'schoolA')
  assert.strictEqual(st2.initialClue.photoPath, cluePath)
  // 结算后仍下发线索照片（结算页隐藏谜底时展示碎片）
  const solved = await doGuess(db, 'u-clue', day, daily.answerId, 'clue-done', 0, 'schoolA')
  assert.strictEqual(solved.state.status, 'solved')
  assert.ok(solved.state.initialClue && solved.state.initialClue.photoPath === cluePath)
})

process.exit(r.report() ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
