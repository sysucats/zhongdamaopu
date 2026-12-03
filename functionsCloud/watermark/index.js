// ============================================================
// watermark —— 把一行文字渲染成透明底白字 PNG（base64）
//
// 为什么要独立成云函数：
//   2026-12-03 在支付宝云实测，同一进程里只要 opentype.parse 过字体，
//   之后的 jimp 解码/编码就会卡死（60s 被平台砍，与字体大小、opentype 版本无关）。
//   photoProcess 需要 jimp 处理照片，所以把「字体解析 + 字形光栅化」隔离到本函数，
//   它只返回几 KB 的 PNG，photoProcess 拿到后直接 jimp 合成，不再碰 opentype。
//
// 入参：{ text: '猫谱@张三', fontSize: 39 }
// 出参：{ ok: true, png: '<base64>', width, height } 或 { ok: false, errMsg }
//
// 字体必须放在函数根目录（cpt 在 Windows 打包时用反斜杠，子目录会变成文件名）。
// ============================================================

const fs = require('fs')
const path = require('path')
const opentype = require('opentype.js')
const { PNG } = require('pngjs')

const SS = 3 // 超采样倍数，边缘更平滑
const EMOJI_RE = /[\u{1F000}-\u{1F2FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u200D]/u

let _font = null
let _emojiFont = null

function resolveAsset(name) {
  const flat = path.join(__dirname, name)
  if (fs.existsSync(flat)) return flat
  return path.join(__dirname, 'fonts', name)
}

function ensureFonts() {
  if (_font) return
  _font = opentype.parse(fs.readFileSync(resolveAsset('font.ttf')))
  const emojiPath = resolveAsset('NotoEmoji-VariableFont_wght.ttf')
  if (fs.existsSync(emojiPath)) {
    try { _emojiFont = opentype.parse(fs.readFileSync(emojiPath)) } catch (e) { _emojiFont = null }
  }
}

function flattenText(font, text, startX, size) {
  const contours = []
  let x = startX
  for (const ch of text) {
    let glyph = null
    try { glyph = font.charToGlyph(ch) } catch (e) { glyph = null }
    if (!glyph || glyph.index === 0) {
      x += font.getAdvanceWidth ? font.getAdvanceWidth(ch, size) : size * 0.5
      continue
    }
    const p = glyph.getPath(x, 0, size)
    let cur = null
    let px = 0
    let py = 0
    for (const cmd of p.commands) {
      if (cmd.type === 'M') {
        if (cur && cur.length > 2) contours.push(cur)
        cur = [[cmd.x, cmd.y]]
        px = cmd.x; py = cmd.y
      } else if (cmd.type === 'L') {
        if (cur) cur.push([cmd.x, cmd.y])
        px = cmd.x; py = cmd.y
      } else if (cmd.type === 'Q' || cmd.type === 'C') {
        const steps = cmd.type === 'Q' ? 8 : 12
        if (cur) {
          for (let i = 1; i <= steps; i++) {
            const t = i / steps
            const mt = 1 - t
            let bx
            let by
            if (cmd.type === 'Q') {
              bx = mt * mt * px + 2 * mt * t * cmd.x1 + t * t * cmd.x
              by = mt * mt * py + 2 * mt * t * cmd.y1 + t * t * cmd.y
            } else {
              bx = mt * mt * mt * px + 3 * mt * mt * t * cmd.x1 + 3 * mt * t * t * cmd.x2 + t * t * t * cmd.x
              by = mt * mt * mt * py + 3 * mt * mt * t * cmd.y1 + 3 * mt * t * t * cmd.y2 + t * t * t * cmd.y
            }
            cur.push([bx, by])
          }
        }
        px = cmd.x; py = cmd.y
      } else if (cmd.type === 'Z') {
        if (cur && cur.length > 2) contours.push(cur)
        cur = null
      }
    }
    if (cur && cur.length > 2) contours.push(cur)
    x += font.getAdvanceWidth(ch, size)
  }
  return { contours, endX: x }
}

// 扫描线填充（nonzero winding）+ 超采样下采样，直接写 PNG 的 RGBA
// 必须用 nonzero 而不是奇偶规则：中文字形里偏旁/笔画常有多段轮廓相互重叠，
// 奇偶规则会把重叠区当成「洞」挖掉，渲染出来是蜂窝状的斑块。
function rasterize(contours, width, height, offsetX, offsetY) {
  const mask = Buffer.alloc(width * height, 0)
  const xs = []
  const dirs = []
  for (let y = 0; y < height; y++) {
    const sy = y + 0.5 - offsetY
    xs.length = 0
    dirs.length = 0
    for (const c of contours) {
      for (let i = 0; i < c.length; i++) {
        const a = c[i]
        const b = c[(i + 1) % c.length]
        const y1 = a[1]
        const y2 = b[1]
        if (y1 === y2) continue
        if ((y1 <= sy && y2 > sy) || (y2 <= sy && y1 > sy)) {
          xs.push(a[0] + (sy - y1) * (b[0] - a[0]) / (y2 - y1))
          dirs.push(y2 > y1 ? 1 : -1)
        }
      }
    }
    if (xs.length < 2) continue
    // 按 x 排序（连带方向一起换）
    const idx = xs.map((_, i) => i).sort((m, n) => xs[m] - xs[n])
    let wind = 0
    for (let k = 0; k + 1 < idx.length; k++) {
      wind += dirs[idx[k]]
      if (wind === 0) continue
      const x0 = Math.max(0, Math.ceil(xs[idx[k]] + offsetX - 0.5))
      const x1 = Math.min(width - 1, Math.floor(xs[idx[k + 1]] + offsetX - 0.5))
      for (let x = x0; x <= x1; x++) mask[y * width + x] = 255
    }
  }
  return mask
}

function renderPng(text, fontSize) {
  ensureFonts()
  const size = Math.max(8, Math.round(fontSize)) * SS
  const mainFont = _font
  const emojiFont = _emojiFont || _font

  let x = 0
  const contours = []
  for (const ch of text) {
    const font = (EMOJI_RE.test(ch) && _emojiFont) ? emojiFont : mainFont
    const res = flattenText(font, ch, x, size)
    for (const c of res.contours) contours.push(c)
    x = res.endX
  }
  if (!contours.length) return { png: new PNG({ width: 1, height: 1 }), width: 1, height: 1 }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const c of contours) {
    for (const p of c) {
      if (p[0] < minX) minX = p[0]
      if (p[0] > maxX) maxX = p[0]
      if (p[1] < minY) minY = p[1]
      if (p[1] > maxY) maxY = p[1]
    }
  }
  const pad = 2 * SS
  const w = Math.max(1, Math.ceil(maxX - minX) + pad * 2)
  const h = Math.max(1, Math.ceil(maxY - minY) + pad * 2)
  const mask = rasterize(contours, w, h, -minX + pad, -minY + pad)

  const outW = Math.max(1, Math.round(w / SS))
  const outH = Math.max(1, Math.round(h / SS))
  const png = new PNG({ width: outW, height: outH })
  for (let y = 0; y < outH; y++) {
    for (let px = 0; px < outW; px++) {
      let sum = 0
      for (let dy = 0; dy < SS; dy++) {
        const sy = y * SS + dy
        if (sy >= h) continue
        for (let dx = 0; dx < SS; dx++) {
          const sx = px * SS + dx
          if (sx >= w) continue
          sum += mask[sy * w + sx]
        }
      }
      const idx = (y * outW + px) * 4
      png.data[idx] = 255
      png.data[idx + 1] = 255
      png.data[idx + 2] = 255
      png.data[idx + 3] = Math.round(sum / (SS * SS))
    }
  }
  return { png, width: outW, height: outH }
}

exports.main = async (event) => {
  const e = (event && typeof event === 'object') ? event : {}
  if (e.deploy_test === true || e.deploy_test === 'true') return 'v1.0'

  const text = String(e.text || '')
  if (!text) return JSON.stringify({ ok: false, errMsg: 'missing text' })

  try {
    const { png, width, height } = renderPng(text, Number(e.fontSize) || 30)
    const buf = PNG.sync.write(png)
    return JSON.stringify({ ok: true, width, height, png: buf.toString('base64') })
  } catch (err) {
    return JSON.stringify({ ok: false, errMsg: (err && err.message) || String(err) })
  }
}
