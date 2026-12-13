import { getCacheItem, setCacheItem, cacheTime } from "./cache";
const app = getApp();

function _getSettingCacheKey(setting_id) {
  return `setting-${setting_id}-cache`;
}

async function _getSetting(_id, options) {
  const cacheKey = _getSettingCacheKey(_id);
  var nocache = false
  if (options && options.nocache) {
    nocache = true;
  }

  var cacheItem = getCacheItem(cacheKey, { nocache: nocache });
  if (cacheItem !== undefined) {
    return cacheItem;
  }
  const { result } = await app.cloud.db.collection('setting').findOne({ _id: _id });
  cacheItem = result

  setCacheItem(cacheKey, cacheItem, cacheTime.pageSetting);
  return cacheItem;
}

// 加载校区区域过滤器
async function loadFilter(options) {
  return await _getSetting('filter', options);
}

// 获取全局的设置
async function getGlobalSettings(key, options) {
  var res = await _getSetting('pages', options);
  if (!res) {
    return undefined;
  }

  if (key == null) {
    return res;
  }
  return res[key];
}

// 获取当前页面路径
function getCurrentPath() {
  const pages = getCurrentPages();
  const currentPage = pages[pages.length - 1];
  return currentPage?.route;
}

// 切换自定义tab
function showTab(page) {
  if (typeof page.getTabBar != 'function' || !page.getTabBar()) {
    return;
  }
  const path = getCurrentPath();
  console.log("current path:", path);
  page.getTabBar().setData({
    activePath: path,
  });
}

// 跳转到设置页，并发起提示
function toSettings(tip) {
  const curPath = getCurrentPath();
  const url = "pages/manage/pageSettings/pageSettings";
  if (curPath == url) {
    return;
  }
  wx.navigateTo({
    url: `/${url}?tip=${encodeURIComponent(tip)}`,
  })
}
// tab 改名后，云端 tabBarCtrl 里存的还是旧 key，读出来时统一翻成新 key，
// 免得线上配置和本地缓存都要手工改一遍。
const LEGACY_TAB_KEY = {
  news: "joy",
};

function normalizeTabOrder(value) {
  if (value == undefined) {
    return "";
  }
  return String(value)
    .split(",")
    .map(key => LEGACY_TAB_KEY[key.trim()] || key.trim())
    .join(",");
}

module.exports = {
  loadFilter,
  getGlobalSettings,
  showTab,
  getCurrentPath,
  toSettings,
  normalizeTabOrder,
}