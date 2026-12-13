// 定时任务：countPhoto / getTempCOS / photoProcess / 两个榜单
//
// 这一组是唯一会真正跑完「下载 → 压缩 → 水印 → 上传 → 回写」全链路的用例，
// 目的是把 photoProcess 依赖的外部资源（COS 对象、watermark 函数、纯 JS 编解码）都过一遍。
// 测试照片复用库里已有照片的 photo_id（仍在 COS 上的对象），带 __suite 标记，
// 收尾时由 fixture 统一删除。
//
// 种子为什么造多份：老记录的原始对象可能已经从 COS 删掉了（签名后仍然 403），
// 单份种子遇到死对象就整组失败，容易误判成代码坏了。造 3 份、只要有一份跑通即算通过。
import { expect, eq, truthy, isArray, includes } from '../lib/report.mjs'
import { SUITE_TAG } from '../lib/fixture.mjs'

export const name = '60 定时任务'

export async function run({ client, report, fixture }) {
  let firstRun = null
  const probeIds = []
  let probeCatId = null

  // ── 前置：造几张真的会被 photoProcess 选中的照片 ──────────────
  await report.check('准备端到端测试照片（复用已有 COS 对象）', async () => {
    const seeds = await client.db.find('photo', {
      photo_id: { $regex: '^https://maopu-' },
      photo_compressed: { $nin: [undefined, ''] },
    }, { limit: 3, sort: { _id: -1 } })
    expect(seeds.length > 0, '库里没有可复用的 photo_id（需形如 https://maopu-xxx.cos...）')

    const cat = await fixture.createCat('TRIG')
    probeCatId = cat._id
    for (const seed of seeds) {
      const id = await client.db.insert('photo', {
        cat_id: cat._id,
        photo_id: seed.photo_id,
        photographer: '测试摄影师',
        verified: true,
        best: false,
        latitude: 23.1,
        longitude: 113.3,
        shooting_date: new Date().toISOString().slice(0, 10),
        __suite: SUITE_TAG,
      })
      probeIds.push(id)
    }
    return probeIds.length + ' 张待处理'
  })

  // ── 主用例：一次全量触发 ────────────────────────────────────
  await report.check('timeTrigger 全量执行（含榜单强制刷新）', async () => {
    const res = await client.call('timeTrigger', { force_rank: true }, 75000)
    if (res && res.__platformError) throw new Error('平台报错: ' + res.__platformError)
    isArray(res, '应返回各子任务的数组')
    eq(res.length, 4, '应有 4 个子任务结果（countPhoto / getTempCOS / photoProcess / rank）')
    firstRun = res
    return res.length + ' 个子任务'
  })

  await report.check('countPhoto 返回 {checked, updated}', async () => {
    const r = firstRun && firstRun[0]
    truthy(r && typeof r === 'object', '第一个子任务结果异常: ' + JSON.stringify(r).slice(0, 160))
    expect('checked' in r, '缺 checked')
    expect('updated' in r, '缺 updated')
    return `${r.checked} 只检查 / ${r.updated} 只更新`
  })

  await report.check('getTempCOS 返回预签名信息', async () => {
    const r = firstRun && firstRun[1]
    truthy(r && typeof r === 'object', '第二个子任务结果异常: ' + JSON.stringify(r).slice(0, 160))
    return Object.keys(r).join(',')
  })

  await report.check('photoProcess 正常返回结构', async () => {
    const r = firstRun && firstRun[2]
    truthy(r && typeof r === 'object', '第三个子任务结果异常: ' + JSON.stringify(r).slice(0, 160))
    expect('processed' in r, '缺 processed')
    if (r.results) isArray(r.results, 'results 应为数组')
    return `${r.processed} 张处理 / ${r.ok || 0} 张成功 / ${r.failed || 0} 张失败`
  })

  await report.check('photoProcess 没有抛异常或依赖缺失', async () => {
    const r = firstRun && firstRun[2]
    expect(!(r && r.__platformError), '子任务报错: ' + (r && r.__platformError))
    const text = JSON.stringify(r || {})
    expect(!/字体文件不存在|svg2png|Cannot find module|watermark 渲染失败|不支持的图片格式/.test(text),
      '依赖或资源缺失: ' + text.slice(0, 200))
  })

  // ── 端到端：水印链路是否真的把结果写回库 ────────────────────
  const procResults = () => ((firstRun && firstRun[2] && firstRun[2].results) || [])
  const okProbes = () => procResults().filter((x) => probeIds.includes(x._id) && x.ok)

  await report.check('端到端照片被 photoProcess 处理成功', async () => {
    const hit = okProbes()[0]
    if (hit) return `${hit.elapsed_ms}ms / ${okProbes().length} 张成功`

    const mine = procResults().filter((x) => probeIds.includes(x._id))
    if (!mine.length) {
      const p = firstRun && firstRun[2]
      if (p && p.processed >= 6) return 'SKIP 本轮满批（BATCH_SIZE），测试照片排在下一轮'
      throw new Error('测试照片未被处理，photoProcess 结果: ' + JSON.stringify(p).slice(0, 300))
    }
    const dead = mine.every((x) => /download http (403|404)/.test(x.error || ''))
    if (dead) return 'SKIP 种子对象已从 COS 删除（' + mine.map((x) => x.error.slice(0, 60)).join(' / ') + '）'
    throw new Error('处理失败: ' + mine.map((x) => x.error || 'unknown').join(' / '))
  })

  await report.check('处理结果回写 photo_compressed / photo_watermark', async () => {
    const hit = okProbes()[0]
    if (!hit) return 'SKIP 没有成功样本'
    const row = await client.db.findOne('photo', { _id: hit._id })
    truthy(row, '测试照片不见了')
    truthy(row.photo_compressed, 'photo_compressed 未回写')
    truthy(row.photo_watermark, 'photo_watermark 未回写')
    includes(row.photo_compressed, '/compressed/', 'photo_compressed 路径不对')
    includes(row.photo_watermark, '/watermark/', 'photo_watermark 路径不对')
    return String(row.photo_watermark).split('/').pop()
  })

  // ── 榜单与守门 ─────────────────────────────────────────────
  await report.check('photo_rank 有最新记录（本月无照片时也写空榜）', async () => {
    const rows = await client.db.find('photo_rank', {}, { limit: 1, sort: { mdate: -1 } })
    truthy(rows.length, 'photo_rank 一条记录都没有，前端连「更新时间」都拿不到')
    const row = rows[0]
    truthy(row.stat && typeof row.stat === 'object', 'stat 不是对象')
    truthy(row.mdate, '缺少 mdate')
    return `stat ${Object.keys(row.stat).length} 个用户`
  })

  await report.check('badge_rank 不引用已删除的猫', async () => {
    const rows = await client.db.find('badge_rank', {}, { limit: 1, sort: { mdate: -1 } })
    truthy(rows.length, 'badge_rank 没有记录')
    const d90 = (rows[0].rankV2 || {})['90']
    truthy(d90, 'rankV2 缺 90 天档')
    const ids = Object.keys(d90.count || {}).slice(0, 10)
    expect(ids.length > 0, '90 天档 count 榜为空')
    const missing = []
    for (const id of ids) {
      const n = await client.db.count('cat', { _id: id })
      if (!n) missing.push(id)
    }
    // 前端 badgeRank 组件会对每个 catId 取 catInfoMap[catId]._id，
    // 猫已删但徽章还在时会抛 TypeError，整页渲染失败
    expect(missing.length === 0, `榜单引用了已删除的猫：${missing.slice(0, 3).join(', ')}`)
    return `抽查 ${ids.length} 个 catId`
  })

  await report.check('榜单结果写入 rankDailyGate', async () => {
    const gate = await client.db.findOne('setting', { _id: 'rankDailyGate' })
    truthy(gate, 'setting:rankDailyGate 不存在')
    truthy(gate.lastRunDate, '缺少 lastRunDate')
    return gate.lastRunDate
  })

  await report.check('同一天再次触发时榜单跳过', async () => {
    const res = await client.call('timeTrigger', { x: 1 }, 75000)
    if (res && res.__platformError) throw new Error('平台报错: ' + res.__platformError)
    isArray(res, '应返回数组')
    const rank = res[3]
    const text = typeof rank === 'string' ? rank : JSON.stringify(rank)
    expect(/skipped/.test(text), '应跳过榜单，实际: ' + text.slice(0, 160))
  })

  // 测试照片交给 fixture.cleanup() 按 __suite 删除；猫也一样
  if (probeCatId) fixture.state.cats.push(probeCatId)
}
