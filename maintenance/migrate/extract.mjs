// mongodump → NDJSON（每行一条文档）+ 类型清单
//
// 为什么不直接 mongorestore：云端是支付宝云，没有 mongod 端口，
// 只能走云函数批量写入；而且 dump 里的 ObjectId / Date 需要按目标库的
// 约定转换（见下方 convert）。
//
// 用法:
//   node maintenance/migrate/extract.mjs                    # 自动找 data-migration/db_*
//   node maintenance/migrate/extract.mjs --dump=<目录>       # 指定 dump 目录
//
// 产物（都在 data-migration/ 下，已被 .gitignore 忽略）：
//   ndjson/<集合>.ndjson   每行一条文档，$date 用扩展 JSON 标记
//   types.json             每个集合每个字段在源库的 bson 类型
//   manifest.json          条数、字节、索引
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { SKIP, FIELD_FIXES, DOC_FILTERS } from './schema.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const BASE = path.join(ROOT, 'data-migration')
const require = createRequire(import.meta.url)
const { deserialize, ObjectId, Binary, Long, Decimal128, Timestamp, BSONRegExp } = require('bson')

function findDump() {
  const hit = process.argv.find((a) => a.startsWith('--dump='))
  if (hit) {
    const dir = path.resolve(hit.slice('--dump='.length))
    if (!fs.existsSync(dir)) throw new Error('dump 目录不存在: ' + dir)
    return dir
  }
  const dirs = fs.readdirSync(BASE).filter((n) => n.startsWith('db_') && fs.statSync(path.join(BASE, n)).isDirectory())
  if (!dirs.length) throw new Error('data-migration 下没有 db_* 目录，先用 tar 解开 dump（或指定 --dump=）')
  if (dirs.length > 1) throw new Error('data-migration 下有多个 dump 目录，用 --dump= 指定一个: ' + dirs.join(', '))
  return path.join(BASE, dirs[0])
}

// 记录源库类型。必须在 convert 之前做，否则 ObjectId 已经变成字符串了。
function typeOf(v) {
  if (v === null) return 'null'
  if (v === undefined) return 'undefined'
  if (v instanceof ObjectId) return 'ObjectId'
  if (v instanceof Date) return 'Date'
  if (v instanceof Binary) return 'Binary'
  if (v instanceof Long) return 'number'
  if (v instanceof Decimal128) return 'Decimal'
  if (v instanceof Timestamp) return 'Timestamp'
  if (v instanceof BSONRegExp) return 'RegExp'
  if (Array.isArray(v)) return 'array'
  const t = typeof v
  if (t === 'number' || t === 'bigint') return 'number'
  if (t === 'object') return 'object'
  return t
}

// 字段级清洗：按 schema.FIELD_FIXES 里登记的路径改写值（原地）
function applyFixes(doc, collection, prefix = '') {
  for (const [k, v] of Object.entries(doc)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v === null) continue
    const fix = FIELD_FIXES[`${collection}.${key}`]
    if (fix) {
      doc[k] = fix(v)
      continue
    }
    if (typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) applyFixes(v, collection, key)
  }
}

function collectTypes(doc, out, prefix = '') {
  for (const [k, v] of Object.entries(doc)) {
    const key = prefix ? `${prefix}.${k}` : k
    const t = typeOf(v)
    ;(out[key] = out[key] || new Set()).add(t)
    // 嵌套文档继续下钻，数组不下钻（数组元素类型在本项目里都一致，且展开后噪声大）
    if (t === 'object' && v && !Array.isArray(v)) collectTypes(v, out, key)
  }
}

// 转换成目标书写的形态：
//   ObjectId → 24 位 hex 字符串（代码里大量 String(id) 比较）
//   Date     → {"$date":"ISO"}，由 migrate 云函数还原成 Date
//   Long     → number
function convert(v) {
  if (v === null || v === undefined) return v
  if (v instanceof ObjectId) return v.toHexString()
  if (v instanceof Date) return { $date: v.toISOString() }
  if (v instanceof Binary) return { $binary: v.buffer.toString('base64'), $subType: v.sub_type }
  if (v instanceof Long) return v.toNumber()
  if (v instanceof Decimal128) return { $decimal: v.toString() }
  if (v instanceof Timestamp) return { $ts: v.toNumber() }
  if (v instanceof BSONRegExp) return { $regex: v.pattern, $options: v.options }
  if (Array.isArray(v)) return v.map(convert)
  if (typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v)) out[k] = convert(v[k])
    return out
  }
  return v
}

const DUMP = findDump()
const OUT = path.join(BASE, 'ndjson')
fs.rmSync(OUT, { recursive: true, force: true })
fs.mkdirSync(OUT, { recursive: true })

const manifest = []
const types = {}

for (const f of fs.readdirSync(DUMP).filter((n) => n.endsWith('.bson.gz')).sort()) {
  const name = f.replace('.bson.gz', '')
  const buf = zlib.gunzipSync(fs.readFileSync(path.join(DUMP, f)))
  const lines = []
  const fieldTypes = {}
  const filter = DOC_FILTERS[name]
  let dropped = 0
  let off = 0
  while (off < buf.length) {
    const size = buf.readInt32LE(off)
    if (!size || size <= 0) break
    const doc = deserialize(buf.subarray(off, off + size))
    off += size
    if (filter && filter.drop(doc)) {
      dropped++
      continue
    }
    applyFixes(doc, name)
    collectTypes(doc, fieldTypes)
    lines.push(JSON.stringify(convert(doc)))
  }

  const file = path.join(OUT, `${name}.ndjson`)
  fs.writeFileSync(file, lines.join('\n') + (lines.length ? '\n' : ''))
  const bytes = fs.statSync(file).size

  let indexes = []
  const mf = path.join(DUMP, `${name}.metadata.json.gz`)
  if (fs.existsSync(mf)) {
    const meta = JSON.parse(zlib.gunzipSync(fs.readFileSync(mf)).toString('utf8'))
    indexes = (meta.indexes || [])
      .filter((i) => i.name !== '_id_')
      .map((i) => ({ name: i.name, key: i.key, unique: !!i.unique }))
  }

  const fields = {}
  for (const [k, set] of Object.entries(fieldTypes)) fields[k] = [...set].sort()
  types[name] = { count: lines.length, bytes, fields, indexes }
  manifest.push({ name, count: lines.length, bytes, indexes })

  const skip = SKIP[name] ? '（跳过：' + SKIP[name].why.slice(0, 12) + '…）' : ''
  const drop = dropped ? `（过滤 ${dropped} 条：${filter.why}）` : ''
  console.log(`${name.padEnd(22)} ${String(lines.length).padStart(7)} 条  ${(bytes / 1024).toFixed(0).padStart(6)}K ${skip}${drop}`)
}

const total = manifest.reduce((s, m) => s + m.count, 0)
fs.writeFileSync(path.join(BASE, 'types.json'), JSON.stringify(types, null, 2))
fs.writeFileSync(path.join(BASE, 'manifest.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  dump: path.basename(DUMP),
  total,
  collections: manifest,
}, null, 2))
console.log(`\n合计 ${total} 条，${manifest.length} 个集合 → ${path.relative(ROOT, OUT)}`)
