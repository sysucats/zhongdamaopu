// ============================================================
// MeowID 配置层（支付宝云迁移 2026-12-07）
//
// 背景：旧版(EMAS)把 MeowID 业务配置和 COS 凭证都塞在 app_secret 集合，
//       而支付宝云迁移工具会 PURGE_ONLY 清掉 app_secret（上游 migrate/index.js）。
//       上游对服务端密钥的统一决策是「全部走环境变量 process.env」，
//       见 functionsCloud/unionOp/config.js（getMp / getOss）。
//
// 本项目对齐该决策，并保留管理员在识猫服务页动态保存配置的体验：
//   - COS 凭证        → 复用 config.js 的 getOss()（纯静态环境变量 OSS_*）
//   - MeowID 静态密钥 → 环境变量优先（MEOWID_*），未配置时回退到 setting 动态文档
//   - MeowID 动态配置 → setting 集合 _id: 'meowid' 文档（云函数专属，前端 dbOp 只读）
//
// 环境变量（部署时配置）：
//   MEOWID_BASE_URL / MEOWID_PROJECT_ID / MEOWID_API_KEY
//   MEOWID_TOP_K / MEOWID_THRESHOLD / MEOWID_ENROLL_IMAGES_PER_CAT
// 说明：环境变量一旦设置即为「锁定」，管理员页面保存的对应字段不再覆盖它
//       （避免密钥进了数据库）；未设置的字段才允许存 setting 文档动态改。
// ============================================================

const { getOss, hasOss } = require('./config.js')

const CONFIG_ID = 'meowid'

// 管理员可动态保存的字段白名单。
// 基础 6 项：unionOp/meowid（三件套）与识猫服务页共用；
// ENROLL_*/RECOGNIZE_* 扩展项：catFace 独立函数（custom 档）的建档与额度配置。
// 两个函数读写同一个 setting 文档，配置一致不漂移。
const EDITABLE_FIELDS = [
  'MEOWID_BASE_URL',
  'MEOWID_PROJECT_ID',
  'MEOWID_API_KEY',
  'MEOWID_TOP_K',
  'MEOWID_THRESHOLD',
  'MEOWID_ENROLL_IMAGES_PER_CAT',
  // catFace（custom 档）专属
  'MEOWID_ENROLL_USE_ORIGINAL',
  'MEOWID_ENROLL_ONLY_BEST',
  'MEOWID_ENROLL_DEADLINE_SEC',
  'RECOGNIZE_FREE_PER_DAY',
  'RECOGNIZE_AD_ENABLED',
  'RECOGNIZE_AD_BONUS',
  'RECOGNIZE_AD_BONUS_MAX_PER_DAY',
]

// 读取合并后的配置：环境变量优先，setting 文档兜底。
// ctx 仅用于读 setting 集合；没有 ctx（纯静态场景）也能返回环境变量部分。
async function load(ctx) {
  let doc = {}
  try {
    if (ctx && ctx.cloud && ctx.cloud.db) {
      const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: CONFIG_ID })
      doc = result || {}
    }
  } catch (e) {
    // 集合尚未创建等：按空文档处理，继续用环境变量
  }

  const env = process.env
  const pick = (key, fallback) => {
    // 环境变量锁定的字段优先；否则取动态文档；都没有用默认值
    const fromEnv = env[key]
    if (fromEnv !== undefined && fromEnv !== '') return fromEnv
    const fromDoc = doc[key]
    return fromDoc !== undefined && fromDoc !== null && fromDoc !== '' ? fromDoc : fallback
  }

  // raw：env 与文档合并后的原始键值（未套默认值/类型转换），供 catFace 等按自己的
  // 字段口径组装配置，避免两份配置逻辑漂移。注意 pick 没命中时 raw[key] 为 undefined。
  const raw = {}
  for (const key of EDITABLE_FIELDS) raw[key] = pick(key, undefined)

  return {
    baseUrl: String(pick('MEOWID_BASE_URL', 'https://platform.meowid.net')).replace(/\/+$/, ''),
    projectId: String(pick('MEOWID_PROJECT_ID', '')),
    apiKey: String(pick('MEOWID_API_KEY', '')),
    topK: Math.max(1, Math.min(100, parseInt(pick('MEOWID_TOP_K', 5), 10) || 5)),
    enrollImagesPerCat: Math.max(
      5,
      Number.isSafeInteger(Number(pick('MEOWID_ENROLL_IMAGES_PER_CAT', 5)))
        ? Number(pick('MEOWID_ENROLL_IMAGES_PER_CAT', 5))
        : 5
    ),
    thresholdRaw: pick('MEOWID_THRESHOLD', ''),
    raw,
  }
}

// 管理员保存动态配置：只写未被环境变量锁定的字段，避免密钥落库。
// 返回被跳过的字段列表，便于前端提示「该项由环境变量锁定」。
// opts.allowEmpty（catFace 用）：'' 和 0 视为有效值（清空阈值/回模型默认的语义），
// null/undefined 始终跳过。unionOp/meowid 默认不允许写空值。
async function save(ctx, data, opts) {
  if (!ctx || !ctx.cloud || !ctx.cloud.db) return { ok: false, msg: '配置层不可用' }
  const allowEmpty = !!(opts && opts.allowEmpty)
  const patch = {}
  const locked = []
  const env = process.env
  for (const key of EDITABLE_FIELDS) {
    if (!data || data[key] === undefined || data[key] === null) continue
    if (data[key] === '' && !allowEmpty) continue
    const fromEnv = env[key]
    if (fromEnv !== undefined && fromEnv !== '') {
      locked.push(key)
      continue
    }
    patch[key] = data[key]
  }
  // 数字字段校验
  if (patch.MEOWID_ENROLL_IMAGES_PER_CAT !== undefined && patch.MEOWID_ENROLL_IMAGES_PER_CAT !== '') {
    const limit = Number(patch.MEOWID_ENROLL_IMAGES_PER_CAT)
    if (!Number.isSafeInteger(limit) || limit < 5) return { ok: false, msg: '每猫图片上限必须是至少 5 的整数' }
    patch.MEOWID_ENROLL_IMAGES_PER_CAT = limit
  }
  if (patch.MEOWID_BASE_URL) {
    let url
    try { url = new URL(patch.MEOWID_BASE_URL) } catch (e) { return { ok: false, msg: '接口地址格式不正确' } }
    if (url.protocol !== 'https:' || url.username || url.password) return { ok: false, msg: '接口地址必须使用 HTTPS' }
  }
  if (!Object.keys(patch).length) {
    return { ok: true, skipped: true, written: [], locked, msg: '没有需要保存的配置（可能全部由环境变量锁定）' }
  }

  const col = ctx.cloud.db.collection('setting')
  const { result: exist } = await col.findOne({ _id: CONFIG_ID })
  if (exist && exist._id) {
    await col.updateOne({ _id: CONFIG_ID }, { $set: patch })
  } else {
    await col.insertOne(Object.assign({ _id: CONFIG_ID }, patch))
  }
  return { ok: true, written: Object.keys(patch), locked }
}

// COS 签名凭证：直接对齐上游环境变量模式（不再读 app_secret）
function cosConfig() {
  if (!hasOss()) return {}
  const { endpoint, bucket, secretId, secretKey, port } = getOss()
  return { endpoint, bucket, secretId, secretKey, port: port || 443 }
}

module.exports = { load, save, cosConfig, CONFIG_ID, EDITABLE_FIELDS }
