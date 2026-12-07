// 内部调用用的 ctx：复用外层连接，透传已解析的身份。
function createInternalCtx(parentCtx, args) {
    return {
        cloud: parentCtx.cloud,
        httpclient: parentCtx.httpclient,
        args: args || {},
        // 透传已解析的身份，内部 handler 若走 getCallerOpenid 仍能取到
        openid: parentCtx.openid,
    }
}

/**
 * 取「调用者真实身份」——唯一可信来源是 session token 对应的 openid。
 * 客户端传来的 args.openid 一律不可信（入口会覆盖它）。
 */
async function getCallerOpenid(ctx) {
    return ctx && ctx.openid ? String(ctx.openid) : null
}

// 前端写库时传的 new Date() 经 callFunction 的 JSON 序列化后变成 ISO 字符串，
// 原样入库就成了字符串，和存量的 date 类型混在一起时排序、比较都会出错。
// 只认 Date#toJSON 的完整格式，'2026-11-25' 这类只有日期的字段不受影响。
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

function reviveDates(value, depth = 0) {
    if (typeof value === 'string') {
        if (!ISO_DATETIME.test(value)) return value
        const date = new Date(value)
        return isNaN(date.getTime()) ? value : date
    }
    if (depth > 8 || value === null || typeof value !== 'object' || value instanceof Date) return value
    if (Array.isArray(value)) return value.map(item => reviveDates(item, depth + 1))
    const out = {}
    for (const key of Object.keys(value)) out[key] = reviveDates(value[key], depth + 1)
    return out
}

module.exports = { createInternalCtx, getCallerOpenid, reviveDates }
