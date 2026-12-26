// 猫乐园入口测试：侦探卡片状态文案、原有四款游戏成绩/总榜口径不变
// 运行：node codex_code/test_joy_detective.cjs
'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { createRunner } = require('./helpers/harness.cjs')

const ROOT = path.resolve(__dirname, '..')
const JOY_JS = path.join(ROOT, 'miniprogram/pages/joy/joy.js')
const r = createRunner('joy detective')

let pageDef = null
const hooks = {
  gameOp: async () => ({ ok: true, modes: {} }),
  detectiveOp: async () => ({ ok: true, state: null }),
}
const wxLog = { nav: [], toasts: [] }

function loadPage() {
  let captured = null
  const src = fs.readFileSync(JOY_JS, 'utf8').replace(/^import .*$/gm, '')
  const sandbox = {
    text_cfg: {
      app_name: '笃行猫谱',
      game: {
        desc_guess: 'g', desc_puzzle: 'p', desc_memory: 'm', desc_merge: 'mg', desc_detective: '每日一题推理找猫',
      },
    },
    showTab: () => {},
    gameOp: (...a) => hooks.gameOp(...a),
    detectiveOp: (...a) => hooks.detectiveOp(...a),
    wx: {
      navigateTo(o) { wxLog.nav.push(o); if (hooks.navFail && o.fail) o.fail(new Error('fail')) },
      showToast(o) { wxLog.toasts.push(o && o.title) },
    },
    console: { warn() {}, log() {}, error() {} },
    Promise, JSON, Math, Date, Array, Object, String, Number,
    Page(def) { captured = def },
  }
  vm.runInNewContext(src, sandbox, { filename: 'joy.js' })
  return captured
}

function makePage() {
  const p = {
    data: JSON.parse(JSON.stringify(pageDef.data)),
    jsData: JSON.parse(JSON.stringify(pageDef.jsData || {})),
  }
  p.setData = function (patch) { Object.assign(this.data, patch) }
  Object.keys(pageDef).forEach((k) => { if (typeof pageDef[k] === 'function') p[k] = pageDef[k].bind(p) })
  return p
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

;(async () => {
  pageDef = loadPage()

  await r.testAsync('GAMES 新增侦探入口且不挤占原有四款游戏：文案、图标、路径、初始状态', async () => {
    const p = makePage()
    p.onLoad()
    assert.strictEqual(p.data.games.length, 6)
    assert.deepEqual(p.data.games.map((g) => g.id), ['detective', 'eagleEye', 'guess', 'puzzle', 'memory', 'merge'])
    const det = p.data.games[0]
    assert.strictEqual(det.title, '猫谱侦探')
    assert.strictEqual(det.desc, '每日一题推理找猫')
    assert.strictEqual(det.icon, '/pages/public/images/info/btn/detective.svg')
    assert.strictEqual(det.path, '/pages/game/detective/detective')
    assert.deepEqual(det.modes, [])
    assert.strictEqual(det.statLabel, '')
    assert.strictEqual(det.statValue, '未开始')
    const original = p.data.games.slice(1)
    assert.deepEqual(original.map((g) => g.modes.length), [4, 2, 3, 3, 4])
    assert.ok(original.every((g) => g.statValue === '还没玩过' && g.statLabel === '最高分'))
    // 图标文件确实存在
    assert.ok(fs.existsSync(path.join(ROOT, 'miniprogram', det.icon)))
    assert.ok(fs.existsSync(path.join(ROOT, 'miniprogram', det.path + '.js')))
  })

  await r.testAsync('侦探今日状态：未开始 / 已猜 n 次 / n 步破案 / 已揭晓 / 异常回退', async () => {
    const cases = [
      [null, '未开始'],
      [{ status: 'playing', attemptsUsed: 0 }, '未开始'],
      [{ status: 'playing', attemptsUsed: 3 }, '已猜 3 次'],
      [{ status: 'playing', attemptsUsed: 5 }, '已猜 5 次'],
      [{ status: 'solved', attemptsUsed: 1 }, '1 步破案'],
      [{ status: 'solved', attemptsUsed: 6 }, '6 步破案'],
      [{ status: 'failed', attemptsUsed: 6 }, '已揭晓'],
      [{ status: 'playing', attemptsUsed: 0, insufficient: true }, '未开始'],
      [{ status: 'playing', attemptsUsed: 2, paused: true }, '未开始'],
    ]
    for (const [state, expect] of cases) {
      hooks.detectiveOp = async () => ({ ok: true, state })
      hooks.gameOp = async () => ({ ok: true, modes: {} })
      const p = makePage()
      p.onLoad()
      await p.refreshBestScores()
      const det = p.data.games.find((g) => g.id === 'detective')
      assert.strictEqual(det.statValue, expect, JSON.stringify(state))
      assert.ok(p.data.games.filter((g) => g.id !== 'detective').every((g) => g.statValue === '还没玩过' && !String(g.statValue).includes('步')))
    }
    // 接口失败 / 未返回时保持未开始，不伪造成绩
    hooks.detectiveOp = async () => ({ ok: false, errMsg: 'x' })
    const p2 = makePage()
    p2.onLoad()
    await p2.refreshBestScores()
    assert.strictEqual(p2.data.games.find((g) => g.id === 'detective').statValue, '未开始')
  })

  await r.testAsync('原有四款游戏成绩口径不变：仍取各模式最高分；侦探不读写 game_record', async () => {
    const calls = []
    hooks.gameOp = async (o) => {
      calls.push({ fn: 'gameOp', o })
      return { ok: true, modes: { sprint: { score: 120 }, challenge: { score: 88 }, puzzle3: { score: 60 }, memory6: { score: 200 }, merge5: { score: 300 } } }
    }
    hooks.detectiveOp = async (o) => {
      calls.push({ fn: 'detectiveOp', o })
      return { ok: true, state: { status: 'solved', attemptsUsed: 2 } }
    }
    const p = makePage()
    p.onLoad()
    await p.refreshBestScores()
    assert.deepEqual(calls, [{ fn: 'gameOp', o: { op: 'myBest' } }, { fn: 'detectiveOp', o: { op: 'today' } }])
    const statOf = (page, id) => page.data.games.find((g) => g.id === id).statValue
    assert.strictEqual(statOf(p, 'eagleEye'), '还没玩过')
    assert.strictEqual(statOf(p, 'guess'), '120 分')
    assert.strictEqual(statOf(p, 'puzzle'), '60 分')
    assert.strictEqual(statOf(p, 'memory'), '200 分')
    assert.strictEqual(statOf(p, 'merge'), '300 分')
    assert.strictEqual(statOf(p, 'detective'), '2 步破案')
    // 未登录导致 gameOp 失败：侦探状态仍可显示，原四款保持未玩
    hooks.gameOp = async () => { throw new Error('not login') }
    const p2 = makePage()
    p2.onLoad()
    await p2.refreshBestScores()
    assert.ok(p2.data.games.filter((g) => g.id !== 'detective').every((g) => g.statValue === '还没玩过'))
    assert.strictEqual(p2.data.games.find((g) => g.id === 'detective').statValue, '2 步破案')
  })

  await r.testAsync('综合总榜仍只走 gameOp(ranks,total)，渲染与失败兜底不变', async () => {
    const calls = []
    hooks.gameOp = async (o) => {
      calls.push(o)
      if (o.op === 'ranks') {
        return { ok: true, total: [{ rank: 1, nickname: '甲', score: 999 }], totalMine: { rank: 7, score: 10 } }
      }
      return { ok: true, modes: {} }
    }
    const p = makePage()
    p.onLoad()
    await p.loadTotalRank()
    assert.deepEqual(calls, [{ op: 'ranks', mode: 'total' }])
    assert.strictEqual(p.data.rankLoading, false)
    assert.strictEqual(p.data.rankError, false)
    assert.strictEqual(p.data.rankList.length, 1)
    assert.deepEqual(p.data.myRank, { rank: 7, score: 10 })

    hooks.gameOp = async () => ({ ok: false, errMsg: 'down' })
    await p.loadTotalRank()
    assert.strictEqual(p.data.rankError, true)
    assert.deepEqual(p.data.rankList, [])
    assert.strictEqual(p.data.myRank, null)
  })

  await r.testAsync('入口跳转：走 GAMES 里的 path，失败提示不变', async () => {
    wxLog.nav = []
    wxLog.toasts = []
    const p = makePage()
    p.onLoad()
    p.openGame({ currentTarget: { dataset: { path: '/pages/game/detective/detective' } } })
    assert.strictEqual(wxLog.nav[0].url, '/pages/game/detective/detective')
    hooks.navFail = true
    p.openGame({ currentTarget: { dataset: { path: '/pages/game/detective/detective' } } })
    assert.strictEqual(wxLog.toasts[0], '暂时进不去，稍后再试')
    hooks.navFail = false
    // 无 path 不跳转
    const before = wxLog.nav.length
    p.openGame({ currentTarget: { dataset: {} } })
    assert.strictEqual(wxLog.nav.length, before)
    await flush()
  })

  process.exit(r.report() ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
