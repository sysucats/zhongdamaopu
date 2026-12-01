/**
 * 内部调用 ctx 构造 + 调用者身份解析（支付宝云版）
 *
 * 与 EMAS 版的差别：
 *   EMAS 从平台侧 ctx.mpserverless.user.getInfo() 拿微信 openid；
 *   支付宝云没有微信身份，openid 由 auth.js 用 session token 解析，
 *   在 index.js 入口算好后挂在 ctx.openid 上，这里只负责透传。
 */

function createInternalCtx(parentCtx, args) {
    return {
        mpserverless: parentCtx.mpserverless,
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

module.exports = { createInternalCtx, getCallerOpenid }
