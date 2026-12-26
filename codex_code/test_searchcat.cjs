// searchCat 组件行为测试：直接加载真实 searchCat.js（把 import 替换为注入依赖）
// 运行：node codex_code/test_searchcat.cjs
'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const { createFakeDb } = require('./helpers/fakeDb.cjs')
const { createRunner } = require('./helpers/harness.cjs')

const r = createRunner('searchCat')
const COMPONENT_PATH = path.join(ROOT, 'miniprogram/components/searchCat/searchCat.js')

function regReplace(raw) {
  const sp = '*.?+$^[](){}|\\/'
  for (const ch of sp) raw = raw.replace(ch, '\\' + ch)
  return raw
}

const depsState = {
  getAvatar: async (ids) => ids.map((id) => 'avatar://' + id),
}

let currentDb = null
let loadErr = null
let DEF = null

function loadComponent() {
  let captured = null
  const src = fs.readFileSync(COMPONENT_PATH, 'utf8')
    .replace(/^import\s+\{\s*getAvatar\s*\}\s+from\s+["'][^"']+["'];?\s*$/m, 'const { getAvatar } = __deps.cat;')
    .replace(/^import\s+\{\s*regReplace\s*\}\s+from\s+["'][^"']+["'];?\s*$/m, 'const { regReplace } = __deps.utils;')
    .replace(/^import\s+config\s+from\s+["'][^"']+["'];?\s*$/m, 'const config = __deps.config;')
    .replace(/const app = getApp\(\);/, 'const app = __deps.getApp();')
  const sandbox = {
    __deps: {
      cat: { getAvatar: (ids) => depsState.getAvatar(ids) },
      utils: { regReplace },
      config: { text: {} },
      getApp: () => ({ cloud: { db: { collection: (name) => currentDb.collection(name) } } }),
    },
    Component(def) { captured = def },
    wx: null,
    console: { warn() {}, log() {}, error() {} },
    Promise, JSON, Math, Date, Array, Object, String, Number, RegExp, Error,
  }
  vm.runInNewContext(src, sandbox, { filename: 'searchCat.js' })
  if (!captured) throw new Error('Component() not captured')
  return captured
}

try {
  DEF = loadComponent()
} catch (e) {
  loadErr = e
}

function makeCats(n) {
  const out = []
  for (let i = 1; i <= n; i++) {
    const id = 'cat' + String(i).padStart(3, '0')
    out.push({ _id: id, name: '猫' + String(i).padStart(3, '0'), nickname: i % 10 === 0 ? '昵称' + i : '', campus: '南校园', area: '食堂' })
  }
  return out
}

function makeInst(opts) {
  const o = opts || {}
  const fake = o.fakeDb || createFakeDb({ cat: o.cats || [] })
  const log = {
    loading: 0,
    hide: 0,
    toasts: [],
    events: [],
    findCalls: [],
    avatarCalls: [],
  }
  let findImpl = o.find || null
  const db = {
    collection(name) {
      return {
        find(query, options) {
          log.findCalls.push({ query, options })
          if (findImpl) return findImpl(query, options, log.findCalls.length)
          return fake.collection(name).find(query, options)
        },
      }
    },
  }
  currentDb = db
  const wxStub = {
    showLoading() { log.loading++ },
    hideLoading() { log.hide++ },
    showToast(o2) { log.toasts.push(o2 && o2.title) },
  }
  depsState.getAvatar = o.getAvatar || (async (ids) => {
    log.avatarCalls.push(ids.slice())
    return ids.map((id) => 'avatar://' + id)
  })
  const sandboxWx = wxStub
  if (!DEF || !DEF.methods) return { def: DEF, inst: null, log }
  const inst = {
    properties: Object.assign({ show: false, disabledIds: [], selfId: '', allowedIds: null }, o.props || {}),
    data: JSON.parse(JSON.stringify(DEF.data)),
    setData(patch) { Object.assign(this.data, patch) },
    triggerEvent(name, detail) { log.events.push({ name, detail }) },
    __wx: sandboxWx,
  }
  Object.keys(DEF.methods).forEach((k) => { inst[k] = DEF.methods[k].bind(inst) })
  // sandbox 里的 wx 是模块级全局，用 currentWx 间接转发
  currentWx = sandboxWx
  inst.log = log
  return inst
}

// 模块内 wx 引用指向的全局对象：在 load 阶段已绑定 sandbox.wx，需要在执行前替换
// 做法：重新加载组件时把 wx 替换为转发代理，调用时读取 currentWx
function reloadWithWxProxy() {
  let captured = null
  const src = fs.readFileSync(COMPONENT_PATH, 'utf8')
    .replace(/^import\s+\{\s*getAvatar\s*\}\s+from\s+["'][^"']+["'];?\s*$/m, 'const { getAvatar } = __deps.cat;')
    .replace(/^import\s+\{\s*regReplace\s*\}\s+from\s+["'][^"']+["'];?\s*$/m, 'const { regReplace } = __deps.utils;')
    .replace(/^import\s+config\s+from\s+["'][^"']+["'];?\s*$/m, 'const config = __deps.config;')
    .replace(/const app = getApp\(\);/, 'const app = __deps.getApp();')
  const sandbox = {
    __deps: {
      cat: { getAvatar: (ids) => depsState.getAvatar(ids) },
      utils: { regReplace },
      config: { text: {} },
      getApp: () => ({ cloud: { db: { collection: (name) => currentDb.collection(name) } } }),
    },
    Component(def) { captured = def },
    wx: {
      showLoading(o) { currentWx.showLoading(o) },
      hideLoading() { currentWx.hideLoading() },
      showToast(o) { currentWx.showToast(o) },
    },
    console: { warn() {}, log() {}, error() {} },
    Promise, JSON, Math, Date, Array, Object, String, Number, RegExp, Error,
  }
  vm.runInNewContext(src, sandbox, { filename: 'searchCat.js' })
  return captured
}

let currentWx = { showLoading() {}, hideLoading() {}, showToast() {} }

;(async () => {
  if (loadErr) {
    console.error('加载 searchCat.js 失败：', loadErr)
    process.exit(1)
  }
  DEF = reloadWithWxProxy()

  await r.testAsync('原行为回归：未传 allowedIds 时按正名/昵称搜索，头像、已添加、自己标记与事件不变', async () => {
    const cats = [
      { _id: 'a1', name: '豆豆', nickname: '黑豆', campus: '南校园', area: '食堂' },
      { _id: 'a2', name: '大橘', nickname: 'orange', campus: '南校园', area: '图书馆' },
      { _id: 'a3', name: '豆豆二号', nickname: '小豆', campus: '南校园', area: '食堂' },
    ]
    const t = makeInst({ cats, props: { disabledIds: ['a1'], selfId: 'a2' } })
    t.data.filters_input = '黑豆'
    const ret = await t.doSearchCat()
    assert.strictEqual(ret, undefined)
    assert.strictEqual(t.log.loading, 1)
    assert.strictEqual(t.log.hide, 1)
    assert.strictEqual(t.data.jsData.loading, false)
    assert.strictEqual(t.data.searchCats.length, 1)
    assert.strictEqual(t.data.searchCats[0]._id, 'a1')
    assert.strictEqual(t.data.searchCats[0].avatar, 'avatar://a1')
    assert.strictEqual(t.data.searchCats[0]._disabled, true)
    assert.strictEqual(t.data.searchCats[0]._isSelf, false)

    // 查询不带范围条件、不走分页 options（保持单次 find 原行为）
    const call = t.log.findCalls[0]
    assert.strictEqual(call.options, undefined)
    const q = JSON.stringify(call.query)
    assert.ok(q.includes('"deleted":{"$ne":1}'))
    assert.ok(!q.includes('"_id":{"$in"'))
    assert.ok(call.query.$or && call.query.$or.length === 2)

    // 正名搜索
    t.data.filters_input = '豆'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id).sort(), ['a1', 'a3'])
    assert.strictEqual(t.data.searchCats.find((c) => c._id === 'a3')._disabled, false)

    // 昵称搜索
    t.data.filters_input = 'orange'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['a2'])
    assert.strictEqual(t.data.searchCats[0]._isSelf, true)

    // 空关键字不查库
    const before = t.log.findCalls.length
    t.data.filters_input = '   '
    await t.doSearchCat()
    assert.strictEqual(t.log.findCalls.length, before + 1) // 空格仍算输入，由 regReplace 后走原逻辑
    t.data.filters_input = ''
    await t.doSearchCat()
    assert.strictEqual(t.log.findCalls.length, before + 1)

    // 选中事件：a2 是自己（selfId）不可选，a3 正常派发
    t.data.searchCats = [
      { _id: 'a2', name: '大橘', _disabled: false, _isSelf: true },
      { _id: 'a3', name: '豆豆二号', _disabled: false, _isSelf: false },
    ]
    await t.searchSelectCat({ currentTarget: { dataset: { index: 0 } } })
    assert.strictEqual(t.log.events.length, 0)
    assert.strictEqual(t.log.toasts[0], '不能选择自己')
    await t.searchSelectCat({ currentTarget: { dataset: { index: 1 } } })
    assert.strictEqual(t.log.events.length, 1)
    assert.strictEqual(t.log.events[0].name, 'select')
    assert.strictEqual(t.log.events[0].detail._id, 'a3')

    // 已添加（disabledIds）不可选
    t.data.searchCats = [{ _id: 'a1', _disabled: true, _isSelf: false }]
    const evCount = t.log.events.length
    await t.searchSelectCat({ currentTarget: { dataset: { index: 0 } } })
    assert.strictEqual(t.log.events.length, evCount)
  })

  await r.testAsync('allowedIds 未传 / undefined / null：保持原查询，不附加范围', async () => {
    const cats = makeCats(3)
    for (const val of [undefined, null]) {
      const t = makeInst({ cats, props: { allowedIds: val } })
      // 覆盖 properties 键为 undefined 模拟“属性未传”
      t.properties.allowedIds = val
      t.data.filters_input = '猫001'
      await t.doSearchCat()
      const q = JSON.stringify(t.log.findCalls[0].query)
      assert.ok(!q.includes('"_id":{"$in"'), 'value=' + val)
      assert.strictEqual(t.log.findCalls[0].options, undefined)
      assert.deepEqual(t.data.searchCats.map((c) => c._id), ['cat001'])
    }
  })

  await r.testAsync('allowedIds 为空数组：直接返回空，不查库、不显示 loading、不全库返回', async () => {
    const t = makeInst({ cats: makeCats(5), props: { allowedIds: [] } })
    t.data.filters_input = '猫'
    t.data.searchCats = [{ _id: 'stale' }]
    const ret = await t.doSearchCat()
    assert.strictEqual(ret, false)
    assert.strictEqual(t.log.findCalls.length, 0)
    assert.strictEqual(t.log.avatarCalls.length, 0)
    assert.strictEqual(t.log.loading, 0)
    assert.deepEqual(t.data.searchCats, [])
    assert.strictEqual(t.data.jsData.loading, false)
  })

  await r.testAsync('传入范围：查询与名字条件取交集，正名/昵称可搜，范围外和已排除项搜不到', async () => {
    const cats = [
      { _id: 'c1', name: '豆豆', nickname: '黑豆', campus: '南校园', area: '食堂' },
      { _id: 'c2', name: '大橘', nickname: 'orange', campus: '南校园', area: '图书馆' },
      { _id: 'c3', name: '豆豆二号', nickname: '小豆', campus: '南校园', area: '食堂' },
      { _id: 'c4', name: '豆花', nickname: '', campus: '南校园', area: '食堂' },
    ]
    const t = makeInst({ cats, props: { allowedIds: ['c1', 'c2'] } })
    t.data.filters_input = '豆'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['c1'])
    const call = t.log.findCalls[0]
    assert.strictEqual(call.options.limit, 500)
    assert.strictEqual(call.options.skip, 0)
    const q = call.query
    assert.ok(Array.isArray(q.$and) && q.$and.length === 2)
    assert.ok(q.$and.some((c) => c._id && Array.isArray(c._id.$in) && c._id.$in.join(',') === 'c1,c2'))
    assert.ok(q.$and.some((c) => Array.isArray(c.$or)))
    assert.ok(q.deleted && q.deleted.$ne === 1)

    // 昵称匹配且在范围内
    t.data.filters_input = 'orange'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['c2'])

    // 正名在库但不在范围（已排除 / 范围外）→ 搜不到
    t.data.filters_input = '豆花'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats, [])
    t.data.filters_input = '小豆'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats, [])

    // 范围外但同名关键字：c3 不返回
    t.data.filters_input = '豆豆二号'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats, [])

    // 头像只用命中结果请求
    assert.strictEqual(t.log.avatarCalls[t.log.avatarCalls.length - 1].length, 0)
  })

  await r.testAsync('范围内候选超过单页：分页取完，末页候选也能搜到', async () => {
    const cats = makeCats(700)
    const allowed = cats.slice(0, 650).map((c) => c._id) // 650 > 500 单页
    const t = makeInst({ cats, props: { allowedIds: allowed } })
    t.data.filters_input = '猫'
    await t.doSearchCat()
    assert.strictEqual(t.data.searchCats.length, 650)
    assert.strictEqual(t.log.findCalls.length, 2)
    assert.strictEqual(t.log.findCalls[0].options.skip, 0)
    assert.strictEqual(t.log.findCalls[0].options.limit, 500)
    assert.strictEqual(t.log.findCalls[1].options.skip, 500)
    const ids = new Set(t.data.searchCats.map((c) => c._id))
    assert.ok(ids.has('cat650'))
    assert.ok(!ids.has('cat651'))
    assert.strictEqual(t.log.loading, 1)
    assert.strictEqual(t.log.hide, 1)
    assert.strictEqual(t.data.jsData.loading, false)

    // 末页候选按名字也能搜到
    t.data.filters_input = '猫650'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['cat650'])
  })

  await r.testAsync('范围变化：清空旧结果并递增序号，旧范围的结果不会留下', async () => {
    const cats = [
      { _id: 'c1', name: '豆豆', nickname: '', campus: '南校园', area: '食堂' },
      { _id: 'c2', name: '豆苗', nickname: '', campus: '南校园', area: '食堂' },
    ]
    const t = makeInst({ cats, props: { allowedIds: ['c1', 'c2'] } })
    t.data.filters_input = '豆'
    await t.doSearchCat()
    assert.strictEqual(t.data.searchCats.length, 2)
    const seqBefore = t.data.jsData.seq
    t.properties.allowedIds = ['c2']
    // 触发属性 observer
    DEF.properties.allowedIds.observer.call(t)
    assert.deepEqual(t.data.searchCats, [])
    assert.strictEqual(t.data.jsData.seq, seqBefore + 1)
    t.data.filters_input = '豆'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['c2'])
  })

  await r.testAsync('过期响应被丢弃：慢请求晚到不覆盖新结果，loading 状态正确', async () => {
    const cats = [
      { _id: 'c1', name: '豆豆', nickname: '', campus: '南校园', area: '食堂' },
      { _id: 'c2', name: '豆苗', nickname: '', campus: '南校园', area: '食堂' },
    ]
    const pending = []
    const t = makeInst({
      props: { allowedIds: ['c1', 'c2'] },
      find: (query) => new Promise((resolve) => { pending.push({ query, resolve }) }),
    })
    t.data.filters_input = '豆'
    const p1 = t.doSearchCat()
    await Promise.resolve(); await Promise.resolve()
    assert.strictEqual(pending.length, 1)
    assert.strictEqual(t.data.jsData.loading, true)

    // 范围变化：清空并复位 loading，同时隐藏 loading 提示
    t.properties.allowedIds = ['c1']
    DEF.properties.allowedIds.observer.call(t)
    assert.deepEqual(t.data.searchCats, [])
    assert.strictEqual(t.data.jsData.loading, false)
    assert.strictEqual(t.log.hide, 1)

    // 用新范围再搜
    const p2 = t.doSearchCat()
    await Promise.resolve(); await Promise.resolve()
    assert.strictEqual(pending.length, 2)
    // 新请求先返回
    pending[1].resolve({ result: [{ _id: 'c1', name: '豆豆' }] })
    await p2
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['c1'])
    assert.strictEqual(t.data.jsData.loading, false)
    // 旧请求后返回：丢弃，不覆盖
    pending[0].resolve({ result: [{ _id: 'c1', name: '豆豆' }, { _id: 'c2', name: '豆苗' }] })
    const r1 = await p1
    assert.strictEqual(r1, false)
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['c1'])
    // 旧请求的 finally 不再重复 hideLoading（observer 1 次 + 新请求结束 1 次）
    assert.strictEqual(t.log.hide, 2)
  })

  await r.testAsync('选中前再校验：范围外 / 已添加 / 自己 不可选，范围内正常派发 select', async () => {
    const cats = [
      { _id: 'c1', name: '豆豆', nickname: '' },
      { _id: 'c2', name: '豆苗', nickname: '' },
      { _id: 'c3', name: '豆花', nickname: '' },
    ]
    const t = makeInst({ cats, props: { allowedIds: ['c1', 'c2', 'c3'], disabledIds: ['c2'], selfId: 'c3' } })
    t.data.filters_input = '豆'
    await t.doSearchCat()
    // 选中前范围收窄：c2 已不在范围
    t.properties.allowedIds = ['c1']
    t.data.searchCats = t.data.searchCats.map((c) => Object.assign({}, c, { _disabled: false, _isSelf: false }))
    await t.searchSelectCat({ currentTarget: { dataset: { index: 1 } } })
    assert.strictEqual(t.log.events.length, 0)

    // 范围内 c1 正常选中
    await t.searchSelectCat({ currentTarget: { dataset: { index: 0 } } })
    assert.strictEqual(t.log.events.length, 1)
    assert.strictEqual(t.log.events[0].detail._id, 'c1')

    // 已添加禁选（恢复完整范围）
    t.properties.allowedIds = ['c1', 'c2', 'c3']
    t.data.searchCats = [
      { _id: 'c1', _disabled: false, _isSelf: false },
      { _id: 'c2', _disabled: true, _isSelf: false },
      { _id: 'c3', _disabled: false, _isSelf: true },
    ]
    await t.searchSelectCat({ currentTarget: { dataset: { index: 1 } } })
    assert.strictEqual(t.log.events.length, 1)
    // 自己：提示且不派发
    await t.searchSelectCat({ currentTarget: { dataset: { index: 2 } } })
    assert.strictEqual(t.log.events.length, 1)
    assert.deepStrictEqual(t.log.toasts, ['不能选择自己'])
  })

  await r.testAsync('搜索失败：清空列表并提示，loading 恢复，可重试成功', async () => {
    const cats = [
      { _id: 'c1', name: '豆豆', nickname: '' },
      { _id: 'c2', name: '豆苗', nickname: '' },
    ]
    let fail = true
    const t = makeInst({
      props: { allowedIds: ['c1', 'c2'] },
      find: (query, options, n) => {
        if (fail) return Promise.reject(new Error('network'))
        return createFakeDb({ cat: cats }).collection('cat').find(query, options)
      },
    })
    t.data.filters_input = '豆'
    t.data.searchCats = [{ _id: 'old' }]
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats, [])
    assert.deepStrictEqual(t.log.toasts, ['搜索失败，请重试'])
    assert.strictEqual(t.log.hide, 1)
    assert.strictEqual(t.data.jsData.loading, false)

    // 失败后可重试
    fail = false
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats.map((c) => c._id).sort(), ['c1', 'c2'])
    assert.strictEqual(t.data.jsData.loading, false)
    assert.strictEqual(t.log.hide, 2)
    assert.strictEqual(t.log.loading, 2)
  })

  await r.testAsync('头像批量获取失败也走同一兜底，不残留 loading', async () => {
    const cats = [{ _id: 'c1', name: '豆豆', nickname: '' }]
    const t = makeInst({
      cats,
      props: { allowedIds: ['c1'] },
      getAvatar: async () => { throw new Error('avatar fail') },
    })
    t.data.filters_input = '豆'
    await t.doSearchCat()
    assert.deepEqual(t.data.searchCats, [])
    assert.deepStrictEqual(t.log.toasts, ['搜索失败，请重试'])
    assert.strictEqual(t.data.jsData.loading, false)
    assert.strictEqual(t.log.hide, 1)
  })

  await r.testAsync('加载中重复触发不并发；hide() 关闭并复位，可再次打开搜索', async () => {
    const cats = [{ _id: 'c1', name: '豆豆', nickname: '' }]
    const pending = []
    const t = makeInst({
      props: { allowedIds: ['c1'] },
      find: () => new Promise((resolve) => pending.push(resolve)),
    })
    t.data.filters_input = '豆'
    const p1 = t.doSearchCat()
    await Promise.resolve(); await Promise.resolve()
    const p2 = await t.doSearchCat()
    assert.strictEqual(p2, false)
    assert.strictEqual(pending.length, 1)

    // 关闭：触发 close、清空输入与结果、复位 loading
    t.hide()
    assert.strictEqual(t.data.show, false)
    assert.deepEqual(t.data.searchCats, [])
    assert.strictEqual(t.data.filters_input, '')
    assert.strictEqual(t.data.jsData.loading, false)
    assert.deepStrictEqual(t.log.events.map((e) => e.name), ['close'])
    assert.strictEqual(t.log.hide, 1)

    // 挂起的旧请求返回被丢弃
    pending[0]({ result: [{ _id: 'c1', name: '豆豆' }] })
    const r1 = await p1
    assert.strictEqual(r1, false)
    assert.deepEqual(t.data.searchCats, [])

    // 再次打开搜索正常
    t.setData({ show: true })
    t.data.filters_input = '豆'
    const p3 = t.doSearchCat()
    await Promise.resolve(); await Promise.resolve()
    assert.strictEqual(pending.length, 2)
    pending[1]({ result: [{ _id: 'c1', name: '豆豆' }] })
    await p3
    assert.deepEqual(t.data.searchCats.map((c) => c._id), ['c1'])
    assert.strictEqual(t.data.jsData.loading, false)
  })

  process.exit(r.report() ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
