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
  loadFilter: async () => ({}),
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
    loadFilter: (...a) => hooks.loadFilter(...a),
    cat_status_adopt: ['未领养', '已领养', '寻找领养中'],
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
  hooks.loadFilter = async () => ({})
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
  const st = Object.assign({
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
  if (over && Array.isArray(over.candidates) && over.remainingCount === undefined) {
    st.remainingCount = over.candidates.filter((c) => !c.eliminated).length
  }
  return st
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

  await r.testAsync('页内搜索：输入后候选区直接变结果，已排除也能选，清空回到随机候选', async () => {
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

    // 排除状态不限制选择：已排除的猫也能选，允许浪费一次机会
    wxLog.toasts = []
    p.onSelect({ currentTarget: { dataset: { id: 'c3' } } })
    assert.strictEqual(p.data.selectedId, 'c3')
    assert.strictEqual(p.data.selectedName, '大橘')

    // 改选另一只：选中并高亮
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
    assert.deepStrictEqual(p.data.history[0].marks.map((m) => m.state), ['wrong', 'wrong', 'ok', 'unknown'])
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
      ['INVALID_GUESS', '这只已经猜过啦，换一只'],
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
            initialClue: { photoId: 'p2', grid: 3, count: 6, indices: [0, 1, 2, 3, 4, 5], blur: { type: 'css', radius: 3 }, rotation: 180, photoPath: 'cloud://c2/clue.jpg' },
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
    // 结算页仍保留初始线索（隐藏谜底时用它顶替答案照片）
    assert.ok(p.data.initialClue && p.data.initialClue.photoUrl)
    assert.strictEqual(p.data.initialClue.corner, 'bl')
    assert.strictEqual(p.data.initialClue.maskRotation, 180)
    // 结算线索表始终只显示对错符号，不展示具体线索值；隐藏谜底后猫名打码
    assert.strictEqual(p.data.answerHidden, false)
    assert.strictEqual(p.data.clueRows.length, 3)
    assert.strictEqual(p.data.clueRows[0].name, '甲')
    assert.ok(p.data.clueRows.every((row) => row.marks.every((m) => m.value === '')))
    const navBefore = wxLog.nav.length
    const previewBefore = wxLog.previews.length
    p.toggleAnswer()
    assert.strictEqual(p.data.answerHidden, true)
    assert.ok(p.data.initialClue && p.data.initialClue.photoUrl, '隐藏谜底时仍可展示线索碎片')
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
    assert.ok(p.data.clueRows.every((row) => row.marks.every((m) => m.value === '')))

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

  await r.testAsync('作答后保留初始线索并自动收起；候选池保持全部猫，仅剩余数变化', async () => {
    resetLog()
    const cands = mkCands(8).map((c, i) => Object.assign({}, c, i < 2 ? { eliminated: true } : {}))
    const clue = {
      photoId: 'p1', grid: 3, count: 6, indices: [0, 1, 2, 3, 4, 5],
      blur: { type: 'css', radius: 3 }, rotation: 90, photoPath: 'cloud://answer.jpg',
    }
    const playingState = () => mkState({
      status: 'playing', attemptsUsed: 1, attemptsLeft: 5, version: 1,
      totalCandidates: 8, remainingCount: 6, candidates: cands,
      history: [mkHistoryRow(1, '猫1', 2, [true, true, false, false])],
      initialClue: clue,
    })
    hooks.detectiveOp = async () => ({ ok: true, state: playingState() })
    const p = makePage()
    await p.loadToday()
    // 线索框保留，按 rotation 裁到右下角，作答后自动收起
    assert.ok(p.data.initialClue && p.data.initialClue.photoUrl)
    assert.strictEqual(p.data.initialClue.corner, 'br')
    assert.strictEqual(p.data.initialClue.maskRotation, 90)
    assert.strictEqual(p.data.clueCollapsed, true)
    // 小字用服务端真实剩余数，选项池仍是全部候选（含 eliminated 标记）
    assert.strictEqual(p.data.remainingCount, 6)
    assert.strictEqual(p.jsData.candidates.length, 8)
    assert.strictEqual(p.jsData.remainingIds.length, 6)
    assert.strictEqual(p.data.gridList.length, 6)
    // 已排除的猫可被随机抽到，也能选中提交（允许浪费一次机会）
    p.setData({ gridList: cands.slice(0, 6) })
    p.onSelect({ currentTarget: { dataset: { id: 'c1' } } })
    assert.strictEqual(p.data.selectedId, 'c1')
    p.onSelect({ currentTarget: { dataset: { id: 'c3' } } })
    assert.strictEqual(p.data.selectedId, 'c3')
    // 手动展开后再次同步同一进度不会重新收起
    p.toggleClueCollapsed()
    assert.strictEqual(p.data.clueCollapsed, false)
    await p.applyState(playingState(), { resetSelection: true })
    assert.strictEqual(p.data.clueCollapsed, false)
    // 重答回到未作答：自动展开
    await p.applyState(mkState({ status: 'playing', attemptsUsed: 0, attemptsLeft: 6, version: 0, candidates: mkCands(8), initialClue: clue }), { resetSelection: true })
    assert.strictEqual(p.data.clueCollapsed, false)
  })

  await r.testAsync('筛选：首页同款面板（校区/区域、花色、性别、领养），筛选后随机批次与搜索都受限', async () => {
    resetLog()
    hooks.loadFilter = async () => ({
      campuses: ['南校园', '东校园'],
      area: [
        { campus: '南校园', name: '食堂' },
        { campus: '南校园', name: '图书馆' },
        { campus: '东校园', name: '教学楼' },
      ],
      colour: ['橘猫', '白猫', '狸花'],
    })
    const cands = [
      { id: 'c1', name: '大橘', campus: '南校园', area: '食堂', colour: '橘猫', gender: '公', adopt: '未领养', avatarPath: 'cloud://c1.jpg' },
      { id: 'c2', name: '小白', campus: '南校园', area: '图书馆', colour: '白猫', gender: '母', adopt: '已领养', avatarPath: 'cloud://c2.jpg' },
      { id: 'c3', name: '小狸', campus: '东校园', area: '教学楼', colour: '狸花', gender: '公', adopt: '未领养', avatarPath: 'cloud://c3.jpg' },
      { id: 'c4', name: '大橘二号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '母', adopt: '寻找领养中', avatarPath: 'cloud://c4.jpg' },
      { id: 'c5', name: '大橘三号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '公', adopt: '未领养', avatarPath: 'cloud://c5.jpg' },
      { id: 'c6', name: '大橘四号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '公', adopt: '未领养', avatarPath: 'cloud://c6.jpg' },
      { id: 'c7', name: '大橘五号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '母', adopt: '未领养', avatarPath: 'cloud://c7.jpg' },
      { id: 'c8', name: '大橘六号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '公', adopt: '未领养', avatarPath: 'cloud://c8.jpg' },
      { id: 'c9', name: '大橘七号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '母', adopt: '未领养', avatarPath: 'cloud://c9.jpg' },
      { id: 'c10', name: '大橘八号', campus: '东校园', area: '教学楼', colour: '橘猫', gender: '公', adopt: '未领养', avatarPath: 'cloud://c10.jpg' },
    ]
    hooks.detectiveOp = async (o) => {
      wxLog.opCalls.push(o)
      if (o.op === 'today') return { ok: true, state: mkState({ candidates: cands }) }
      if (o.op === 'search') return { ok: true, dayKey: '2026-12-24', keyword: o.keyword, total: 1, list: [cands[0]] }
      return { ok: false }
    }
    const p = makePage()
    p.onLoad()
    await new Promise((r2) => setTimeout(r2, 0))
    // 筛选配置：校区/花色来自后台配置，性别与领养用本地固定项
    assert.deepStrictEqual(deep(p.data.filters.map((f) => f.name)), ['校区', '花色', '性别', '领养'])
    const areaF = p.data.filters[0]
    assert.deepStrictEqual(deep(areaF.category.map((c) => c.name)), ['全部校区', '南校园', '东校园'])
    assert.deepStrictEqual(deep(areaF.category[1].items.map((it) => it.name)), ['食堂', '图书馆'])
    assert.deepStrictEqual(deep(p.data.filters[1].category[0].items.map((it) => it.name)), ['橘猫', '白猫', '狸花'])
    assert.deepStrictEqual(deep(p.data.filters[2].category[0].items.map((it) => it.name)), ['公', '母'])
    assert.deepStrictEqual(deep(p.data.filters[3].category[0].items.map((it) => it.name)), ['未领养', '已领养', '寻找领养中'])

    // 打开面板，选「东校园」+「橘猫」
    p.onFilterToggle()
    assert.strictEqual(p.data.filtersShow, true)
    p.onFilterPick({ currentTarget: { dataset: { cat: 2 } } })
    p.onFilterTab({ currentTarget: { dataset: { index: 1 } } })
    assert.strictEqual(p.data.filtersSub, 1)
    p.onFilterPick({ currentTarget: { dataset: { cat: 0, item: 0 } } })
    assert.deepStrictEqual(deep(p.data.filtersTabCounts), [1, 1, 0, 0])
    // 面板里的选择尚未应用
    assert.strictEqual(p.data.filterActive, false)
    p.onFilterConfirm()
    assert.strictEqual(p.data.filtersShow, false)
    assert.strictEqual(p.data.filterActive, true)
    assert.strictEqual(p.data.filterCampusLabel, '东校园')
    assert.strictEqual(p.data.hasMoreBatches, true)
    assert.strictEqual(p.data.gridList.length, 6)
    assert.ok(p.data.gridList.every((c) => c.campus === '东校园' && c.colour === '橘猫'))
    // 换一批仍只抽符合条件的猫（东校园 + 橘猫共 7 只，超过一批 6 只）
    for (let i = 0; i < 5; i++) {
      p.onBatch()
      assert.strictEqual(p.data.gridList.length, 6)
      assert.ok(p.data.gridList.every((c) => c.campus === '东校园' && c.colour === '橘猫'))
    }
    // 换一批、重新应用筛选后清空选中
    const firstPick = p.data.gridList[0]
    p.onSelect({ currentTarget: { dataset: { id: firstPick.id } } })
    assert.strictEqual(p.data.selectedId, firstPick.id)
    p.onBatch()
    assert.strictEqual(p.data.selectedId, '')
    assert.strictEqual(p.data.selectedName, '')
    p.onSelect({ currentTarget: { dataset: { id: p.data.gridList[0].id } } })
    p.onFilterToggle()
    p.onFilterConfirm()
    assert.strictEqual(p.data.selectedId, '')
    // 已选中的猫被筛掉时清空选择
    p.setData({ selectedId: 'c2', selectedName: '小白' })
    p.onFilterToggle()
    p.onFilterTab({ currentTarget: { dataset: { index: 0 } } })
    p.onFilterPick({ currentTarget: { dataset: { cat: 0 } } }) // 回到全部校区
    p.onFilterTab({ currentTarget: { dataset: { index: 2 } } })
    p.onFilterPick({ currentTarget: { dataset: { cat: 0 } } })
    p.onFilterPick({ currentTarget: { dataset: { cat: 0, item: 0 } } }) // 性别=公
    p.onFilterConfirm()
    assert.strictEqual(p.data.selectedId, '')
    assert.strictEqual(p.data.filterCampusLabel, '')
    assert.ok(p.data.gridList.every((c) => c.gender === '公' && c.colour === '橘猫'))

    // 取消：面板内新改的选择全部回退
    p.onFilterToggle()
    p.onFilterTab({ currentTarget: { dataset: { index: 3 } } })
    p.onFilterPick({ currentTarget: { dataset: { cat: 0, item: 0 } } })
    assert.ok(p.data.filters.some((f) => f.key === 'adopt' && !f.category[0].all_active))
    p.onFilterCancel()
    assert.strictEqual(p.data.filtersShow, false)
    // 回到取消前面板里的状态：花色=橘猫、性别=公，新点的领养被丢弃
    const afterCancel = (key) => p.data.filters.find((f) => f.key === key)
    assert.strictEqual(afterCancel('adopt').category[0].all_active, true)
    assert.strictEqual(afterCancel('gender').category[0].items.find((it) => it.name === '公').active, true)
    assert.strictEqual(afterCancel('colour').category[0].items.find((it) => it.name === '橘猫').active, true)

    // 搜索结果也按当前筛选条件查询
    wxLog.opCalls = []
    p.setData({ searchKeyword: '大', selectedId: 'c1', selectedName: '大白' })
    await p.runSearch('大')
    const searchCall = wxLog.opCalls.find((o) => o.op === 'search')
    assert.deepStrictEqual(deep(searchCall.filters), {
      regions: [],
      colours: ['橘猫'],
      genders: ['公'],
      adopts: [],
    })
    assert.strictEqual(p.data.searched, true)
    assert.strictEqual(p.data.searchTotal, 1)
    assert.strictEqual(p.data.selectedId, '')
    assert.strictEqual(p.data.selectedName, '')

    // 重置后恢复全部候选池，筛选状态清空
    p.clearSearch()
    p.onFilterToggle()
    p.onFilterReset()
    p.onFilterConfirm()
    assert.strictEqual(p.data.filterActive, false)
    assert.strictEqual(p.data.filterCampusLabel, '')
    assert.strictEqual(p.data.gridList.length, 6)
    assert.ok(p.jsData.candidates.every((c) => p.jsData.remainingIds.includes(c.id)))
  })

  await r.testAsync('笔记标记：优先用后端 state，缺省按 ok 兼容旧数据，缺失为未知', async () => {
    resetLog()
    const row = {
      step: 1, catId: 'c1', name: '猫1', at: 1000, eliminated: 2,
      marks: [
        { key: 'area', label: '区域', value: '食堂', ok: false, state: 'unknown' },
        { key: 'colour', label: '花色', value: '橘猫', ok: false, state: 'wrong' },
        { key: 'gender', label: '性别', value: '公', ok: true, state: 'ok' },
        { key: 'adopt', label: '领养', value: '未领养', ok: true },
      ],
    }
    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ history: [row] }) })
    const p = makePage()
    await p.loadToday()
    assert.deepStrictEqual(p.data.history[0].marks.map((m) => m.state), ['unknown', 'wrong', 'ok', 'ok'])
    assert.deepStrictEqual(p.data.history[0].marks.map((m) => m.ok), [false, false, true, true])
    assert.deepStrictEqual(p.data.clueRows[0].marks.map((m) => m.state), ['unknown', 'wrong', 'ok', 'ok'])

    const legacy = {
      step: 1, name: '猫1',
      marks: [
        { key: 'area', label: '区域', value: '食堂', ok: true },
        { key: 'colour', label: '花色', value: '橘猫', ok: false },
        { key: 'gender', label: '性别', value: '公' },
      ],
    }
    hooks.detectiveOp = async () => ({ ok: true, state: mkState({ history: [legacy] }) })
    const q = makePage()
    await q.loadToday()
    assert.deepStrictEqual(q.data.history[0].marks.map((m) => m.state), ['ok', 'wrong', 'unknown'])
    assert.deepStrictEqual(q.data.history[0].marks.map((m) => m.ok), [true, false, false])
  })

  process.exit(r.report() ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
