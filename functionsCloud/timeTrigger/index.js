// timeTrigger 云函数统一入口（支付宝云版）
// 5 个子 handler：
//   - countPhoto + getTempCOS + photoProcess：保持原频率（定时触发，约 5 分钟一次）
//   - getBadgeRank（徽章收集榜）+ getPhotoRank（拍照月榜）：每日 0 点更新（北京时间）
//     通过 setting 集合 rankDailyGate 记录上次运行日期，每天 0 点后第一次触发时执行
// 手动强制刷新榜单：控制台试运行，参数 {"force_rank": true}
//
// 历史版本：
//   v1.4 守门模式（runPhotoProcess 显式触发，前端测试用）— 已废弃
//   v1.5 移除守门，photoProcess 始终跑
//   v1.6 徽章榜/拍照榜改为每日 0 点（北京时间）更新
//   v1.8 迁移到支付宝云
//   v1.9 photoProcess 时间预算 60s → 45s（云函数硬超时就是 60s，原来贴着上限会被砍）
//   v1.10 配置改读环境变量
//   v1.11 函数间调用改走 _adapter（云函数间调用不带 openid）
//   v1.12 照片水印渲染改由 watermark 函数完成（opentype 与 jimp 同进程会卡死 60s）
//   v1.13 去掉 jimp，改 jpeg-js + pngjs 纯 JS 管线（jimp 在支付宝云里 Jimp.read 会同步卡死）
//   v1.14 水印渲染从独立的 watermark 函数并回本函数（wmRender.js）：真凶是 jimp 不是 opentype
//   v1.15 日期范围查询改用 {$date} 扩展 JSON（原写法静默返回 0 条，榜单一直算不出来）
//   v1.16 新增友链中心上报（hubReport.js，每日一次）
//   v1.17 友链配置改存数据库 setting.hubConfig，不再依赖云函数环境变量
//   v1.18 友链上报间隔可配（HUB_REPORT_INTERVAL_MIN，默认 1440 分钟＝每天一次，
//         原来是按「日期是否相同」守门，改后按「距上次上报的真实间隔」守门）
//   v1.19 回报同步不再把中心签发的临时 logo 链接写进 apps[].logo（只放 logoUrl），
//         历史脏数据顺手清掉；间隔常量注释与实现对齐
//   v1.20 友链密钥只能从中心领取：不再本机自动生成（和中心 keygen 的公钥冲突会 409），
//         没密钥时静默跳过并提示去「友链管理 → 上传密钥」配置
//   v1.21 上报后按 display.autoFill 自动补充中心里活跃的友链到列表末尾（按 appid 去重，
//         display.autoFillSkip 里的不补），只补不删
//   v1.22 自动补充改默认开：display.displayV<2 的老记录按开处理，站长明确关过的才不补
//   v1.23 新增独立定时入口 only=detective：每天预生成猫谱侦探当日题目（已生成则无影响）

const countPhotoHandler = require('./countPhoto.js')
const detectiveDailyHandler = require('./detectiveDaily.js')
const getBadgeRankHandler = require('./getBadgeRank.js')
const getPhotoRankHandler = require('./getPhotoRank.js')
const getTempCOSHandler = require('./getTempCOS.js')
const hubReportHandler = require('./hubReport.js')
const photoProcessHandler = require('./photoProcess.js')
const {
    createDb,
    createFileAdapter,
    createFunctionAdapter,
    createHttpClient,
} = require('./_adapter.js')

const FUNCTION_VERSION = 'v1.23'
const RANK_GATE_ID = 'rankDailyGate'

// 北京时间今日日期串（如 2026-09-18）
function beijingToday() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

async function rankAlreadyRanToday(ctx, today) {
    const { result: gate } = await ctx.cloud.db.collection('setting').findOne({ _id: RANK_GATE_ID })
    return !!(gate && gate.lastRunDate === today)
}

async function markRankRan(ctx, today) {
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: RANK_GATE_ID },
        { $set: { lastRunDate: today, lastRunAt: new Date() } },
        { upsert: true }
    )
}

exports.main = async (event, context) => {
    const args = (event && typeof event === 'object') ? event : {}

    // 控制台试运行传 JSON 布尔，CLI 的 -p deploy_test=true 传的是字符串，两种都认
    if (args.deploy_test === true || args.deploy_test === 'true') {
        return FUNCTION_VERSION
    }


    // 定时触发没有用户身份，openid 恒为 null，子 handler 依赖这一点（见 Readme）
    const ctx = {
        args,
        openid: null,
        cloud: {
            db: createDb(),
            function: createFunctionAdapter(),
            file: createFileAdapter(),
            user: {
                async getInfo() {
                    return { success: false, result: { user: { oAuthUserId: null } } }
                },
            },
        },
        httpclient: createHttpClient(),
        // 平台上下文里的 appId（友链上报拿不到 env 时用它兜底）
        appId: String((context && context.appId) || ''),
    }

    // 管理页「立即上报」走这条路：只跑友链上报，不拖照片处理那 45s
    if (args.only === 'hub') {
        return { hub: await hubReportHandler(ctx, FUNCTION_VERSION) }
    }

    // 每日 0 点后的独立触发器传 {"only": "detective"}：只预生成侦探题目
    if (args.only === 'detective') {
        try {
            return { detective: await detectiveDailyHandler(ctx) }
        } catch (e) {
            return { detective: { ok: false, errMsg: 'detective failed: ' + (e && e.message) } }
        }
    }

    const tasks = [
        countPhotoHandler(ctx),
        getTempCOSHandler(ctx),
        photoProcessHandler(ctx),
        // 友链上报内部自己按天 gate；失败不 throw，避免拖垮其他任务
        hubReportHandler(ctx, FUNCTION_VERSION).catch((e) => 'hub failed: ' + (e && e.message)),
    ]

    const today = beijingToday()
    const force = ctx.args && ctx.args.force_rank === true
    if (force || !(await rankAlreadyRanToday(ctx, today))) {
        // 今天还没算过（或被强制触发）：算榜 → 成功后才盖章，失败则下次触发自动重试
        tasks.push((async () => {
            const res = await Promise.all([
                getBadgeRankHandler(ctx),
                getPhotoRankHandler(ctx),
            ])
            await markRankRan(ctx, today)
            return res
        })())
    } else {
        tasks.push(Promise.resolve('rank skipped: already updated today'))
    }

    return await Promise.all(tasks)
}
