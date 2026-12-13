// 登录支付宝云 CLI（CloudPiloT）。
//
// 用法: npm run login -- <APPID> <私钥文件>
//   私钥文件里直接放控制台下载的私钥全文即可；
//   如果文件是 "appId=xxx / privateKey=xxx" 两行，APPID 参数可以省略。
//
// 登录凭证由 cpt 自己存在 ~/.cpt 下，本脚本只是把两个参数拼成 cpt 要的配置文件，用完立刻删掉。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function cptBin() {
  for (const name of ['cpt.exe', 'cpt']) {
    const local = path.join(ROOT, name)
    if (fs.existsSync(local)) return local
  }
  return process.platform === 'win32' ? 'cpt.exe' : 'cpt'
}

const argv = process.argv.slice(2)
if (argv.length === 0) {
  console.error('用法: npm run login -- <APPID> <私钥文件>')
  console.error('      私钥文件里如果已经写了 appId= 和 privateKey= 两行，可以只传文件')
  process.exit(1)
}

let appid = ''
let keyFile = ''
for (const arg of argv) {
  if (fs.existsSync(arg)) keyFile = arg
  else appid = arg
}
if (!keyFile) {
  console.error('找不到私钥文件:', argv.join(' '))
  process.exit(1)
}

const raw = fs.readFileSync(keyFile, 'utf8')
const m = raw.match(/^\s*appId\s*=\s*(.+)$/m)
const k = raw.match(/^\s*privateKey\s*=\s*([\s\S]+)$/m)
const privateKey = k ? k[1].trim() : raw.trim()
if (!appid && m) appid = m[1].trim()

if (!appid) {
  console.error('缺少 APPID：npm run login -- <APPID> <私钥文件>')
  process.exit(1)
}
if (!privateKey) {
  console.error('私钥文件是空的:', keyFile)
  process.exit(1)
}

const cfgPath = path.join(ROOT, '.cpt-login.json')
fs.writeFileSync(cfgPath, JSON.stringify({ appId: appid, privateKey }), 'utf8')

const res = spawnSync(cptBin(), ['login', '--config', '.cpt-login.json'], {
  cwd: ROOT,
  stdio: 'inherit',
})
fs.rmSync(cfgPath, { force: true })

if (res.status !== 0) {
  console.error('\n登录失败，检查 APPID 与私钥是否配对')
  process.exit(res.status || 1)
}
