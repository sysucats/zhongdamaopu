import { checkUpdateVersion, getDateWithDiffHours } from './utils/utils';
import {
  app_version,
  cloud_provider,
  alipay_cloud,
  app_id,
  space_id,
  space_secret,
  space_endpoint,
} from './config';
import { ensureCos } from './utils/common';
import eventBus from './utils/eventBus';
import { createMockMpServerless } from './utils/demo';
import { createAlipayServerless } from './utils/cloud/index';

let mpServerless;
let demoMode = false;

// 支付宝云：微信小程序只能走 Web SDK（AK/SK 签名），
// 身份靠 wx.login 换 session token，数据访问全部经云函数中转。
function initAlipayCloud() {
  mpServerless = createAlipayServerless(alipay_cloud);
  console.log('支付宝云初始化成功');
}

// EMAS：迁移前的旧后端，保留用于回滚。切回时把 config.cloud_provider 改成 "emas"。
function initEmas() {
  var MPServerless = require('@alicloud/mpserverless-sdk');
  mpServerless = new MPServerless({
    uploadFile: wx.uploadFile,
    request: wx.request,
    getAuthCode: wx.login,
    getFileInfo: wx.getFileInfo,
    getImageInfo: wx.getImageInfo,
  }, {
    appId: app_id,
    spaceId: space_id,
    clientSecret: space_secret,
    endpoint: space_endpoint,
  });
  mpServerless.init();
  console.log('EMAS 初始化成功');
}

try {
  if (cloud_provider === 'emas') {
    initEmas();
  } else {
    initAlipayCloud();
  }
} catch (e) {
  console.warn(`云服务初始化失败（provider=${cloud_provider}），进入离线 Demo 模式:`, e.message);
  mpServerless = createMockMpServerless();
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
    if (!demoMode) {
      try {
        this.cos = await ensureCos();
      } catch (e) {
        console.warn('COS 初始化失败:', e.message);
      }
    }

    checkUpdateVersion();
    this.clearCache();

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
  mpServerless: mpServerless,
  cos: null,
});
