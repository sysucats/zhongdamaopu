// 照片处理定时任务（v1.3 升级版）
// 批量处理 photo_compressed 为空的已审核照片：
//   1) 下载原图（COS 私有桶走 signCosUrlIfNeeded 拿 2h 签名）
//   2) 纯 JS 管线出压缩图 + 水印图（imageOps.js），水印文字由 watermark 云函数渲染
//   3) unionOp.getURL 走 minio presignedPost 上传到 /compressed + /watermark/<uuid>.jpg
//   4) 直接写库回填 photo_compressed / photo_watermark + cat_id
// 60s 超时限制：剩余 < 10s 时不再启动新相片，等下一次定时触发继续。
//
// ⚠️ 两个踩过的坑，别改回去：
//   1. jimp 在支付宝云（Node 18.18.2）里 Jimp.read() 会同步卡死——连 1x1 PNG 都解不出来，
//      事件循环被阻塞（8s 定时器都触发不了），60s 后被平台砍。1.6/1.7 都这样。
//      实测 jpeg-js 解 810x1440 只要 128ms、编码 137ms，所以管线改成 jpeg-js + pngjs 纯 JS。
//   2. opentype.js 解析过字体后，同进程里的 jimp 也会卡死；字体渲染整个搬到 watermark 函数。
//

const crypto = require('crypto');
// 重型依赖（cos / axios / jpeg-js）延后到"有照片要处理时"再 require
// 节省空闲时的常驻内存（timeTrigger 每 5 分钟触发一次，90% 时间是空闲）

const CANVAS_MAX = 1200;            // 画布最长边（与前端一致）
const COMPRESS_LENGTH = 500;        // 压缩图最长边（与前端一致）
const JPEG_QUALITY = 80;            // 对应前端 compressImage(80)
const WATERMARK_FONT_RATIO = 0.03;  // 水印字号 = 缩放后画布高 * 0.03
const WATERMARK_MARGIN = 30;        // 水印左下偏移
const BATCH_SIZE = 6;             // 单次最多处理的照片数，避免超时
const MAX_PROCESS_RETRY = 3;        // 单张照片最多处理 3 次；超过即跳过，避免坏图长期占满 BATCH_SIZE
const HTTP_TIMEOUT_MS = 30000;      // 下载/上传超时
const SIGN_EXPIRES_SECONDS = 2 * 60 * 60; // 与前端 sign_expires_tencent_cos 一致

// 云函数硬超时 60s；预算留 15s 余量，避免最后一张照片被平台直接砍断
// （砍断时 retry 计数不会累加，等于白跑一轮）
const TOTAL_BUDGET_MS = 45000;
const REMAINING_THRESHOLD_MS = 10000;

let _axios = null;
let _FormData = null;
let _COS = null;
let _cos = null;
let _imageOps = null;
let _heavyLoaded = false;

function loadHeavyDeps() {
  if (_heavyLoaded) return;
  _axios = require('axios');
  _FormData = require('form-data');
  _COS = require('cos-nodejs-sdk-v5');
  _imageOps = require('./imageOps.js');
  _heavyLoaded = true;
  console.log('[photoProcess] heavy deps loaded');
}

// 调 watermark 函数拿文字 PNG，解码成可合成的位图 { width, height, data }
async function renderWatermark(ctx, text, fontSize) {
  if (!text) return { width: 0, height: 0, data: Buffer.alloc(0) };
  loadHeavyDeps();

  const res = await ctx.cloud.function.invoke('watermark', { text, fontSize });
  // 云函数返回值可能是 JSON 字符串，也可能被平台包成 { result } 或已解析对象
  let raw = res;
  if (raw && typeof raw === 'object' && raw.result !== undefined) raw = raw.result;
  const payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!payload || !payload.ok || !payload.png) {
    throw new Error('watermark 渲染失败: ' + ((payload && payload.errMsg) || 'empty png'));
  }
  return _imageOps.decode(Buffer.from(payload.png, 'base64'));
}

module.exports = async (ctx) => {
  const baseTime = Date.now();
  const phaseLog = (msg, extra) => {
    if (extra !== undefined) {
      console.log(`[photoProcess] ${msg}`, extra);
    } else {
      console.log(`[photoProcess] ${msg}`);
    }
  };
  const remaining = () => TOTAL_BUDGET_MS - (Date.now() - baseTime);

  // 1) app_name（与前端 config.text.app_name 等价）
  const appName = await loadAppName(ctx);
  phaseLog('appName =', appName);

  // 2) 查找待处理照片：photo_compressed 为空 + verified=true + 未超过重试上限
  //    按 _id 升序（先来的先处理）。失败的照片会累加 photo_process_retry，
  //    超过 MAX_PROCESS_RETRY 后不再入选，否则坏图会永久占满 BATCH_SIZE，
  //    让新上传的照片一直轮不到（表现为「压缩图/水印图永远不出现」且无告警）。
  const { result: photos } = await ctx.cloud.db.collection('photo').find(pendingQuery(), {
    projection: {
      _id: 1,
      _openid: 1,
      photo_id: 1,
      photographer: 1,
      userInfo: 1,
      cat_id: 1,
      photo_process_retry: 1,
    },
    sort: { _id: 1 },
    limit: BATCH_SIZE
  });

  // 没有待处理照片 → 直接 return，**不加载任何重型依赖**（省内存）
  if (!photos || photos.length === 0) {
    phaseLog('no pending photos, skip heavy deps');
    return { processed: 0 };
  }

  // 3) 补全水印所需 userInfo（cos/axios 在 processOne 里懒加载）
  await fillUserInfo(ctx, photos);
  phaseLog(`pending photos: ${photos.length}, remaining=${remaining()}ms`);

  const results = [];
  const perPhotoTimings = [];
  let stopReason = null;

  for (let i = 0; i < photos.length; i++) {
    const left = remaining();
    if (left < REMAINING_THRESHOLD_MS) {
      stopReason = 'time_budget_exceeded';
      phaseLog(`stop: remaining ${left}ms < ${REMAINING_THRESHOLD_MS}ms threshold at ${i}/${photos.length}`);
      break;
    }

    const photo = photos[i];
    const photoStart = Date.now();
    try {
      const res = await processOne(ctx, photo, appName);
      const elapsed = Date.now() - photoStart;
      perPhotoTimings.push({ _id: photo._id, elapsed_ms: elapsed });
      results.push({ _id: photo._id, ok: true, elapsed_ms: elapsed, ...res });
    } catch (error) {
      const elapsed = Date.now() - photoStart;
      const retry = (photo.photo_process_retry || 0) + 1;
      perPhotoTimings.push({ _id: photo._id, elapsed_ms: elapsed, ok: false });
      phaseLog(`processOne failed for ${photo._id} after ${elapsed}ms (retry ${retry}/${MAX_PROCESS_RETRY})`, error && error.message);
      results.push({
        _id: photo._id,
        ok: false,
        elapsed_ms: elapsed,
        error: (error && error.message) || String(error),
        retry,
        giving_up: retry >= MAX_PROCESS_RETRY
      });
      // 累计失败次数，超过上限后不再被 pendingQuery 选中，让后续照片能排进来
      await markFailed(ctx, photo._id, error);
    }
    phaseLog(`progress ${i + 1}/${photos.length}, remaining=${remaining()}ms`);
  }

  const okCount = results.filter(r => r.ok).length;
  const failedCount = results.length - okCount;
  const unprocessed = photos.length - results.length;
  const totalElapsed = Date.now() - baseTime;

  const summary = {
    processed: results.length,
    ok: okCount,
    failed: failedCount,
    unprocessed,
    total_elapsed_ms: totalElapsed,
    remaining_ms: remaining(),
    results
  };
  if (stopReason) summary.stop_reason = stopReason;
  if (perPhotoTimings.length) summary.per_photo_timings = perPhotoTimings;
  // 本轮被判定为坏图（达到重试上限）的照片，便于在日志里发现而不是静默跳过
  const givenUp = results.filter(r => r.giving_up).length;
  if (givenUp) summary.giving_up = givenUp;

  return summary;
};

// 读取 setting/pages 里的 app_name
async function loadAppName(ctx) {
  try {
    const { result } = await ctx.cloud.db.collection('setting').findOne({
      _id: 'pages'
    });
    return (result && result.app_name) || '笃行猫谱';
  } catch (e) {
    console.warn('[photoProcess] loadAppName failed, fallback', e && e.message);
    return '笃行猫谱';
  }
}

// 与前端 fillUserInfo 行为等价：openid → userInfo
async function fillUserInfo(ctx, photos) {
  const openids = [];
  for (const p of photos) {
    if (!p.userInfo && p._openid) {
      openids.push(p._openid);
    }
  }
  if (openids.length === 0) return;

  const { result: users } = await ctx.cloud.db.collection('user').find({
    openid: { $in: openids }
  }, {
    projection: { openid: 1, userInfo: 1 }
  });
  const map = {};
  for (const u of (users || [])) {
    map[u.openid] = u.userInfo;
  }
  for (const p of photos) {
    if (!p.userInfo && p._openid) {
      p.userInfo = map[p._openid] || { nickName: '猫友' };
    }
  }
}

// 处理单张照片（含 COS 私有桶签名 + 远程水印渲染）
async function processOne(ctx, photo, appName) {
  if (!photo.photo_id) {
    throw new Error('photo_id 缺失');
  }

  // 1) 下载原图（私有桶先签名，再自己 axios 拉 Buffer）
  const readableUrl = await signCosUrlIfNeeded(ctx, photo.photo_id);
  const rawBuf = await downloadImage(readableUrl);
  const original = _imageOps.decode(rawBuf);
  const width = original.width;
  const height = original.height;

  // 2) 压缩图：最长边缩到 COMPRESS_LENGTH
  const cScale = COMPRESS_LENGTH / Math.max(width, height);
  const compressedImg = cScale < 1
    ? _imageOps.resize(original, width * cScale, height * cScale)
    : original;
  const compressedBuffer = _imageOps.encodeJpeg(compressedImg, JPEG_QUALITY);

  // 3) 水印图：最长边不超过 CANVAS_MAX，左下角白字
  const wScale = Math.max(width, height) / CANVAS_MAX;
  const drawWidth = Math.max(1, Math.floor(width / Math.max(wScale, 1)));
  const drawHeight = Math.max(1, Math.floor(height / Math.max(wScale, 1)));
  const watermarked = wScale > 1
    ? _imageOps.resize(original, drawWidth, drawHeight)
    : original;

  const photographer = (photo.photographer && photo.photographer.trim())
    || (photo.userInfo && photo.userInfo.nickName)
    || '猫友';
  const watermarkText = `${appName}@${photographer}`;
  const fontSize = Math.max(12, Math.floor(watermarked.height * WATERMARK_FONT_RATIO));
  try {
    const textImg = await renderWatermark(ctx, watermarkText, fontSize);
    const wmY = Math.max(0, watermarked.height - textImg.height - WATERMARK_MARGIN / 2);
    _imageOps.drawWhiteText(watermarked.data, watermarked.width, watermarked.height, textImg, WATERMARK_MARGIN, wmY);
  } catch (e) {
    console.warn('[photoProcess] watermark render failed, skip', e && e.message);
  }
  const watermarkBuffer = _imageOps.encodeJpeg(watermarked, JPEG_QUALITY);

  // 4) 上传
  const uuid = generateUUID();
  const compressedName = `/compressed/${uuid}.jpg`;
  const watermarkName = `/watermark/${uuid}.jpg`;
  const compressedUpload = await uploadBuffer(ctx, compressedBuffer, compressedName);
  const watermarkUpload = await uploadBuffer(ctx, watermarkBuffer, watermarkName);

  // 5) 回写数据库
  await ctx.cloud.db.collection('photo').updateOne({
    _id: photo._id
  }, {
    $set: {
      photo_compressed: compressedUpload.fileUrl,
      photo_compressed_id: compressedUpload.fileId,
      photo_watermark: watermarkUpload.fileUrl,
      photo_watermark_id: watermarkUpload.fileId,
    }
  });

  return {
    compressed: compressedUpload.fileUrl,
    watermark: watermarkUpload.fileUrl,
    cat_id: photo.cat_id || ''
  };
}

// 下载图片成 Buffer（自己控制超时 / 状态码，便于定位是网络还是解码的问题）
async function downloadImage(url) {
  loadHeavyDeps(); // ensure axios loaded
  const resp = await _axios.get(url, {
    responseType: 'arraybuffer',
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    timeout: HTTP_TIMEOUT_MS,
    validateStatus: () => true
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`download http ${resp.status}: ${url.slice(0, 160)}`);
  }
  const buf = Buffer.from(resp.data);
  if (buf.length === 0) {
    throw new Error('download empty body: ' + url.slice(0, 160));
  }
  return buf;
}

// COS 私有桶签名（与 photoProcessTest.js 等价）
async function signCosUrlIfNeeded(ctx, url) {
  const parsed = parseCosUrl(url);
  if (!parsed) return url;

  if (!_cos) {
    loadHeavyDeps();
    const { OSS_SECRET_ID, OSS_SECRET_KEY } = process.env;
    if (!OSS_SECRET_ID || !OSS_SECRET_KEY) {
      throw new Error('缺少环境变量 OSS_SECRET_ID / OSS_SECRET_KEY');
    }
    _cos = new _COS({ SecretId: OSS_SECRET_ID, SecretKey: OSS_SECRET_KEY });
  }

  return new Promise((resolve, reject) => {
    _cos.getObjectUrl({
      Bucket: parsed.bucket,
      Region: parsed.region,
      Key: parsed.key,
      Method: 'GET',
      Expires: SIGN_EXPIRES_SECONDS,
    }, (err, data) => {
      if (err) {
        console.error('[photoProcess] signCosUrl failed', err);
        return reject(err);
      }
      resolve(data && data.Url ? data.Url : url);
    });
  });
}

function parseCosUrl(url) {
  if (!url || typeof url !== 'string') return null;
  if (!url.includes('myqcloud.com')) return null;
  const m = url.match(/^https?:\/\/([^.]+)\.cos\.([^.]+)\.myqcloud\.com\/(.+?)(?:\?.*)?$/);
  if (!m) return null;
  return { bucket: m[1], region: m[2], key: decodeURIComponent(m[3]) };
}

// 走 unionOp 的 getURL 拿 minio 预签名 post 凭证，再上传 buffer
async function uploadBuffer(ctx, buffer, cloudPath) {
  loadHeavyDeps(); // ensure axios/form-data loaded
  const presign = await ctx.cloud.function.invoke('unionOp', {
    fileName: cloudPath,
    unionAction: 'getURL'
  });
  const data = presign && (presign.result || presign);
  if (!data || !data.postURL || !data.formData) {
    throw new Error('getURL 返回结构异常: ' + JSON.stringify(data).slice(0, 200));
  }

  const form = new _FormData();
  for (const key of Object.keys(data.formData)) {
    form.append(key, data.formData[key]);
  }
  form.append('file', buffer, {
    filename: cloudPath.replace(/^\//, ''),
    contentType: 'image/jpeg'
  });

  const resp = await _axios.post(data.postURL, form, {
    headers: form.getHeaders(),
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    timeout: HTTP_TIMEOUT_MS,
    validateStatus: () => true
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`upload http ${resp.status}: ${String(resp.data).slice(0, 200)}`);
  }

  const cleanKey = data.formData.key.startsWith('/')
    ? data.formData.key.slice(1)
    : data.formData.key;
  return {
    fileUrl: data.postURL + cleanKey,
    fileId: ''
  };
}

// 待处理照片的查询条件：未压缩 + 已审核 + 未超重试上限
// 用 $or 而不是直接 photo_process_retry: { $lt: N }，因为后者不匹配字段不存在的文档，
// 会让所有新照片（从没失败过、没有该字段）全部漏掉。
function pendingQuery() {
  return {
    photo_compressed: { $in: [undefined, ''] },
    verified: true,
    $or: [
      { photo_process_retry: { $exists: false } },
      { photo_process_retry: { $lt: MAX_PROCESS_RETRY } }
    ]
  };
}

// 记录一次处理失败：累加重试次数并留下最后错误，便于直接在库里看出哪些是坏图
async function markFailed(ctx, photoId, error) {
  const message = String((error && error.message) || error || '').slice(0, 300);
  try {
    await ctx.cloud.db.collection('photo').updateOne({
      _id: photoId
    }, {
      $inc: { photo_process_retry: 1 },
      $set: { photo_process_error: message, photo_process_at: new Date() }
    });
  } catch (e) {
    // 记账失败不能影响主流程（否则一张坏图会连带整批中断）
    console.error('[photoProcess] markFailed failed', photoId, e && e.message);
  }
}

function generateUUID() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x7) | 0x8;
        return v.toString(16);
      });
}

// 供桩测试调用，不参与线上逻辑
module.exports.pendingQuery = pendingQuery;
module.exports.markFailed = markFailed;
module.exports.MAX_PROCESS_RETRY = MAX_PROCESS_RETRY;
