// 友链中心：每日上报 + 本地友链快照同步
//
// 两件事：
//   1. 向中心上报本实例状态（首次上报即注册，中心侧默认 pending，等管理员批准）
//   2. 从中心拉取本机已选友链的最新信息，回写 setting.friendLink.apps
//      → info 页仍然只读本地 setting，不依赖中心可用性
//
// 环境变量（可选，只为兼容早期部署；新部署什么都不用配）：
//   HUB_URL          覆盖中心地址，缺省 https://api.sysucats.com/api
//   HUB_PRIVATE_KEY  覆盖本实例私钥（PEM 或 base64 PKCS8 DER）
//   HUB_APP_ID       覆盖本实例 appid，缺省读 MP_APPID / 平台上下文
//   HUB_REPORT_INTERVAL_MIN  上报间隔（分钟），缺省 1440 即每天一次。
//                     临时排查时设 10 → 每 10 分钟报一次；注意中心侧限流
//                     单实例每日 100 次，10 分钟 × 16 小时 = 96 次已贴上限，
//                     观察完务必删掉这个变量。
//
// 正式配置存在数据库 setting._id='hubConfig'：
//   { appid, url, privateKey, publicKey, fingerprint, keySource, enabled, disabledBy }
// 密钥只有一个来源：中心 keygen（网页端「我的实例」或小程序「友链管理 → 上传密钥」），
// 拿到私钥后在管理页「配置密钥」粘贴落库。
// **本机不再自动生成密钥**——中心只认它自己签发的那把公钥，自建的一上报就是
// 409 KEY_CONFLICT；已经有人在网页端生成过密钥，再自建一套等于把别人的配置顶掉。
//
// 中心是 JSON-RPC：POST { action, appid, ts, sig, data }，data 是 JSON 字符串，
// 签名只看 data 的字节，所以外层怎么序列化都不影响验签。
//
// 没配置就静默跳过：老部署不应因为没接中心而报错。

const crypto = require('crypto')

const GATE_ID = 'hubDailyGate'
const STATE_ID = 'hubState'
const LINK_ID = 'friendLink'
const CONFIG_ID = 'hubConfig'
const DEFAULT_HUB_URL = 'https://api.sysucats.com/api'
// 上报间隔（分钟），1440＝每天一次。
// 排查时用环境变量 HUB_REPORT_INTERVAL_MIN 临时调频，不要改这个常量：
// 中心侧单实例每日上限 100 次，10 分钟 × 16 小时（8:00–23:55）= 96 次已贴上限。
const DEFAULT_INTERVAL_MIN = 1440

// 自动补充活跃友链：只补中心 status=active 且在这个时间窗内上报过的，
// 与前端「沉默 14 天」的判定对齐；总数上限与 unionOp saveLink 的 MAX_APPS 一致
const AUTO_FILL_DAYS = 14
const AUTO_FILL_LIMIT = 100
const MAX_APPS = 30

function beijingToday() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

// 上报间隔（分钟）。默认一天一次；改环境变量即可临时调频，不用改代码重部署。
function reportIntervalMinutes() {
  const n = Number(process.env.HUB_REPORT_INTERVAL_MIN)
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_INTERVAL_MIN
}

/**
 * 读配置：数据库优先，环境变量兜底。
 * 没有密钥就静默跳过——**不再本机自动生成**。
 * 中心只认它自己 keygen 出来的那把公钥，本机自建的一上报就是 409 KEY_CONFLICT，
 * 所以密钥必须由用户在「友链管理 → 上传密钥」里生成并配置。
 */
async function loadConfig(db, ctx) {
  const collection = db.collection('setting')
  const { result } = await collection.findOne({ _id: CONFIG_ID })
  const stored = result || {}

  const envUrl = String(process.env.HUB_URL || '').trim()
  const envKey = String(process.env.HUB_PRIVATE_KEY || '').trim()
  const envAppid = String(process.env.HUB_APP_ID || process.env.MP_APPID || '').trim()

  const url = String(stored.url || envUrl || DEFAULT_HUB_URL).replace(/\/+$/, '')
  const appid = String(stored.appid || envAppid || (ctx && ctx.appId) || '').trim()
  const privateKey = String(stored.privateKey || envKey).trim()

  const disabled = stored.enabled === false && !envKey
  const reason = disabled
    ? '已在管理页关闭友链上报'
    : (!appid
      ? '拿不到 appid，去「友链管理」登录一次账号'
      : (!privateKey ? '还没配置上传密钥，去「友链管理 → 上传密钥」生成并配置' : ''))

  return {
    url,
    appid,
    privateKey,
    ready: !disabled && !!(url && privateKey && appid),
    reason,
  }
}

// ---- 签名：与中心 lib/sign.js 必须逐字节一致 ----

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex')
}

function canonicalString({ method, path, appid, timestamp, rawBody }) {
  const body = rawBody === undefined || rawBody === null ? '' : rawBody
  return [
    'v1',
    String(method || '').toUpperCase(),
    String(path || '').toLowerCase(),
    String(appid || '').toLowerCase(),
    String(timestamp || ''),
    sha256Hex(body),
  ].join('\n')
}

function createKey(privateKey) {
  const raw = String(privateKey || '').trim()
  // 中心 keygen 发出来的是 PEM，本机自建的是 base64 PKCS8 DER，两种都要能读
  if (raw.indexOf('-----BEGIN') === 0) {
    return crypto.createPrivateKey(raw)
  }
  return crypto.createPrivateKey({
    key: Buffer.from(raw, 'base64'),
    format: 'der',
    type: 'pkcs8',
  })
}

function publicKeyOf(key) {
  return crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')
}

function signWith(key, { method, path, appid, timestamp, rawBody }) {
  const canonical = canonicalString({ method, path, appid, timestamp, rawBody })
  return crypto.sign(null, Buffer.from(canonical, 'utf8'), key).toString('base64')
}

// ---- 统计 ----

function countOf(res) {
  const value = res && (res.result !== undefined ? res.result : res.total)
  return typeof value === 'number' && value >= 0 ? Math.min(value, 1000000) : 0
}

async function collectStats(db) {
  const [cats, photos, notes] = await Promise.all([
    db.collection('cat').count({ deleted: { $ne: 1 } }),
    // 与 getUserStats 一致：只算审核通过的照片，待审不计入，避免对外虚高
    db.collection('photo').count({ verified: true }),
    db.collection('comment').count({ deleted: { $ne: true }, needVerify: { $ne: true } }),
  ])
  return { cats: countOf(cats), photos: countOf(photos), notes: countOf(notes) }
}

// ---- 主流程 ----

async function loadSettings(db) {
  const { result } = await db.collection('setting').findOne({ _id: LINK_ID })
  const s = result || {}
  return {
    apps: Array.isArray(s.apps) ? s.apps : [],
    profile: s.profile || {},
    display: s.display || {},
    syncedAt: s.syncedAt || null,
  }
}

async function saveState(db, state) {
  await db.collection('setting').findOneAndUpdate(
    { _id: STATE_ID },
    { $set: Object.assign({}, state, { updatedAt: new Date() }) },
    { upsert: true }
  )
}

async function postReport(ctx, cfg, payload, key, appid) {
  const rawBody = JSON.stringify(payload)
  const timestamp = Date.now()
  const signature = signWith(key, {
    method: 'POST', path: '/report', appid, timestamp, rawBody,
  })
  const res = await ctx.httpclient.request(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // data 是字符串，签名覆盖的就是它的字节；外层 JSON 结构不参与验签
    data: { action: 'report', appid, ts: timestamp, sig: signature, data: rawBody },
    dataType: 'json',
    timeout: 15000,
  })
  const body = res.data || {}
  // 平台恒回 HTTP 200，真实状态在 body.status / body.ok 里
  const status = typeof body.status === 'number' ? body.status : (body.ok ? 200 : 500)
  return { status, body }
}

/**
 * 拉取已选友链的最新信息并回写。
 * 中心没返回该 appid（被隐藏 / 被屏蔽）时打 missing 标记，不删条目——
 * 删不删由管理员在管理页决定，自动删除会造成「友链无故消失」。
 *
 * 顺带把中心里活跃、本机还没有的实例补到末尾（默认开，判断规则见 autoFill()）。
 * 只补不删、只按 appid 去重，删过的记在 display.autoFillSkip 里不再补。
 */
async function syncFriendApps(ctx, cfg, apps, display) {
  const ids = apps
    .filter((a) => a && a.appid && a.source !== 'manual')
    .map((a) => String(a.appid))

  let changed = false
  let next = apps.slice()
  // 一条宇宙条目都没有时不用刷新，但自动补充还得跑——空列表正是它最该起作用的时候
  if (ids.length) {
    const res = await ctx.httpclient.request(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { action: 'apps', data: JSON.stringify({ ids }) },
      dataType: 'json',
      timeout: 15000,
    })
    const list = (res.data && res.data.data && res.data.data.apps) || []
    const map = new Map(list.map((item) => [item.appid, item]))

    next = apps.map((a) => {
      if (!a || !a.appid || a.source === 'manual') return a
      const hit = map.get(String(a.appid))
      if (!hit) {
        if (a.missing) return a
        changed = true
        return Object.assign({}, a, { missing: true })
      }
      // logo 不能存中心给的临时签名链接（10 分钟就过期，存下来就是永久裂图）。
      // 这里保留本机已有的稳定地址，展示时由 friendLinkOp 的 logos 现取；
      // 历史快照里如果已经存过中心链接，顺手清空自愈。
      const staleLogo = /^https?:/i.test(a.logo || '') && String(a.logo).indexOf('myqcloud.com') < 0
      const merged = Object.assign({}, a, {
        name: hit.name || a.name,
        desc: hit.desc || '',
        logo: staleLogo ? '' : a.logo,
        stats: hit.stats || {},
        lastReportAt: hit.lastReportAt || null,
        missing: false,
      })
      if (JSON.stringify(merged) !== JSON.stringify(a)) changed = true
      return merged
    })
  }

  const added = await autoFill(ctx, cfg, next, display)
  return { apps: next, changed: changed || added > 0, added }
}

/**
 * 把中心里活跃的实例补到列表末尾。
 *
 * 「活跃」用中心的时间窗（days）而不是本地猜：中心只出 status=active 的记录，
 * 时间窗再筛掉长期没上报的，补进来的都是还在跑的猫谱。
 * 本机自己的 appid 不补——要不要显示自己由「在友链里显示自己」单独控制，
 * 而且自动加进来容易被误当成「友链被篡改」。
 */
async function autoFill(ctx, cfg, apps, display) {
  const d = display || {}
  // 默认开：只有站长在新版管理页明确关过才是关。
  // 老记录里的 autoFill=false 是旧默认值（那时候开关刚加、默认关），
  // displayV 2 之前的记录一律按开处理，否则升级后谁都不会真正补链。
  if (Number(d.displayV) >= 2 && !d.autoFill) return 0
  if (apps.length >= MAX_APPS) return 0

  const res = await ctx.httpclient.request(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    data: {
      action: 'apps',
      data: JSON.stringify({ days: AUTO_FILL_DAYS, limit: AUTO_FILL_LIMIT }),
    },
    dataType: 'json',
    timeout: 15000,
  })
  const list = (res.data && res.data.data && res.data.data.apps) || []

  const have = new Set(apps.filter((a) => a && a.appid).map((a) => String(a.appid)))
  if (cfg.appid) have.add(String(cfg.appid))
  const skip = new Set((Array.isArray(d.autoFillSkip) ? d.autoFillSkip : []).map(String))

  let added = 0
  for (const item of list) {
    if (apps.length >= MAX_APPS) break
    const appid = String(item.appid || '')
    if (!appid || have.has(appid) || skip.has(appid)) continue
    have.add(appid)
    apps.push({
      appid,
      name: String(item.name || appid).slice(0, 20),
      desc: String(item.desc || '').slice(0, 60),
      // 中心给的是临时签名链接，存下来会过期；展示时由 logos 接口现取
      logo: '',
      stats: item.stats || {},
      lastReportAt: item.lastReportAt || null,
      source: 'hub',
      missing: false,
      addedAt: new Date().toISOString(),
    })
    added++
  }
  return added
}

module.exports = async (ctx, functionVersion) => {
  const db = ctx.cloud.db
  const args = ctx.args || {}
  const cfg = await loadConfig(db, ctx)
  if (!cfg.ready) {
    // 只有管理页主动触发时才回写状态，日常定时不写库
    if (args.only === 'hub') {
      await saveState(db, {
        appid: cfg.appid || '',
        status: 'unconfigured',
        message: cfg.reason || '未配置友链上报',
        lastReportAt: new Date(),
      })
    }
    return 'hub skipped: ' + (cfg.reason || '未配置')
  }

  const force = args.force_hub === true || args.force_hub === 'true' || args.only === 'hub'
  const today = beijingToday()
  const intervalMin = reportIntervalMinutes()

  if (!force) {
    const { result: gate } = await db.collection('setting').findOne({ _id: GATE_ID })
    const lastAt = gate && gate.lastRunAt ? new Date(gate.lastRunAt).getTime() : 0
    const elapsedMin = lastAt ? (Date.now() - lastAt) / 60000 : Infinity
    if (elapsedMin < intervalMin) {
      return `hub skipped: 距上次上报 ${Math.round(elapsedMin)} 分钟，未到 ${intervalMin} 分钟`
    }
  }

  const settings = await loadSettings(db)
  const profile = settings.profile || {}
  const name = String(profile.name || '').trim()

  const key = createKey(cfg.privateKey)
  const appid = cfg.appid
  const stats = await collectStats(db)

  if (!name) {
    await saveState(db, {
      appid,
      status: 'needProfile',
      message: '还没填写本小程序的名称，去「友链管理」补上后会自动上报',
    })
    return 'hub skipped: setting.friendLink.profile.name 为空'
  }

  const payload = {
    appid,
    publicKey: publicKeyOf(key),
    name: name.slice(0, 20),
    desc: String(profile.desc || '').slice(0, 60),
    campus: String(profile.campus || '').slice(0, 20),
    city: String(profile.city || '').slice(0, 20),
    stats: Object.assign({}, stats, { version: String(functionVersion || '').slice(0, 20) }),
  }
  // logo 只在管理页主动上传时带（base64 进参数），日常上报不带，中心保留旧图
  if (args.hub_logo && typeof args.hub_logo === 'string') {
    payload.logo = args.hub_logo
  }

  let reportResult
  try {
    reportResult = await postReport(ctx, cfg, payload, key, appid)
  } catch (e) {
    await saveState(db, {
      appid, status: 'error', message: '上报请求失败: ' + String(e && e.message).slice(0, 120),
      stats, lastReportAt: new Date(),
    })
    return 'hub report failed: ' + String(e && e.message)
  }

  const body = reportResult.body || {}
  const okStatus = reportResult.status >= 200 && reportResult.status < 300
  const status = okStatus ? ((body.data && body.data.status) || 'ok') : 'rejected'

  // 同步友链快照（上报失败也照做：本地展示不该被中心故障牵连）
  let syncInfo = { apps: settings.apps, changed: false }
  try {
    syncInfo = await syncFriendApps(ctx, cfg, settings.apps, settings.display)
  } catch (e) {
    syncInfo.error = String(e && e.message)
  }

  if (syncInfo.changed) {
    await db.collection('setting').findOneAndUpdate(
      { _id: LINK_ID },
      { $set: { apps: syncInfo.apps, syncedAt: new Date() } },
      { upsert: false }
    )
  }

  await saveState(db, {
    appid,
    status: okStatus ? status : 'rejected',
    httpStatus: reportResult.status,
    message: okStatus
      ? (status === 'pending' ? '已登记，等待中心管理员审核' : '上报成功')
      : ((body.error && body.error.message) || '上报被拒绝'),
    errorCode: (body.error && body.error.code) || '',
    stats,
    intervalMin,
    lastReportAt: new Date(),
    syncedCount: syncInfo.apps ? syncInfo.apps.length : 0,
    autoFilled: syncInfo.added || 0,
  })

  await db.collection('setting').findOneAndUpdate(
    { _id: GATE_ID },
    { $set: { lastRunDate: today, lastRunAt: new Date() } },
    { upsert: true }
  )

  return {
    httpStatus: reportResult.status,
    status,
    stats,
    synced: syncInfo.apps ? syncInfo.apps.length : 0,
    added: syncInfo.added || 0,
  }
}
