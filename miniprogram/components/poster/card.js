// 喵ID 卡的排版和绘制：600×900 的设计坐标，正面是照片和后脑勺，背面是脸、简介和评分。
// 纯绘制，不取数据、不下载；图片由 poster.js 加载好传进来。
import color from "./palette";
import { coatOf } from "../../utils/coats";
import { eyeColor, paintCoat } from "./coat";

const WIDTH = 600;
const HEIGHT = 900;
const FONT = '"PingFang SC", "Hiragino Sans GB", sans-serif';
const MONO = 'Menlo, monospace';

// canvas 用不了图标字体，这里是 Tabler 同名图标的路径（24×24），只含 M / L / C
const ICONS = {
  'photo': 'M15 8L15.01 8M3 6C3 4.34 4.34 3 6 3L18 3C19.66 3 21 4.34 21 6L21 18C21 19.66 19.66 21 18 21L6 21C4.34 21 3 19.66 3 18L3 6M3 16L8 11C8.93 10.11 10.07 10.11 11 11L16 16M14 14L15 13C15.93 12.11 17.07 12.11 18 13L21 16',
  'note': 'M13 20L20 13M13 20L13 14C13 13.45 13.45 13 14 13L20 13L20 6C20 4.9 19.1 4 18 4L6 4C4.9 4 4 4.9 4 6L4 18C4 19.1 4.9 20 6 20L13 20',
  'flame': 'M12 10.94C14.33 7.63 12.17 3.12 11 2C11 5.39 8.77 7.3 7.33 8.71C5.9 10.11 5 12 5 14.29C5 18 8.13 21 12 21C15.87 21 19 18 19 14.29C19 12.58 17.77 9.89 16.67 8.71C14.58 12.06 13.41 12.06 12 10.94',
  'user-heart': 'M8 7C8 9.21 9.79 11 12 11C14.21 11 16 9.21 16 7C16 4.79 14.21 3 12 3C9.79 3 8 4.79 8 7M6 21L6 19C6 16.79 7.79 15 10 15L10.5 15M18 22L21.35 18.72C21.77 18.31 22 17.76 22 17.18C22 16.6 21.77 16.05 21.35 15.65C20.49 14.8 19.1 14.79 18.23 15.64L18 15.86L17.78 15.64C16.91 14.79 15.52 14.79 14.65 15.63C14.24 16.04 14 16.59 14 17.17C14 17.75 14.23 18.3 14.64 18.7L18 22',
  'gender-male': 'M5 14C5 16.76 7.24 19 10 19C12.76 19 15 16.76 15 14C15 11.24 12.76 9 10 9C7.24 9 5 11.24 5 14M19 5L13.6 10.4M19 5L14 5M19 5L19 10',
  'gender-female': 'M7 9C7 11.76 9.24 14 12 14C14.76 14 17 11.76 17 9C17 6.24 14.76 4 12 4C9.24 4 7 6.24 7 9M12 14L12 21M9 18L15 18',
};

function icon(g, name, x, y, size, stroke, width = 2) {
  g.save();
  g.translate(x, y);
  g.scale(size / 24, size / 24);
  g.strokeStyle = stroke;
  g.lineWidth = width;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  for (const part of ICONS[name].match(/[MLC][^MLC]+/g)) {
    const n = part.slice(1).split(' ').map(Number);
    if (part[0] === 'M') g.moveTo(n[0], n[1]);
    else if (part[0] === 'L') g.lineTo(n[0], n[1]);
    else g.bezierCurveTo(...n);
  }
  g.stroke();
  g.restore();
}

function setFont(g, size, weight = 400, family = FONT) {
  g.font = `${weight} ${size}px ${family}`;
}

function text(g, value, x, y, size, options = {}) {
  setFont(g, size, options.weight, options.family);
  g.fillStyle = options.color;
  g.textAlign = options.align || 'left';
  g.textBaseline = 'alphabetic';
  g.fillText(value, x, y);
  return g.measureText(value).width;
}

// 按当前字体截断到 max 宽
function clip(g, value, max) {
  if (g.measureText(value).width <= max) return value;
  const chars = Array.from(value);
  while (chars.length && g.measureText(chars.join('') + '…').width > max) chars.pop();
  return chars.join('') + '…';
}

function clippedText(g, value, x, y, size, max, options) {
  setFont(g, size, options.weight);
  return text(g, clip(g, value, max), x, y, size, options);
}

// 名字太长时先缩小字号，缩到底还放不下再省略
function nameText(g, value, x, y, size, minSize, max, fill) {
  let s = size;
  setFont(g, s, 600);
  while (s > minSize && g.measureText(value).width > max) {
    s -= 2;
    setFont(g, s, 600);
  }
  return clippedText(g, value, x, y, s, max, { weight: 600, color: fill });
}

function paragraph(g, value, x, y, size, max, lineHeight, maxLines, fill) {
  setFont(g, size);
  const lines = [];
  let current = '';
  for (const char of Array.from(value)) {
    if (current && g.measureText(current + char).width > max && !'，。、！？；：'.includes(char)) {
      lines.push(current);
      current = '';
    }
    current += char;
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = clip(g, lines[maxLines - 1].replace(/[，。、！？；：]$/, '') + '…', max).replace(/…+$/, '…');
  }
  lines.forEach((row, i) => text(g, row, x, y + i * lineHeight, size, { color: fill }));
}

// 四角分别给半径：左上、右上、右下、左下
function roundRect(g, x, y, w, h, [tl, tr, br, bl]) {
  g.beginPath();
  g.moveTo(x + tl, y);
  g.arcTo(x + w, y, x + w, y + h, tr);
  g.arcTo(x + w, y + h, x, y + h, br);
  g.arcTo(x, y + h, x, y, bl);
  g.arcTo(x, y, x + w, y, tl);
  g.closePath();
}

// 头以外的区域：沿头顶轮廓从左到右，再从卡片上沿绕回来。
// 绝育的猫剪平一侧耳尖（公左母右，按猫自己的左右），正面看到的是后脑勺，左右和背面相反
function outsideHead(g, y, info, face) {
  const cut = info.sterilized && (info.gender === '公' || info.gender === '母');
  const cutLeft = cut && (info.gender === '公') !== face;
  const cutRight = cut && !cutLeft;
  const tip = y - 122;
  const ear = (mirror, flat) => {
    const X = x => (mirror ? WIDTH - x : x);
    const points = flat
      ? [[40, y + 6], [57, tip + 30, 16], [104, tip + 36, 16], [196, y - 24]]
      : [[40, y + 6], [68, tip - 8, 30], [196, y - 24]];
    if (mirror) points.reverse();
    points.forEach(([x, py, r], i) => {
      const next = points[i + 1];
      if (r) g.arcTo(X(x), py, X(next[0]), next[1], r);
      else g.lineTo(X(x), py);
    });
  };
  g.beginPath();
  g.moveTo(-2, y + 70);
  g.bezierCurveTo(2, y + 42, 18, y + 22, 40, y + 6);
  ear(false, cutLeft);
  g.bezierCurveTo(250, y - 40, 350, y - 40, 404, y - 24);
  ear(true, cutRight);
  g.bezierCurveTo(582, y + 22, 598, y + 42, 602, y + 70);
  g.lineTo(602, -2);
  g.lineTo(-2, -2);
  g.closePath();
}

// darkAt(x, y)：卡片后面这一点的毛是不是黑的
function infoCard(g, scale, y, h, look, no, darkAt) {
  g.save();
  g.shadowColor = color.shadow;
  g.shadowBlur = 26 * scale;
  g.shadowOffsetY = 6 * scale;
  g.fillStyle = look.plate;
  roundRect(g, 32, y, 536, h, [no ? 0 : 16, 16, 16, 16]);
  g.fill();
  g.restore();
  if (!no) return;
  // 编号签，和猫详情页名字上方那块同形
  setFont(g, 24, 700, MONO);
  const width = g.measureText(no).width + 64;
  // 签的边沿多半压在黑毛上用浅色，其余用深色，免得和毛糊在一起
  const right = 32 + width;
  const edge = [0.1, 0.3, 0.5, 0.7, 0.9].map(t => [32 + width * t, y - 42]).concat([[28, y - 28], [28, y - 8], [right + 4, y - 28], [right + 4, y - 8]]);
  const light = edge.filter(([x, py]) => darkAt(x, py)).length > edge.length / 2;
  const tab = look.tab || (light ? color.plate : color.text);
  const tabText = look.tabText || (light ? color.text : '#fff');
  g.fillStyle = tab;
  roundRect(g, 32, y - 40, width, 41, [12, 12, 0, 0]);
  g.fill();
  text(g, 'No.', 48, y - 11, 15, { weight: 600, color: tabText, family: MONO });
  text(g, no, 78, y - 11, 24, { weight: 700, color: tabText, family: MONO });
}

function genderIcon(g, info, look, x, y, size) {
  if (info.gender !== '公' && info.gender !== '母') return 0;
  const male = info.gender === '公';
  const stroke = info.star ? (male ? color.maleOnDark : color.femaleOnDark) : (male ? color.male : color.female);
  icon(g, male ? 'gender-male' : 'gender-female', x, y, size, stroke, 2.4);
  return size;
}

function statusTagWidth(g, value) {
  setFont(g, 18, 500);
  return g.measureText(value).width + 24;
}

// 状态标签，baseline 和同一行文字对齐
function statusTag(g, value, look, x, baseline) {
  g.fillStyle = look.tagBg;
  roundRect(g, x, baseline - 22, statusTagWidth(g, value), 30, [15, 15, 15, 15]);
  g.fill();
  text(g, value, x + 12, baseline - 1, 18, { weight: 500, color: look.tagText });
}

// 裁成正圆的小程序码，深色卡上也有白底
function codeImage(g, image, x, y, r) {
  g.save();
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.closePath();
  g.fillStyle = '#fff';
  g.fill();
  g.clip();
  const size = r * 2 * 0.96;
  g.drawImage(image, x - size / 2, y - size / 2, size, size);
  g.restore();
}

function drawFront(g, scale, info, look, photo, code) {
  const headY = 596;
  const cardY = 676;
  g.save();
  // 后脑勺：花纹和背面那张脸左右互换
  g.translate(WIDTH, 0);
  g.scale(-1, 1);
  const darkAt = paintCoat(g, info, info.seed, headY, [32, cardY - headY, 568, 868 - headY]);
  g.restore();

  g.save();
  outsideHead(g, headY, info, false);
  g.clip();
  const areaH = 668;
  const k = Math.max(WIDTH / photo.width, areaH / photo.height);
  const w = photo.width * k;
  const h = photo.height * k;
  g.drawImage(photo, (WIDTH - w) / 2, (areaH - h) / 2, w, h);
  g.restore();

  if (info.credit) {
    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.55)';
    g.shadowBlur = 8 * scale;
    clippedText(g, info.credit, WIDTH - 26, 40, 16, 400, { weight: 500, color: '#fff', align: 'right' });
    g.restore();
  }

  infoCard(g, scale, cardY, 192, look, info.no, (x, y) => darkAt(WIDTH - x, y));
  const nameW = nameText(g, info.name, 58, cardY + 78, 62, 36, 312, look.text);
  genderIcon(g, info, look, 58 + nameW + 14, cardY + 34, 40);
  // 状态标签接在花色、地点后面，先给它留出宽度
  const tagW = info.tag ? statusTagWidth(g, info.tag) + 14 : 0;
  const factsW = clippedText(g, info.facts, 60, cardY + 118, 21, 360 - tagW, { weight: 500, color: look.text });
  if (info.tag) statusTag(g, info.tag, look, 60 + factsW + 14, cardY + 118);
  clippedText(g, info.trait, 60, cardY + 152, 20, 360, { color: look.sub });
  codeImage(g, code, 500, cardY + 82, 54);
  text(g, info.appName, 500, cardY + 162, 15, { weight: 500, color: look.sub, align: 'center' });
}

function drawFace(g, info, coat, y, whole) {
  for (const s of [-1, 1]) {
    // 粉色内耳
    const p = [[300 + s * 212, y - 78], [300 + s * 132, y - 20], [300 + s * 202, y - 2]];
    const mid = [(p[0][0] + p[2][0]) / 2, (p[0][1] + p[2][1]) / 2];
    g.fillStyle = '#f4a7a0';
    g.beginPath();
    g.moveTo(...mid);
    g.arcTo(...p[0], ...p[1], 13);
    g.arcTo(...p[1], ...p[2], 9);
    g.arcTo(...p[2], ...mid, 9);
    g.closePath();
    g.fill();

    // 眼睛：外圈、虹膜、瞳孔、高光（两只眼高光同侧，像同一个光源）
    const x = 300 + s * 104;
    const ey = y + 82;
    [[49, 41, s * -0.22, '#221a18'], [41, 33, s * -0.22, eyeColor(info, info.seed)], [20, 29, 0, '#17110f']].forEach(([rx, ry, turn, fill]) => {
      g.fillStyle = fill;
      g.beginPath();
      g.ellipse(x, ey, rx, ry, turn, 0, Math.PI * 2);
      g.fill();
    });
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(x + 6, ey - 13, 7.5, 0, Math.PI * 2);
    g.fill();
  }
  if (!whole) return;
  g.fillStyle = '#d98a86';
  g.beginPath();
  g.moveTo(278, y + 146);
  g.quadraticCurveTo(300, y + 138, 322, y + 146);
  g.quadraticCurveTo(318, y + 162, 300, y + 170);
  g.quadraticCurveTo(282, y + 162, 278, y + 146);
  g.fill();
  g.strokeStyle = coat.dark ? '#d9cfc4' : '#221a18';
  g.lineWidth = 5;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(300, y + 172);
  g.quadraticCurveTo(298, y + 200, 264, y + 196);
  g.moveTo(300, y + 172);
  g.quadraticCurveTo(302, y + 200, 336, y + 196);
  g.stroke();
}

function drawRadar(g, rating, accent, cardY) {
  const cx = 300;
  const cy = cardY + 306;
  const radius = 102;
  const point = (i, v) => {
    const t = -Math.PI / 2 + i * Math.PI * 0.4;
    return [cx + Math.cos(t) * radius * v, cy + Math.sin(t) * radius * v];
  };
  const polygon = values => {
    g.beginPath();
    values.forEach((v, i) => (i ? g.lineTo(...point(i, v)) : g.moveTo(...point(i, v))));
    g.closePath();
  };
  g.fillStyle = color.radarBg;
  polygon([1, 1, 1, 1, 1]);
  g.fill();
  g.strokeStyle = color.radarLine;
  g.lineWidth = 1.2;
  [0.4, 0.6, 0.8].forEach(v => {
    polygon([v, v, v, v, v]);
    g.stroke();
  });
  g.save();
  g.fillStyle = accent;
  g.globalAlpha = 0.88;
  polygon(rating.list.map(item => item.score / 5));
  g.fill();
  g.restore();
  text(g, rating.avg, cx, cy + 12, 34, { weight: 600, color: '#fff', align: 'center' });

  rating.list.forEach((item, i) => {
    const [x, y] = point(i, 1.2);
    const label = item.name + ' ';
    const score = item.score.toFixed(1);
    setFont(g, 19);
    const labelW = g.measureText(label).width;
    setFont(g, 19, 600);
    const total = labelW + g.measureText(score).width;
    const start = i === 0 ? x - total / 2 : (i < 3 ? x - 8 : x + 8 - total);
    const baseline = y + [-4, 6, 20, 20, 6][i];
    text(g, label, start, baseline, 19, { color: color.sub });
    text(g, score, start + labelW, baseline, 19, { weight: 600, color: color.text });
  });
}

function drawBack(g, scale, info, look) {
  const coat = coatOf(info.colour);
  const rating = info.star ? null : info.rating;
  const headY = rating ? 186 : 232;
  const cardY = rating ? 350 : 590;
  const darkAt = paintCoat(g, info, info.seed, headY, [32, cardY - headY, 568, 868 - headY], true);
  g.save();
  outsideHead(g, headY, info, true);
  g.clip();
  g.fillStyle = coat.bg;
  g.fillRect(0, 0, WIDTH, HEIGHT);
  g.restore();
  drawFace(g, info, coat, headY, !rating);

  infoCard(g, scale, cardY, 868 - cardY, look, info.no, darkAt);
  const nameW = nameText(g, info.name, 60, cardY + 66, 42, 30, 250, look.text);
  const iconW = genderIcon(g, info, look, 60 + nameW + 12, cardY + 36, 30);
  const factsX = 60 + nameW + (iconW ? iconW + 26 : 18);
  // 名字长时地方不够：先缩小字号，再去掉地点（正面有），让状态写得全
  let facts = [info.facts, ...info.states].join('　');
  let factsSize = 19;
  const overflow = () => {
    setFont(g, factsSize, 500);
    return g.measureText(facts).width > 540 - factsX;
  };
  while (factsSize > 16 && overflow()) factsSize--;
  if (overflow()) facts = [info.colour, ...info.states].filter(Boolean).join('　');
  clippedText(g, facts, factsX, cardY + 64, factsSize, 540 - factsX, { weight: 500, color: look.sub });
  if (rating) {
    paragraph(g, info.intro, 60, cardY + 108, 20, 480, 32, 2, look.text);
    drawRadar(g, rating, coat.accent, cardY);
  } else {
    paragraph(g, info.intro, 60, cardY + 112, 22, 480, 36, 3, look.text);
  }

  // 照片、便利贴、粉丝、热度，图标和猫详情页一致，四项均分整行
  const baseline = rating ? cardY + 487 : 839;
  const stats = [['photo', info.photos], ['note', info.notes], ['user-heart', info.fans], ['flame', info.heat]]
    .map(([name, value]) => [name, Number(value || 0).toLocaleString('en-US')]);
  setFont(g, 24, 600);
  const widths = stats.map(([, value]) => 32 + g.measureText(value).width);
  const gap = (480 - widths.reduce((a, b) => a + b, 0)) / 3;
  let x = 60;
  stats.forEach(([name, value], i) => {
    icon(g, name, x, baseline - 20, 24, look.sub);
    text(g, value, x + 32, baseline, 24, { weight: 600, color: look.text });
    x += widths[i] + gap;
  });
}

// 在已设好像素尺寸的 canvas 上画一面。info 见 poster.js 的 buildInfo；背面用不到 photo、code
function drawCard(canvas, side, info, images = {}) {
  const g = canvas.getContext('2d');
  const scale = canvas.width / WIDTH;
  const look = info.star
    ? { plate: color.starPlate, text: color.starText, sub: color.starSub, tab: color.starPlate, tabText: color.starText, tagBg: color.starTagBg, tagText: color.starText }
    : {
      plate: color.plate,
      text: color.text,
      sub: color.sub,
      tagBg: color.seekBg,
      tagText: color.seekText,
    };
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, WIDTH, HEIGHT);
  g.save();
  roundRect(g, 0, 0, WIDTH, HEIGHT, [28, 28, 28, 28]);
  g.clip();
  if (side === 'front') drawFront(g, scale, info, look, images.photo, images.code);
  else drawBack(g, scale, info, look);
  g.restore();
}

export { drawCard, WIDTH, HEIGHT };
