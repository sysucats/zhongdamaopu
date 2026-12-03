#!/usr/bin/env node
// ============================================================
// 猫谱云函数测试套件
//
// 用法：
//   node maintenance/test-cloud/run.mjs                 # 跑全部
//   node maintenance/test-cloud/run.mjs --only=smoke    # 只跑某组（可逗号分隔）
//   node maintenance/test-cloud/run.mjs --keep          # 保留测试数据，方便排查
//   node maintenance/test-cloud/run.mjs --deploy        # 先同步并部署 testRunner
//   node maintenance/test-cloud/run.mjs --list          # 列出所有用例组
//
// 前置：
//   - miniprogram/appSecret.js 里有 envId / secretId / secretKey
//   - 云端已经部署过 unionOp、timeTrigger
//   - testRunner 已部署（--deploy 可自动完成，见 README）
//
// 数据说明：跑在开发环境，测试用户是 o_test_maopu_suite，新建记录带 __suite 标记，
// 默认收尾时按标记清理；不会清空任何集合。
// ============================================================

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createClient, ROOT } from './lib/cloud.mjs'
import { createFixture } from './lib/fixture.mjs'
import { createReport } from './lib/report.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SUITE_DIR = path.join(HERE, 'suites')

const argv = process.argv.slice(2)
const flag = (name) => argv.includes('--' + name)
const opt = (name, fallback = '') => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : fallback
}

async function loadSuites() {
  const files = fs.readdirSync(SUITE_DIR).filter((f) => f.endsWith('.mjs')).sort()
  const suites = []
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(SUITE_DIR, file)).href)
    suites.push({ file, id: file.replace(/\.mjs$/, ''), name: mod.name || file, run: mod.run })
  }
  return suites
}

async function deployRunner() {
  const { spawnSync } = await import('node:child_process')
  const src = path.join(HERE, 'function')
  const dst = path.join(ROOT, 'functionsCloud/testRunner')
  fs.mkdirSync(dst, { recursive: true })
  for (const f of fs.readdirSync(src)) {
    if (f === 'node_modules') continue
    fs.copyFileSync(path.join(src, f), path.join(dst, f))
  }
  console.log('已同步 testRunner 源码 → functionsCloud/testRunner')

  const bin = ['cpt.exe', 'cpt'].map((n) => path.join(ROOT, n)).find((p) => fs.existsSync(p)) || 'cpt'
  const res = spawnSync(bin, ['cloudbase', 'fn', 'deploy', 'testRunner', '-e', 'maopu'], {
    cwd: ROOT,
    stdio: 'inherit',
  })
  if (res.status !== 0) throw new Error('部署 testRunner 失败，先确认 cpt 已登录')
}

async function main() {
  const suites = await loadSuites()

  if (flag('list')) {
    for (const s of suites) console.log(`${s.id.padEnd(20)} ${s.name}`)
    return
  }

  if (flag('deploy')) await deployRunner()

  const only = opt('only').split(',').map((s) => s.trim()).filter(Boolean)
  const picked = only.length
    ? suites.filter((s) => only.some((o) => s.id.includes(o)))
    : suites
  if (!picked.length) {
    console.error('没有匹配的用例组：' + only.join(','))
    process.exit(2)
  }

  const client = createClient()
  const fixture = createFixture(client)
  const report = createReport()

  console.log(`\n猫谱云函数测试  ${new Date().toLocaleString('zh-CN')}`)
  console.log(`环境 ${client.conf.envId}　用例组 ${picked.map((s) => s.id).join(', ')}`)

  const started = Date.now()
  let fatal = null
  try {
    await client.runner({ action: 'ping' })
  } catch (err) {
    fatal = err
  }

  if (fatal) {
    console.error('\n无法连接 testRunner：' + (fatal.message || fatal))
    console.error('先部署测试辅助函数：node maintenance/test-cloud/run.mjs --deploy')
    process.exit(1)
  }

  for (const suite of picked) {
    report.group(suite.name)
    try {
      await suite.run({ client, fixture, report })
    } catch (err) {
      report.skip('用例组异常中断', (err && (err.message || String(err))) || '未知错误')
    }
  }

  const summary = report.summary()

  if (!flag('keep')) {
    process.stdout.write('\n清理测试数据… ')
    const removed = await fixture.cleanup()
    const lines = Object.entries(removed).map(([k, v]) => `${k}=${v}`).join(' ')
    console.log(lines)
  } else {
    console.log('\n已保留测试数据（--keep），清理可跑一次不带参数的本脚本')
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`\n结果：通过 ${summary.pass}　失败 ${summary.fail}　跳过 ${summary.skip}　耗时 ${seconds}s`)

  if (summary.fail) {
    console.log('\n失败用例：')
    for (const r of summary.results.filter((x) => x.status === 'fail')) {
      console.log(`  - [${r.group}] ${r.name}\n    ${r.error}`)
    }
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})
