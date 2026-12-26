// 存放所有需要调用云函数的接口
import config from "../config";
import { signCosUrl } from "./common";
// 识猫辅助：三档 off/custom/meowid 判定 + 响应归一化
import { getGlobalSettings } from "./page";
import { getRecognizeMode, normalizeRecognizeResponse } from "./recognize";

// ===== 识猫超时（支付宝云平台同步上限 180s）=====
// MeowID（mode=meowid，走 unionOp 路由）与 catFace（mode=custom，独立函数）两条链路的
// 云端预算都是「识别 150s」，客户端统一按 165s 等待。
// 口径链：云端 150s < 客户端 165s < 平台 180s（与 meowidTiming.js 成对）。
const MEOWID_TIMEOUT_MS = 165000;
const CATFACE_TIMEOUT_MS = 165000;
// 审核通过时云端会内联同步 MeowID（建档 → 下载照片 → 上传注册图），单张通常 5~20s，
// 远超 invoke 默认的 5s。云端单张预算 45s（meowid.js APPROVAL_BUDGET_MS）< 客户端 60s
// （小程序 wx.request 超时上限即 60s，设更大没意义）。
const APPROVAL_SYNC_TIMEOUT_MS = 60000;

function getDate(date) {
  date = date ? new Date(date) : new Date();
  return new Date()
}


// 获取当前用户的openid
async function getCurrentUserOpenid() {
  try {
    const app = getApp();
    const res = await app.cloud.user.getInfo({
      authProvider: 'wechat_openapi'
    });
    if (res.success) {
      return res.result.user.oAuthUserId;
    }
    return null;
  } catch (error) {
    console.log("getCurrentUserOpenid error:", error);
    return null;
  }
}

async function curdOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "curdOp",
  })).result;
}

async function userOp(options) {
  const app = getApp();
  var openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    op: options.op,
    unionAction: "userOp",
  })).result;
}
// 发送消息

async function sendMsgV2(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "sendMsgV2",
  })).result;
}

// 生成小程序码
async function getMpCode(options) {
  const app = getApp();
  const params = {
    _id: options._id,
    scene: options.scene,
    page: options.page,
    width: 500,
    use_private_tencent_cos: config.use_private_tencent_cos
  }
  return (await app.cloud.function.invoke('unionOp', {
    ...params,
    unionAction: "getMpCode",
  })).result;
}

async function managePhoto(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  // 只有审核会触发内联识猫同步；其余动作（删除/精选/转移/改摄影师）是纯数据库操作，用默认超时
  const timeout = options.type === 'check' ? APPROVAL_SYNC_TIMEOUT_MS : undefined;
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "managePhoto",
  }, timeout)).result
}

async function getAllSci(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getAllSci",
  })).result;
}

async function updateCat(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "updateCat",
  })).result
}

// 内容安全检查
async function contentSafeCheck(content, nickname) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const label_type = {
    100: "正常",
    10001: "广告",
    20001: "时政",
    20002: "色情",
    20003: "辱骂",
    20006: "违法犯罪",
    20008: "欺诈",
    20012: "低俗",
    20013: "版权",
    21000: "其他",
  }
  // 违规检测并提交
  var res = (await app.cloud.function.invoke('unionOp', { openid: openid, content: content, nickname: nickname, unionAction: "commentCheck" })).result;
  // 检测接口的返回
  console.log("contentSafeCheck", res);
  if (res.errCode != 0 && res.errcode != 0) {
    return {
      title: "内容检测未通过",
      content: `接口访问错误，错误码${res.errcode}`,
      showCancel: false,
    };
  }

  const label_code = res.result.label;
  const label = label_type[label_code];
  if (label_code != 100) {
    return {
      title: "内容检测未通过",
      content: `涉及[${label_code}]${label}内容，请修改嗷~~`,
      showCancel: false,
    };
  }
  return;
}
// 获取用户的徽章
async function getBadge(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "getBadge",
  })).result
}
// 获取徽章抽取概率（按实际存在的等级折算）
async function getBadgeProbs() {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    unionAction: "getBadgeProbs",
  })).result
}
// 保存各等级抽取权重（管理员）
async function setBadgeWeights(weights) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    weights,
    unionAction: "setBadgeWeights",
  })).result
}
// 添加app实例获取
async function giveBadge(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "giveBadge",
  })).result
}
// 生成徽章二维码
async function genBadgeCode(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "genBadgeCode",
  })).result
}
// 加载徽章码
async function loadBadgeCode(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "curdOp",
    operation: "read",
    collection: "badge_code",
    where: options.where,
    skip: options.skip,
    limit: options.limit
  })).result
}

// 添加app实例获取
// 查询用户个人数据接口
async function getUserStats(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  console.log("openid", openid);
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "getUserStats",
  })).result
}

// 更新一只猫的评分
async function updateCatRating(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "updateCatRating",
  })).result
}

// 添加app实例获取
async function getCatStats(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getCatStats",
  })).result
}

// 更新关注列表
// 添加app实例获取
async function updateFollowCats(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "updateFollowCats",
  })).result
}

// 更新一只猫的疫苗接种记录
async function vaccineOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "vaccineOp",
  })).result
}

// 领养流程相关操作
async function adoptionOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "adoptionOp",
  })).result
}

// 医疗记录相关操作
async function medicalOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "medicalOp",
  })).result
}

// 成就数量排行榜
async function getAchievementRank(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getAchievementRank",
  })).result
}

// 更新猫的关系
async function catRelationOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "catRelationOp",
  })).result;
}

// 友链中心（op: state / list / report），私钥在云函数侧，前端只拿结果
async function friendLinkOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "friendLinkOp",
  })).result;
}

// 管理关系规则
async function manageRelationRules(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "manageRelationRules",
  })).result;
}

// 初始化疫苗类型
async function initVaccineTypes(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "initVaccineTypes",
  })).result;
}

// 获取URL
async function getURL(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "getURL",
  })).result;
}

async function getTempCOS(options) {
  const app = getApp();
  console.log("getTempCOS", options, app);
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getTempCOS",
  })).result;
}

// 小游戏成绩榜：提交成绩 / 读取榜单（写成绩需登录）
// 榜单里的头像是私有 COS 对象的签名地址，写库时那份签名两小时就过期，
// 所以每次出榜都重新签一次，否则榜单上只剩占位图。
async function signRankList(list) {
  return Promise.all((list || []).map(async (item) => (
    item && item.avatarUrl ? { ...item, avatarUrl: await signCosUrl(item.avatarUrl) } : item
  )));
}

async function gameOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const result = (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "gameOp",
  })).result;
  if (!result || result.ok === false) return result;
  // ranks 的 best/total 是榜单数组要补签名头像；submit 的 best 是单个对象，直接返回
  const patch = {};
  if (Array.isArray(result.best)) patch.best = await signRankList(result.best);
  if (Array.isArray(result.total)) patch.total = await signRankList(result.total);
  return Object.keys(patch).length ? { ...result, ...patch } : result;
}

// 猫谱侦探：每日委托 / 提交猜测 / 今日榜与统计
// 榜单头像与 gameOp 一致，出榜时按 COS 规则现签；题目与候选照片由页面用 signPhoto 签
async function detectiveOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const result = (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "detectiveOp",
  })).result;
  if (!result || result.ok === false) return result;
  if (Array.isArray(result.list)) {
    return { ...result, list: await signRankList(result.list) };
  }
  return result;
}

// 识别猫脸
// 图片识别是耗时操作，SDK transport 默认 timeout 仅 5s 不够用，
// 这里临时调大到 30s，调用结束恢复原值，避免影响其他云函数调用。
// 云函数网关失败时返回 { success: false, error: { code, message } }（例如 FunctionTimeout / 请求云函数超时），
// 转成带 code 的 Error，避免 .result 为 undefined 时上层只能显示笼统的"操作失败"。
function toInvokeError(response) {
  const detail = (response && response.error) || {};
  const error = new Error(detail.message || '调用云函数失败');
  error.code = detail.code || 'FunctionError';
  return error;
}

// 临时放宽 transport 超时调用云函数；并发场景少（识猫页单次操作），仍在 finally 还原
async function invokeRecognition(functionName, options, timeout) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const transport = app.cloud.transport;
  const oldTimeout = transport.timeoutOption;
  transport.setTimeout(timeout);
  try {
    const response = await app.cloud.function.invoke(functionName, {
      ...options,
      openid: openid,
    });
    if (response && response.success === false) throw toInvokeError(response);
    return response ? response.result : response;
  } finally {
    transport.setTimeout(oldTimeout);
  }
}

// unionOp 路由层遇到未注册动作会返回 { errMsg: 'unknown action: xxx', ok: false }，
// 表示云端代码版本落后（未部署最新 unionOp），给出可操作提示。
const FUNCTION_OUTDATED_MSG = '云函数未更新，请重新部署 unionOp';

function normalizeMeowidResult(result) {
  if (!result || typeof result !== 'object') return result;
  const body = !('ok' in result) && result.data && typeof result.data === 'object' && 'ok' in result.data
    ? result.data : result;
  if (typeof body.errMsg !== 'string' || body.msg) return body;
  if (/unknown action/i.test(body.errMsg)) return { ok: false, code: 'function_outdated', msg: FUNCTION_OUTDATED_MSG };
  return { ok: false, code: 'function_error', msg: '识猫服务返回错误：' + body.errMsg };
}

async function meowid(options) {
  const result = await invokeRecognition('unionOp', { ...options, unionAction: 'meowid' }, MEOWID_TIMEOUT_MS);
  return normalizeMeowidResult(result);
}

// 识别猫脸：按三档分流（off 关闭 / custom 独立 catFace / meowid 新版服务）
async function catFace(options = {}) {
  const settings = await getGlobalSettings('recognize', { nocache: true });
  const mode = getRecognizeMode(settings);
  if (mode === 'off') return { ok: false, code: 'recognition_disabled', msg: '识猫功能已关闭' };
  if (mode === 'custom' && options.action && options.action !== 'search') {
    return { ok: false, code: 'unsupported_action', msg: '原识猫服务不支持此操作' };
  }
  const response = mode === 'meowid'
    ? await meowid(options)
    : await invokeRecognition('catFace', options, CATFACE_TIMEOUT_MS);
  return normalizeRecognizeResponse(response, mode);
}


module.exports = {
  curdOp,
  userOp,
  sendMsgV2,
  getMpCode,
  managePhoto,
  getAllSci,
  contentSafeCheck,
  updateCat,
  getDate,
  getBadge,
  getBadgeProbs,
  setBadgeWeights,
  giveBadge,
  genBadgeCode,
  loadBadgeCode,
  getUserStats,
  updateCatRating,
  getCatStats,
  updateFollowCats,
  vaccineOp,
  adoptionOp,
  medicalOp,
  getAchievementRank,
  catRelationOp,
  friendLinkOp,
  manageRelationRules,
  initVaccineTypes,
  getURL,
  getTempCOS,
  catFace,
  meowid,
  gameOp,
  detectiveOp,
  getCurrentUserOpenid
};
