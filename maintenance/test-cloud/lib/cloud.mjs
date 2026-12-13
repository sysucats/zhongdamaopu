// 云函数调用通道
//
// 为什么不走 cpt invoke：cpt 1.2.4 解析函数返回体时会崩（Go nil pointer），
// 只要函数返回数组/长对象就 panic，识别不了测试结果。这里直接用小程序端
// 同一个 Web SDK（AK/SK 签名），本地把 fetch 换成 Node 的实现即可，
// 和真机走同一条链路，还能拿到完整返回值。

import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(HERE, '../../..')

export const TEST_OPENID = 'o_test_maopu_suite'
export const TEST_KEY = 'maopu-dev-test'

function loadConfig() {
  const file = path.join(ROOT, 'miniprogram/appSecret.js')
  if (!fs.existsSync(file)) {
    throw new Error('缺少 miniprogram/appSecret.js（里面有 envId / secretId / secretKey）')
  }
  const cfg = require(file)
  const cloud = cfg && cfg.alipay_cloud
  const missing = ['envId', 'secretId', 'secretKey'].filter((k) => !cloud || !cloud[k])
  if (missing.length) throw new Error('appSecret.js 的 alipay_cloud 缺少: ' + missing.join(', '))
  return cloud
}

function loadSdk() {
  const local = path.join(ROOT, 'miniprogram/node_modules/@alipay/faas-web-sdk')
  const mod = require(fs.existsSync(local) ? local : '@alipay/faas-web-sdk')
  return mod.Cloud || mod.default || mod
}

async function nodeRequest(url, options = {}) {
  const wantBuffer = options.responseDataType === 'arraybuffer'
  const res = await fetch(url, {
    method: (options.method || 'GET').toUpperCase(),
    headers: options.headers || {},
    body: options.body,
  })
  let data
  if (wantBuffer) {
    data = Buffer.from(await res.arrayBuffer())
  } else {
    const text = await res.text()
    try { data = JSON.parse(text) } catch { data = text }
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), data }
}

export function createClient() {
  const conf = loadConfig()
  const Cloud = loadSdk()
  const sdk = new Cloud({
    endpoint: conf.endpoint,
    appId: conf.appId,
    envId: conf.envId,
    secretId: conf.secretId,
    secretKey: conf.secretKey,
    runtime: 'WEICHAT_MINI',
    fetch: { request: nodeRequest },
  })
  sdk.init()

  let token = null

  async function call(name, data, timeout = 60000) {
    const res = await sdk.callFunction({ name, data, timeout })
    return res && res.result
  }

  async function login() {
    const raw = await call('testRunner', { action: 'issueSession', key: TEST_KEY, openid: TEST_OPENID }, 20000)
    const session = JSON.parse(raw)
    if (!session.ok) throw new Error('签发测试登录态失败: ' + session.errMsg)
    token = session.token
    return token
  }

  async function unionOp(action, args = {}, timeout = 60000) {
    if (!token) await login()
    const payload = Object.assign({ unionAction: action }, args)
    if (token) payload.__token = token
    try {
      return await call('unionOp', payload, timeout)
    } catch (err) {
      // 平台层报错（函数超时 / 代码异常）也会抛，统一包成对象交给断言层
      return { __platformError: (err && (err.message || String(err))) || 'unknown' }
    }
  }

  async function runner(payload) {
    const raw = await call('testRunner', Object.assign({ key: TEST_KEY }, payload), 20000)
    const out = JSON.parse(raw)
    if (!out.ok) throw new Error('testRunner.' + payload.action + ' 失败: ' + out.errMsg)
    return out
  }

  const db = {
    async find(collection, filter = {}, options = {}) {
      return (await runner(Object.assign({ action: 'db', op: 'find', collection, filter }, options))).rows
    },
    async findOne(collection, filter = {}) {
      return (await runner({ action: 'db', op: 'findOne', collection, filter })).row
    },
    async count(collection, filter = {}) {
      return (await runner({ action: 'db', op: 'count', collection, filter })).total
    },
    async insert(collection, doc) {
      return (await runner({ action: 'db', op: 'insert', collection, doc }))._id
    },
    async update(collection, filter, update) {
      return (await runner({ action: 'db', op: 'update', collection, filter, update })).count
    },
    async remove(collection, filter) {
      return (await runner({ action: 'db', op: 'remove', collection, filter })).count
    },
  }

  return { call, unionOp, runner, db, conf, get token() { return token } }
}
