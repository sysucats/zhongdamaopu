// 一键部署：同步种子数据 → 部署两个云函数 → 灌入初始数据。
//
// 用法: npm run deploy
// 前置: 已装 cpt（CloudPiloT）并执行过 cpt login

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CONFIG_PATH = path.join(ROOT, 'cloudbaserc.json')
if (!fs.existsSync(CONFIG_PATH)) {
  console.error('缺少 cloudbaserc.json。先复制模板再把 env 改成你的环境名称：')
  console.error('  cp cloudbaserc.example.json cloudbaserc.json')
  process.exit(1)
}
const ENV_NAME = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).env
const ASK_CREATE = process.stdout.isTTY

function cptBin() {
  for (const name of ['cpt.exe', 'cpt']) {
    const local = path.join(ROOT, name)
    if (fs.existsSync(local)) return local
  }
  return process.platform === 'win32' ? 'cpt.exe' : 'cpt'
}

const CPT = cptBin()

function run(args, { capture = false } = {}) {
  const res = spawnSync(CPT, args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  })
  if (capture) return (res.stdout || '') + (res.stderr || '')
  if (res.status !== 0) {
    console.error(`\n命令失败: cpt ${args.join(' ')}`)
    process.exit(res.status || 1)
  }
  return ''
}

// 1. 种子数据：maintenance/initDatabase 是唯一数据源，转成 JS 模块（cpt 只打包 .js）
function syncSeed() {
  const src = path.join(ROOT, 'maintenance/initDatabase')
  const read = (name) => fs.readFileSync(path.join(src, name), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const data = { science: read('science.json'), setting: read('setting.json') }
  const out = '// 由 maintenance/scripts/deploy.mjs 从 maintenance/initDatabase 生成，勿手改。\n'
    + `module.exports = ${JSON.stringify(data, null, 2)}\n`
  fs.writeFileSync(path.join(ROOT, 'functionsCloud/unionOp/seedData.js'), out)
  console.log(`种子数据已生成 → functionsCloud/unionOp/seedData.js（science ${data.science.length} 条 / setting ${data.setting.length} 条）`)
}

// 2. 远端已有哪些函数（输出带 ANSI 颜色和进度帧，先洗掉）
function remoteFunctions() {
  const raw = run(['cloudbase', 'fn', 'list', '-e', ENV_NAME], { capture: true })
  const out = raw.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '\n')
  if (/未登录|请先登录|login/i.test(out)) {
    console.error('还没登录，先执行: cpt login -a <APPID> -k <私钥>')
    process.exit(1)
  }
  const names = []
  for (const line of out.split('\n')) {
    const cell = line.split('|')[1]
    if (!cell) continue
    const name = cell.trim()
    if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(name) && name !== '函数名称') names.push(name)
  }
  return names
}

// watermark 是 timeTrigger 的依赖（照片水印的文字渲染），必须一起部署
const FUNCTIONS = ['unionOp', 'watermark', 'timeTrigger']

syncSeed()
const existing = remoteFunctions()

for (const name of FUNCTIONS) {
  const args = ['cloudbase', 'fn', 'deploy', name, '-e', ENV_NAME]
  if (!existing.includes(name)) {
    if (!ASK_CREATE) {
      console.error(`函数 ${name} 还不存在，首次创建需要在终端里运行（会让选运行环境）：`)
      console.error(`  cpt cloudbase fn deploy ${name} -e ${ENV_NAME} --create`)
      process.exit(1)
    }
    console.log(`\n首次创建 ${name}：下一步会问你运行环境，选 NODE JS 18 回车即可`)
    args.push('--create')
  } else {
    console.log(`\n更新 ${name}`)
  }
  run(args)
}

// 3. 灌初始数据（幂等：集合非空会跳过）
console.log('\n初始化数据库')
run(['cloudbase', 'fn', 'invoke', 'unionOp', '-e', ENV_NAME, '-p', 'unionAction=initData'])

console.log('\n完成。再配好定时触发器（控制台，见部署文档第四节），照片异步处理才会生效。')
