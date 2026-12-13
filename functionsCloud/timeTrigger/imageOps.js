// 纯 JS 图像处理：解码 / 缩放 / 合成 / 编码
//
// 为什么不用 jimp：
//   2026-12-03 在支付宝云（Node 18.18.2）实测，jimp 1.7.0 的 Jimp.read() 会**同步卡死**，
//   连 1x1 的 PNG 都解不出来（8s 定时器都触发不了，说明事件循环被阻塞），60s 后平台直接砍。
//   同一进程里 jpeg-js 解 810x1440 只要 128ms、编码 137ms，pngjs 也正常，
//   所以问题在 jimp，不在运行时。这里用 jpeg-js + pngjs 自己拼一条最小管线：
//   解码 → 区域平均缩放 → 水印合成 → JPEG 编码，全部纯 JS，无原生依赖、无 wasm。

const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');

const JPEG_HEAD = 0xff;
const PNG_SIGN = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function sniff(buf) {
  if (buf.length > 3 && buf[0] === JPEG_HEAD && buf[1] === 0xd8) return 'jpeg';
  if (buf.length > 4 && buf.slice(0, 4).equals(PNG_SIGN)) return 'png';
  return null;
}

// 解码成 RGBA：{ width, height, data }
function decode(buf) {
  const kind = sniff(buf);
  if (kind === 'jpeg') {
    const raw = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
    return { width: raw.width, height: raw.height, data: Buffer.from(raw.data) };
  }
  if (kind === 'png') {
    const png = PNG.sync.read(buf);
    return { width: png.width, height: png.height, data: png.data };
  }
  throw new Error('不支持的图片格式（只处理 JPEG / PNG，头部: ' + buf.slice(0, 4).toString('hex') + '）');
}

// 单轴权重表：目标第 i 个像素覆盖源 [i*sw/dw, (i+1)*sw/dw)，按覆盖比例分摊
function axisWeights(srcLen, dstLen) {
  const table = [];
  const scale = srcLen / dstLen;
  for (let i = 0; i < dstLen; i++) {
    const start = i * scale;
    const end = Math.min(srcLen, start + scale);
    const idx = [];
    const w = [];
    let acc = 0;
    for (let s = Math.floor(start); s < Math.ceil(end); s++) {
      const s0 = Math.max(start, s);
      const s1 = Math.min(end, s + 1);
      const weight = s1 - s0;
      if (weight <= 0) continue;
      idx.push(s);
      w.push(weight);
      acc += weight;
    }
    if (!idx.length) {
      idx.push(Math.min(srcLen - 1, Math.floor(start)));
      w.push(1);
      acc = 1;
    }
    table.push({ idx, w: w.map((v) => v / acc) });
  }
  return table;
}

// 区域平均缩放（先横向再纵向，两次一维卷积），只做缩小；放大时退化成双线性近似
function resize(img, dstW, dstH) {
  const sw = img.width;
  const sh = img.height;
  const dw = Math.max(1, Math.round(dstW));
  const dh = Math.max(1, Math.round(dstH));
  if (dw === sw && dh === sh) return img;

  const src = img.data;
  const mid = Buffer.alloc(dw * sh * 4);
  const wx = axisWeights(sw, dw);
  for (let y = 0; y < sh; y++) {
    const rowOff = y * sw * 4;
    for (let x = 0; x < dw; x++) {
      const { idx, w } = wx[x];
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = 0; k < idx.length; k++) {
        const o = rowOff + idx[k] * 4;
        const ww = w[k];
        r += src[o] * ww;
        g += src[o + 1] * ww;
        b += src[o + 2] * ww;
        a += src[o + 3] * ww;
      }
      const o = (y * dw + x) * 4;
      mid[o] = r; mid[o + 1] = g; mid[o + 2] = b; mid[o + 3] = a;
    }
  }

  const out = Buffer.alloc(dw * dh * 4);
  const wy = axisWeights(sh, dh);
  for (let y = 0; y < dh; y++) {
    const { idx, w } = wy[y];
    for (let x = 0; x < dw; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = 0; k < idx.length; k++) {
        const o = (idx[k] * dw + x) * 4;
        const ww = w[k];
        r += mid[o] * ww;
        g += mid[o + 1] * ww;
        b += mid[o + 2] * ww;
        a += mid[o + 3] * ww;
      }
      const o = (y * dw + x) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
    }
  }
  return { width: dw, height: dh, data: out };
}

// 把白色文字层（RGBA，只有 alpha 有意义）按 alpha 混合到底图上
function drawWhiteText(dst, dw, dh, text, tx, ty) {
  if (!text || text.width <= 0 || text.height <= 0) return;
  const tw = text.width;
  const th = text.height;
  for (let y = 0; y < th; y++) {
    const by = ty + y;
    if (by < 0 || by >= dh) continue;
    for (let x = 0; x < tw; x++) {
      const bx = tx + x;
      if (bx < 0 || bx >= dw) continue;
      const a = text.data[(y * tw + x) * 4 + 3];
      if (!a) continue;
      const o = (by * dw + bx) * 4;
      if (a === 255) {
        dst[o] = 255; dst[o + 1] = 255; dst[o + 2] = 255;
      } else {
        const k = a / 255;
        const inv = 1 - k;
        dst[o] = Math.round(dst[o] * inv + 255 * k);
        dst[o + 1] = Math.round(dst[o + 1] * inv + 255 * k);
        dst[o + 2] = Math.round(dst[o + 2] * inv + 255 * k);
      }
      dst[o + 3] = 255;
    }
  }
}

function encodeJpeg(img, quality) {
  return jpeg.encode({ data: img.data, width: img.width, height: img.height }, quality || 80).data;
}

module.exports = { sniff, decode, resize, drawWhiteText, encodeJpeg };
