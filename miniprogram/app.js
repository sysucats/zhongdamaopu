import { checkUpdateVersion, getDateWithDiffHours } from './utils/utils';
import { app_version, alipay_cloud } from './config';
import { ensureCos } from './utils/common';
import eventBus from './utils/eventBus';
import { createMockCloud } from './utils/demo';
import { createCloud } from './utils/cloud/index';
import { applyShareCovers } from './utils/shareCovers';
import { applyPageAccess } from './utils/pageAccess';

// 在页面注册时统一处理已有分享回调，并挂上整页访问守卫（审核模式/功能关闭时跳首页）。
// 共享回调先包、访问守卫后包：守卫在外层，被拦下的页面不会触发 onShow 里的额外请求。
const nativePage = Page;
Page = function (options) {
  applyShareCovers(options);
  applyPageAccess(options);
  return nativePage(options);
};

let cloud;
let demoMode = false;

// 微信小程序只能走 Web SDK（AK/SK 签名）访问云函数与文件存储，
// 身份靠 wx.login 换 session token，数据访问全部经云函数中转。
try {
  cloud = createCloud(alipay_cloud);
  console.log('云服务初始化成功');
} catch (e) {
  console.warn('云服务初始化失败，进入离线 Demo 模式:', e.message);
  cloud = createMockCloud();
  demoMode = true;
}

// Demo 模式：全局拦截 wx.downloadFile / wx.saveFile / wx.getFileSystemManager 等
// 避免任何代码路径产生 "downloadFile:fail url not in domain list" 错误
if (demoMode) {
  const _downloadFile = wx.downloadFile;
  wx.downloadFile = function (options) {
    const url = options.url || '';
    if (url.startsWith('/') || !url.startsWith('http')) {
      console.log('[Demo] skip downloadFile for local path:', url);
      options.success && options.success({ tempFilePath: url, statusCode: 200 });
      return;
    }
    console.log('[Demo] skip downloadFile for:', url);
    options.success && options.success({ tempFilePath: url, statusCode: 200 });
  };
}

App({
  async onLaunch() {
    // 先清过期缓存再初始化，避免清掉本次启动刚写入的设置/登录态缓存
    this.clearCache();

    if (!demoMode) {
      try {
        this.cos = await ensureCos();
      } catch (e) {
        console.warn('COS 初始化失败:', e.message);
      }
    }

    checkUpdateVersion();

    this.globalData = {
      version: app_version,
      eventBus: eventBus,
      demoMode: demoMode,
    };
  },

  clearCache() {
    let clearDay = wx.getStorageSync('clear-all-cache');
    if (!clearDay || (new Date(clearDay)) < (new Date())) {
      console.log("清理所有缓存数据");
      wx.clearStorageSync();
      wx.setStorageSync('clear-all-cache', getDateWithDiffHours(48));
    } else {
      console.log("缓存仍然有效，过期时间", new Date(clearDay));
    }
  },
  cloud: cloud,
  cos: null,
});
