import { getCacheItem, setCacheItem, cacheTime } from "./cache";

function _getSettingCacheKey(setting_id) {
  return `setting-${setting_id}-cache`;
}

// 同一份设置的并发读取共用一次请求，避免首次打开（缓存为空）时各处重复走网络
const pendingSettings = {};
// 网络抖动时内部重试一次，避免首次打开偶发请求失败就走到各页面的错误提示
const SETTING_RETRY_DELAY = 500;

function requestSetting(_id, cacheKey) {
  const attempt = left => getApp().cloud.db.collection('setting').findOne({ _id: _id })
    .then(({ result }) => {
      setCacheItem(cacheKey, result, cacheTime.pageSetting);
      return result;
    })
    .catch(err => {
      if (left <= 1) throw err;
      console.warn(`读取设置 ${_id} 失败，稍后重试:`, (err && err.message) || err);
      return new Promise(resolve => setTimeout(resolve, SETTING_RETRY_DELAY)).then(() => attempt(left - 1));
    });
  return attempt(2);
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

  if (!pendingSettings[_id]) {
    pendingSettings[_id] = requestSetting(_id, cacheKey).finally(() => {
      delete pendingSettings[_id];
    });
  }
  return pendingSettings[_id];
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

// 热度 = 浏览量 + 照片数 × 这个权重，配置在「图鉴列表」那组设置里。没配置或读取失败时用 10
async function getPhotoPopWeight() {
  const settings = await getGlobalSettings('genealogy').catch(() => undefined);
  return Number(settings && settings.photoPopWeight) || 10;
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
  getPhotoPopWeight,
  showTab,
  getCurrentPath,
  toSettings,
  normalizeTabOrder,
}