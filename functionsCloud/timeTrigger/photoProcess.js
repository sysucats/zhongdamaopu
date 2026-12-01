// 照片处理定时任务（v1.3 升级版）
// 在 EMAS Linux 环境下批量处理 photo_compressed 为空的已审核照片：
//   1) 下载原图（COS 私有桶走 signCosUrlIfNeeded 拿 2h 签名）
//   2) jimp 生成压缩图 + 水印图（opentype.js + svg2png-wasm 双字体路由）
//   3) unionOp.getURL 走 minio presignedPost 上传到 /compressed + /watermark/<uuid>.jpg
//   4) 直接写库回填 photo_compressed / photo_watermark + cat_id
// 60s 超时限制：剩余 < 10s 时不再启动新相片，等下一次定时触发继续。
// 字符级字体路由：emoji 走 NotoEmoji-VariableFont_wght.ttf，文字走 font.ttf
// （替代 jimp 0.22 的 .fnt bitmap 字体，open-sans 不含中文/emoji）
//
// ⚠️ jimp 已从 0.22 升到 1.6.1（dependabot PR #110），两版 API 不兼容，本文件按 1.x 写：
//   - require('jimp') 返回命名空间对象，Jimp 类在 .Jimp 上（0.x 是 module.exports === Jimp）
//   - MIME 常量在 .JimpMime（0.x 是 Jimp.MIME_JPEG）
//   - resize 传对象 { w } / { h }（单边省略即按比例），0.x 的 Jimp.AUTO 已移除
//   - 质量走 getBuffer(JimpMime.jpeg, { quality })，0.x 的 .quality() / .getBufferAsync() 已移除
//   - crop 传对象 { x, y, w, h }，构造传 { width, height, color }

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
// 重型依赖（jimp / opentype / svg2png-wasm / cos）延后到"有照片要处理时"再 require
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

// 字体
const TTF_FONT_PATH = path.join(__dirname, 'fonts', 'font.ttf');
const EMOJI_TTF_FONT_PATH = path.join(__dirname, 'fonts', 'NotoEmoji-VariableFont_wght.ttf');
const SVG2PNG_WASM_PATH = path.join(__dirname, 'node_modules', 'svg2png-wasm', 'svg2png_wasm_bg.wasm');

// emoji 字符判定：U+1F000-U+1F2FF / U+1F300-U+1FAFF / U+2600-U+27BF + ZWJ
const EMOJI_RE = /[\u{1F000}-\u{1F2FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u200D]/u;

// ---- 单例：opentype font + svg2png-wasm + cos 客户端全局只初始化一次 ----
let _Jimp = null;          // jimp 1.x 的 Jimp 类（require('jimp').Jimp）
let _JimpMime = null;      // jimp 1.x 的 MIME 常量（require('jimp').JimpMime）
let _axios = null;
let _FormData = null;
let _COS = null;
let _opentype = null;
let _createSvg2pngWasm = null;
let _svg2pngInit = null;
let _font = null;
let _svg2png = null;
let _fontFamilyMain = null;
let _fontFamilyEmoji = null;
let _cos = null;
let _heavyLoaded = false;

// 首次处理照片时才加载重型依赖，节省空闲时内存
function loadHeavyDeps() {
  if (_heavyLoaded) return;
  // jimp 1.x 是 ESM 命名导出，require 拿到的是命名空间对象而不是类本身，
  // 必须取 .Jimp / .JimpMime（0.x 直接 require 就是 Jimp 类，已失效）
  const jimpMod = require('jimp');
  _Jimp = jimpMod.Jimp;
  _JimpMime = jimpMod.JimpMime;
  if (typeof _Jimp !== 'function' || typeof _Jimp.read !== 'function') {
    throw new Error('jimp 1.x 加载异常: 期望存在 Jimp 类与 Jimp.read，实际 ' + typeof _Jimp);
  }
  _axios = require('axios');
  _FormData = require('form-data');
  _COS = require('cos-nodejs-sdk-v5');
  _opentype = require('opentype.js');
  const svg2pngMod = require('svg2png-wasm');
  _createSvg2pngWasm = svg2pngMod.createSvg2png;
  _svg2pngInit = svg2pngMod.initialize;
  _heavyLoaded = true;
  console.log('[photoProcess] heavy deps loaded');
}

async function ensureRenderReady() {
  if (_font && _svg2png) return;
  loadHeavyDeps();
  if (!fs.existsSync(TTF_FONT_PATH)) {
    throw new Error('字体文件不存在: ' + TTF_FONT_PATH);
  }
  if (!fs.existsSync(SVG2PNG_WASM_PATH)) {
    throw new Error('svg2png-wasm 文件不存在: ' + SVG2PNG_WASM_PATH);
  }
  _font = _opentype.parse(fs.readFileSync(TTF_FONT_PATH));
  await _svg2pngInit(fs.readFileSync(SVG2PNG_WASM_PATH));
  const fontBuffers = [fs.readFileSync(TTF_FONT_PATH)];
  if (fs.existsSync(EMOJI_TTF_FONT_PATH)) {
    fontBuffers.push(fs.readFileSync(EMOJI_TTF_FONT_PATH));
  } else {
    console.warn('[photoProcess] 未发现 emoji 字体，将全部走主字体:', EMOJI_TTF_FONT_PATH);
  }
  _svg2png = _createSvg2pngWasm({ fonts: fontBuffers });
  // ⚠️ 不能按 fams[0]/fams[1] 取：svg2png-wasm 底层是 Go map，
  // getLoadedFontFamilies() 的返回顺序不稳定（同一个进程内多次调用都可能换序），
  // 一旦反了就会把 Noto Emoji 当主字体，中文水印渲染成空白。这里按字体名匹配。
  const fams = _svg2png.getLoadedFontFamilies();
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const mainName = norm(_font && _font.names && _font.names.fontFamily && _font.names.fontFamily.en);
  let mainFam = mainName ? fams.find((f) => norm(f) === mainName) : null;
  if (!mainFam) mainFam = fams.find((f) => !/emoji/i.test(f));   // 兜底：非 emoji 的那个
  const emojiFam = fams.find((f) => f !== mainFam && /emoji/i.test(f));
  _fontFamilyMain = mainFam || fams[0];
  _fontFamilyEmoji = emojiFam || _fontFamilyMain;
  if (_fontFamilyMain === _fontFamilyEmoji) {
    console.warn('[photoProcess] 主字体与 emoji 字体同名，emoji 将走主字体:', _fontFamilyMain);
  }
  console.log('[photoProcess] render ready, font families:', fams, 'main=', _fontFamilyMain, 'emoji=', _fontFamilyEmoji);
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// 把字符串渲染成 Jimp 图像（白字透明背景），emoji 自动走 NotoEmoji 字体
async function renderTextToJimp(text, fontSize) {
  if (!text) return new _Jimp({ width: 1, height: 1, color: 0x00000000 });

  const fontSizeInt = Math.max(8, Math.round(fontSize));
  const yBaseline = Math.round(fontSizeInt * 0.8);

  // 按字符切 runs：连续同字体的字符合并
  const runs = [];
  let curFont = null, curText = '';
  function flush() { if (curText) runs.push({ font: curFont, text: curText }); curText = ''; }
  for (const ch of text) {
    const wantFont = EMOJI_RE.test(ch) ? _fontFamilyEmoji : _fontFamilyMain;
    if (curFont && wantFont !== curFont) flush();
    curFont = wantFont; curText += ch;
  }
  flush();

  const tspans = runs.map(r =>
    '<tspan font-family="' + r.font + '">' + escapeXml(r.text) + '</tspan>'
  ).join('');

  const tempSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="200">'
    + '<text x="0" y="' + yBaseline + '" font-size="' + fontSizeInt + '" fill="#fff">'
    + tspans
    + '</text></svg>';
  const tempPng = await _svg2png(tempSvg, { width: 4000, height: 200, backgroundColor: 'transparent' });
  const tempImg = await _Jimp.read(Buffer.from(tempPng));

  // alpha bbox 裁剪
  const w = tempImg.bitmap.width, h = tempImg.bitmap.height;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = tempImg.bitmap.data[(y * w + x) * 4 + 3];
    if (a > 0) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (maxX < 0) return new _Jimp({ width: 1, height: fontSizeInt, color: 0x00000000 });
  const pad = 2;
  return tempImg.clone().crop({
    x: Math.max(0, minX - pad),
    y: Math.max(0, minY - pad),
    w: Math.min(w, maxX + 1 + pad) - Math.max(0, minX - pad),
    h: Math.min(h, maxY + 1 + pad) - Math.max(0, minY - pad)
  });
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
  const { result: photos } = await ctx.mpserverless.db.collection('photo').find(pendingQuery(), {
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

  // 3) 字体/wasm 初始化（首次 ~1s，懒加载 jimp/cos/opentype/svg2png-wasm）
  await ensureRenderReady();

  // 4) 补全水印所需 userInfo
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
    const { result } = await ctx.mpserverless.db.collection('setting').findOne({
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

  const { result: users } = await ctx.mpserverless.db.collection('user').find({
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

// 处理单张照片（含 COS 私有桶签名 + 双字体水印）
async function processOne(ctx, photo, appName) {
  if (!photo.photo_id) {
    throw new Error('photo_id 缺失');
  }

  // 1) 下载原图（私有桶先签名，再自己 axios 拉 Buffer 交给 jimp）
  //    不用 jimp 1.x 自带的 Jimp.read(url)：它内部走全局 fetch，没有超时控制，且依赖 Node>=18
  const readableUrl = await signCosUrlIfNeeded(ctx, photo.photo_id);
  const original = await _Jimp.read(await downloadImage(readableUrl));
  const width = original.bitmap.width;
  const height = original.bitmap.height;

  // 2) 压缩图（jimp 1.x：resize 传对象，单边省略即等比缩放；quality 走 getBuffer 选项）
  const compressed = original.clone();
  if (width >= height) {
    compressed.resize({ w: COMPRESS_LENGTH });
  } else {
    compressed.resize({ h: COMPRESS_LENGTH });
  }
  const compressedBuffer = await compressed.getBuffer(_JimpMime.jpeg, { quality: JPEG_QUALITY });

  // 3) 水印图
  const watermarked = original.clone();
  const scale = Math.max(width, height) / CANVAS_MAX;
  const drawWidth = Math.max(1, Math.floor(width / Math.max(scale, 1)));
  const drawHeight = Math.max(1, Math.floor(height / Math.max(scale, 1)));
  if (scale > 1) {
    watermarked.resize({ w: drawWidth, h: drawHeight });
  }

  const photographer = (photo.photographer && photo.photographer.trim())
    || (photo.userInfo && photo.userInfo.nickName)
    || '猫友';
  const watermarkText = `${appName}@${photographer}`;
  const fontSize = Math.max(12, Math.floor(drawHeight * WATERMARK_FONT_RATIO));
  try {
    const textImg = await renderTextToJimp(watermarkText, fontSize);
    if (textImg.bitmap.width > 1 && textImg.bitmap.height > 1) {
      const w = textImg.bitmap.width;
      const h = textImg.bitmap.height;
      const wmX = WATERMARK_MARGIN;
      const wmY = Math.max(0, drawHeight - h - WATERMARK_MARGIN / 2);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const maskIdx = (y * w + x) * 4;
          const a = textImg.bitmap.data[maskIdx + 3];
          if (a > 128) {
            const bx = wmX + x;
            const by = wmY + y;
            if (bx >= 0 && bx < watermarked.bitmap.width && by >= 0 && by < watermarked.bitmap.height) {
              const baseIdx = (by * watermarked.bitmap.width + bx) * 4;
              watermarked.bitmap.data[baseIdx] = 255;
              watermarked.bitmap.data[baseIdx + 1] = 255;
              watermarked.bitmap.data[baseIdx + 2] = 255;
              watermarked.bitmap.data[baseIdx + 3] = 255;
            }
          }
        }
      }
    }
  } catch (e) {
    console.warn('[photoProcess] watermark render failed, skip', e && e.message);
  }
  const watermarkBuffer = await watermarked.getBuffer(_JimpMime.jpeg, { quality: JPEG_QUALITY });

  // 4) 上传
  const uuid = generateUUID();
  const compressedName = `/compressed/${uuid}.jpg`;
  const watermarkName = `/watermark/${uuid}.jpg`;
  const compressedUpload = await uploadBuffer(ctx, compressedBuffer, compressedName);
  const watermarkUpload = await uploadBuffer(ctx, watermarkBuffer, watermarkName);

  // 5) 回写数据库
  await ctx.mpserverless.db.collection('photo').updateOne({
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

// 下载图片成 Buffer（自己控制超时 / 状态码，比 jimp 1.x 内置 fetch 更好排查）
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
    loadHeavyDeps(); // ensure cos SDK is loaded
    const { result: app_secret } = await ctx.mpserverless.db.collection('app_secret').findOne();
    if (!app_secret || !app_secret.OSS_SECRET_ID || !app_secret.OSS_SECRET_KEY) {
      throw new Error('app_secret 缺少 OSS_SECRET_ID / OSS_SECRET_KEY');
    }
    _cos = new _COS({
      SecretId: app_secret.OSS_SECRET_ID,
      SecretKey: app_secret.OSS_SECRET_KEY,
    });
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
  const presign = await ctx.mpserverless.function.invoke('unionOp', {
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
    await ctx.mpserverless.db.collection('photo').updateOne({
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
