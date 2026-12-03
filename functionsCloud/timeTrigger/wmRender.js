// ============================================================
// 水印文字渲染：opentype.js 展平字形轮廓 + 扫描线填充，输出透明底白字位图
//
// 历史：这块代码原本独立成 watermark 云函数，理由是「opentype.parse 过字体后，
// 同进程的 jimp 解码会卡死」。后来定位到真凶是 jimp 本身在 Node 18.18.2 上
// Jimp.read() 就会同步阻塞（见 imageOps.js 头部说明），跟 opentype 无关。
// photoProcess 改用 jpeg-js 后实测两者可以共存，于是合并回 timeTrigger，
// 省掉一次函数调用、一次 base64 往返、以及一份 9MB 字体的重复部署。
//
// 字体必须放在函数根目录：cpt 1.2.4 在 Windows 打包 zip 时用反斜杠当分隔符，
// 子目录 fonts/ 会变成文件名「fonts\font.ttf」，云端没有该目录。
// ============================================================

const fs = require('fs');
const path = require('path');
const opentype = require('opentype.js');

const SS = 3; // 超采样倍数，边缘更平滑
const EMOJI_RE = /[\u{1F000}-\u{1F2FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u200D]/u;

let _font = null;
let _emojiFont = null;

function resolveAsset(name) {
  const flat = path.join(__dirname, name);
  if (fs.existsSync(flat)) return flat;
  return path.join(__dirname, 'fonts', name);
}

function ensureFonts() {
  if (_font) return;
  const mainPath = resolveAsset('font.ttf');
  if (!fs.existsSync(mainPath)) throw new Error('字体文件不存在: ' + mainPath);
  _font = opentype.parse(fs.readFileSync(mainPath));
  const emojiPath = resolveAsset('NotoEmoji-VariableFont_wght.ttf');
  if (fs.existsSync(emojiPath)) {
    try { _emojiFont = opentype.parse(fs.readFileSync(emojiPath)) } catch (e) { _emojiFont = null }
  }
}

// 把一段文字的字形轮廓展平成折线（贝塞尔按固定步数离散）
function flattenText(font, text, startX, size) {
  const contours = [];
  let x = startX;
  for (const ch of text) {
    let glyph = null;
    try { glyph = font.charToGlyph(ch) } catch (e) { glyph = null }
    if (!glyph || glyph.index === 0) {
      x += font.getAdvanceWidth ? font.getAdvanceWidth(ch, size) : size * 0.5;
      continue;
    }
    const p = glyph.getPath(x, 0, size);
    let cur = null;
    let px = 0;
    let py = 0;
    for (const cmd of p.commands) {
      if (cmd.type === 'M') {
        if (cur && cur.length > 2) contours.push(cur);
        cur = [[cmd.x, cmd.y]];
        px = cmd.x; py = cmd.y;
      } else if (cmd.type === 'L') {
        if (cur) cur.push([cmd.x, cmd.y]);
        px = cmd.x; py = cmd.y;
      } else if (cmd.type === 'Q' || cmd.type === 'C') {
        const steps = cmd.type === 'Q' ? 8 : 12;
        if (cur) {
          for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const mt = 1 - t;
            let bx;
            let by;
            if (cmd.type === 'Q') {
              bx = mt * mt * px + 2 * mt * t * cmd.x1 + t * t * cmd.x;
              by = mt * mt * py + 2 * mt * t * cmd.y1 + t * t * cmd.y;
            } else {
              bx = mt * mt * mt * px + 3 * mt * mt * t * cmd.x1 + 3 * mt * t * t * cmd.x2 + t * t * t * cmd.x;
              by = mt * mt * mt * py + 3 * mt * mt * t * cmd.y1 + 3 * mt * t * t * cmd.y2 + t * t * t * cmd.y;
            }
            cur.push([bx, by]);
          }
        }
        px = cmd.x; py = cmd.y;
      } else if (cmd.type === 'Z') {
        if (cur && cur.length > 2) contours.push(cur);
        cur = null;
      }
    }
    if (cur && cur.length > 2) contours.push(cur);
    x += font.getAdvanceWidth(ch, size);
  }
  return { contours, endX: x };
}

// 扫描线填充 + 超采样下采样，写单通道 mask
// 必须用 nonzero winding 而不是奇偶规则：中文字形里偏旁/笔画常有多段轮廓重叠，
// 奇偶规则会把重叠区当成「洞」挖掉，渲染出来是蜂窝状斑块。
function rasterize(contours, width, height, offsetX, offsetY) {
  const mask = Buffer.alloc(width * height, 0);
  const xs = [];
  const dirs = [];
  for (let y = 0; y < height; y++) {
    const sy = y + 0.5 - offsetY;
    xs.length = 0;
    dirs.length = 0;
    for (const c of contours) {
      for (let i = 0; i < c.length; i++) {
        const a = c[i];
        const b = c[(i + 1) % c.length];
        const y1 = a[1];
        const y2 = b[1];
        if (y1 === y2) continue;
        if ((y1 <= sy && y2 > sy) || (y2 <= sy && y1 > sy)) {
          xs.push(a[0] + (sy - y1) * (b[0] - a[0]) / (y2 - y1));
          dirs.push(y2 > y1 ? 1 : -1);
        }
      }
    }
    if (xs.length < 2) continue;
    const idx = xs.map((_, i) => i).sort((m, n) => xs[m] - xs[n]);
    let wind = 0;
    for (let k = 0; k + 1 < idx.length; k++) {
      wind += dirs[idx[k]];
      if (wind === 0) continue;
      const x0 = Math.max(0, Math.ceil(xs[idx[k]] + offsetX - 0.5));
      const x1 = Math.min(width - 1, Math.floor(xs[idx[k + 1]] + offsetX - 0.5));
      for (let x = x0; x <= x1; x++) mask[y * width + x] = 255;
    }
  }
  return mask;
}

// 渲染一行文字，返回 { width, height, data }（RGBA，白色 + alpha 抗锯齿）
// 空文本返回 0x0，调用方按「无水印」处理
function renderTextBitmap(text, fontSize) {
  if (!text) return { width: 0, height: 0, data: Buffer.alloc(0) };
  ensureFonts();

  const size = Math.max(8, Math.round(fontSize)) * SS;
  const emojiFont = _emojiFont || _font;

  let x = 0;
  const contours = [];
  for (const ch of text) {
    const font = (EMOJI_RE.test(ch) && _emojiFont) ? emojiFont : _font;
    const res = flattenText(font, ch, x, size);
    for (const c of res.contours) contours.push(c);
    x = res.endX;
  }
  if (!contours.length) return { width: 0, height: 0, data: Buffer.alloc(0) };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of contours) {
    for (const p of c) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  const pad = 2 * SS;
  const w = Math.max(1, Math.ceil(maxX - minX) + pad * 2);
  const h = Math.max(1, Math.ceil(maxY - minY) + pad * 2);
  const mask = rasterize(contours, w, h, -minX + pad, -minY + pad);

  const outW = Math.max(1, Math.round(w / SS));
  const outH = Math.max(1, Math.round(h / SS));
  const data = Buffer.alloc(outW * outH * 4);
  const denom = SS * SS;
  for (let y = 0; y < outH; y++) {
    for (let px = 0; px < outW; px++) {
      let sum = 0;
      for (let dy = 0; dy < SS; dy++) {
        const sy = y * SS + dy;
        if (sy >= h) continue;
        const rowOff = sy * w;
        for (let dx = 0; dx < SS; dx++) {
          const sx = px * SS + dx;
          if (sx >= w) continue;
          sum += mask[rowOff + sx];
        }
      }
      const idx = (y * outW + px) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(sum / denom);
    }
  }
  return { width: outW, height: outH, data };
}

module.exports = { renderTextBitmap };
