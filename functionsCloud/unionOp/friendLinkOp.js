// 友链中心代理（管理页用）
//
// 为什么不让小程序直接请求中心：
//   1. 免去每个部署者去微信后台配 request 合法域名；
//   2. 私钥只在云函数环境变量里，前端拿不到，也就无法伪造上报；
//   3. 中心地址只配在一处（HUB_URL），小程序端零配置。
//
// op：
//   state   读本机上报状态（含 HUB_URL 是否已配，前端看不到环境变量）
//   list    代理 GET /apps（挑选友链 / 校验 appid）
//   save    写 setting.friendLink（apps / profile / display，服务端做白名单清洗）
//   report  立即上报一次（可带 logo base64），内部转给 timeTrigger{only:'hub'}
//
// 权限：state/list 要求 manager>=1，save/report 要求 manager>=99（会写库或写中心数据）。

const { getCallerOpenid } = require('./_helper.js')

const LEVEL_VIEW = 1
const LEVEL_ADMIN = 99

const MAX_APPS = 30
const APPID_RE = /^[A-Za-z0-9_-]{8,64}$/
const SORT_BY = ["manual", "cats", "lastReportAt", "name"]
const FIELDS = ["desc", "cats", "photos", "notes"]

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

function hubUrl() {
    return String(process.env.HUB_URL || '').replace(/\/+$/, '')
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
    return {
        ok: true,
        configured: !!hubUrl(),
        appid: String(process.env.HUB_APP_ID || process.env.MP_APPID || ''),
        hubUrl: hubUrl(),
        state: result || null,
        profile: (link && link.profile) || {},
        apps: (link && link.apps) || [],
        display: (link && link.display) || {},
        syncedAt: (link && link.syncedAt) || null,
    }
}

async function listFromHub(ctx) {
    const url = hubUrl()
    if (!url) return { ok: false, errMsg: '未配置 HUB_URL' }

    const ids = String(ctx.args.ids || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50)
    const query = ids.length
        ? '?ids=' + encodeURIComponent(ids.join(','))
        : '?days=' + encodeURIComponent(String(Number(ctx.args.days) || 7))
          + '&limit=' + encodeURIComponent(String(Number(ctx.args.limit) || 30))

    const res = await ctx.httpclient.request(url + '/apps' + query, {
        method: 'GET',
        dataType: 'json',
        timeout: 15000,
    })
    if (res.status !== 200 || !res.data || res.data.ok !== true) {
        const msg = (res.data && res.data.error && res.data.error.message) || ('HTTP ' + res.status)
        return { ok: false, errMsg: '友链中心返回异常: ' + msg }
    }
    return { ok: true, apps: (res.data.data && res.data.data.apps) || [] }
}

async function triggerReport(ctx) {
    const url = hubUrl()
    if (!url) return { ok: false, errMsg: '未配置 HUB_URL' }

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

module.exports = async (ctx) => {
    const op = String(ctx.args.op || 'state')

    const viewAuth = await requireManager(ctx, LEVEL_VIEW)
    if (!viewAuth.ok) return viewAuth

    if (op === 'state') return await readState(ctx)
    if (op === 'list') return await listFromHub(ctx)

    // 下面两个会写库 / 写中心，要求超级管理员
    if (op === 'report' || op === 'save') {
        const adminAuth = await requireManager(ctx, LEVEL_ADMIN)
        if (!adminAuth.ok) return adminAuth
        if (op === 'save') return await saveLink(ctx)
        return await triggerReport(ctx)
    }

    return { ok: false, errMsg: `未知 op: ${op}` }
}
