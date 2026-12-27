// 存放共享功能，避免循环引用
import { use_private_tencent_cos, sign_expires_tencent_cos } from "../config";
import COS from '../packages/tencentcloud/cos';
import { removeQueryParams, parseQueryParams } from './utils'
import { getCacheItem, setCacheItem } from "./cache";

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

async function downloadFile(filePath) {
  // Demo 模式或本地/相对路径：跳过网络下载，直接返回
  if (!filePath || filePath.startsWith('/') || !filePath.startsWith('http')) {
    return { tempFilePath: filePath, statusCode: 200 };
  }
  const app = getApp();
  if (app && app.globalData && app.globalData.demoMode) {
    return { tempFilePath: filePath, statusCode: 200 };
  }
  return new Promise(function (resolve, reject) {
    wx.downloadFile({
      url: filePath,
      success(res) {
        console.log('cloud.downloadFile success', res);
        resolve(res);
      },
      fail: res => reject(res)
    });
  });
}

async function uploadFile(options) {
  const app = getApp();

  const fileName = options.cloudPath;
  const filePath = options.filePath;

  if (!use_private_tencent_cos) {
    return await app.cloud.file.uploadFile({
      filePath: filePath, // 小程序临时文件路径
      cloudPath: fileName, // 上传至云端的路径
    })
  }

  const data = (await app.cloud.function.invoke('unionOp', {
    fileName: fileName,
    unionAction: 'getURL'
  })).result

  // 云函数缺 fileName 时返回 { ok:false, errMsg } 而不是抛异常，
  // 不校验的话下面 data.formData 是 undefined，wx.uploadFile 只会报参数错误，排查无门
  const formData = data && data.formData;
  const postURL = data && data.postURL;
  return new Promise((resolve, reject) => {
    if (!postURL || !formData) {
      reject({ errMsg: 'getURL 失败: ' + ((data && data.errMsg) || '返回为空') });
      return;
    }
    wx.uploadFile({
      url: postURL,
      filePath: filePath,
      name: "file",
      formData: formData,
      success(res) {
        console.log('cloud.uploadFile success', res);
        // 4xx/5xx 也会走 success 回调（例如 STS 过期、policy 不匹配），必须校验状态码，
        // 否则会把一个根本不存在的对象当成上传成功、写入库后图片永远 403/404
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          console.error('cloud.uploadFile 失败', res.statusCode, res.data);
          reject({ statusCode: res.statusCode, data: res.data, errMsg: 'uploadFile: http error' });
          return;
        }
        // wx.uploadFile 和 wx.cloud.uplaodFile 返回值不一样
        // TODO 生成 fileID 按wxcloud生成的是图片的地址
        const cleanKey = formData.key.startsWith("/") ? formData.key.slice(1) : formData.key;
        res.fileUrl = postURL + cleanKey;
        res.fileId = '';
        console.log("res.fileID", res.fileUrl);
        resolve(res);
      },
      fail(err) {
        reject(err);
      }
    })
  });
};

// 初始化腾讯云 COS
async function ensureCos() {
  if (!use_private_tencent_cos) {
    return undefined;
  }

  var cos = new COS({
    SimpleUploadMethod: 'putObject',
    getAuthorization: async function (options, callback) {
      var cosTemp = wx.getStorageSync('cosTemp');
      const app = getApp();
      if (!cosTemp || (new Date() > new Date(cosTemp.Expiration))) {
        console.log("开始获取 cosTemp");
        cosTemp = (await app.cloud.function.invoke('unionOp', { unionAction: 'getTempCOS' })).result
        wx.setStorageSync('cosTemp', cosTemp);
      }
      if (!cosTemp || !cosTemp.Credentials) {
        callback({
          TmpSecretId: "empty",
          TmpSecretKey: "empty",
          SecurityToken: "empty",
          ExpiredTime: "3392838427",
        });
        return;
      }
      callback({
        TmpSecretId: cosTemp.Credentials.TmpSecretId,
        TmpSecretKey: cosTemp.Credentials.TmpSecretKey,
        SecurityToken: cosTemp.Credentials.Token,
        ExpiredTime: cosTemp.ExpiredTime,
      });
    }
  });
  return cos;
}

// COS加密
// force 为 true 时跳过签名缓存，重新生成带新时间戳的签名链接（对象被覆盖后避免命中旧图缓存）
async function signCosUrl(inputUrl, force = false) {
  let url = inputUrl;
  // console.log("[signCosUrl]", url);
  const app = getApp();
  // Demo 模式或无 COS SDK：返回本地占位图，避免 403 / downloadFile 报错
  if (!app || (app.globalData && app.globalData.demoMode) || !app.cos || !use_private_tencent_cos) {
    if (url && url.includes('myqcloud.com')) {
      return '/pages/public/images/system/user.png';
    }
    return url;
  }
  // 不是腾讯云COS的不加密
  if (!url || !url.includes("myqcloud.com")) {
    return url;
  }

  // _needResign 是异步，await
  if (!(await _needResign(url))) {
    return url;
  }

  // 去除参数部分
  url = removeQueryParams(url);

  // 获取缓存
  // v2：旧版把百分号编码的路径当 Key，签出来的地址是 404，缓存里可能还留着这类坏链接
  let cacheKey = `cos-sign-v2-${url}`;
  if (!force) {
    let cacheItem = getCacheItem(cacheKey);
    if (cacheItem && !(await _needResign(cacheItem))) {
      return cacheItem;
    }
  }

  // 实际签名
  let signedUrl = await _doCosSign(url);

  // URL 的签名时限可能长于 STS 凭证本身，缓存必须同时受两者约束。
  const remaining = _cosSignExpiresAt(signedUrl) - Math.floor(Date.now() / 1000) - 60;
  if (remaining > 0) setCacheItem(cacheKey, signedUrl, remaining / 3600);

  return signedUrl;
}

// 检查是否需要重新签名
async function _needResign(url) {
  return _cosSignExpiresAt(url) <= Math.floor(Date.now() / 1000) + 60;
}

function _cosSignExpiresAt(url) {
  if (!url || !url.includes('?')) return 0;
  const params = parseQueryParams(url);
  if (!params['q-signature'] || !params['q-ak']) return 0;
  const now = Math.floor(Date.now() / 1000);
  const ends = ['q-sign-time', 'q-key-time'].map(key => {
    const [start, end] = String(params[key] || '').split(';').map(Number);
    return Number.isFinite(start) && Number.isFinite(end) && start <= now + 60 && end > start ? end : 0;
  });
  if (params['x-cos-security-token']) {
    const token = wx.getStorageSync('cosTemp');
    // 旧缓存没有记录其 STS 到期时间；凭证已轮换时用当前凭证重新签名。
    if (!token?.Credentials || params['q-ak'] !== token.Credentials.TmpSecretId) return 0;
    const expires = Number(token.ExpiredTime) || Date.parse(token.Expiration) / 1000;
    if (!Number.isFinite(expires) || expires <= 0) return 0;
    ends.push(expires);
  }
  return Math.min(...ends);
}


// 实际签名操作
async function _doCosSign(url) {
  const app = getApp();
  const cosInfo = _getRegionBucketPath(url);
  return new Promise((resolve, reject) => {
    app.cos.getObjectUrl({
      Bucket: cosInfo.bucket, /* 填入您自己的存储桶，必须字段 */
      Region: cosInfo.region, /* 存储桶所在地域，例如 ap-beijing，必须字段 */
      Key: cosInfo.filePath, /* 存储在桶里的对象键（例如1.jpg，a/b/test.txt），支持中文，必须字段 */
      Protocol: "https:",
      Expires: sign_expires_tencent_cos, // 单位秒
    }, function (err, data) {
      if (err) {
        console.error(err);
        reject(err)
        return;
      }
      // console.log("[signCosUrl]", data.Url);
      resolve(data.Url);
    });
  });
}


// 提取COS的region和bucket字段
function _getRegionBucketPath(url) {
  // 返回：{region: 'ap-guangzhou', bucket: 'bucket-name', filePath: "xxx/xxx.xxx"}
  const regex = /http[s]*:\/\//i;
  const newUrl = url.replace(regex, '');
  const items = _splitOnce(newUrl, '/');
  const firstItems = items[0].split('.');

  if (firstItems[0] !== 'cos') {
    // 例如：https://bucket-name.cos.ap-guangzhou.myqcloud.com/sample.png
    const bucket = firstItems[0].trim(); // 去除空白字符
    return { region: firstItems[2], bucket: bucket, filePath: _decodeKey(items[1]) };
  }

  // 例如：https://cos.ap-guangzhou.myqcloud.com/bucket-name/sample.png
  const path = _splitOnce(items[1], '/');
  const bucket = path[0].trim(); // 去除空白字符
  return { region: firstItems[1], bucket: bucket, filePath: _decodeKey(path[1]) };
}

/**
 * URL 里的对象路径是百分号编码的，而 COS 的 Key 要原始字符（支持中文）。
 * 直接拿编码串当 Key，SDK 会再编码一次（%E7 → %25E7），签名与对象键就对不上，
 * 结果是签出来的链接照样 403，前端只能回退默认图。
 */
function _decodeKey(path) {
  try {
    return decodeURIComponent(path);
  } catch (e) {
    return path;
  }
}

function _splitOnce(str, sep) {
  const idx = str.indexOf(sep);
  return [str.slice(0, idx), str.slice(idx + 1)];
}

// 统计数字的紧凑写法：1000 以下给实数，往上用 K/M，向下截断不四舍五入。
// 1028 → 1K，3862 → 3.8K，98701 → 98K（四舍五入会变成 99K，和直觉不符）
function formatCount(value) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  if (n < 1000) return String(n);
  if (n >= 1000000) return (Math.floor((n / 1000000) * 10) / 10) + "M";
  const k = n / 1000;
  return (k < 10 ? Math.floor(k * 10) / 10 : Math.floor(k)) + "K";
}

// 格式化时间为 "YYYY-MM-DD HH:mm:ss" 格式
function formatTime(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${h}:${min}:${s}`;
}

module.exports = {
  getCurrentUserOpenid,
  downloadFile,
  uploadFile,
  ensureCos,
  signCosUrl,
  needResign: _needResign,
  formatTime,
  formatCount,
}
