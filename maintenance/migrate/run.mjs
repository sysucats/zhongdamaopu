// 数据导入编排：清库 → 分批导入 → 校验
//
// 前置：
//   1. 把 mongodump 解到 data-migration/（目录名 db_*）
//   2. node maintenance/migrate/extract.mjs      # 生成 ndjson + types + manifest
//   3. 部署一次导入函数：cpt cloudbase fn deploy migrate -e <env> --create
//
// 用法：
//   node maintenance/migrate/run.mjs --plan        # 只打印计划，不碰数据
//   node maintenance/migrate/run.mjs --reset --yes # 清空要导入的集合（含云上残留）
//   node maintenance/migrate/run.mjs --import      # 分批导入
//   node maintenance/migrate/run.mjs --verify      # 条数 + 抽样形状校验
//   node maintenance/migrate/run.mjs --all --yes   # 三步连跑
//
// 导入完成后建议把 migrate 函数删掉（或重新部署一次不带 secret.js 的版本），
// 写入口就彻底关了：cpt cloudbase fn remove migrate -e <env>
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createClient } from '../test-cloud/lib/cloud.mjs'
import { SKIP, KEEP_TARGET, keepIdsOf, shouldImport, shouldPurge } from './schema.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const BASE = path.join(ROOT, 'data-migration')
const SECRET_FILE = path.join(ROOT, 'functionsCloud/migrate/secret.js')

const MAX_DOCS = 1000
const MAX_BYTES = 1.2 * 1024 * 1024
const RETRY = 3

const argv = process.argv.slice(2)
const has = (f) => argv.includes('--' + f)

if (!fs.existsSync(path.join(BASE, 'manifest.json'))) {
  console.error('缺少 data-migration/manifest.json，先跑：node maintenance/migrate/extract.mjs')
  process.exit(1)
}

const manifest = JSON.parse(fs.readFileSync(path.join(BASE, 'manifest.json'), 'utf8'))
const types = JSON.parse(fs.readFileSync(path.join(BASE, 'types.json'), 'utf8'))
const targets = manifest.collections.filter((c) => shouldImport(c.name))
const skipped = manifest.collections.filter((c) => !shouldImport(c.name))

// secret 由脚本生成，不进仓库。文件不存在时云函数整体禁用。
function ensureSecret() {
  if (fs.existsSync(SECRET_FILE)) {
    const m = fs.readFileSync(SECRET_FILE, 'utf8').match(/secret:\s*['"]([^'"]+)['"]/)
    if (!m) throw new Error('secret.js 内容无法解析，删掉这个文件重跑即可')
    return m[1]
  }
  const secret = crypto.randomBytes(18).toString('hex')
  fs.writeFileSync(SECRET_FILE, `// 由 maintenance/migrate/run.mjs 生成，勿提交。\nmodule.exports = { secret: '${secret}' }\n`)
  console.log('已生成 functionsCloud/migrate/secret.js（该文件不进仓库）')
  return secret
}

const client = createClient()
let secret = null

async function migrate(payload, timeout = 60000) {
  const res = await client.call('migrate', { __secret: secret, ...payload }, timeout)
  if (!res || res.ok === false) {
    throw new Error((res && res.errMsg) || 'migrate 返回异常: ' + JSON.stringify(res).slice(0, 200))
  }
  return res
}

async function withRetry(fn, label) {
  let last
  for (let i = 1; i <= RETRY; i++) {
    try { return await fn() } catch (e) {
      last = e
      if (i < RETRY) await new Promise((r) => setTimeout(r, 800 * i))
    }
  }
  throw new Error(`${label} 失败 ${RETRY} 次: ${last && last.message}`)
}

function plan() {
  const total = targets.reduce((s, c) => s + c.count, 0)
  console.log(`dump: ${manifest.dump}  生成于 ${manifest.generatedAt}`)
  console.log(`\n要导入 ${targets.length} 个集合，共 ${total} 条\n`)
  for (const c of targets) {
    console.log(`  ${c.name.padEnd(22)} ${String(c.count).padStart(7)} 条`)
  }
  if (skipped.length) {
    console.log(`\n跳过 ${skipped.length} 个集合`)
    for (const c of skipped) {
      const why = SKIP[c.name]
      console.log(`  ${c.name.padEnd(22)} ${String(c.count).padStart(7)} 条  ${why ? why.why : ''}`)
    }
  }
  const purgeNames = [...new Set([
    ...targets.map((c) => c.name),
    ...skipped.filter((c) => shouldPurge(c.name)).map((c) => c.name),
  ])]
  console.log(`\n清库范围：${purgeNames.length} 个集合（要导入的 + 标记 purge 的残留）`)
  for (const [name, k] of Object.entries(KEEP_TARGET)) {
    console.log(`  保留 ${name} 里以新库为准的 ${k.ids.length} 个文档：${k.ids.join(' ')}（${k.why}）`)
  }
}

async function reset() {
  if (!has('yes')) {
    console.error('清库会删除云端数据。确认后加 --yes 再跑。')
    process.exit(1)
  }
  const names = [...new Set([...targets.map((c) => c.name), ...skipped.filter((c) => shouldPurge(c.name)).map((c) => c.name)])]
  console.log(`\n清空 ${names.length} 个集合`)
  let removed = 0
  for (const name of names) {
    const r = await withRetry(() => migrate({ op: 'truncate', collection: name, keepIds: keepIdsOf(name) }), `truncate ${name}`)
    const left = await withRetry(() => migrate({ op: 'count', collection: name, keepIds: keepIdsOf(name) }), `count ${name}`)
    if (left.total) throw new Error(`${name} 清空后还剩 ${left.total} 条`)
    removed += r.removed || 0
    console.log(`  ${name.padEnd(22)} 清掉 ${String(r.removed || 0).padStart(7)} 条`)
  }
  console.log(`合计清掉 ${removed} 条`)
}

async function importCollection(col) {
  const file = path.join(BASE, 'ndjson', `${col.name}.ndjson`)
  if (!fs.existsSync(file)) throw new Error('缺少文件: ' + path.relative(ROOT, file))
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })

  let batch = []
  let bytes = 0
  let sent = 0
  const started = Date.now()

  const flush = async () => {
    if (!batch.length) return
    const docs = batch
    const n = docs.length
    batch = []
    bytes = 0
    await withRetry(() => migrate({ op: 'insert', collection: col.name, docs }), `insert ${col.name} (${n} 条)`)
    sent += n
    const sec = ((Date.now() - started) / 1000).toFixed(0)
    process.stdout.write(`\r  ${col.name.padEnd(22)} ${String(sent).padStart(7)}/${String(col.count).padEnd(7)} ${sec}s   `)
  }

  for await (const line of rl) {
    if (!line.trim()) continue
    batch.push(JSON.parse(line))
    bytes += line.length
    if (batch.length >= MAX_DOCS || bytes >= MAX_BYTES) await flush()
  }
  await flush()
  process.stdout.write('\n')
  return sent
}

// 批量 add 会对部分文档静默丢弃：返回 ok 且 inserted 等于发送条数，但库里条数偏少。
// 2026-12-04 实测 setting（57 条，自定义字符串 _id 带 `:` `-`）只落了前 9 条，
// 单条重插全部成功。所以条数对不上时按单条补插，插满差额为止（重复 _id 会失败，无副作用）。
async function repairCollection(col, diff) {
  console.log(`  ${col.name} 少 ${diff} 条，开始逐条补插`)
  const file = path.join(BASE, 'ndjson', `${col.name}.ndjson`)
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })
  let fixed = 0
  let tried = 0
  for await (const line of rl) {
    if (!line.trim() || fixed >= diff) continue
    tried++
    try {
      await migrate({ op: 'insert', collection: col.name, docs: [JSON.parse(line)] })
      fixed++
      process.stdout.write(`\r  ${col.name.padEnd(22)} 已补 ${String(fixed).padStart(7)}/${diff}（尝试 ${tried}）   `)
    } catch (e) {
      // 已存在的 _id 会在这里失败，属于正常情况
    }
  }
  rl.close()
  process.stdout.write('\n')
  return fixed
}

async function runImport() {
  console.log('\n分批导入（串行，失败重试 ' + RETRY + ' 次）')
  const results = []
  for (const col of targets) {
    const sent = await importCollection(col)
    let after = await withRetry(() => migrate({ op: 'count', collection: col.name, keepIds: keepIdsOf(col.name) }), `count ${col.name}`)
    let repaired = 0
    if (after.total !== col.count) {
      repaired = await repairCollection(col, col.count - after.total)
      after = await withRetry(() => migrate({ op: 'count', collection: col.name, keepIds: keepIdsOf(col.name) }), `count ${col.name}`)
    }
    const ok = sent === col.count && after.total === col.count
    results.push({ name: col.name, expected: col.count, sent, cloud: after.total, ok, repaired })
  }
  return results
}

async function verify(results) {
  console.log('\n校验')
  console.log('集合'.padEnd(24) + '导出'.padStart(8) + '发送'.padStart(8) + '云端'.padStart(8) + '  结果')
  let bad = 0
  for (const r of results) {
    const cloud = r.cloud == null
      ? (await withRetry(() => migrate({ op: 'count', collection: r.name, keepIds: keepIdsOf(r.name) }), `count ${r.name}`)).total
      : r.cloud
    const ok = cloud === r.expected
    if (!ok) bad++
    console.log(r.name.padEnd(24) + String(r.expected).padStart(8) + String(r.sent ?? '-').padStart(8) + String(cloud).padStart(8) + (ok ? `  OK${r.repaired ? ` (补插 ${r.repaired})` : ''}` : `  ❌ 差 ${r.expected - cloud}`))
  }

  // 抽样形状：日期没被还原的话，回读会是 {"$date":"..."} 对象而不是 ISO 字符串，
  // 这是最容易漏的失败模式（条数对、查询查不到）
  const fieldsOf = (name) => Object.entries((types[name] && types[name].fields) || {})
  const hasDateField = (name) => fieldsOf(name).some(([, ts]) => ts.includes('Date'))
  let dangling = 0
  console.log('')
  for (const c of targets.filter((x) => x.count > 0 && hasDateField(x.name)).slice(0, 6)) {
    const fields = fieldsOf(c.name)
      .filter(([f, ts]) => ts.includes('Date') && !ts.includes('string') && !f.includes('.'))
      .map(([f]) => f)
    if (!fields.length) continue
    const { docs } = await migrate({ op: 'sample', collection: c.name, keepIds: keepIdsOf(c.name), limit: 3 })
    for (const doc of docs || []) {
      for (const f of fields) {
        const v = doc[f]
        if (v && typeof v === 'object' && typeof v.$date === 'string') {
          console.log(`  ❌ ${c.name}.${f} 仍是 {$date} 对象，说明没还原成 Date`)
          dangling++
        }
      }
    }
  }
  console.log(dangling ? `${dangling} 处日期未还原` : '日期字段已还原为 Date')
  return bad + (dangling ? 1 : 0)
}

async function main() {
  if (has('plan') || (!has('reset') && !has('import') && !has('verify') && !has('all'))) {
    plan()
    return
  }
  secret = ensureSecret()
  const ping = await migrate({ op: 'ping' })
  console.log(`\n导入函数就绪：${ping.version}  node ${ping.node}`)

  if (has('reset') || has('all')) await reset()
  let results = []
  if (has('import') || has('all')) results = await runImport()
  if (has('verify') || has('all')) {
    if (!results.length) {
      results = targets.map((c) => ({ name: c.name, expected: c.count, sent: null, cloud: null }))
    }
    const bad = await verify(results)
    if (bad) {
      console.error(`\n${bad} 个集合条数不一致`)
      process.exitCode = 1
    } else {
      console.log('\n全部一致')
    }
  }
}

await main()
