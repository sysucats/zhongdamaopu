// 类型体检：查出同一字段既存 date 又存 string/number 的情况
//
// 为什么需要：库是 schemaless 的，历史数据（迁移导入）和新增数据由不同代码写入。
// 只要有一处写错类型，{$date: ISO} 这样的范围查询就会静默返回 0 条——
// 榜单空白、统计为 0、关注流没内容，全是这么来的，而且不报错。
//
// 用法: node maintenance/scripts/typecheck.mjs
// 退出码 0 = 无混类型；1 = 发现混类型（CI / 导入后校验用）
import { createClient } from '../test-cloud/lib/cloud.mjs'

const { unionOp } = createClient()

// dbOp 白名单内的集合可以用一条聚合扫全字段；其余集合前端读不到，跳过
const COLLECTIONS = [
  'achievement', 'adoption', 'badge', 'badge_def', 'cat', 'comment', 'feedback',
  'inter', 'news', 'photo', 'rating', 'reward', 'setting', 'user',
]

// 视为「空值」的类型，不算混类型
const EMPTY = new Set(['missing', 'undefined', 'null'])
const NUMERIC = new Set(['int', 'long', 'double', 'decimal'])

async function scan(collection) {
  const r = await unionOp('dbOp', {
    tasks: [{
      collection, op: 'aggregate',
      pipeline: [
        { $project: { kv: { $objectToArray: '$$ROOT' } } },
        { $unwind: '$kv' },
        { $group: { _id: { k: '$kv.k', t: { $type: '$kv.v' } }, n: { $sum: 1 } } },
      ],
    }],
  }, 120000)
  const res = r && r.results && r.results[0]
  if (!res || !res.ok) return { error: (res && res.errMsg) || 'unknown' }
  const fields = {}
  for (const row of res.result || []) {
    const { k, t } = row._id || {}
    ;(fields[k] = fields[k] || {})[t] = row.n
  }
  return { fields }
}

// 数值族内部（int/long/double）互不影响查询，归一成一类
function realTypes(dist) {
  const out = new Set()
  for (const t of Object.keys(dist)) {
    if (EMPTY.has(t)) continue
    out.add(NUMERIC.has(t) ? 'number' : t)
  }
  return [...out]
}

// 已知的业务字段混写：不是写入 bug，是产品语义没统一（老数据一段文本，新代码存数组）。
// 列出来但不计入失败，否则这个工具永远红灯，就没法当守卫用。
// 真要清理得先定产品口径，再改前端表单和显示，属于独立改造。
const KNOWN = {
  'cat.nickname': '多人别名：字符串用顿号/逗号分隔，新代码存数组',
  'cat.characteristics': '老数据是一段描述文本，新代码建猫时初始化成空数组',
}

let problems = 0
let known = 0
for (const c of COLLECTIONS) {
  const { fields, error } = await scan(c)
  if (error) { console.log(`⚠ ${c}  扫描失败: ${error}`); continue }
  const mixed = Object.entries(fields)
    .map(([k, d]) => ({ k, d, types: realTypes(d) }))
    .filter((x) => x.types.length > 1)
  if (!mixed.length) continue
  for (const m of mixed) {
    const detail = Object.entries(m.d).map(([t, n]) => `${t}=${n}`).join(' ')
    const why = KNOWN[`${c}.${m.k}`]
    if (why) {
      known++
      console.log(`\n[已知] ${c}.${m.k}  ${detail}\n       ${why}`)
    } else {
      problems++
      if (problems === 1) console.log('')
      console.log(`[待修] ${c}.${m.k}  ${detail}`)
    }
  }
}

if (problems) {
  console.log(`\n发现 ${problems} 个混类型字段需修：日期必须统一写 Date 对象，不能混 ISO 字符串；` +
    `外键必须统一写字符串，不能混 ObjectId。`)
  process.exit(1)
}
console.log(`\n没有需要修的类型问题${known ? `（另有 ${known} 个已知业务字段混写，见上）` : ''}`)
