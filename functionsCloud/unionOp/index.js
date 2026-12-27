const { getCallerOpenid } = require('./_helper.js')
const curdOpHandler = require('./curdOp.js')
const getAllSciHandler = require('./getAllSci.js')
const catRelationOpHandler = require('./catRelationOp.js')
const commentCheckHandler = require('./commentCheck.js')
const genBadgeCodeHandler = require('./genBadgeCode.js')
const userOpHandler = require('./userOp.js')
const sendMsgV2Handler = require('./sendMsgV2.js')
const getMpCodeHandler = require('./getMpCode.js')
const managePhotoHandler = require('./managePhoto.js')
const updateCatHandler = require('./updateCat.js')
const getBadgeHandler = require('./getBadge.js')
const getBadgeProbsHandler = require('./getBadgeProbs.js')
const setBadgeWeightsHandler = require('./setBadgeWeights.js')
const giveBadgeHandler = require('./giveBadge.js')
const getUserStatsHandler = require('./getUserStats.js')
const updateCatRatingHandler = require('./updateCatRating.js')
const getCatStatsHandler = require('./getCatStats.js')
const updateFollowCatsHandler = require('./updateFollowCats.js')
const vaccineOpHandler = require('./vaccineOp.js')
const manageRelationRulesHandler = require('./manageRelationRules.js')
const initVaccineTypesHandler = require('./initVaccineTypes.js')
const getURLHandler = require('./getURL.js')
const shareCoverHandler = require('./shareCover.js')
const getTempCOSHandler = require('./getTempCOS.js')
const getAccessTokenHandler = require('./getAccessToken.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')
const isManagerHandler = require('./isManager.js')
const getCatLocationsHandler = require('./getCatLocations.js')
const getCatTrajectoryHandler = require('./getCatTrajectory.js')
const adoptionOpHandler = require('./adoptionOp.js')
const medicalOpHandler = require('./medicalOp.js')
const getAchievementRankHandler = require('./getAchievementRank.js')
const manageAchievementCatalogHandler = require('./manageAchievementCatalog.js')
const achievementHandler = require('./achievement.js')
const friendLinkOpHandler = require('./friendLinkOp.js')
const gameOpHandler = require('./gameOp.js')
const detectiveOpHandler = require('./detectiveOp.js')
// 可选 MeowID 云端识猫：识别 / 配置 / 状态 / 同步
const meowidHandler = require('./meowid.js')

// ===== 支付宝云迁移新增 =====
const authHandler = require('./auth.js')
const dbOpHandler = require('./dbOp.js')
const initDataHandler = require('./initData.js')
const {
    createDb,
    createFileAdapter,
    createFunctionAdapter,
    createHttpClient,
} = require('./_adapter.js')

// v1.18 updateCat / medicalOp 写日期改用 Date 对象（原写 ISO 字符串，与历史数据混类型）
// v1.19 新增 friendLinkOp：友链中心代理（state / list / save / report）
// v1.20 friendLinkOp 新增 enable / disable，密钥由云函数生成并存库
// v1.21 friendLinkOp 新增账号通道（register / login / submit / upload）
// v1.22 中心实例带回 desc / campus / city / adminNote，小程序登录后自动回填资料并显示审核状态
// v1.23 friendLinkOp 新增 op=logos：展示时现取中心 logo 临时链接（10 分钟就过期，不能存库里）
// v1.24–v1.28 账号通道与友链展示的同批本地迭代，未逐条记录
// v1.29 修 review 问题：中心 token 加密落库、logo 现取加 5 分钟进程内缓存、
//       隐藏整块时 maxCount 落 0 以兼容老客户端
// v1.30 friendLinkOp 密钥改为只能从中心领取：新增 op=keygen / setkey，
//       enable 不再生成密钥；登录只登记 appid，不自动配钥
// v1.31 display 增加 autoFill / autoFillSkip（每日上报后自动补充活跃友链）
// v1.32 display 增加 displayV=2：「不限制个数」「自动补充」默认开，隐藏整块不再清掉不限制
// v1.33 friendLinkOp 注册补齐中心的新要求：新增 op=captcha（图形验证码取图）/
//       op=sendcode（带图答案发邮箱验证码），register 改成带 email + code
// v1.34 friendLinkOp 新增 op=version：关于页读线上最新版本（公开，不写库）
// v1.35 medicalOp 删除照片只清理本猫目录下的文件
// v1.36 gameOp：猫乐园小游戏成绩榜（猜猫 / 拼图 / 记忆翻牌 / 合成咪），按 mode 独立统计，
//       同分 tie-breaker 为单次榜步数少者优先、总分榜场次少者优先
// v1.39 gameOp 改存原始对局：表 game_record 一局一条，不再覆盖式存最高分；
//       两个榜都在读取时聚合（单局最高 / 累计总分），为后续总排行榜留出空间
// v1.40 gameOp 各模式单局满分统一 1000，总分榜改为「各模式最好一局之和」，
//       读取时现算不落库
// v1.41 徽章抽取概率改存 setting.badge_weights（默认 S1/A9/B30/C60）：新增 getBadgeProbs（公开只读，
//       返回实际生效的概率）和 setBadgeWeights（管理员 ≥2 保存，合计 100、无徽章等级须为 0），getBadge 读同一份配置
// v1.42 gameOp 新增合成咪无限模式 mode=mergeInf；长局 rounds / seconds 上限放宽
// v1.43 gameOp ranks 支持 mode=total 只取跨游戏总得分榜（猫乐园页用），并返回榜外的 totalMine 排名
// v1.44 gameOp ranks 单局最高榜补回 correct（答对题数），猜猫限时赛榜单展示答对几题
// v1.64 侦探计分：破案按步数比例（700×(N+2-s)/(N+1) + 300×时间档）；未破案按确认线索+时间档；
//       榜单改按总分排序、未破案上榜、读取时给缺 score 的历史 run 自动补分；maxAttempts 落 daily 快照
// v1.63 可选 MeowID 识猫（action=meowid：识别 / 配置 / 状态 / 同步 / 核实 / 档案异常管理）
// v1.62 侦探：移除重答 / 重建今日题接口（op=reset、op=rebuild）
// v1.61 侦探：新增 op=generate 供定时任务预生成当天题目，已存在直接返回不覆盖
// v1.60 gameOp ranks(mode=total) 返回每个小游戏的游玩次数 playsByGame（按模式归并 + 侦探 run 数）
// v1.59 侦探：历史记录累积已揭示的线索，后续猜测不再对已确认字段显示未知
// v1.58 侦探：与答案相同的属性直接揭示，错误的属性随机揭示一条，其余保持未知
// v1.57 侦探：结算态也返回初始线索（隐藏谜底时前端用线索碎片顶替答案照片）
// v1.56 侦探：初始线索照片改为从答案猫的精选照片随机取一张（避开候选头像）
// v1.55 侦探：候选/搜索下发花色、性别、领养；op=search 支持 filters（校区/区域、花色、性别、领养）过滤
// v1.54 侦探：已排除的猫仍可提交猜测（扣一次机会、记反馈），仅拒绝已猜过的重复猫
// v1.53 侦探：候选池始终下发全部候选（eliminated 标记已排除，真实剩余数看 remainingCount）；未结算前持续下发 initialClue
const FUNCTION_VERSION = 'v1.64'

const actionMap = {
    curdOp: curdOpHandler,
    getAllSci: getAllSciHandler,
    catRelationOp: catRelationOpHandler,
    commentCheck: commentCheckHandler,
    genBadgeCode: genBadgeCodeHandler,
    userOp: userOpHandler,
    sendMsgV2: sendMsgV2Handler,
    getMpCode: getMpCodeHandler,
    managePhoto: managePhotoHandler,
    updateCat: updateCatHandler,
    getBadge: getBadgeHandler,
    getBadgeProbs: getBadgeProbsHandler,
    setBadgeWeights: setBadgeWeightsHandler,
    giveBadge: giveBadgeHandler,
    getUserStats: getUserStatsHandler,
    updateCatRating: updateCatRatingHandler,
    getCatStats: getCatStatsHandler,
    updateFollowCats: updateFollowCatsHandler,
    vaccineOp: vaccineOpHandler,
    manageRelationRules: manageRelationRulesHandler,
    initVaccineTypes: initVaccineTypesHandler,
    getURL: getURLHandler,
    shareCover: shareCoverHandler,
    getTempCOS: getTempCOSHandler,
    getAccessToken: getAccessTokenHandler,
    deleteFiles: deleteFilesHandler,
    deleteCosFiles: deleteCosFilesHandler,
    isManager: isManagerHandler,
    getCatLocations: getCatLocationsHandler,
    getCatTrajectory: getCatTrajectoryHandler,
    adoptionOp: adoptionOpHandler,
    medicalOp: medicalOpHandler,
    getAchievementRank: getAchievementRankHandler,
    manageAchievementCatalog: manageAchievementCatalogHandler,
    achievement: achievementHandler,
    friendLinkOp: friendLinkOpHandler,
    gameOp: gameOpHandler,
    detectiveOp: detectiveOpHandler,
    // 前端 db 直调的只读代理（见 dbOp.js 的安全约束）
    dbOp: dbOpHandler,
    // 可选 MeowID 云端识猫（search / saveConfig / status / syncAll / syncNext）
    meowid: meowidHandler,
}

// 仅服务端内部使用、不允许客户端直接调用的动作：
//   getAccessToken → 会把小程序 access_token 直接返回给调用方
//   deleteFiles / deleteCosFiles → 删除存储文件
// 这些只被其它云函数通过 require() 内部调用，客户端从不直接调用 → 在路由层封死。
const SERVER_ONLY_ACTIONS = { getAccessToken: true, deleteFiles: true, deleteCosFiles: true }

// 允许未登录调用的纯读动作（公开页面用，不涉及任何用户数据写入）
// getTempCOS / getURL 是例外：timeTrigger 定时器会不带登录态调它们（取 COS 凭证），
// 而它们本来也是前端匿名可调的，所以必须放行。
const PUBLIC_ACTIONS = {
    getAllSci: true,
    getCatLocations: true,
    getCatTrajectory: true,
    getAchievementRank: true,
    // 榜单只读公开；gameOp 里的写成绩仍会校验 ctx.openid
    gameOp: true,
    // 猫谱侦探可未登录预览与看榜；today 不写库、guess 在 handler 内强制校验 ctx.openid
    detectiveOp: true,
    getBadgeProbs: true,
    getTempCOS: true,
    getURL: true,
}

// friendLinkOp 里不需要登录的 op：都是纯读、不碰用户数据，关于页未登录也要看
const PUBLIC_FRIENDLINK_OPS = { logos: true, version: true }

// 云函数入口：把 event 组装成 handler 统一使用的 ctx
// （ctx.args / ctx.cloud / ctx.httpclient / ctx.openid）。

exports.main = async (event, context) => {
    const args = (event && typeof event === 'object') ? event : {}

    // 控制台试运行传 JSON 布尔，CLI 的 -p deploy_test=true 传的是字符串，两种都认
    if (args.deploy_test === true || args.deploy_test === 'true') {
        return FUNCTION_VERSION
    }

    const ctx = {
        args,
        cloud: {
            db: createDb(),
            function: createFunctionAdapter(),
            file: createFileAdapter(),
            // 注意：支付宝云不存在平台侧微信身份，这个方法只在内部兜底时用；
            //       真实身份走下面的 token 解析。
            user: {
                async getInfo() {
                    return { success: false, result: { user: { oAuthUserId: ctx.openid || null } } }
                },
            },
        },
        httpclient: createHttpClient(),
        openid: null,
        // 平台上下文里的 appId（友链上报拿不到 env 时用它兜底）
        appId: String((context && context.appId) || ''),
    }

    // ===== 登录：唯一不需要 token 的动作 =====
    if (args.unionAction === 'login') {
        return await authHandler.login(ctx)
    }


    // ===== 初始化数据：部署时由命令行调用，口令是 MP_SECRET =====
    if (args.unionAction === 'initData') {
        return await initDataHandler(ctx)
    }

    // ===== 身份解析：token → openid =====
    const claimedOpenid = args.openid
    ctx.openid = await authHandler.resolveOpenid(ctx, args.__token)

    if (claimedOpenid && ctx.openid && String(claimedOpenid) !== String(ctx.openid)) {
        // 正常客户端不会出现这种情况；一旦出现即代表有人在冒充，留痕便于排查
        console.log('[SECURITY] identity mismatch: claimed=' + claimedOpenid + ' real=' + ctx.openid +
            ' action=' + String(args.unionAction))
    }

    // 客户端传来的 openid 一律不可信，统一覆盖成服务端解析出来的身份
    ctx.args.openid = ctx.openid

    const callerOpenid = await getCallerOpenid(ctx)

    const action = args.unionAction
    if (!action) {
        return { errMsg: 'no action specified', ok: false }
    }

    if (SERVER_ONLY_ACTIONS[action]) {
        console.log('[SECURITY] blocked server-only action from client: ' + action)
        return { errMsg: 'forbidden: server-only action', ok: false }
    }

    const handler = actionMap[action]
    if (!handler) {
        return { errMsg: `unknown action: ${action}`, ok: false }
    }

    // 需要身份的动作：没有登录态直接拒绝，避免出现「匿名调用以 null 身份写库」这种半吊子状态。
    // dbOp 只读且走白名单，公开页面首屏可能先于登录完成，故放行。
    // friendLinkOp 的 logos / version 同理：关于页对未登录用户也展示友链和版本号，
    // 它们只读中心、不写库。
    const publicFriendLink = action === 'friendLinkOp' &&
        PUBLIC_FRIENDLINK_OPS[String(args.op || '')] === true
    const publicShareCover = action === 'shareCover' && args.op === 'get'
    if (!callerOpenid && action !== 'dbOp' && !PUBLIC_ACTIONS[action] && !publicFriendLink && !publicShareCover) {
        return { errMsg: 'unauthenticated', ok: false, needLogin: true }
    }

    return await handler(ctx)
}
