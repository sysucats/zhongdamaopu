// 友链中心代理（管理页用）
//
// 为什么不让小程序直接请求中心：
//   1. 免去每个部署者去微信后台配 request 合法域名；
//   2. 私钥只存在云函数侧，前端拿不到，也就无法伪造上报；
//   3. 中心地址只配在一处（HUB_URL），小程序端零配置。
//
// op：
//   state    读本机上报状态（是否已启用、中心地址、最近一次结果、密钥指纹）
//   list     代理中心的 apps 动作（挑选友链 / 校验 appid）
//   save     写 setting.friendLink（apps / profile / display，服务端做白名单清洗）
//   report   立即上报一次（可带 logo base64），内部转给 timeTrigger{only:'hub'}
//   enable   打开上报开关（不生成密钥，密钥必须从中心领）
//   disable  停用上报（不清密钥，避免重新启用时被中心判为换钥冒充）
//   keygen   让中心生成 / 重置上传密钥，私钥只回这一次，不落库
//   setkey   保存用户手动粘贴的私钥，落库后前端只能看到指纹
//   captcha  取一张图形验证码（转中心 auth.captcha，PNG data URI 原样回给小程序）
//   sendcode 发注册验证码（转中心 auth.sendcode，必须带上图形验证码的 id 与答案）
//   register 注册（带 email + code，中心核销通过才建账号）
//   version  线上最新版本号与发布时间（关于页的版本提示用，公开）
//
// 配置存在 setting._id='hubConfig'
// （appid / url / privateKey / publicKey / fingerprint / keySource / enabled / disabledBy），
// 所以 fork 的人不需要进控制台配任何环境变量。
//
// 密钥只有中心一个来源：网页端「我的实例 → 生成/重置密钥」或小程序同名按钮。
// 本机自建的那把和中心库里的公钥对不上，上报只会拿到 409 KEY_CONFLICT。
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

// 展示设置的结构版本，与小程序端 DISPLAY_VERSION 对齐
const DISPLAY_VERSION = 2;

function sanitizeDisplay(display) {
  const d = display || {};
  // 隐藏整块只压显示，不和「不限制」互斥：取消隐藏后该全显示还是全显示。
  // 老客户端用 maxCount=0 表示隐藏整块，没有 hideAll 字段时按这条迁移。
  const hideAll = !!d.hideAll || (d.hideAll === undefined && Number(d.maxCount) === 0);
  const out = {
    // 隐藏整块时把 maxCount 一并落成 0：老版本客户端只认 maxCount=0 表示隐藏，
    // 若写成 1，老客户端会把本该隐藏的块渲染出一个条目。其余情况最小 1。
    maxCount: hideAll ? 0 : Math.max(1, num(d.maxCount, 20) || 8),
    sortBy: SORT_BY.indexOf(d.sortBy) >= 0 ? d.sortBy : "manual",
    hideSilent: d.hideSilent !== false,
    showSelf: !!d.showSelf,
    unlimited: !!d.unlimited,
    hideAll,
    // 每日上报后自动补充活跃友链；skip 是用户删过的 appid，补的时候绕开
    autoFill: d.autoFill !== false,
    autoFillSkip: Array.isArray(d.autoFillSkip)
      ? d.autoFillSkip.map((x) => text(x, 64)).filter((x) => APPID_RE.test(x)).slice(0, 100)
      : [],
  };
  // 只有新版客户端会带 displayV：带上才把 unlimited / autoFill 当成站长的选择存下来，
  // 老客户端传的还是旧默认值，不标记版本，读取时继续按新默认补
  if (Number(d.displayV) === DISPLAY_VERSION) out.displayV = DISPLAY_VERSION;
  return out;
}

async function loadHubConfig(ctx) {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: CONFIG_ID })
    const c = result || {}
    return {
        url: String(c.url || process.env.HUB_URL || DEFAULT_HUB_URL).replace(/\/+$/, ''),
        appid: String(c.appid || process.env.HUB_APP_ID || process.env.MP_APPID || ''),
        enabled: c.enabled !== false,
        // 用户主动点过「停用」：自动启用流程要认这个标记，否则下次刷新又被开回来
        disabledBy: c.disabledBy || '',
        hasKey: !!c.privateKey,
        fingerprint: c.fingerprint || '',
        keySource: c.keySource || '',
        publicKey: c.publicKey || '',
        createdAt: c.createdAt || null,
        updatedAt: c.updatedAt || null,
    }
}

/**
 * 登录/注册后登记本机 appid。
 *
 * **只落 appid 和中心地址，不生成密钥。**
 * 密钥统一由中心 keygen 发放（网页端或小程序「生成密钥」），本机自建的那把和中心库里
 * 的公钥对不上，上报只会拿到 409 KEY_CONFLICT；而且已经有人在网页端生成过密钥，
 * 再自建一套等于把别人的配置顶掉。
 *
 * 也不开 enabled：中心对「机器首报」和「账号提交」是两条互斥的路，都写 app 表、
 * _id 都是 appid。先首报会建出一条没有 ownerId 的记录，账号再提交就被 409
 * APPID_EXISTS 挡死（coreJoin.js）。顺序必须是：登录 → 提交资料 → 审核通过 → 才允许首报。
 */
async function ensureHubConfig(ctx, appid) {
    if (!APPID_RE.test(appid)) return null
    const collection = ctx.cloud.db.collection('setting')
    const { result: exist } = await collection.findOne({ _id: CONFIG_ID })
    const url = String((exist && exist.url) || process.env.HUB_URL || DEFAULT_HUB_URL)
        .trim().replace(/\/+$/, '')

    if (exist) {
        if (exist.appid !== appid || exist.url !== url) {
            await collection.findOneAndUpdate(
                { _id: CONFIG_ID },
                { $set: { appid, url, updatedAt: new Date() } },
                { upsert: false }
            )
        }
        return { appid, hubUrl: url, created: false, hasKey: !!exist.privateKey }
    }

    await collection.findOneAndUpdate(
        { _id: CONFIG_ID },
        {
            $set: {
                appid, url,
                enabled: false,
                disabledBy: '',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        },
        { upsert: true }
    )
    return { appid, hubUrl: url, created: true, hasKey: false }
}

/**
 * 私钥解析：PEM（中心 keygen 发出来的）和 base64 PKCS8 DER（早期手搓的）都要能读。
 * 只认 ed25519——别的算法中心验签过不了。
 */
function parsePrivateKey(raw) {
    const s = String(raw || '').trim()
    if (!s) throw new Error('空密钥')
    const key = s.indexOf('-----BEGIN') === 0
        ? crypto.createPrivateKey(s)
        : crypto.createPrivateKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'pkcs8' })
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('不是 ed25519 密钥')
    return key
}

function fingerprintOf(publicKeyB64) {
    return crypto.createHash('sha256').update(publicKeyB64).digest('hex').slice(0, 12)
}

/**
 * 让中心生成/重置上传密钥。
 *
 * 私钥只在这次响应里回给前端，**不落库、不写日志**——前端弹一次让用户自己保存。
 * 重置会立刻让旧私钥失效，所以调用前要确认，调用后必须马上配置新密钥，
 * 否则本机拿旧钥上报会一直 409。
 */
async function generateKeyAtCenter(ctx) {
    const account = await readAccount(ctx)
    if (!account.logged) return { ok: false, errMsg: '先登录猫谱宇宙账号', needLogin: true }

    const cfg = await loadHubConfig(ctx)
    const appid = String(ctx.args.appid || cfg.appid || '').trim()
    if (!APPID_RE.test(appid)) return { ok: false, errMsg: '拿不到本机 appid，先登录一次账号' }

    const raw = await rawAccount(ctx)
    try {
        const d = await hubRpc(ctx, 'join', { op: 'keygen', token: raw.token, appid })
        // 重置后本机那把立刻作废：关上报 + 清掉本机私钥，逼着用户配置新的。
        // 留着旧钥只会让定时任务一直撞 409，而中心那版也已经失效，没有保留价值。
        // disabledBy 用 'reset' 而不是 'user'，配好新密钥后自动启用流程会重新打开。
        await ctx.cloud.db.collection('setting').findOneAndUpdate(
            { _id: CONFIG_ID },
            {
                $set: {
                    enabled: false,
                    disabledBy: 'reset',
                    privateKey: '',
                    publicKey: '',
                    fingerprint: '',
                    updatedAt: new Date(),
                },
            },
            { upsert: false }
        )
        return {
            ok: true,
            appid,
            privateKey: d.privateKey || '',
            fingerprint: d.fingerprint || '',
            keyVersion: d.keyVersion || 0,
        }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

/**
 * 保存用户手动粘贴的私钥。
 *
 * 落库后前端只能看到指纹，接口不再回传私钥。写入前拿中心那版的指纹比对一次：
 * 对不上说明贴的是旧密钥（重置前那版），存进去上报必然 409，不如当场拦下。
 */
async function saveKeyFromInput(ctx) {
    const raw = String(ctx.args.privateKey || '').trim()
    if (!raw) return { ok: false, errMsg: '先粘贴私钥' }
    if (raw.length > 2000) return { ok: false, errMsg: '这段内容太长了，私钥一般是几百个字符' }

    let key
    try {
        key = parsePrivateKey(raw)
    } catch (e) {
        return { ok: false, errMsg: '私钥格式不对：需要 PEM（-----BEGIN PRIVATE KEY----- 开头）或 base64 PKCS8' }
    }

    const publicKey = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')
    const fingerprint = fingerprintOf(publicKey)

    const collection = ctx.cloud.db.collection('setting')
    const { result: exist } = await collection.findOne({ _id: CONFIG_ID })
    const cfg = await loadHubConfig(ctx)
    const appid = String(ctx.args.appid || cfg.appid || '').trim()

    // 与中心当前那版比对；查不到（没登录/中心抖动）就放行，别把离线配置卡死
    const account = await readAccount(ctx)
    if (account.logged && APPID_RE.test(appid)) {
        try {
            const acc = await rawAccount(ctx)
            const d = await hubRpc(ctx, 'join', { op: 'mine', token: acc.token })
            const own = (d.apps || []).filter((a) => a.appid === appid)[0]
            if (own && own.keyFingerprint && own.keyFingerprint !== fingerprint) {
                return {
                    ok: false,
                    errMsg: `这把密钥和中心记录的不一致（中心第 ${own.keyVersion || '?'} 版指纹 ${own.keyFingerprint}）。刚重置过就用最新那版`,
                    code: 'KEY_MISMATCH',
                }
            }
        } catch (e) {
            // 忽略：离线也能配置，下一次上报由中心验签兜底
        }
    }

    const patch = {
        privateKey: raw,
        publicKey,
        fingerprint,
        keySource: 'manual',
        updatedAt: new Date(),
    }
    // 首次创建必须显式关掉：loadHubConfig 把「没有 enabled 字段」当成 true，
    // 不写的话配完密钥定时任务立刻开始上报
    if (!exist) {
        patch.appid = appid
        patch.url = cfg.url
        patch.enabled = false
        patch.disabledBy = ''
        patch.createdAt = new Date()
    }
    await collection.findOneAndUpdate({ _id: CONFIG_ID }, { $set: patch }, { upsert: true })

    return { ok: true, fingerprint, hasKey: true, appid }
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
        disabledBy: cfg.disabledBy,
        hasKey: cfg.hasKey,
        // 前端只认指纹，永远拿不到私钥
        fingerprint: cfg.fingerprint,
        keySource: cfg.keySource,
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
async function hubRpc(ctx, action, data, attempt) {
    try {
        return await hubRpcOnce(ctx, action, data)
    } catch (e) {
        // 出网失败但请求确实没发出去（DNS 没就绪 / 连接被拒）：隔一下自动补一次。
        // 用户那边的表现就是「点一下就成功」，不用自己点第二次。
        // 超时不重试——那时候请求可能已经到了中心，重发会让注册变成「用户名已被注册」。
        if (e.code === 'HUB_NET' && e.retryable && !attempt) {
            await new Promise((r) => setTimeout(r, 1200))
            return hubRpc(ctx, action, data, 1)
        }
        throw e
    }
}

async function hubRpcOnce(ctx, action, data) {
    const cfg = await loadHubConfig(ctx)
    if (!cfg.url) throw new Error('未配置中心地址')
    let res
    try {
        res = await ctx.httpclient.request(cfg.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            data: { action, data: JSON.stringify(data || {}) },
            dataType: 'json',
            timeout: 15000,
        })
    } catch (e) {
        // 容器刚部署时出网 DNS 还没就绪，axios 会直接抛 ENOTFOUND；超时/连接被拒也归这里。
        // 原始错误（getaddrinfo ENOTFOUND xxx）用户看不懂，也分不清密钥到底有没有变，
        // 所以统一翻译成一句能照着做的话。
        const code = String((e && e.code) || '')
        const dnsFail = /ENOTFOUND|EAI_AGAIN|EAI_NODATA/.test(code) || /getaddrinfo/i.test(String(e && e.message))
        const netErr = new Error(
            dnsFail
                ? `云函数解析不了中心域名（${code || 'ENOTFOUND'}），这次请求没有发出去，密钥没有变动。等几秒再试一次`
                : `云函数连不上中心（${code || '网络错误'}），请稍后重试`
        )
        netErr.code = 'HUB_NET'
        netErr.retryable = dnsFail || /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(code)
        throw netErr
    }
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
 *
 * 邮箱验证码是必需的：中心核销不过就不建账号。码由 sendcode 发到这个邮箱，
 * 只在这里透传给中心，本机不留（也不该留在调用日志里被翻出来）。
 */
async function registerAccount(ctx) {
    const username = text(ctx.args.username, 24).toLowerCase()
    const password = String(ctx.args.password || '')
    const email = text(ctx.args.email, 120).toLowerCase()
    const code = text(ctx.args.code, 6)
    if (!/^[a-z0-9][a-z0-9_-]{2,23}$/.test(username)) {
        return { ok: false, errMsg: '用户名 3-24 位，仅小写字母、数字、下划线、连字符' }
    }
    if (password.length < 8) return { ok: false, errMsg: '密码至少 8 位' }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, errMsg: '请填正确的邮箱' }
    if (!/^\d{6}$/.test(code)) return { ok: false, errMsg: '请填 6 位验证码' }
    try {
        const d = await hubRpc(ctx, 'auth', { op: 'register', username, password, confirmPassword: password, email, code })
        await writeAccount(ctx, d.token, d.expiresAt, d.account)
        // 登录成功即把本机 appid 与密钥备好，省掉「先点启用才能提交资料」这一步
        const hub = await ensureHubConfig(ctx, text(ctx.args.appid, 64))
        return { ok: true, username: (d.account && d.account.username) || username, role: 'owner', hub }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

/** 发注册验证码。中心 60 秒冷却、每邮箱每天 8 封，这里不再重复限流 */
async function sendRegisterCode(ctx) {
    const email = text(ctx.args.email, 120).toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, errMsg: '请填正确的邮箱' }
    try {
        const d = await hubRpc(ctx, 'auth', {
            op: 'sendcode',
            email,
            captchaId: text(ctx.args.captchaId, 64),
            captchaCode: text(ctx.args.captchaCode, 8).toUpperCase(),
        })
        return { ok: true, email: (d && d.email) || email, retryAfter: (d && d.retryAfter) || 60 }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

/**
 * 图形验证码图片。
 * 中心回的是 PNG 的 data URI，原样透传给小程序 <image> 即可——
 * 别在这里转存 COS 或者自己解 base64，那样反而多一次存储和一张临时链接。
 */
async function fetchCaptcha(ctx) {
    try {
        const d = await hubRpc(ctx, 'auth', { op: 'captcha' })
        if (!d || !d.id || !d.image) return { ok: false, errMsg: '验证码图片没取到，点一下重试' }
        return { ok: true, id: d.id, image: d.image, width: d.width, height: d.height }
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
        // 同 register：登录后立刻备好密钥，用户不用再点「启用上报」
        const hub = await ensureHubConfig(ctx, text(ctx.args.appid, 64))
        return { ok: true, username: (d.account && d.account.username) || username, role: (d.account && d.account.role) || 'owner', hub }
    } catch (e) {
        return { ok: false, errMsg: e.message, code: e.code }
    }
}

/** 提交或修改实例资料。appid 取本机配置，不让前端手填（填错了等于替别人提交） */
async function submitToCenter(ctx) {
    const account = await readAccount(ctx)
    if (!account.logged) return { ok: false, errMsg: '先登录猫谱宇宙账号', needLogin: true }

    const cfg = await loadHubConfig(ctx)
    // 前端传的微信 appid 优先：ctx.appId 是支付宝云的上下文，不保证等于小程序 appid
    const appid = String(ctx.args.appid || cfg.appid || ctx.appId || '').trim()
    if (!APPID_RE.test(appid)) {
        return { ok: false, errMsg: '拿不到本机 appid，重新登录一次账号会自动备好' }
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
    const appid = String(ctx.args.appid || cfg.appid || ctx.appId || '').trim()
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

/**
 * 线上最新版本。中心那边 10 分钟才真查一次 GitHub / Gitee，这里不另加缓存。
 *
 * 拿不到就返回 ok:false，页面按「不知道」处理——没有版本信息不该挡住任何操作。
 */
async function appVersion(ctx) {
    try {
        const d = await hubRpc(ctx, 'version', {})
        const version = text(d && d.version, 20)
        if (!version) return { ok: false, errMsg: '中心没有返回版本号' }
        return { ok: true, version, publishedAt: text(d && d.publishedAt, 40) }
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

/**
 * 上报前的顺序守卫。
 *
 * 中心的机器通道和账号通道互斥：先首报会建一条没有 ownerId 的记录，
 * 账号再提交资料就被 409 APPID_EXISTS 挡死，只能找管理员手工绑定。
 * 所以已登录账号的实例必须等审核通过再首报；没登录的老部署不受影响。
 *
 * 中心抖一下不阻断上报：放行后由签名环节兜底，比「因为查不到状态就永远不报」好。
 */
async function reportGate(ctx, cfg) {
    const account = await readAccount(ctx)
    if (!account.logged) return { ok: true }
    const raw = await rawAccount(ctx)
    try {
        const d = await hubRpc(ctx, 'join', { op: 'mine', token: raw.token })
        const own = (d.apps || []).filter((a) => a.appid === cfg.appid)[0]
        if (!own) return { ok: false, errMsg: '还没提交本机资料。先在「实例资料」里提交，审核通过后会自动开始上报' }
        if (own.status === 'pending') return { ok: false, errMsg: '资料还在审核中，通过后会自动开始上报' }
        if (own.status === 'rejected') return { ok: false, errMsg: '资料被驳回，按审核备注改完再提交' }
        if (own.status === 'blocked') return { ok: false, errMsg: '实例已被中心屏蔽，不能上报' }
        return { ok: true }
    } catch (e) {
        return { ok: true }
    }
}

async function triggerReport(ctx) {
    const cfg = await loadHubConfig(ctx)
    if (!cfg.enabled) return { ok: false, errMsg: '友链上报已停用，先点「启用」' }
    if (!cfg.hasKey) return { ok: false, errMsg: '还没生成密钥，先点「启用」' }
    if (!cfg.url) return { ok: false, errMsg: '未配置中心地址' }

    const gate = await reportGate(ctx, cfg)
    if (!gate.ok) return { ok: false, errMsg: gate.errMsg }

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
/**
 * 打开上报开关。只改开关，**不生成密钥**——密钥必须是从中心领的，
 * 本机自建会和中心库里的公钥对不上（409 KEY_CONFLICT）。
 */
async function enableHub(ctx) {
    const appid = text(ctx.args.appid, 64)
    if (!APPID_RE.test(appid)) return { ok: false, errMsg: 'appid 不合法，前端应从小程序基础库自动读取' }

    const collection = ctx.cloud.db.collection('setting')
    const { result: exist } = await collection.findOne({ _id: CONFIG_ID })
    if (!exist || !exist.privateKey) {
        return { ok: false, errMsg: '还没配置上传密钥，先在「上传密钥」里生成并配置' }
    }

    const url = String(ctx.args.url || exist.url || process.env.HUB_URL || DEFAULT_HUB_URL)
        .trim().replace(/\/+$/, '')
    await collection.findOneAndUpdate(
        { _id: CONFIG_ID },
        { $set: { appid, url, enabled: true, disabledBy: '', updatedAt: new Date() } },
        { upsert: false }
    )
    return { ok: true, created: false, appid, hubUrl: url, fingerprint: exist.fingerprint || '' }
}

async function disableHub(ctx) {
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: CONFIG_ID },
        // disabledBy 让「自动启用」认得这是用户主动关的，别刷新一次又开回来
        { $set: { enabled: false, disabledBy: 'user', updatedAt: new Date() } },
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

    // 线上版本号：关于页所有用户都要看，同理不需要管理员
    if (op === 'version') return await appVersion(ctx)

    const viewAuth = await requireManager(ctx, LEVEL_VIEW)
    if (!viewAuth.ok) return viewAuth

    if (op === 'state') return await readState(ctx)
    if (op === 'list') return await listFromHub(ctx)

    // 下面几个会写库 / 写中心，要求超级管理员
    if (op === 'report' || op === 'save' || op === 'enable' || op === 'disable' ||
        op === 'captcha' || op === 'sendcode' || op === 'register' || op === 'login' || op === 'logout' ||
        op === 'submit' || op === 'upload' || op === 'keygen' || op === 'setkey') {
        const adminAuth = await requireManager(ctx, LEVEL_ADMIN)
        if (!adminAuth.ok) return adminAuth
        if (op === 'save') return await saveLink(ctx)
        if (op === 'enable') return await enableHub(ctx)
        if (op === 'disable') return await disableHub(ctx)
        if (op === 'captcha') return await fetchCaptcha(ctx)
        if (op === 'sendcode') return await sendRegisterCode(ctx)
        if (op === 'register') return await registerAccount(ctx)
        if (op === 'login') return await loginAccount(ctx)
        if (op === 'logout') return await clearAccount(ctx)
        if (op === 'submit') return await submitToCenter(ctx)
        if (op === 'upload') return await uploadToCenter(ctx)
        if (op === 'keygen') return await generateKeyAtCenter(ctx)
        if (op === 'setkey') return await saveKeyFromInput(ctx)
        return await triggerReport(ctx)
    }

    return { ok: false, errMsg: `未知 op: ${op}` }
}
