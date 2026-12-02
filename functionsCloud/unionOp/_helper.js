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

module.exports = { createInternalCtx, getCallerOpenid }
