// 生成猫谱侦探固定分享封面（500x400 PNG，无答案信息）：黄底 + 黑猫侦探剪影 + 放大镜
const fs = require('fs')
const path = require('path')
const { PNG } = require('pngjs')

const W = 500
const H = 400
const png = new PNG({ width: W, height: H })

function setPx(x, y, r, g, b, a = 1) {
  x = Math.round(x); y = Math.round(y)
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  png.data[i] = Math.round(png.data[i] * (1 - a) + r * a)
  png.data[i + 1] = Math.round(png.data[i + 1] * (1 - a) + g * a)
  png.data[i + 2] = Math.round(png.data[i + 2] * (1 - a) + b * a)
  png.data[i + 3] = 255
}
function circle(cx, cy, rad, color) {
  for (let y = Math.floor(cy - rad); y <= cy + rad; y++) {
    for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
      const d = Math.hypot(x - cx, y - cy)
      if (d <= rad) setPx(x, y, ...color, Math.min(1, rad - d + 1))
    }
  }
}
function ring(cx, cy, rad, thick, color) {
  for (let y = Math.floor(cy - rad); y <= cy + rad; y++) {
    for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
      const d = Math.abs(Math.hypot(x - cx, y - cy) - rad)
      if (d <= thick / 2) setPx(x, y, ...color, Math.min(1, thick / 2 - d + 1))
    }
  }
}
function rrect(x, y, w, h, rad, color) {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const dx = Math.min(xx - (x + rad), (x + w - rad) - xx)
      const dy = Math.min(yy - (y + rad), (y + h - rad) - yy)
      if (dx > 0 && dy > 0 && Math.hypot(dx, dy) > rad) continue
      setPx(xx, yy, ...color, 1)
    }
  }
}
function triangle(a, b, c, color) {
  const minX = Math.floor(Math.min(a[0], b[0], c[0]))
  const maxX = Math.ceil(Math.max(a[0], b[0], c[0]))
  const minY = Math.floor(Math.min(a[1], b[1], c[1]))
  const maxY = Math.ceil(Math.max(a[1], b[1], c[1]))
  const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const p = [x, y]
      const d1 = sign(p, a, b)
      const d2 = sign(p, b, c)
      const d3 = sign(p, c, a)
      const neg = d1 < 0 || d2 < 0 || d3 < 0
      const pos = d1 > 0 || d2 > 0 || d3 > 0
      if (!(neg && pos)) setPx(x, y, ...color, 1)
    }
  }
}
function line(x0, y0, x1, y1, thick, color) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    circle(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thick / 2, color)
  }
}

// 背景：奶油黄渐变 + 边缘圆点
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const t = (x + y) / (W + H)
    setPx(x, y, 255, 246 - t * 26, 200 - t * 55, 1)
  }
}
circle(250, 205, 168, [255, 209, 1])
ring(250, 205, 168, 8, [27, 27, 27])
for (const [x, y, r] of [[70, 76, 10], [430, 80, 12], [90, 330, 8], [424, 322, 9], [250, 36, 7]]) {
  circle(x, y, r, [27, 27, 27])
}

const ink = [27, 27, 27]
// 猫耳 + 头
triangle([170, 160], [160, 82], [222, 132], ink)
triangle([330, 160], [342, 82], [278, 132], ink)
rrect(166, 128, 168, 150, 58, ink)
// 侦探帽
triangle([170, 146], [250, 92], [330, 146], [255, 209, 1])
rrect(162, 136, 176, 22, 10, [255, 209, 1])
line(170, 148, 330, 148, 8, ink)
// 眼睛
circle(212, 198, 20, [255, 255, 255])
circle(218, 202, 8, ink)
line(258, 198, 282, 186, 9, [255, 255, 255])
line(258, 198, 282, 210, 9, [255, 255, 255])
// 胡须
line(180, 222, 132, 214, 5, [255, 255, 255])
line(180, 236, 130, 244, 5, [255, 255, 255])
// 放大镜
ring(352, 248, 54, 14, ink)
circle(352, 248, 42, [223, 243, 255])
ring(352, 248, 42, 8, ink)
line(392, 290, 442, 340, 20, ink)
// 底部装饰爪印
for (const [x, y] of [[92, 370], [140, 378], [200, 372], [300, 374], [360, 368], [416, 376]]) {
  circle(x, y, 9, [27, 27, 27])
}

const out = path.join(__dirname, '..', 'miniprogram/pages/public/images/game/detective-share.png')
fs.writeFileSync(out, PNG.sync.write(png))
console.log('written', out, fs.statSync(out).size)
