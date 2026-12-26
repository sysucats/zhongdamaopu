// 负责用户表的管理、使用接口
import { randomInt } from './utils';
import { getGlobalSettings } from "./page";
import { getCacheItem, setCacheItem } from "./cache";
import { signCosUrl } from "./common";
import config from "../config";
import api from "./cloudApi";

const UserTypes = {
  manager: "manager",
  invited: "invited",
  guest: "guest"
}

const FuncTypes = {
  uploadPhoto: "uploadPhoto",
  comment: "comment",
  rating: "rating",
  reward: "reward",
  feedback: "feedback",
  adopt: "adopt",
  ads: "ads",
  joy: "joy",
  achievement: "achievement",
  fullTab: "fullTab",
}

// 获取当前用户
// 如果数据库中没有会后台自动新建并返回
async function getUser(options) {
  options = options || {};
  const key = "current-user";
  let userRes = await getCacheItem(key, options);
  if (userRes) {
    console.log(`cached ${key}`);
    return userRes;
  }

  // 直接调用云函数，不再通过 api 对象
  const openid = await api.getCurrentUserOpenid();
  console.log(openid);
  userRes = await api.userOp({
    op: 'get',
    openid: openid,
    unionAction: 'userOp'
  });
  if (userRes && userRes.userInfo) {
    userRes.userInfo.avatarUrl = await signCosUrl(userRes.userInfo.avatarUrl);
  }

  setCacheItem(key, userRes, 0, randomInt(25, 35))
  return userRes;
}

// 使用openid来读取用户信息
async function getUserInfo(openid, options) {
  // 空 openid 会让查询条件失效，随便返回一个用户，不能拿去查
  if (!openid) return null;

  const key = `uinfo-${openid}`;
  var value = getCacheItem(key, options);
  if (value != undefined) {
    return value;
  }

  // 重新获取
  const { result } = await getApp().cloud.db.collection('user').findOne({ openid: openid });
  if (!result) {
    console.log("user " + openid + " not existed.");
    return null;
  }

  // 写入缓存（25-35min过期）
  setCacheItem(key, result, 0, randomInt(25, 35));

  return result;
}


// 使用openid来读取用户信息
async function getUserInfoMulti(openids, cacheOptions, retMap) {
  if (!openids) {
    return undefined;
  }
  var res = {};
  var not_found = [];
  for (var openid of openids) {
    if (res[openid]) {
      continue;
    }
    const cacheKey = `uinfo-${openid}`;
    var cacheItem = getCacheItem(cacheKey, cacheOptions);
    if (cacheItem) {
      res[openid] = cacheItem;
      continue;
    }
    not_found.push(openid);
  }

  // 请求没有的
  if (not_found.length) {
    var { result: db_res } = await getApp().cloud.db.collection('user').find({ openid: { $in: not_found } });
    const score = record => Number(Boolean(record?.userInfo?.nickName)) * 2 + Number(Boolean(record?.userInfo?.avatarUrl));
    for (var user of db_res) {
      const previous = res[user.openid];
      if (!previous || score(user) > score(previous)) res[user.openid] = user;
    }
    // 选定完整资料后再写缓存，避免后到的空记录覆盖。
    for (const openid of not_found) {
      if (res[openid]) setCacheItem(`uinfo-${openid}`, res[openid], 0, randomInt(25, 35));
    }
  }

  if (retMap) {
    return res;
  }
  return openids.map(x => res[x]);
}

// 一个人只会有一个身份，按权限从高到低取第一个命中的：
// 管理员（manager 等级 ≥1）> 特邀用户（role=1）> 游客。
// 之前是把三种身份分别去比对受限人群，管理员同时带着 role=1 时会被「特邀用户」
// 那一支判成受限，看起来就是「管理员没勾上也受限」。
function roleOf(user) {
  if (user && user.manager >= 1) return UserTypes.manager;
  if (user && user.role == 1) return UserTypes.invited;
  return UserTypes.guest;
}

// 逗号分隔的配置值转数组，兼容空值与历史数据
function toList(value) {
  return String(value == null ? "" : value).split(",").map(i => i.trim()).filter(Boolean);
}

// 简便审核模式：没配置过按开启算，历史数据里可能是字符串 "false"
function isAuditMode(accessCtrl) {
  return !(accessCtrl.auditMode === false || accessCtrl.auditMode === "false");
}

// 自动版本匹配开关（历史数据里可能是字符串 "true"）
function isAutoVersionMatch(accessCtrl) {
  return accessCtrl.autoVersion === true || accessCtrl.autoVersion === "true";
}

// 当前是否非正式版小程序：审核 / 体验 / 开发 / 预览都算非正式版。
// 开发者工具（方便本地开发）和读不到运行环境的旧基础库（避免误伤线上老设备）按正式版处理。
function isNonReleaseBuild() {
  try {
    if (typeof wx.getDeviceInfo === "function") {
      if (wx.getDeviceInfo().platform === "devtools") return false;
    } else if (wx.getSystemInfoSync().platform === "devtools") {
      return false;
    }
    const info = (wx.getAccountInfoSync && wx.getAccountInfoSync().miniProgram) || {};
    if (!info.envVersion) return false;
    return info.envVersion !== "release";
  } catch (e) {
    return false;
  }
}

// 受限版本是否作用于当前版本（ctrlVersion 为空或 "*" 表示不限版本）
function isVersionControlled(accessCtrl) {
  if (isAutoVersionMatch(accessCtrl)) {
    // 自动版本匹配：只按运行环境判断，不再看 ctrlVersion（两者互斥）
    return isNonReleaseBuild();
  }
  const ctrlVersion = accessCtrl.ctrlVersion == null || accessCtrl.ctrlVersion === ""
    ? "*"
    : accessCtrl.ctrlVersion;
  return ctrlVersion == "*" || ctrlVersion == config.app_version;
}

// 取当前用户，失败（未登录/弱网）按无用户处理，不阻断权限判定
async function currentUserSafe() {
  try {
    return await getUser();
  } catch (e) {
    return null;
  }
}

// 受限白名单：存的是用户 openid（与微信绑定，不随 user 文档 _id 变化），逗号分隔
function isInWhiteList(accessCtrl, user) {
  const list = toList(accessCtrl.whiteList);
  if (!list.length) return false;
  return !!(user && user.openid && list.includes(user.openid));
}

async function _checkFuncEnable(funcName) {
  // 对特定人群、特地版本进行控制
  let accessCtrl = await getGlobalSettings("accessCtrl");
  if (!accessCtrl) return true; // Demo/离线模式：默认开启所有功能

  // 完全禁用，不需要判断人群/版本
  if (toList(accessCtrl.disabledFunc).includes(funcName)) {
    return false;
  }

  if (!isVersionControlled(accessCtrl)) {
    // 版本不匹配，限制不生效（审核模式也一样：只收紧指定的那个版本）
    return true;
  }

  // 简便审核模式（未配置时按开启处理）：审核期受限功能对所有人隐藏，管理员也不例外；
  // 白名单用户例外，不受内容管理限制。白名单为空时保持原来的短路，不查用户。
  const auditOn = isAuditMode(accessCtrl);
  const whiteList = toList(accessCtrl.whiteList);
  if (auditOn && !whiteList.length) {
    return false;
  }

  const user = await currentUserSafe();
  if (isInWhiteList(accessCtrl, user)) {
    return true;
  }
  if (auditOn) {
    return false;
  }

  const role = roleOf(user);
  if (!toList(accessCtrl.ctrlUser).includes(role)) {
    // 不在受限人群里
    return true;
  }
  return !toList(accessCtrl.limitedFunc).includes(funcName);
}

// 功能是否对所有人关闭：审核模式（命中受限版本）或完全禁用（白名单用户不受限制）。
// 页面级守卫用它决定「整页跳首页」：只有功能整体关闭才隐藏整页；
// 按人群受限的日常模式下页面仍可进（展示受限提示、隐藏局部按钮），由 checkCanXxx 控制。
async function isFuncClosed(funcName) {
  const accessCtrl = await getGlobalSettings("accessCtrl");
  if (!accessCtrl) return false;
  if (toList(accessCtrl.disabledFunc).includes(funcName)) return true;
  if (!isVersionControlled(accessCtrl)) return false;
  if (!isAuditMode(accessCtrl)) return false;
  const whiteList = toList(accessCtrl.whiteList);
  if (!whiteList.length) return true;
  return !isInWhiteList(accessCtrl, await currentUserSafe());
}

// 能否上传照片
async function checkCanUpload() {
  return await _checkFuncEnable(FuncTypes.uploadPhoto);
}

// 能否评论
async function checkCanComment() {
  return await _checkFuncEnable(FuncTypes.comment);
}

// 能否打赏投喂
async function checkCanReward() {
  return await _checkFuncEnable(FuncTypes.reward);
}

// 能否评分
async function checkCanRating() {
  return await _checkFuncEnable(FuncTypes.rating);
}

// 能否提交领养申请
async function checkCanAdopt() {
  return await _checkFuncEnable(FuncTypes.adopt);
}

// 能否展示广告位
async function checkCanAds() {
  return await _checkFuncEnable(FuncTypes.ads);
}

// 能否进入猫乐园（小游戏）
async function checkCanJoy() {
  return await _checkFuncEnable(FuncTypes.joy);
}

// 能否进入成就页
async function checkCanAchievement() {
  return await _checkFuncEnable(FuncTypes.achievement);
}

// 能否反馈
async function checkCanFeedback() {
  return await _checkFuncEnable(FuncTypes.feedback);
}

// 是否展示完整底Tab
async function checkCanFullTabBar() {
  return await _checkFuncEnable(FuncTypes.fullTab);
}

// 是否展示弹出公告
async function checkCanShowNews() {
  const tabBarOrder = wx.getStorageSync("tabBarOrder");
  if (!tabBarOrder) {
    return false;
  }
  return tabBarOrder.includes("joy") || tabBarOrder.includes("news"); // news 是旧 key，兼容未刷新的缓存
}

// 能否使用喵地图（按用户权限，默认关闭）
async function checkCanUseMap() {
  const app = getApp();
  if (app.globalData && app.globalData.demoMode) return true;
  const user = await getUser({ nocache: true });
  return !!(user.mapAccess && user.mapAccess.status === 'approved');
}

// 设置页面上的userInfo
async function getPageUserInfo(page) {
  // 检查用户信息有没有拿到，如果有就更新this.data
  const userRes = await getUser();
  if (!userRes.userInfo || !userRes.userInfo == {}) {
    console.log('无用户信息');
    return false;
  }
  page.setData({
    isAuth: true,
    user: userRes,
  });
  return true;
}

async function isManagerAsync(req) {
  const user = await getUser();
  if (!req) {
    req = 1;
  }
  return user.manager && user.manager >= req;
}

// TODO，应该做成一个模块
async function checkAuth(page, level) {
  if (await isManagerAsync(level)) {
    page.setData({
      auth: true
    });
    return true;
  }
  page.setData({
    tipText: `只有管理员Level-${level}能进入嗷`,
    tipBtn: true,
  });
  return false;
}

// 去设置用户信息页，上传照片时点更新个人信息改为了跳出组件
// 不过貌似有些地方不能用组件，不太确定跳出组件或者跳转到页面哪种比较好
function toSetUserInfo() {
  const url = "/pages/info/userInfo/userInfo";
  wx.navigateTo({
    url: url,
  })
}

// 设置用户等级
async function setUserRole(openid, role) {
  // 直接调用云函数，不再通过 api 对象
  const currentOpenid = await api.getCurrentUserOpenid();
  return await api.userOp({
    "op": "updateRole",
    "user": {
      openid: openid,
      role: role
    },
    openid: currentOpenid,
    unionAction: "userOp"
  })
}

// 填充userInfo
// items: array类型，期待加上userInfo的内容
// openidKey：openid的字段名
// userInfoKey：userInfo的字段名
async function fillUserInfo(items, openidKey, userInfoKey, cacheOptions) {
  var openids = [];
  for (var item of items) {
    if (item[userInfoKey] != undefined) {
      continue;
    }
    const openid = item[openidKey];
    openids.push(openid);
  }
  var res = await getUserInfoMulti(openids, cacheOptions, true);
  for (var item of items) {
    if (item[userInfoKey] != undefined) {
      continue;
    }
    const openid = item[openidKey];
    item[userInfoKey] = res[openid]?.userInfo;
    console.log(item[userInfoKey]);
    if (item[userInfoKey]?.avatarUrl) {
      item[userInfoKey].avatarUrl = await signCosUrl(item[userInfoKey].avatarUrl);
    }
  }
  return;
}

module.exports = {
  UserTypes,
  FuncTypes,
  checkFuncEnable: _checkFuncEnable,
  isFuncClosed,
  getUser,
  getUserInfo,
  getUserInfoMulti,
  getPageUserInfo,
  checkCanUpload,
  checkCanComment,
  checkCanRating,
  checkCanReward,
  checkCanFeedback,
  checkCanAdopt,
  checkCanAds,
  checkCanJoy,
  checkCanAchievement,
  checkCanFullTabBar,
  checkCanShowNews,
  checkCanUseMap,
  isManagerAsync,
  checkAuth,
  toSetUserInfo,
  setUserRole,
  fillUserInfo,
}
