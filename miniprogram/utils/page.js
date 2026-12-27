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

// ---- 滚动联动 tabBar：页面往下滑收成小图标胶囊，往上滑或回到顶部恢复 ----
const TAB_BAR_TOP = 16;        // scrollTop 小于这个值按顶部处理，直接展开
const TAB_BAR_HIDE_STEP = 8;   // 向下滑累计超过这个距离收起
const TAB_BAR_SHOW_STEP = 16;  // 向上滑累计超过这个距离展开
const tabBarScrollAnchor = new WeakMap();

function setTabBarCompact(page, compact) {
  if (typeof page.getTabBar != 'function') return;
  const tabBar = page.getTabBar();
  if (!tabBar || tabBar.data.compact === compact) return;
  tabBar.setData({ compact });
}

// ---- Tab 页顶栏：透明底，滚起后磨砂白（与首页顶栏一致） ----
// 状态栏 + 胶囊行的下沿（与首页 initNavMetrics 同一算法）；页面把它挂到 --nav-bottom
function getNavBottom() {
  const win = wx.getWindowInfo();
  const capsule = wx.getMenuButtonBoundingClientRect();
  const statusBar = win.statusBarHeight || 20;
  // 和系统导航栏同高：状态栏 + iOS 44 / 安卓 48；胶囊在这一行里偏上，不能按胶囊上下对称算
  const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
  const rowHeight = platform === 'android' ? 48 : 44;
  return Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
}

// 顶栏滚起/回落的阈值（px），留回差避免在阈值附近来回切换
const PAGE_NAV_ON = 12;
const PAGE_NAV_OFF = 6;

function setPageNavCollapsed(page, collapsed) {
  if (!('navCollapsed' in page.data) || page.data.navCollapsed === collapsed) return;
  page.setData({ navCollapsed: collapsed });
}

// 每个滚动事件调一次（scroll-view 的 bindscroll / 页面 onPageScroll）
function syncTabBarScroll(page, scrollTop) {
  if (typeof scrollTop != 'number') return;
  if (scrollTop > PAGE_NAV_ON) setPageNavCollapsed(page, true);
  else if (scrollTop < PAGE_NAV_OFF) setPageNavCollapsed(page, false);
  const anchor = tabBarScrollAnchor.get(page);
  if (anchor === undefined) {
    // 首个事件只记位置：恢复页面滚动位置那一下不算滑动
    tabBarScrollAnchor.set(page, scrollTop);
    return;
  }
  if (scrollTop <= TAB_BAR_TOP) {
    tabBarScrollAnchor.set(page, scrollTop);
    setTabBarCompact(page, false);
  } else if (scrollTop - anchor > TAB_BAR_HIDE_STEP) {
    tabBarScrollAnchor.set(page, scrollTop);
    setTabBarCompact(page, true);
  } else if (anchor - scrollTop > TAB_BAR_SHOW_STEP) {
    tabBarScrollAnchor.set(page, scrollTop);
    setTabBarCompact(page, false);
  }
}

// 到顶事件 / 列表刷新回顶时直接展开（不一定有后续 scroll 事件）
function resetTabBarScroll(page) {
  tabBarScrollAnchor.set(page, 0);
  setTabBarCompact(page, false);
  setPageNavCollapsed(page, false);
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
  getNavBottom,
  syncTabBarScroll,
  resetTabBarScroll,
  getCurrentPath,
  toSettings,
  normalizeTabOrder,
}