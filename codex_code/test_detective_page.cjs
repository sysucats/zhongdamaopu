// 猫谱侦探页面逻辑测试：vm 加载真实 detective.js，桩掉云函数/签名/分享/wx
// 运行：node codex_code/test_detective_page.cjs
'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { createRunner } = require('./helpers/harness.cjs')

const ROOT = path.resolve(__dirname, '..')
const PAGE_JS = path.join(ROOT, 'miniprogram/pages/game/detective/detective.js')
const r = createRunner('detective page')

const hooks = {
  detectiveOp: async () => ({ ok: false }),
  signPhoto: async (p) => 'https://signed/' + p,
  shareTo: (title, p) => ({ title, path: '/pages/genealogy/genealogy?toPath=' + encodeURIComponent(p) }),
  wx: null,
}
let wxLog = null
const wxProxy = {
  showToast(o) { wxLog.toasts.push(o && o.title) },
  navigateTo(o) { wxLog.nav.push(o && o.url) },
  previewImage(o) { wxLog.previews.push(o) },
  getAccountInfoSync() {
    return { miniProgram: { envVersion: wxLog.envVersion || 'release' } }
  },
}
let pageDef = null

function loadPage() {
  let captured = null
  const src = fs.readFileSync(PAGE_JS, 'utf8').replace(/^import .*$/gm, '')
  const sandbox = {
    text_cfg: { app_name: '笃行猫谱', game: { desc_detective: '每日一题推理找猫' } },
    detectiveOp: (...a) => hooks.detectiveOp(...a),
    signPhoto: (...a) => hooks.signPhoto(...a),
    shareTo: (...a) => hooks.shareTo(...a),
    wx: wxProxy,
    console: { warn() {}, log() {}, error() {} },
    Promise, JSON, Math, Date, Array, Object, String, Number, RegExp, encodeURIComponent,
    setTimeout, clearTimeout,
    Page(def) { captured = def },
  }
  vm.runInNewContext(src, sandbox, { filename: 'detective.js' })
  if (!captured) throw new Error('Page() not captured')
  return captured
}

function makePage() {
  const p = {
    data: JSON.parse(JSON.stringify(pageDef.data)),
    jsData: JSON.parse(JSON.stringify(pageDef.jsData)),
  }
  p.setData = function (patch, cb) {
    Object.assign(this.data, patch)
    if (cb) cb()
  }
  Object.keys(pageDef).forEach((k) => {
    if (typeof pageDef[k] === 'function') p[k] = pageDef[k].bind(p)
  })
  return p
}

function resetLog() {
  wxLog = { toasts: [], nav: [], previews: [], opCalls: [], signCalls: [] }
  hooks.detectiveOp = async (o) => { wxLog.opCalls.push(o); return { ok: false } }
  hooks.signPhoto = async (p) => { wxLog.signCalls.push(p); return 'https://signed/' + p }
}

function mkCands(n) {
  const out = []
  for (let i = 1; i <= n; i++) {
    out.push({ id: 'c' + i, name: '猫' + i, campus: '南校园', area: '食堂', avatarPath: 'cloud://c' + i + '.jpg' })
  }
  return out
}

const FIELD_DEFS = [
  { key: 'area', label: '区域' },
  { key: 'colour', label: '花色' },
  { key: 'gender', label: '性别' },
  { key: 'adopt', label: '领养' },
]

function mkState(over) {
  return Object.assign({
    dayKey: '2026-12-24',
    dateLabel: '12月24日',
    timezone: 'Asia/Shanghai',
    fields: ['area', 'colour', 'gender'],
    fieldDefs: FIELD_DEFS,
    campus: '南校园',
    insufficient: false,
    paused: false,
    pausedReason: '',
    status: 'playing',
    started: false,
    maxAttempts: 6,
    attemptsUsed: 0,
    attemptsLeft: 6,
    version: 0,
    totalCandidates: 8,
    remainingCount: 8,
    candidates: mkCands(8),
    history: [],
    summary: [],
    summaryText: '',
    guessNote: '',
    hints: [],
    answer: null,
    solvedAt: null,
    solvedTimeLabel: '',
    hasOpenid: true,
  }, over || {})
}

function mkHistoryRow(step, name, eliminated, okArr) {
  const marks = FIELD_DEFS.map((d, i) => ({ key: d.key, label: d.label, value: '值' + i, ok: okArr[i] }))
  return { step, catId: 'c' + step, name, at: 1000 + step, eliminated, marks }
}

function deep(p) {
  return JSON.parse(JSON.stringify(p))
}

;(async () => {
  pageDef = loadPage()

  await r.testAsync('onLoad 加载今日委托：签名头像、随机一批（每批 6）、状态与剩余次数', async () => {
    resetLog()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      return { ok: true, state: mkState({ candidates: mkCands(8) }) }
    }
    const p = makePage()
    await p.loadToday()
    assert.deepStrictEqual(deep(wxLog.opCalls), [{ op: 'today' }])
    assert.strictEqual(p.data.status, 'ready')
    assert.strictEqual(p.data.finalStatus, 'playing')
    assert.strictEqual(p.data.dayKey, '2026-12-24')
    assert.strictEqual(p.data.dateLabel, '12月24日')
    assert.strictEqual(p.data.totalCandidates, 8)
    assert.strictEqual(p.data.remainingCount, 8)
    assert.strictEqual(p.data.hasMoreBatches, true)
    assert.strictEqual(p.data.gridList.length, 6)
    assert.strictEqual(new Set(p.data.gridList.map((c) => c.id)).size, 6)
    assert.ok(p.data.gridList.every((c) => c.avatarUrl === 'https://signed/' + c.avatarPath))
    assert.ok(p.data.gridList.every((c) => c.avatarLetter === c.name.slice(0, 1)))
    // 卡片下方展示「校区 · 区域」
    assert.ok(p.data.gridList.every((c) => c.campus === '南校园' && c.area === '食堂'))
    assert.ok(p.data.gridList.every((c) => c.place === '南校园 · 食堂'))
    assert.strictEqual(p.jsData.candidates.length, 8)
    assert.strictEqual(p.jsData.remainingIds.length, 8)
    assert.deepStrictEqual(p.data.fieldDefs.map((d) => d.key), ['area', 'colour', 'gender', 'adopt'])
    assert.strictEqual(p.data.answer, null)
    assert.strictEqual(p.data.searched, false)
    assert.strictEqual(p.data.searchKeyword, '')
    assert.strictEqual(wxLog.signCalls.length, 8)
    // 换一批：每次从剩余候选里随机抽 6 只，不与上一屏完全相同
    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ candidates: mkCands(12) }) })
    const q = makePage()
    await q.loadToday()
    const seen = new Set([q.data.gridList.map((c) => c.id).sort().join()])
    for (let i = 0; i < 12; i++) {
      const prev = q.data.gridList.map((c) => c.id).sort().join()
      q.onBatch()
      assert.strictEqual(q.data.gridList.length, 6)
      assert.ok(q.data.gridList.every((c) => q.jsData.remainingIds.includes(c.id)))
      const ids = q.data.gridList.map((c) => c.id)
      assert.strictEqual(new Set(ids).size, 6)
      const key = ids.slice().sort().join()
      assert.notStrictEqual(key, prev, '换一批不应与上一屏完全相同')
      seen.add(key)
    }
    assert.ok(seen.size >= 3, '多次换一批应出现多种组合，实际 ' + seen.size)
  })

  await r.testAsync('候选不足一批时隐藏换一批；选中只认当前展示卡片，不消耗次数', async () => {
    resetLog()
    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ candidates: mkCands(4) }) })
    const p = makePage()
    await p.loadToday()
    assert.strictEqual(p.data.hasMoreBatches, false)
    assert.strictEqual(p.data.gridList.length, 4)
    p.onBatch()
    assert.deepStrictEqual(p.data.gridList.map((c) => c.id).sort(), ['c1', 'c2', 'c3', 'c4'])

    const pick = p.data.gridList[2]
    p.onSelect({ currentTarget: { dataset: { id: pick.id } } })
    assert.strictEqual(p.data.selectedId, pick.id)
    assert.strictEqual(p.data.selectedName, pick.name)
    p.onSelect({ currentTarget: { dataset: { id: 'nope' } } })
    assert.strictEqual(p.data.selectedId, pick.id)
    // 头像失败回退占位（按当前网格索引）
    const card = p.data.gridList[1]
    p.onAvatarError({ currentTarget: { dataset: { index: 1 } } })
    assert.strictEqual(p.data.gridList[1].avatarUrl, '')
    assert.strictEqual(p.jsData.candidates.find((c) => c.id === card.id).avatarUrl, '')
  })

  await r.testAsync('页内搜索：输入后候选区直接变结果，已排除灰显且点击提示，清空回到随机候选', async () => {
    resetLog()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') return { ok: true, state: mkState({ candidates: mkCands(8) }) }
      if (o.op === 'search') {
        return {
          ok: true,
          dayKey: '2026-12-24',
          keyword: o.keyword,
          total: 2,
          list: [
            { id: 'c2', name: '大福', area: '食堂', avatarPath: 'cloud://c2.jpg', eliminated: false },
            { id: 'c3', name: '大橘', area: '图书馆', avatarPath: 'cloud://c3.jpg', eliminated: true },
          ],
        }
      }
      return { ok: false }
    }
    const p = makePage()
    await p.loadToday()
    p.onSearchInput({ detail: { value: '大' } })
    assert.strictEqual(p.data.searchKeyword, '大')
    assert.strictEqual(p.data.searched, false, '输入后等防抖再搜')
    await new Promise((r2) => setTimeout(r2, 320))
    const searchCalls = wxLog.opCalls.filter((c) => c.op === 'search')
    assert.strictEqual(searchCalls.length, 1)
    assert.strictEqual(searchCalls[0].keyword, '大')
    assert.strictEqual(p.data.searched, true)
    assert.strictEqual(p.data.searchTotal, 2)
    assert.deepStrictEqual(p.data.gridList.map((c) => [c.id, c.name, c.eliminated, c.avatarUrl]), [
      ['c2', '大福', false, 'https://signed/cloud://c2.jpg'],
      ['c3', '大橘', true, 'https://signed/cloud://c3.jpg'],
    ])

    // 搜索结果下换一批不生效
    const before = p.data.gridList.map((c) => c.id).join()
    p.onBatch()
    assert.strictEqual(p.data.gridList.map((c) => c.id).join(), before)

    // 点击已排除的灰卡：提示不符合要求，不选中
    wxLog.toasts = []
    p.onSelect({ currentTarget: { dataset: { id: 'c3' } } })
    assert.strictEqual(p.data.selectedId, '')
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '这只猫不符合要求')

    // 点击未排除结果：选中并高亮
    p.onSelect({ currentTarget: { dataset: { id: 'c2' } } })
    assert.strictEqual(p.data.selectedId, 'c2')
    assert.strictEqual(p.data.selectedName, '大福')
    p.viewSelectedProfile()
    assert.strictEqual(wxLog.nav[0], '/pages/genealogy/detailCat/detailCat?cat_id=c2')

    // 连打只发一次搜索（防抖）
    resetLog()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') return { ok: true, state: mkState({ candidates: mkCands(8) }) }
      return { ok: true, dayKey: '2026-12-24', keyword: o.keyword, total: 0, list: [] }
    }
    const q = makePage()
    await q.loadToday()
    q.onSearchInput({ detail: { value: '大' } })
    q.onSearchInput({ detail: { value: '大福' } })
    q.onSearchConfirm({ detail: { value: '大福' } })
    await new Promise((r2) => setTimeout(r2, 320))
    assert.strictEqual(wxLog.opCalls.filter((c) => c.op === 'search').length, 1)
    assert.strictEqual(q.data.searched, true)
    assert.strictEqual(q.data.gridList.length, 0)

    // 清空搜索：回到随机候选（非搜索态）
    q.clearSearch()
    assert.strictEqual(q.data.searchKeyword, '')
    assert.strictEqual(q.data.searched, false)
    assert.strictEqual(q.data.gridList.length, 6)
    assert.ok(q.data.gridList.every((c) => q.jsData.remainingIds.includes(c.id)))

    // 输入框直接清空：不再发搜索请求
    resetLog()
    const n0 = wxLog.opCalls.length
    q.onSearchInput({ detail: { value: '猫' } })
    q.onSearchInput({ detail: { value: '' } })
    await new Promise((r2) => setTimeout(r2, 320))
    assert.strictEqual(wxLog.opCalls.filter((c) => c.op === 'search').length, 0)
    assert.strictEqual(q.data.searched, false)
    assert.strictEqual(wxLog.opCalls.length >= n0, true)
  })

  await r.testAsync('搜索失败：提示并保留空结果；过期响应不覆盖新结果', async () => {
    resetLog()
    let fail = false
    let resolvers = []
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') return { ok: true, state: mkState({ candidates: mkCands(8) }) }
      if (o.op === 'search') {
        if (fail) throw new Error('search down')
        return new Promise((resolve) => { resolvers.push(resolve) })
      }
      return { ok: false }
    }
    const p = makePage()
    await p.loadToday()
    const slow = p.runSearch('大')
    const fast = p.runSearch('大橘')
    resolvers[1]({ ok: true, dayKey: '2026-12-24', keyword: '大橘', total: 1, list: [{ id: 'c3', name: '大橘', campus: '南校园', area: '图书馆', avatarPath: 'cloud://c3.jpg', eliminated: false }] })
    await new Promise((r2) => setTimeout(r2, 0))
    resolvers[0]({ ok: true, dayKey: '2026-12-24', keyword: '大', total: 2, list: [{ id: 'c2', name: '大福', area: '食堂', avatarPath: 'cloud://c2.jpg', eliminated: false }] })
    await Promise.all([slow, fast])
    assert.deepStrictEqual(p.data.gridList.map((c) => c.id), ['c3'])
    // 搜索结果卡片同样带「校区 · 区域」
    assert.strictEqual(p.data.gridList[0].place, '南校园 · 图书馆')
    // 缺校区时卡片只显示区域
    await p.applyState(mkState({ candidates: [{ id: 'c9', name: '无校区猫', area: '食堂', avatarPath: 'cloud://c9.jpg' }] }))
    assert.strictEqual(p.data.gridList[0].place, '食堂')
    await p.applyState(mkState({ candidates: mkCands(8) }))
    fail = true
    await p.runSearch('无')
    assert.strictEqual(p.data.searched, true)
    assert.strictEqual(p.data.gridList.length, 0)
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '搜索失败，请重试')
  })

  await r.testAsync('提交参数只含服务端约定字段；连点防重；成功后清待重试并刷新状态', async () => {
    resetLog()
    let resolveGuess = null
    const calls = []
    hooks.detectiveOp = (o) => {
      calls.push(o)
      wxLog.opCalls.push(o)
      if (o.op === 'today') return Promise.resolve({ ok: true, state: mkState({ candidates: mkCands(8) }) })
      return new Promise((resolve) => { resolveGuess = resolve })
    }
    const p = makePage()
    await p.loadToday()
    const card = p.data.gridList[0]
    p.onSelect({ currentTarget: { dataset: { id: card.id } } })
    const p1 = p.onSubmit()
    assert.strictEqual(p.data.submitting, true)
    // 连点：第二次直接返回，不发请求
    const p2 = p.onSubmit()
    await p2
    assert.strictEqual(calls.filter((c) => c.op === 'guess').length, 1)
    const g = calls.find((c) => c.op === 'guess')
    assert.deepStrictEqual(Object.keys(g).sort(), ['catId', 'dayKey', 'expectedVersion', 'op', 'requestId'])
    assert.strictEqual(g.op, 'guess')
    assert.strictEqual(g.dayKey, '2026-12-24')
    assert.strictEqual(g.catId, card.id)
    assert.strictEqual(g.expectedVersion, 0)
    assert.ok(typeof g.requestId === 'string' && g.requestId.length >= 8)
    assert.ok(!JSON.stringify(g).includes('steps'))
    assert.ok(!JSON.stringify(g).includes('hit'))

    // 返回猜错：剩余候选减少、笔记表多一行
    const newState = mkState({
      version: 1,
      attemptsUsed: 1,
      attemptsLeft: 5,
      candidates: mkCands(8).slice(0, 5),
      remainingCount: 5,
      history: [mkHistoryRow(1, '猫3', 2, [false, false, true])],
      summary: [{ key: 'area', label: '区域', confirmed: '', excluded: ['食堂'] }],
      summaryText: '已排除：区域 食堂',
      hints: [{ step: 1, key: 'summary', type: 'text', text: '已排除：区域 食堂' }],
    })
    resolveGuess({ ok: true, duplicate: false, state: newState })
    await p1
    assert.strictEqual(p.data.submitting, false)
    assert.strictEqual(p.data.status, 'playing')
    assert.strictEqual(p.data.version, 1)
    assert.strictEqual(p.data.attemptsUsed, 1)
    assert.strictEqual(p.data.remainingCount, 5)
    assert.strictEqual(p.data.gridList.length, 5)
    assert.strictEqual(p.data.hasMoreBatches, false)
    assert.strictEqual(p.data.selectedId, '')
    assert.strictEqual(p.data.history.length, 1)
    assert.strictEqual(p.data.history[0].marks.length, 4)
    assert.strictEqual(p.data.history[0].eliminated, 2)
    // 线索只通过笔记表呈现：不再维护提示、汇总与排除说明
    assert.ok(!('hints' in p.data))
    assert.ok(!('summaryChips' in p.data))
    assert.ok(!('whyRows' in p.data))
    assert.ok(!('hints' in p.data))
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '排除了 2 只')
    assert.strictEqual(p.jsData.pending, null)
  })

  await r.testAsync('猜错提示优先级：档案一样用 guessNote；有排除报数量；都没有则再想想', async () => {
    resetLog()
    const states = [
      {
        name: 'note',
        next: mkState({
          version: 1, attemptsUsed: 1, attemptsLeft: 5, candidates: mkCands(8).slice(0, 6), remainingCount: 6,
          history: [mkHistoryRow(1, '猫3', 1, [true, true, true])],
          guessNote: '档案一样，再看看照片', hints: [],
        }),
        expect: '档案一样，再看看照片',
      },
      {
        name: 'elim',
        next: mkState({
          version: 1, attemptsUsed: 1, attemptsLeft: 5, candidates: mkCands(8).slice(0, 6), remainingCount: 6,
          history: [mkHistoryRow(1, '猫3', 2, [false, true, true])],
          guessNote: '', hints: [],
        }),
        expect: '排除了 2 只',
      },
      {
        name: 'plain',
        next: mkState({
          version: 1, attemptsUsed: 1, attemptsLeft: 5, candidates: mkCands(8).slice(0, 7), remainingCount: 7,
          history: [mkHistoryRow(1, '猫3', 0, [false, true, true])],
          guessNote: '', hints: [],
        }),
        expect: '猜错了，再想想',
      },
    ]
    for (const s of states) {
      wxLog.toasts = []
      hooks.detectiveOp = async (o) => {
        wxLog.opCalls.push(o)
        if (o.op === 'today') return { ok: true, state: mkState({ candidates: mkCands(8) }) }
        return { ok: true, duplicate: false, state: s.next }
      }
      const p = makePage()
      await p.loadToday()
      p.onSelect({ currentTarget: { dataset: { id: p.data.gridList[0].id } } })
      await p.onSubmit()
      assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], s.expect, s.name)
    }
  })

  await r.testAsync('网络异常：保留待重试，不本地扣次；同一只猫重试复用 requestId，成功后清除', async () => {
    resetLog()
    let fail = true
    const guessCalls = []
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') return { ok: true, state: mkState({ candidates: mkCands(8) }) }
      guessCalls.push(o)
      if (fail) throw new Error('timeout')
      return { ok: true, duplicate: false, state: mkState({ version: 1, attemptsUsed: 1, attemptsLeft: 5, candidates: mkCands(8).slice(0, 5), history: [mkHistoryRow(1, '猫3', 2, [false, false, true])] }) }
    }
    const p = makePage()
    await p.loadToday()
    const first = p.data.gridList[0]
    p.onSelect({ currentTarget: { dataset: { id: first.id } } })
    await p.onSubmit()
    assert.strictEqual(p.data.submitting, false)
    assert.strictEqual(p.data.attemptsUsed, 0, '网络失败不得本地扣次')
    assert.strictEqual(p.data.remainingCount, 8)
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '网络不稳，再点一次重试')
    const req1 = p.jsData.pending
    assert.ok(req1 && req1.catId === first.id && req1.version === 0)

    // 直接再点一次（选中仍保留）→ 同 requestId
    fail = false
    await p.onSubmit()
    assert.strictEqual(guessCalls.length, 2)
    assert.strictEqual(guessCalls[1].requestId, req1.requestId)
    assert.strictEqual(p.jsData.pending, null)
    assert.strictEqual(p.data.attemptsUsed, 1)
    assert.strictEqual(p.data.status, 'playing')

    // 换一只猫时生成新 requestId
    const second = p.data.gridList[1]
    p.onSelect({ currentTarget: { dataset: { id: second.id } } })
    const oldReq = req1.requestId
    await p.onSubmit()
    assert.notStrictEqual(guessCalls[2].requestId, oldReq)
  })

  await r.testAsync('业务拒绝码：逐项提示，状态同步与日期切换不丢进度', async () => {
    resetLog()
    const cases = [
      ['VERSION_CONFLICT', '进度已同步，请再确认一次'],
      ['INVALID_GUESS', '这只已经排除啦，换一只'],
      ['ENDED', '今天的委托已经结束了'],
      ['NEED_LOGIN', '请先登录后再提交'],
      ['GENERATING', '题目正在准备，请稍后再试'],
      ['PAUSED', '今日委托已暂停'],
      ['ERROR', '服务暂时不可用，稍后再试'],
    ]
    for (const [code, toast] of cases) {
      wxLog.toasts = []
      hooks.detectiveOp = async (o) => {
        wxLog.opCalls.push(o)
        if (o.op === 'today') return { ok: true, state: mkState({ candidates: mkCands(8) }) }
        if (code === 'ENDED') {
          return { ok: false, code, state: mkState({ status: 'solved', attemptsUsed: 3, candidates: [], answer: { id: 'c2', name: '猫2', campus: '南校园', area: '食堂', colour: '橘猫', gender: '公', photoPath: 'cloud://c2/p.jpg' } }) }
        }
        if (code === 'NEED_LOGIN') return { ok: false, code, needLogin: true }
        return { ok: false, code, errMsg: toast, state: mkState({ version: 0, attemptsUsed: 0, attemptsLeft: 6, candidates: mkCands(8) }) }
      }
      const p = makePage()
      await p.loadToday()
      p.onSelect({ currentTarget: { dataset: { id: p.data.gridList[0].id } } })
      await p.onSubmit()
      assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], toast, code)
      assert.strictEqual(p.data.submitting, false)
      if (code === 'ENDED') {
        assert.strictEqual(p.data.status, 'result')
        assert.strictEqual(p.data.finalStatus, 'solved')
        assert.strictEqual(p.data.answer.photoUrl, 'https://signed/cloud://c2/p.jpg')
      }
    }

    // DAY_CHANGED：提示后自动重新拉今日，且清空旧待重试
    wxLog.toasts = []
    let todayN = 0
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') {
        todayN++
        if (todayN === 1) return { ok: true, state: mkState({ dayKey: '2026-12-24', candidates: mkCands(8) }) }
        return { ok: true, state: mkState({ dayKey: '2026-12-25', candidates: mkCands(3) }) }
      }
      return { ok: false, code: 'DAY_CHANGED', today: '2026-12-25' }
    }
    const p = makePage()
    await p.loadToday()
    p.onSelect({ currentTarget: { dataset: { id: p.data.gridList[0].id } } })
    p.jsData.pending = { requestId: 'old', catId: p.data.gridList[0].id, version: 0 }
    await p.onSubmit()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.ok(wxLog.toasts.includes('新的一天，题目已更新'))
    assert.deepStrictEqual(wxLog.toasts.filter((t) => t === '新的一天，今日委托已更新'), ['新的一天，今日委托已更新'])
    assert.strictEqual(p.data.dayKey, '2026-12-25')
    assert.strictEqual(p.data.status, 'ready')
    assert.strictEqual(p.jsData.pending, null)
  })

  await r.testAsync('onShow 回到页面软同步；新的一天清空批次/选中/榜单；状态映射 insufficient/paused', async () => {
    resetLog()
    let n = 0
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      n++
      if (n === 1) {
        return { ok: true, state: mkState({ dayKey: '2026-12-24', candidates: mkCands(8), status: 'playing' }) }
      }
      return { ok: true, state: mkState({ dayKey: '2026-12-25', candidates: mkCands(2), status: 'playing', version: 0, attemptsUsed: 0, hints: [] }) }
    }
    const p = makePage()
    await p.loadToday()
    p.onSelect({ currentTarget: { dataset: { id: p.data.gridList[0].id } } })
    p.setData({ showRank: false })
    p.onShow() // 首次进入前? loadedOnce=true → 软同步
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(wxLog.opCalls.length, 2)
    assert.strictEqual(p.data.dayKey, '2026-12-25')
    assert.strictEqual(p.data.selectedId, '')
    assert.strictEqual(p.data.gridList.length, 2)
    assert.strictEqual(p.data.remainingCount, 2)
    assert.ok(wxLog.toasts.includes('新的一天，今日委托已更新'))

    // 软同步失败：保持旧数据只提示
    hooks.detectiveOp = async () => { throw new Error('net') }
    p.onShow()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p.data.status, 'ready')
    assert.strictEqual(p.data.dayKey, '2026-12-25')
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '状态同步失败，稍后再试')

    // 硬加载失败：进入错误态，可重试
    const p2 = makePage()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'guess' || wxLog.failToday) throw new Error('boom')
      return { ok: true, state: mkState({ candidates: mkCands(2) }) }
    }
    wxLog.failToday = true
    await p2.loadToday()
    assert.strictEqual(p2.data.status, 'error')
    assert.ok(p2.data.errorText.includes('boom'))
    wxLog.failToday = false
    p2.retryLoad()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p2.data.status, 'ready')

    // insufficient / paused 状态映射
    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ insufficient: true, candidates: [], totalCandidates: 0 }) })
    const p3 = makePage()
    await p3.loadToday()
    assert.strictEqual(p3.data.status, 'insufficient')
    assert.strictEqual(p3.data.candidates ? p3.data.candidates.length : 0, 0)

    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ paused: true, pausedReason: '今日题目资料有调整，暂停开放' }) })
    const p4 = makePage()
    await p4.loadToday()
    assert.strictEqual(p4.data.status, 'paused')
    assert.strictEqual(p4.data.pausedReason, '今日题目资料有调整，暂停开放')
  })

  await r.testAsync('结算页：答案照片签名、不再下发提示图、状态 result 自动拉榜、分享无剧透', async () => {
    resetLog()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') {
        return {
          ok: true,
          state: mkState({
            dayKey: '2026-12-24',
            status: 'solved',
            attemptsUsed: 3,
            attemptsLeft: 3,
            candidates: [],
            remainingCount: 0,
            version: 3,
            solvedAt: 1766550000000,
            solvedTimeLabel: '09:40:00',
            history: [mkHistoryRow(1, '甲', 2, [false, false, true]), mkHistoryRow(2, '乙', 3, [true, false, true]), mkHistoryRow(3, '目标猫', 0, [true, true, true])],
            answer: { id: 'c2', name: '目标猫', campus: '南校园', area: '图书馆', colour: '橘猫', gender: '母', photoPath: 'cloud://c2/photo.jpg' },
          }),
        }
      }
      if (o.op === 'ranks') {
        return {
          ok: true,
          rule: '步数越少越靠前，同步数先破案者优先',
          list: [{ rank: 1, nickname: '甲', avatarUrl: 'cloud://a.jpg', steps: 2, solvedAt: 1, timeLabel: '08:00:00', isMe: false }],
          participants: 3,
          solved: 2,
          solveRate: 0.6666,
          avgSteps: 3,
          mine: { state: 'ranked', rank: 2, inTop50: true, steps: 3, solvedAt: 2, timeLabel: '09:40:00', status: 'solved' },
          personal: { participationDays: 5, solvedDays: 4, streakDays: 2 },
        }
      }
      return { ok: false }
    }
    const p = makePage()
    await p.loadToday()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p.data.status, 'result')
    assert.strictEqual(p.data.finalStatus, 'solved')
    assert.strictEqual(p.data.answer.photoUrl, 'https://signed/cloud://c2/photo.jpg')
    assert.strictEqual(p.data.answer.name, '目标猫')
    assert.strictEqual(p.data.solvedTimeLabel, '09:40:00')
    // 结算只签答案照片与头像，没有提示图
    assert.ok(!('hints' in p.data))
    assert.strictEqual(p.data.history.length, 3)
    assert.ok(wxLog.signCalls.indexOf('cloud://c2/photo.jpg') >= 0)
    // 自动拉榜
    assert.ok(wxLog.opCalls.some((c) => c.op === 'ranks'))
    assert.strictEqual(p.data.rankLoading, false)
    assert.strictEqual(p.data.rankError, false)
    assert.strictEqual(p.data.rankView.rateText, '66.7%')
    assert.strictEqual(p.data.rankView.avgText, '3 步')
    assert.strictEqual(p.data.rankView.myText, '我的今日排名：第 2 名')
    assert.strictEqual(p.data.rankView.rule, '步数越少越靠前，同步数先破案者优先')
    assert.strictEqual(p.data.streakDays, 2)

    // 分享：标题按步数，固定封面，路径指向游戏入口，内容不含猫名
    const share = p.onShareAppMessage()
    assert.strictEqual(share.title, '猫谱侦探｜我用 3 步破案，你能更少吗？')
    assert.strictEqual(share.imageUrl, '/pages/public/images/game/detective-share.png')
    assert.ok(share.path.startsWith('/pages/genealogy/genealogy?toPath='))
    assert.strictEqual(decodeURIComponent(share.path.split('toPath=')[1]), '/pages/game/detective/detective')
    assert.ok(!JSON.stringify(share).includes('目标猫'))
    const timeline = p.onShareTimeline()
    assert.strictEqual(timeline.title, share.title)
    assert.strictEqual(timeline.imageUrl, '/pages/public/images/game/detective-share.png')
    assert.ok(!JSON.stringify(timeline).includes('目标猫'))

    // 档案 / 预览 / 榜单开关
    p.viewAnswerProfile()
    assert.strictEqual(wxLog.nav[0], '/pages/genealogy/detailCat/detailCat?cat_id=c2')
    p.previewAnswerPhoto()
    assert.deepStrictEqual(deep(wxLog.previews[0]), { urls: ['https://signed/cloud://c2/photo.jpg'], current: 'https://signed/cloud://c2/photo.jpg' })
    p.openRank()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p.data.showRank, true)
    p.closeRank()
    assert.strictEqual(p.data.showRank, false)
    // 隐藏谜底：结算线索表默认展示具体值；切换后猫名打码、线索只留对错
    assert.strictEqual(p.data.answerHidden, false)
    assert.strictEqual(p.data.clueRows.length, 3)
    assert.strictEqual(p.data.clueRows[0].name, '甲')
    assert.deepStrictEqual(p.data.clueRows[0].marks.map((m) => m.value), ['值0', '值1', '值2', '值3'])
    const navBefore = wxLog.nav.length
    const previewBefore = wxLog.previews.length
    p.toggleAnswer()
    assert.strictEqual(p.data.answerHidden, true)
    assert.ok(p.data.clueRows.every((row) => row.name === '**'))
    assert.ok(p.data.clueRows.every((row) => row.marks.every((m) => m.value === '')))
    assert.deepStrictEqual(
      p.data.clueRows.map((row) => row.marks.map((m) => m.ok)),
      [[false, false, true, false], [true, false, true, false], [true, true, true, false]]
    )
    // 隐藏时点答案照片 / 查看档案 / 预览都不响应，避免漏出谜底
    p.previewAnswerPhoto()
    p.viewAnswerProfile()
    assert.strictEqual(wxLog.nav.length, navBefore)
    assert.strictEqual(wxLog.previews.length, previewBefore)
    p.toggleAnswer()
    assert.strictEqual(p.data.answerHidden, false)
    assert.strictEqual(p.data.clueRows[0].name, '甲')
    assert.strictEqual(p.data.clueRows[0].marks[0].value, '值0')

    // 玩法说明已移除
    assert.ok(!('showRules' in p.data))
    assert.ok(!('rulesText' in p.data))
  })

  await r.testAsync('失败结算与未结算分享文案；榜单视图各状态文案与暂无数据', async () => {
    resetLog()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') {
        return {
          ok: true,
          state: mkState({
            status: 'failed',
            attemptsUsed: 6,
            attemptsLeft: 0,
            candidates: [],
            remainingCount: 1,
            version: 6,
            solvedTimeLabel: '',
            hints: [],
            answer: { id: 'c2', name: '目标猫', campus: '南校园', area: '图书馆', colour: '橘猫', gender: '母', photoPath: 'cloud://c2/photo.jpg' },
          }),
        }
      }
      return { ok: false }
    }
    const p = makePage()
    await p.loadToday()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p.data.status, 'result')
    assert.strictEqual(p.data.finalStatus, 'failed')
    assert.strictEqual(p.data.answer.id, 'c2')
    assert.strictEqual(p.data.answer.photoUrl, 'https://signed/cloud://c2/photo.jpg')
    assert.strictEqual(p.shareTitle(), '今天这题难住我了，你来试试？')
    assert.strictEqual(p.onShareAppMessage().title, '今天这题难住我了，你来试试？')

    // 未结算（ready / playing）分享标题
    const ready = makePage()
    assert.strictEqual(ready.shareTitle(), '猫谱侦探｜今天这道题，你来试试？')
    ready.setData({ status: 'result', finalStatus: 'solved', attemptsUsed: 5 })
    assert.strictEqual(ready.shareTitle(), '猫谱侦探｜我用 5 步破案，你能更少吗？')

    // 榜单视图（空榜 / 暂无数据 / 各 mine 状态）
    resetLog()
    hooks.detectiveOp = async () => ({
      ok: true,
      list: [],
      participants: 0,
      solved: 0,
      solveRate: null,
      avgSteps: null,
      mine: { state: 'out_of_top50', rank: 51, inTop50: false, steps: 4, timeLabel: '10:00:00' },
      personal: { participationDays: 3, solvedDays: 2, streakDays: 0 },
    })
    const q = makePage()
    await q.loadToday()
    await q.loadRanks()
    assert.strictEqual(q.data.rankView.rateText, '暂无数据')
    assert.strictEqual(q.data.rankView.avgText, '暂无数据')
    assert.strictEqual(q.data.rankView.myText, '我的今日排名：第 51 名（榜外）')
    assert.deepStrictEqual(deep(q.data.rankView.list), [])
    assert.strictEqual(q.data.rankView.participants, 0)
    assert.strictEqual(q.data.streakDays, 0)

    hooks.detectiveOp = async () => ({
      ok: true, list: [], participants: 1, solved: 0, solveRate: 0, avgSteps: null,
      mine: { state: 'failed', rank: null, inTop50: false, steps: 6, timeLabel: '' },
      personal: { participationDays: 1, solvedDays: 0, streakDays: 0 },
    })
    await q.loadRanks()
    assert.strictEqual(q.data.rankView.myText, '今日未破案，未上榜')
    assert.strictEqual(q.data.rankView.rateText, '0%')

    hooks.detectiveOp = async () => ({
      ok: true, list: [], participants: 1, solved: 0, solveRate: 0, avgSteps: null,
      mine: { state: 'playing', rank: null, inTop50: false, steps: 1, timeLabel: '' },
      personal: { participationDays: 1, solvedDays: 0, streakDays: 0 },
    })
    await q.loadRanks()
    assert.strictEqual(q.data.rankView.myText, '今日进行中，尚未破案')

    hooks.detectiveOp = async () => ({
      ok: true, list: [], participants: 0, solved: 0, solveRate: null, avgSteps: null,
      mine: { state: 'none', rank: null, inTop50: false, steps: 0, timeLabel: '' },
      personal: { participationDays: 0, solvedDays: 0, streakDays: 0 },
    })
    await q.loadRanks()
    assert.strictEqual(q.data.rankView.myText, '今日尚未参与')

    hooks.detectiveOp = async () => ({ ok: true, list: [], participants: 0, solved: 0, solveRate: null, avgSteps: null, mine: null, personal: null })
    await q.loadRanks()
    assert.strictEqual(q.data.rankView.myText, '登录后查看我的今日排名')

    // 榜单失败：rankError 置位，loading 复位
    hooks.detectiveOp = async () => { throw new Error('rank down') }
    await q.loadRanks()
    assert.strictEqual(q.data.rankError, true)
    assert.strictEqual(q.data.rankLoading, false)
  })

  await r.testAsync('applyState 过期响应丢弃：慢的旧状态不覆盖新状态', async () => {
    resetLog()
    const resolvers = []
    hooks.signPhoto = (p) => new Promise((resolve) => { resolvers.push({ p, resolve: () => resolve('https://signed/' + p) }) })
    const p = makePage()
    const s1 = mkState({ candidates: mkCands(7), dayKey: '2026-12-24' })
    const s2 = mkState({ candidates: mkCands(2), dayKey: '2026-12-24', attemptsUsed: 1, version: 1, hints: [] })
    const a1 = p.applyState(s1, { resetBatch: true, resetSelection: true })
    const a2 = p.applyState(s2, { resetBatch: true, resetSelection: true })
    // 先结算第二次（新）的签名
    await Promise.resolve()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    resolvers.slice(7).forEach((x) => x.resolve())
    await a2
    assert.strictEqual(p.data.remainingCount, 2)
    // 再结算第一次（旧）的签名
    resolvers.slice(0, 7).forEach((x) => x.resolve())
    await a1
    assert.strictEqual(p.data.remainingCount, 2, '旧状态不得覆盖新状态')
    assert.strictEqual(p.data.version, 1)
  })

  await r.testAsync('重答：仅非正式版展示入口；重置后清空待重试、榜单与进度回到初始状态', async () => {
    resetLog()
    // 正式版不显示入口，开发版显示
    wxLog.envVersion = 'release'
    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ candidates: mkCands(8) }) })
    const pDev = makePage()
    pDev.onLoad()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(pDev.data.devMode, false)
    wxLog.envVersion = 'develop'
    const p = makePage()
    p.onLoad()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p.data.devMode, true)
    assert.strictEqual(p.data.status, 'ready')

    // 从结算状态重答
    resetLog()
    wxLog.envVersion = 'release'
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') {
        return {
          ok: true,
          state: mkState({
            status: 'solved', attemptsUsed: 2, attemptsLeft: 4, version: 2, candidates: [], remainingCount: 0,
            answer: { id: 'c2', name: '目标猫', area: '食堂', colour: '橘猫', gender: '公', photoPath: 'cloud://c2.jpg' },
          }),
        }
      }
      if (o.op === 'ranks') {
        return {
          ok: true, list: [], participants: 1, solved: 1, solveRate: 1, avgSteps: 2,
          mine: { state: 'ranked', rank: 1, steps: 2, timeLabel: '09:00:00' },
          personal: { participationDays: 1, solvedDays: 1, streakDays: 1 },
        }
      }
      if (o.op === 'reset') {
        return {
          ok: true,
          state: mkState({ status: 'playing', attemptsUsed: 0, attemptsLeft: 6, version: 0, candidates: mkCands(8), history: [], answer: null }),
        }
      }
      return { ok: false }
    }
    const q = makePage()
    await q.loadToday()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(q.data.status, 'result')
    q.jsData.pending = { requestId: 'old', catId: 'c2', version: 2 }
    q.setData({ showRank: true, streakDays: 1 })
    await q.onReset()
    assert.deepStrictEqual(deep(wxLog.opCalls.filter((c) => c.op === 'reset')), [{ op: 'reset' }])
    assert.strictEqual(q.data.status, 'ready')
    assert.strictEqual(q.data.finalStatus, 'playing')
    assert.strictEqual(q.data.attemptsUsed, 0)
    assert.strictEqual(q.data.version, 0)
    assert.strictEqual(q.data.history.length, 0)
    assert.strictEqual(q.data.answer, null)
    assert.strictEqual(q.data.remainingCount, 8)
    assert.strictEqual(q.data.selectedId, '')
    assert.strictEqual(q.data.gridList.length, 6)
    assert.strictEqual(q.data.searched, false)
    assert.strictEqual(q.data.showRank, false)
    assert.strictEqual(q.data.streakDays, 0)
    assert.strictEqual(q.data.resetting, false)
    assert.strictEqual(q.jsData.pending, null)
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '已重置，可以重答')

    // 重答失败：提示错误，按钮状态复位
    hooks.detectiveOp = async () => ({ ok: false, errMsg: '服务暂时不可用' })
    await q.onReset()
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '服务暂时不可用')
    assert.strictEqual(q.data.resetting, false)
  })

  await r.testAsync('重建今日题：调用 rebuild，清掉进度与榜单缓存，按新状态回到初始', async () => {
    resetLog()
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'rebuild') {
        return { ok: true, state: mkState({ status: 'playing', attemptsUsed: 0, version: 0, candidates: mkCands(10), answer: null }) }
      }
      return {
        ok: true,
        state: mkState({
          status: 'solved', attemptsUsed: 2, version: 2, candidates: [], remainingCount: 0,
          answer: { id: 'c2', name: '目标猫', area: '食堂', colour: '橘猫', gender: '公', photoPath: 'cloud://c2.jpg' },
        }),
      }
    }
    const p = makePage()
    await p.loadToday()
    await new Promise((r2) => setTimeout(r2, 0))
    assert.strictEqual(p.data.status, 'result')
    p.jsData.pending = { requestId: 'old', catId: 'c2', version: 2 }
    p.setData({ showRank: true, streakDays: 2 })
    await p.onRebuild()
    assert.deepStrictEqual(deep(wxLog.opCalls.filter((c) => c.op === 'rebuild')), [{ op: 'rebuild' }])
    assert.strictEqual(p.data.status, 'ready')
    assert.strictEqual(p.data.finalStatus, 'playing')
    assert.strictEqual(p.data.attemptsUsed, 0)
    assert.strictEqual(p.data.version, 0)
    assert.strictEqual(p.data.remainingCount, 10)
    assert.strictEqual(p.data.gridList.length, 6)
    assert.strictEqual(p.data.answer, null)
    assert.strictEqual(p.data.showRank, false)
    assert.strictEqual(p.data.streakDays, 0)
    assert.strictEqual(p.data.rebuilding, false)
    assert.strictEqual(p.jsData.pending, null)
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '今日题目已重建')

    // 重建失败：提示错误，状态复位
    hooks.detectiveOp = async () => ({ ok: false, errMsg: '重建失败啦' })
    await p.onRebuild()
    assert.strictEqual(wxLog.toasts[wxLog.toasts.length - 1], '重建失败啦')
    assert.strictEqual(p.data.rebuilding, false)
  })

  process.exit(r.report() ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
