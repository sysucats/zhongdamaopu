// 友链中心代理（管理页用）
//
// 为什么不让小程序直接请求中心：
//   1. 免去每个部署者去微信后台配 request 合法域名；
//   2. 私钥只在云函数环境变量里，前端拿不到，也就无法伪造上报；
//   3. 中心地址只配在一处（HUB_URL），小程序端零配置。
//
// op：
//   state    读本机上报状态（是否已启用、中心地址、最近一次结果）
//   list     代理中心的 apps 动作（挑选友链 / 校验 appid）
//   save     写 setting.friendLink（apps / profile / display，服务端做白名单清洗）
//   report   立即上报一次（可带 logo base64），内部转给 timeTrigger{only:'hub'}
//   enable   启用上报：库里没有密钥就生成一把并存库（零环境变量），已有则只改开关
//   disable  停用上报（不清密钥，避免重新启用时被中心判为换钥冒充）
//
// 配置存在 setting._id='hubConfig'（appid / url / privateKey / publicKey / enabled），
// 所以 fork 的人不需要进控制台配任何环境变量。
//
// 中心是单入口 JSON-RPC（支付宝云的 HTTP 访问只传请求体），所以一律 POST
// { action, data }，没有子路径也没有 GET。

const crypto = require('crypto')
const { getCallerOpenid } = require('./_helper.js')

const LEVEL_VIEW = 1
const LEVEL_ADMIN = 99

const CONFIG_ID = 'hubConfig'
const DEFAULT_HUB_URL = 'https://api.sysucats.com/api'
const MAX_APPS = 30
const APPID_RE = /^[A-Za-z0-9_-]{8,64}$/
const SORT_BY = ["manual", "cats", "lastReportAt", "name"]

function generateKeyPair() {
  const pair = crypto.generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  }
}

function text(value, max) {
  return String(value === undefined || value === null ? "" : value).trim().slice(0, max);
}

function num(value, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), max);
}

// 图像地址只接受 https 或小程序本地路径，挡掉 javascript: / data: 之类
function imageUrl(value) {
    const s = String(value || "").trim().slice(0, 400);
    if (!s) return "";
    if (s.startsWith("https://") || s.startsWith("/")) return s;
    return "";
}

// 库里只存稳定地址：带签名的 COS 链接过期后就是永久裂图，落库前统一剥掉 query
function stableImageUrl(value) {
    const s = imageUrl(value);
    if (!s) return "";
    return s.indexOf("myqcloud.com") >= 0 ? s.split("?")[0] : s;
}

// 来源落库：老版本没有 source 字段，且会把手动条目固化成立 hub，
// 所以有上报时间才算宇宙；图只在本机 COS 的一定是手动。
function sourceOf(item) {
    if (item.source === "manual") return "manual";
    if (item.lastReportAt) return "hub";
    if (String(item.logo || "").indexOf("myqcloud.com") >= 0) return "manual";
    return item.source === "hub" ? "hub" : "manual";
}

function sanitizeApps(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list.slice(0, MAX_APPS) : []) {
    const appid = text(item && item.appid, 64);
    if (!APPID_RE.test(appid)) continue;
    if (out.some((x) => x.appid === appid)) continue;
    const stats = (item && item.stats) || {};
    out.push({
      appid,
      name: text(item.name, 20) || appid,
      desc: text(item.desc, 60),
      logo: stableImageUrl(item.logo),
      stats: {
        cats: num(stats.cats, 1000000),
        photos: num(stats.photos, 1000000),
        notes: num(stats.notes, 1000000),
        version: text(stats.version, 20),
      },
      lastReportAt: item.lastReportAt || null,
      source: sourceOf(item),
      missing: !!item.missing,
      addedAt: item.addedAt || new Date().toISOString(),
    });
  }
  return out;
}

function sanitizeProfile(profile) {
  const p = profile || {};
  return {
    name: text(p.name, 20),
    desc: text(p.desc, 60),
    campus: text(p.campus, 20),
    city: text(p.city, 20),
  };
}

function sanitizeDisplay(display) {
  const d = display || {};
  // 隐藏整块与不限制互斥；hideAll 优先，避免存出矛盾配置。
  // 老客户端用 maxCount=0 表示隐藏整块，没有 hideAll 字段时按这条迁移。
  const hideAll = !!d.hideAll || (d.hideAll === undefined && Number(d.maxCount) === 0);
  return {
    // 隐藏整块时把 maxCount 一并落成 0：老版本客户端只认 maxCount=0 表示隐藏，
    // 若写成 1，老客户端会把本该隐藏的块渲染出一个条目。其余情况最小 1。
    maxCount: hideAll ? 0 : Math.max(1, num(d.maxCount, 20)),
    sortBy: SORT_BY.indexOf(d.sortBy) >= 0 ? d.sortBy : "manual",
    hideSilent: d.hideSilent !== false,
    showSelf: !!d.showSelf,
    unlimited: !!d.unlimited && !hideAll,
    hideAll,
  };
}

async function loadHubConfig(ctx) {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: CONFIG_ID })
    const c = result || {}
    return {
        url: String(c.url || process.env.HUB_URL || DEFAULT_HUB_URL).replace(/\/+$/, ''),
        appid: String(c.appid || process.env.HUB_APP_ID || process.env.MP_APPID || ''),
        enabled: c.enabled !== false,
        hasKey: !!c.privateKey,
        publicKey: c.publicKey || '',
        createdAt: c.createdAt || null,
        updatedAt: c.updatedAt || null,
    }
}

async function requireManager(ctx, level) {
    const openid = await getCallerOpenid(ctx)
    if (!openid) return { ok: false, errMsg: '未登录' }
    const { result: user } = await ctx.cloud.db.collection('user').findOne({ openid })
    if (!user || !(Number(user.manager) >= level)) {
        return { ok: false, errMsg: `需要管理员 Level-${level}` }
    }
    return { ok: true, user }
}

async function readState(ctx) {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: 'hubState' })
    const { result: link } = await ctx.cloud.db.collection('setting').findOne({ _id: 'friendLink' })
    const cfg = await loadHubConfig(ctx)
    const account = await readAccount(ctx)
    return {
        ok: true,
        configured: cfg.enabled && cfg.hasKey,
        enabled: cfg.enabled,
        hasKey: cfg.hasKey,
        appid: cfg.appid,
        hubUrl: cfg.url,
        // 只回指纹，不回公钥全文；前端不需要它
        keyHint: cfg.publicKey ? cfg.publicKey.slice(-12) : '',
        state: result || null,
        profile: (link && link.profile) || {},
        apps: (link && link.apps) || [],
        display: (link && link.display) || {},
        syncedAt: (link && link.syncedAt) || null,
        account,
        center: await readCenterApps(ctx, account, cfg),
    }
}

/* ---------------------------------------------------------------------------
 * 猫谱宇宙账号
 *
 * 以前只有一条机器通道（本机自建 Ed25519 密钥 → 每日上报，首报即注册），
 * 首页网页是唯一能「注册账号、提交资料、等审核」的地方。
 * 这里补上人的通道：小程序里直接注册 / 登录，提交和修改实例资料，
 * 传 logo 与小程序码。两者写的是中心同一张 app 表（_id 都是 appid）。
 *
 * 顺序很重要：先提交资料 → 等审核通过 → 再启用上报（首报会把本机公钥绑上去）。
 * 反过来的话先占位的记录没有 ownerId，账号再提交会被中心判为他人占用。
 * ------------------------------------------------------------------------- */

const ACCOUNT_ID = 'hubAccount'

/* ---------------------------------------------------------------------------
 * 中心会话 token 的落库加密
 *
 * token 相当于猫谱宇宙账号的会话凭证，明文落库等于把账号交出去。
 * 用部署时已经配好的 MP_SECRET 派生 AES-256-GCM 密钥：密钥不落库，
 * 库被读走也拿不到明文。MP_SECRET 缺失（或换了值）时退化为「未登录」，
 * 用户重新登录一次即可，不会卡在半残状态。
 * ------------------------------------------------------------------------- */

const TOKEN_ENC_PREFIX = 'enc:v1:'

function secretKey() {
    const secret = String(process.env.MP_SECRET || '').trim()
    if (!secret) return null
    return crypto.createHash('sha256').update('hubAccount|' + secret).digest()
}

function encryptToken(token) {
    const key = secretKey()
    if (!key) return String(token || '')
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const enc = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()])
    const packed = Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64')
    return TOKEN_ENC_PREFIX + packed
}

function decryptToken(stored) {
    const s = String(stored || '')
    if (s.indexOf(TOKEN_ENC_PREFIX) !== 0) return s
    const key = secretKey()
    if (!key) return ''
    try {
        const buf = Buffer.from(s.slice(TOKEN_ENC_PREFIX.length), 'base64')
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
        decipher.setAuthTag(buf.subarray(12, 28))
        return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8')
    } catch (e) {
        // 换了 MP_SECRET 或数据损坏：按未登录处理，让用户重新登录
        return ''
    }
}

/** 调中心：统一 JSON-RPC 信封，错误转成带 code 的异常 */
async function hubRpc(ctx, action, data) {
    const cfg = await loadHubConfig(ctx)
    if (!cfg.url) throw new Error('未配置中心地址')
    const res = await ctx.httpclient.request(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { action, data: JSON.stringify(data || {}) },
        dataType: 'json',
        timeout: 15000,
    })
    const body = res.data
    if (!body || body.ok !== true) {
        const err = (body && body.error) || {}
        const e = new Error(err.message || ('中心返回异常 HTTP ' + res.status))
        e.code = err.code || 'HUB_ERROR'
        throw e
    }
    return body.data || {}
}

async function readAccount(ctx) {
    // 解密后的 token 才作数：换过 MP_SECRET 后解不出来，等同于掉线
    const a = await rawAccount(ctx)
    if (!a.token) return { logged: false }
    if (a.expiresAt && Number(a.expiresAt) < Date.now()) {
        return { logged: false, expired: true, username: a.username || '' }
    }
    return {
        logged: true,
        username: a.username || '',
        role: a.role || 'owner',
        expiresAt: Number(a.expiresAt) || 0,
    }
}

/** 读账号原始记录，token 在这里解密；调用方拿到的都是明文 token */
async function rawAccount(ctx) {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: ACCOUNT_ID })
    const a = result || {}
    if (a.token) a.token = decryptToken(a.token)
    return a
}

async function writeAccount(ctx, token, expiresAt, account) {
    const doc = {
        token: encryptToken(token),
        expiresAt: Number(expiresAt) || 0,
        username: (account && account.username) || '',
        role: (account && account.role) || 'owner',
        updatedAt: new Date(),
    }
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: ACCOUNT_ID },
        { $set: doc },
        { upsert: true }
    )
    return doc
}

async function clearAccount(ctx) {
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: ACCOUNT_ID },
        { $set: { token: '', expiresAt: 0, updatedAt: new Date() } },
        { upsert: false }
    )
    return { logged: false }
}

/** 登录后顺手读一次「我在中心有哪些实例」，页面直接显示审核状态 */
async function readCenterApps(ctx, account, cfg) {
    if (!account || !account.logged) return null
    const raw = await rawAccount(ctx)
    try {
        const d = await hubRpc(ctx, 'join', { op: 'mine', token: raw.token })
        return {
            ok: true,
            limit: d.limit || 3,
            used: d.used || 0,
            apps: (d.apps || []).map((a) => ({
                appid: a.appid,
                name: a.name,
                // 资料三件套要带回去：换手机 / 重装后登录，页面直接带出之前填过的内容
                desc: a.desc || '',
                campus: a.campus || '',
                city: a.city || '',
                status: a.status,
                stats: a.stats || {},
                hasLogo: !!a.hasLogo,
                hasQr: !!a.hasQr,
                logoUrl: a.logoUrl || '',
                qrUrl: a.qrUrl || '',
                adminNote: a.adminNote || '',
                keyVersion: a.keyVersion || 0,
                submittedAt: a.submittedAt || null,
                approvedAt: a.approvedAt || null,
                profileUpdatedAt: a.profileUpdatedAt || null,
                lastReportAt: a.lastReportAt || null,
            })),
            appid: cfg && cfg.appid ? cfg.appid : '',
        }
    } catch (e) {
        return { ok: false, errMsg: e.message || '读取失败', code: e.code || '' }
    }
}

/**
 * 注册。
 *
 * 密码只在这一次请求里出现：不落库、不写日志、不留副本。
 * 但云平台的「调用日志」默认会记录完整入参，排查线上问题时不要把原始日志外发，
 * 需要看请求就只贴 action / op / 时间。
 */
async function registerAccount(ctx) {
    const username = text(ctx.args.username, 24).toLowerCase()
    const password = String(ctx.args.password || '')
    if (!/^[a-z0-9][a-z0-9_-]{2,23}$/.test(username)) {
        return { ok: false, errMsg: '用户名 3-24 位，仅小写字母、数字、下划线、连字符' }
    }
    if (password.length < 8) return { ok: false, errMsg: '密码至少 8 位' }
    try {
        const d = await hubRpc(ctx, 'auth', { op: 'register', username, password, confirmPassword: password })
        await writeAccount(ctx, d.token, d.expiresAt, d.account)
        return { ok: true, username: (d.account && d.account.username) || username, role: 'owner' }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

async function loginAccount(ctx) {
    const username = text(ctx.args.username, 24).toLowerCase()
    const password = String(ctx.args.password || '')
    if (!username || password.length < 8) return { ok: false, errMsg: '用户名或密码不正确' }
    try {
        const d = await hubRpc(ctx, 'auth', { op: 'login', username, password })
        await writeAccount(ctx, d.token, d.expiresAt, d.account)
        return { ok: true, username: (d.account && d.account.username) || username, role: (d.account && d.account.role) || 'owner' }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

/** 提交或修改实例资料。appid 取本机配置，不让前端手填（填错了等于替别人提交） */
async function submitToCenter(ctx) {
    const account = await readAccount(ctx)
    if (!account.logged) return { ok: false, errMsg: '先登录猫谱宇宙账号', needLogin: true }

    const cfg = await loadHubConfig(ctx)
    const appid = String(cfg.appid || ctx.appId || '').trim()
    if (!APPID_RE.test(appid)) {
        return { ok: false, errMsg: '拿不到本机 appid，先在「启用上报」里启用一次' }
    }

    const profile = sanitizeProfile(ctx.args.profile)
    if (!profile.name) return { ok: false, errMsg: '先给小程序起个名字' }

    const raw = await rawAccount(ctx)
    try {
        const d = await hubRpc(ctx, 'join', {
            op: 'submit',
            token: raw.token,
            appid,
            name: profile.name,
            desc: profile.desc,
            campus: profile.campus,
            city: profile.city,
        })
        // 本地也存一份，页面刷新后不用再拉
        await ctx.cloud.db.collection('setting').findOneAndUpdate(
            { _id: 'friendLink' },
            { $set: { profile, mdate: new Date() } },
            { upsert: true }
        )
        return { ok: true, app: d.app || null, message: d.message || '已提交' }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

/** 上传 logo / 小程序码：一次一张，前端已压缩到 100KB 内，这里再兜一次底 */
async function uploadToCenter(ctx) {
    const account = await readAccount(ctx)
    if (!account.logged) return { ok: false, errMsg: '先登录猫谱宇宙账号', needLogin: true }

    const cfg = await loadHubConfig(ctx)
    const appid = String(cfg.appid || ctx.appId || '').trim()
    if (!APPID_RE.test(appid)) return { ok: false, errMsg: '拿不到本机 appid' }

    const kind = String(ctx.args.kind || 'logo') === 'qr' ? 'qr' : 'logo'
    const image = String(ctx.args.image || '').replace(/^data:image\/[a-z+]+;base64,/, '')
    if (!image) return { ok: false, errMsg: '没有收到图片' }
    // base64 膨胀 1.33 倍：100KB 原图约 133KB 字符串
    if (image.length > 140 * 1024) return { ok: false, errMsg: '图片超过 100KB，先压一下' }

    const raw = await rawAccount(ctx)
    try {
        const d = await hubRpc(ctx, 'join', { op: 'upload', token: raw.token, appid, kind, image })
        return { ok: true, kind, url: d.url || '', app: d.app || null, message: d.message || '已更新' }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

async function listFromHub(ctx) {
    const cfg = await loadHubConfig(ctx)
    const url = cfg.url
    if (!url) return { ok: false, errMsg: '未配置中心地址' }

    const ids = String(ctx.args.ids || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50)
    // all: 1 不限时间窗。管理页挑友链要看得到沉寂很久的实例，否则永远只能挑到最近活跃的
    const all = String(ctx.args.all) === '1' || ctx.args.all === 1
    const query = ids.length
        ? { ids }
        : all
            ? { all: 1, limit: Number(ctx.args.limit) || 100 }
            : { days: Number(ctx.args.days) || 7, limit: Number(ctx.args.limit) || 30 }

    const res = await ctx.httpclient.request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { action: 'apps', data: JSON.stringify(query) },
        dataType: 'json',
        timeout: 15000,
    })
    if (!res.data || res.data.ok !== true) {
        const msg = (res.data && res.data.error && res.data.error.message) || ('HTTP ' + res.status)
        return { ok: false, errMsg: '友链中心返回异常: ' + msg }
    }
    return { ok: true, apps: (res.data.data && res.data.data.apps) || [] }
}

async function triggerReport(ctx) {
    const cfg = await loadHubConfig(ctx)
    if (!cfg.enabled) return { ok: false, errMsg: '友链上报已停用，先点「启用」' }
    if (!cfg.hasKey) return { ok: false, errMsg: '还没生成密钥，先点「启用」' }
    if (!cfg.url) return { ok: false, errMsg: '未配置中心地址' }

    const args = { only: 'hub', force_hub: true }
    // logo 走参数透传：只在管理页主动上传时带，日常上报不带
    if (ctx.args.logo && typeof ctx.args.logo === 'string') {
        args.hub_logo = ctx.args.logo
    }

    const { result } = await ctx.cloud.function.invoke('timeTrigger', args)
    const hub = result && result.hub
    if (!hub || typeof hub === 'string') {
        return { ok: false, errMsg: '上报未执行: ' + (hub || '未知原因') }
    }
    return {
        ok: hub.status !== 'rejected',
        status: hub.status,
        httpStatus: hub.httpStatus,
        stats: hub.stats,
        synced: hub.synced,
        errMsg: hub.status === 'rejected' ? '中心拒绝了这次上报，看管理页的状态提示' : '',
    }
}

async function saveLink(ctx) {
    const set = {
        apps: sanitizeApps(ctx.args.apps),
        profile: sanitizeProfile(ctx.args.profile),
        display: sanitizeDisplay(ctx.args.display),
        mdate: new Date(),
    };
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: 'friendLink' },
        { $set: set },
        { upsert: true }
    );
    return { ok: true, apps: set.apps.length };
}

/**
 * 启用上报。
 * 已有密钥时只改开关和 appid/url，绝不重新生成——换钥会被中心当成冒充（409）。
 */
async function enableHub(ctx) {
    const appid = text(ctx.args.appid, 64)
    if (!APPID_RE.test(appid)) return { ok: false, errMsg: 'appid 不合法，前端应从小程序基础库自动读取' }

    const collection = ctx.cloud.db.collection('setting')
    const { result: exist } = await collection.findOne({ _id: CONFIG_ID })
    const url = String(ctx.args.url || (exist && exist.url) || process.env.HUB_URL || DEFAULT_HUB_URL)
        .trim().replace(/\/+$/, '')

    if (exist && exist.privateKey) {
        await collection.findOneAndUpdate(
            { _id: CONFIG_ID },
            { $set: { appid, url, enabled: true, updatedAt: new Date() } },
            { upsert: false }
        )
        return { ok: true, created: false, appid, hubUrl: url, publicKey: exist.publicKey || '' }
    }

    const pair = generateKeyPair()
    await collection.findOneAndUpdate(
        { _id: CONFIG_ID },
        {
            $set: {
                appid, url,
                privateKey: pair.privateKey,
                publicKey: pair.publicKey,
                enabled: true,
                source: 'page',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        },
        { upsert: true }
    )
    return { ok: true, created: true, appid, hubUrl: url, publicKey: pair.publicKey }
}

async function disableHub(ctx) {
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: CONFIG_ID },
        { $set: { enabled: false, updatedAt: new Date() } },
        { upsert: false }
    )
    return { ok: true, enabled: false }
}

/**
 * 批量取新鲜的 logo 链接。
 *
 * 为什么必须现取：中心的图片是私有存储，只能用 10 分钟有效的临时链接
 * （平台给的 expire_at 固定 600 秒，连 maxAge 参数都不认）。
 * 本机库里的 apps[].logo 是上一次同步写进去的，白天早就过期了 ——
 * 关于页和友链管理页如果不现取，就会一直显示裂图或空白。
 *
 * 中心 action=logo 本来就是公开接口（友链墙对外展示用），
 * 所以这里不需要管理员身份：关于页是所有用户都能看的。
 */
// 中心临时链接 10 分钟过期，缓存 5 分钟：足够挡掉重复请求，也不会把过期链接发出去。
// 进程内 Map（每个云函数实例各一份），不落库、不跨实例共享——这里要的是削峰，不是强一致。
const LOGO_CACHE_TTL = 5 * 60 * 1000
const LOGO_CACHE_MAX = 200
const logoCache = new Map()

async function freshLogos(ctx) {
    const ids = Array.isArray(ctx.args.ids) ? ctx.args.ids : []
    const list = ids.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20)
    if (!list.length) return { ok: true, logos: {} }

    // 先收缓存，只对没命中的去问中心
    const now = Date.now()
    const logos = {}
    const missing = []
    for (const appid of list) {
        const hit = logoCache.get(appid)
        if (hit && hit.exp > now) logos[appid] = hit.url
        else missing.push(appid)
    }
    if (!missing.length) return { ok: true, logos }

    if (logoCache.size > LOGO_CACHE_MAX) logoCache.clear()

    // 并发 6：关于页最多 8 个友链，串行会把页面拖慢到一两秒
    let cursor = 0
    const runners = Array.from({ length: Math.min(6, missing.length) }, async () => {
        while (cursor < missing.length) {
            const appid = missing[cursor++]
            try {
                const d = await hubRpc(ctx, 'logo', { appid })
                if (d && d.url) {
                    logos[appid] = d.url
                    logoCache.set(appid, { url: d.url, exp: Date.now() + LOGO_CACHE_TTL })
                }
            } catch (e) {
                // 没有图 / 被屏蔽 / 中心抖一下：跳过，前端用墙上的旧地址兜底
            }
        }
    })
    await Promise.all(runners)
    return { ok: true, logos }
}

module.exports = async (ctx) => {
    const op = String(ctx.args.op || 'state')

    // 只读刷新图片链接：关于页对普通用户可见，不能要求管理员身份
    if (op === 'logos') return await freshLogos(ctx)

    const viewAuth = await requireManager(ctx, LEVEL_VIEW)
    if (!viewAuth.ok) return viewAuth

    if (op === 'state') return await readState(ctx)
    if (op === 'list') return await listFromHub(ctx)

    // 下面几个会写库 / 写中心，要求超级管理员
    if (op === 'report' || op === 'save' || op === 'enable' || op === 'disable' ||
        op === 'register' || op === 'login' || op === 'logout' ||
        op === 'submit' || op === 'upload') {
        const adminAuth = await requireManager(ctx, LEVEL_ADMIN)
        if (!adminAuth.ok) return adminAuth
        if (op === 'save') return await saveLink(ctx)
        if (op === 'enable') return await enableHub(ctx)
        if (op === 'disable') return await disableHub(ctx)
        if (op === 'register') return await registerAccount(ctx)
        if (op === 'login') return await loginAccount(ctx)
        if (op === 'logout') return await clearAccount(ctx)
        if (op === 'submit') return await submitToCenter(ctx)
        if (op === 'upload') return await uploadToCenter(ctx)
        return await triggerReport(ctx)
    }

    return { ok: false, errMsg: `未知 op: ${op}` }
}
