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
const FIELDS = ["desc", "cats", "photos", "notes"]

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
      logo: imageUrl(item.logo),
      stats: {
        cats: num(stats.cats, 1000000),
        photos: num(stats.photos, 1000000),
        notes: num(stats.notes, 1000000),
        version: text(stats.version, 20),
      },
      lastReportAt: item.lastReportAt || null,
      source: item.source === "manual" ? "manual" : "hub",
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
  const columns = Number(d.columns);
  const fields = Array.isArray(d.fields) ? d.fields.filter((f) => FIELDS.indexOf(f) >= 0) : [];
  return {
    maxCount: num(d.maxCount, 20),
    columns: [2, 3, 4].indexOf(columns) >= 0 ? columns : 3,
    sortBy: SORT_BY.indexOf(d.sortBy) >= 0 ? d.sortBy : "manual",
    fields,
    hideSilent: d.hideSilent !== false,
    showSelf: !!d.showSelf,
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
    }
}

async function listFromHub(ctx) {
    const cfg = await loadHubConfig(ctx)
    const url = cfg.url
    if (!url) return { ok: false, errMsg: '未配置中心地址' }

    const ids = String(ctx.args.ids || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50)
    const query = ids.length
        ? { ids }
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

module.exports = async (ctx) => {
    const op = String(ctx.args.op || 'state')

    const viewAuth = await requireManager(ctx, LEVEL_VIEW)
    if (!viewAuth.ok) return viewAuth

    if (op === 'state') return await readState(ctx)
    if (op === 'list') return await listFromHub(ctx)

    // 下面几个会写库 / 写中心，要求超级管理员
    if (op === 'report' || op === 'save' || op === 'enable' || op === 'disable') {
        const adminAuth = await requireManager(ctx, LEVEL_ADMIN)
        if (!adminAuth.ok) return adminAuth
        if (op === 'save') return await saveLink(ctx)
        if (op === 'enable') return await enableHub(ctx)
        if (op === 'disable') return await disableHub(ctx)
        return await triggerReport(ctx)
    }

    return { ok: false, errMsg: `未知 op: ${op}` }
}
