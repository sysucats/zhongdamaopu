// 喵ID 卡的毛色：花色决定画法，数据库 ID 决定这一只的色块、条纹和眼睛颜色。同一只猫每次画出来都一样，改编号也不变。
//
// 颜色和画法来自花色表 utils/coats.js。卡片大，色块和条纹由一根根短毛铺出来，边缘是毛茸茸的。
//
// 随机数的取用顺序就是「长相」：调整画法时别打乱已有花色里 v() 的次序，否则所有猫会换脸。
import { BLACK, WHITE, coatOf } from "../../utils/coats";

const WIDTH = 600;
const TOP = -170;     // 毛色从耳尖上方开始画（y 以头顶为 0）
const BOTTOM = 840;

const EYES = ['#e8b93f', '#a9bf55', '#d8952f', '#86b89c'];

// 字符串 → 固定的随机数序列（FNV-1a + mulberry32）
function seeded(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 二维平滑噪声，返回 -1 ~ 1
function smoothNoise(rand) {
  const perm = [];
  const value = [];
  for (let i = 0; i < 256; i++) {
    perm[i] = i;
    value[i] = rand() * 2 - 1;
  }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = perm[i];
    perm[i] = perm[j];
    perm[j] = t;
  }
  const at = (x, y) => value[perm[(perm[x & 255] + y) & 255]];
  return (x, y) => {
    const X = Math.floor(x);
    const Y = Math.floor(y);
    let u = x - X;
    let w = y - Y;
    u = u * u * (3 - 2 * u);
    w = w * w * (3 - 2 * w);
    const top = at(X, Y) + (at(X + 1, Y) - at(X, Y)) * u;
    const bottom = at(X, Y + 1) + (at(X + 1, Y + 1) - at(X, Y + 1)) * u;
    return top + (bottom - top) * w;
  };
}

function eyeColor(cat, seed) {
  return coatOf(cat.colour).eye || EYES[Math.floor(seeded(seed + 'eye')() * EYES.length)];
}

// 一组短毛合成几条长路径填充，不逐像素算，手机上也快。hairs 是 [x, y, 倾斜, ...]，
// widest 是最宽处离中心多远（-1 毛根 ~ 1 毛尖）
function drawHairs(g, hairs, color, length, width, widest) {
  g.fillStyle = color;
  g.beginPath();
  for (let i = 0; i < hairs.length; i += 3) {
    // 一条路径太长填充会变慢，分段填
    if (i && i % 1200 === 0) {
      g.fill();
      g.beginPath();
    }
    const x = hairs[i];
    const y = hairs[i + 1];
    const lean = hairs[i + 2] * length;
    g.moveTo(x - lean, y - length);
    g.lineTo(x + width, y + length * widest);
    g.lineTo(x + lean, y + length);
    g.lineTo(x - width, y + length * widest);
    g.closePath();
  }
  g.fill();
}

// 按 dx × dy 的密度逐根走一遍毛的位置，越靠两侧越往外撇；信息卡挡住的跳过
function eachHair(noise, hidden, dx, dy, visit) {
  for (let y0 = TOP; y0 < 700; y0 += dy) {
    for (let x0 = -4; x0 < WIDTH + 8; x0 += dx) {
      const x = x0 + noise(x0 * 0.7, y0 * 0.31) * 3;
      const y = y0 + noise(x0 * 0.9 + 40, y0 * 0.23) * 7;
      if (hidden && x > hidden[0] + 24 && x < hidden[2] - 24 && y > hidden[1] + 30 && y < hidden[3] - 30) continue;
      visit(x, y, Math.tan((x - 300) * 0.0014));
    }
  }
}

function isDark(color) {
  return color === BLACK || color === '#3a3433';
}

// 颜色调亮（amount > 0，往白靠）或调暗（amount < 0）
function shade(hex, amount) {
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${channels.map(c => Math.round(amount > 0 ? c + (255 - c) * amount : c * (1 + amount))).join(', ')})`;
}

// 这只猫的花纹：一层层图形，后面的盖住前面的。
// inside(x, y) 判断点在不在图形里；fine 是条纹这类细的图形，用短一点的毛，边缘少起伏
function patternOf(coat, rand, face) {
  const { pattern, patches } = coat;
  const v = (a, b) => a + rand() * (b - a);
  const shapes = [];
  let within = null;   // 限定后续图形只画在这个范围里
  const add = (color, inside, fine) => {
    const area = within;
    shapes.push({ color, fine, inside: area ? (x, y) => area(x, y) && inside(x, y) : inside });
  };
  const oval = (cx, cy, rx, ry, turn = 0) => {
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    return (x, y) => {
      const a = ((x - cx) * cos + (y - cy) * sin) / rx;
      const b = ((y - cy) * cos - (x - cx) * sin) / ry;
      return a * a + b * b < 1;
    };
  };
  // 条纹：往末端稍微收细
  const stripe = (x, y, x2, y2, width, color) => {
    const dx = x2 - x;
    const dy = y2 - y;
    const square = dx * dx + dy * dy;
    add(color, (px, py) => {
      const t = Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / square));
      const radius = width / 2 + 1 - 4 * t;
      return (px - x - dx * t) ** 2 + (py - y - dy * t) ** 2 < radius * radius;
    }, true);
  };
  // 额头条纹：几道竖纹，或虎斑猫常见的 M 字
  const crown = (color, center = 300) => {
    const width = v(20, 30);
    if (rand() < 0.4) {
      const w = v(62, 84);
      const low = v(14, 34);
      const top = v(-70, -50);
      for (const s of [-1, 1]) {
        stripe(center + s * w, top, center + s * w * 0.62, low, width, color);
        stripe(center + s * w * 0.62, low, center, low - 34, width - 4, color);
      }
      stripe(center, -80, center, low - 44, width - 4, color);
      return;
    }
    const count = rand() < 0.7 ? 3 : 4;
    const gap = v(46, 64);
    const length = v(34, 58);
    const tilt = v(-12, 12);
    for (let i = 0; i < count; i++) {
      const q = i - (count - 1) / 2;
      stripe(center + q * gap, -70, center + q * gap + tilt + q * 4, length - Math.abs(q) * v(14, 24) - 20, width, color);
    }
  };
  // 两侧的横条纹：鱼骨纹（细而密）/ 宽纹（粗而疏）/ 断纹（一道断成两截）
  const sides = color => {
    const kind = rand();
    const wide = kind > 0.55 && kind < 0.78;
    const broken = kind >= 0.78;
    const gap = wide ? v(98, 118) : v(58, 84);
    const width = wide ? v(38, 50) : v(18, 27);
    const start = v(56, 84);
    for (const right of [0, 1]) {
      const at = x => (right ? WIDTH - x : x);
      for (let i = 0; i < 10; i++) {
        const y = start + i * gap + right * v(-14, 14);
        const length = v(44, 78) + (wide ? 10 : 0);
        if (broken) {
          stripe(at(-10), y + 8, at(length * 0.3), y + 3, width, color);
          stripe(at(length * 0.3 + 40), y - 2, at(length + 34), y - 8, width - 2, color);
        } else {
          stripe(at(-10), y + 8, at(length), y - 6, width, color);
        }
      }
    }
  };
  // 眼尾往脸侧拉的一道
  const eyeliner = color => {
    const drop = v(6, 34);
    for (const s of [-1, 1]) stripe(300 + s * 150, 86, 300 + s * v(214, 236), 86 + drop, 15, color);
  };
  // 嘴和下巴毛色浅一圈
  const muzzle = color => add(color, oval(300, v(188, 200), v(70, 94), v(42, 56)));

  // 带白的猫：白从肚子、下巴往上长，长到哪儿决定脸上剩多少颜色。返回有颜色的范围
  const colored = layout => {
    const all = () => true;
    if (layout === 'muzzle') {
      // 整张脸有颜色，只有嘴、胸口白，有的鼻梁上再多一道细白
      const mouth = oval(300 + v(-8, 8), v(188, 200), v(72, 94), v(46, 58));
      const bib = v(236, 268);
      const line = rand() < 0.4 ? v(9, 17) : 0;
      const top = v(-10, 60);
      if (!face) return all;
      return (x, y) => !mouth(x, y) && Math.abs(x - 300) > (y - bib) * 1.5
        && !(y > top && y < 180 && Math.abs(x - 300) < line * (0.4 + (y - top) / 160));
    }
    if (layout === 'tuxedo' || layout === 'blaze') {
      // 倒 V：tuxedo 尖停在鼻梁到额头，两颊都有颜色；blaze 白得更多，常冲过头顶，有的偏向一边
      const tuxedo = layout === 'tuxedo';
      const x = 300 + (tuxedo || rand() < 0.7 ? v(-18, 18) : v(34, 62) * (rand() < 0.5 ? -1 : 1));
      const peak = tuxedo ? v(-6, 84) : (rand() < 0.65 ? v(-150, -90) : v(-16, 14));
      const curve = tuxedo ? v(56, 84) : v(48, 76);
      const left = tuxedo ? v(205, 290) : v(118, 178);
      const right = tuxedo ? v(205, 290) : v(118, 178);
      // 后脑勺看不到停在脸上的白
      if (!face && peak > -40) return all;
      return (px, py) => {
        const u = Math.abs(px - x);
        const drop = px < x ? left : right;
        return py < peak + (drop - peak) * (1 - Math.exp(-u / curve)) - Math.max(0, u - 170) * 0.2;
      };
    }
    if (layout === 'cap') {
      const x = v(210, 390);
      return oval(x < 300 ? x - 60 : x + 60, -80, v(270, 380), v(108, 154), v(-0.12, 0.12));
    }
    // 颜色从两只耳朵往下盖：split 两边都盖过眼睛 / patch 一边大一边只到耳朵 / ears 都只到耳朵，有的头顶多一撮
    const center = 300 + v(-26, 26);
    const gap = v(12, 58);
    const big = rand() < 0.5 ? 0 : 1;
    const parts = [0, 1].map(i => {
      const small = layout === 'ears' || (layout === 'patch' && i !== big);
      return small ? [v(158, 200), v(26, 58)] : [(i ? WIDTH - center : center) - gap, v(112, 215)];
    });
    const tuft = layout === 'ears' && rand() < 0.6 && [300 + v(-24, 24), v(46, 66), v(14, 44)];
    return (x, y) => {
      if (tuft) {
        const u = Math.abs(x - tuft[0]) / tuft[1];
        if (u < 1 && y < -30 + (tuft[2] + 30) * 0.75 * Math.sqrt(1 - u * u)) return true;
      }
      const [inner, depth] = parts[x < 300 ? 0 : 1];
      // u：从脸侧 0 到内沿 1，内沿收成圆角
      const u = (x < 300 ? x : WIDTH - x) / inner;
      if (u >= 1) return false;
      const drop = u < 0.4 ? 1 - (0.4 - u) * 0.3 : Math.sqrt(1 - ((u - 0.4) / 0.6) ** 2.6);
      return y < -46 + (depth + 46) * drop;
    };
  };

  if (coat.layouts) {
    const total = Object.values(coat.layouts).reduce((sum, n) => sum + n, 0);
    let left = rand() * total;
    const layout = Object.keys(coat.layouts).find(key => (left -= coat.layouts[key]) < 0);
    const [first, second] = rand() < 0.5 ? patches : [patches[1], patches[0]];
    const region = colored(layout);
    within = region;
    add(first, () => true);
    if (first !== second) {
      // 三花：左右各一种颜色，交界不一定在正中
      // ears 往一边偏开，头顶那撮就只有一种颜色；其余的交界落在中间的白上
      const border = 300 + (layout === 'ears' ? (rand() < 0.5 ? -110 : 110) : (layout === 'tuxedo' ? v(-34, 34) : 0));
      const phase = v(0, 6);
      add(second, (x, y) => x > border + Math.sin(y / 34 + phase) * 12);
    }
    if (coat.stripe) {
      crown(coat.stripe, 300 + v(-24, 24));
      sides(coat.stripe);
      if (layout !== 'ears' && layout !== 'cap') eyeliner(coat.stripe);
    }
    within = null;
    if (coat.ears) {
      for (const ear of [77, 523]) add(coat.ears[0], oval(ear, -100, 78, v(66, 84)));
    }
    // 嘴边一小块，像小胡子
    const side = rand() < 0.5 ? -1 : 1;
    if (face && !coat.ears && layout !== 'tuxedo' && layout !== 'muzzle' && rand() < 0.25) add(side < 0 ? first : second, oval(300 + side * v(50, 64), v(160, 172), v(24, 36), v(16, 23), side * v(0.1, 0.5)));
  } else if (pattern === 'torbie') {
    // 虎斑底上的橘：盖住一只耳朵 / 占半张脸 / 一边耳朵到眼睛，另一边脸颊
    sides(coat.stripe);
    crown(coat.stripe, v(270, 330));
    const left = rand() < 0.5;
    const kind = rand();
    if (kind < 0.4) {
      within = oval(left ? v(40, 110) : v(490, 560), v(-60, 0), v(120, 170), v(100, 150));
    } else if (kind < 0.7) {
      const border = 300 + v(-24, 24);
      const phase = v(0, 6);
      within = (x, y) => (x < border + Math.sin(y / 34 + phase) * 16 + Math.sin(y / 13 + phase) * 5) === left;
    } else {
      const flip = x => (left ? x : WIDTH - x);
      const brow = oval(flip(v(110, 170)), v(-10, 30), v(120, 150), v(90, 120), left ? -0.4 : 0.4);
      const cheek = oval(flip(v(540, 590)), v(200, 250), v(110, 150), v(70, 100));
      within = (x, y) => brow(x, y) || cheek(x, y);
    }
    add(patches[0], () => true);
    sides(coat.accent);
    crown(coat.accent, left ? 90 : 510);
    within = null;
    if (face && rand() < 0.5) muzzle(coat.light);
  } else if (pattern === 'points') {
    for (const x of [77, 523]) {
      add(patches[0], oval(x, -90, 96, v(80, 100)));
      add(coat.ears[0], oval(x, -100, 72, v(62, 80)));
    }
    // 脸中间的深色只有正脸看得到
    if (face) add(coat.face, oval(300, 165, v(104, 122), v(112, 128)));
  } else if (pattern === 'brow' || pattern === 'stripes') {
    // 雀猫身上没有条纹，只有额头几道，麻点感靠毛的深浅（见 paintCoat）
    if (pattern === 'stripes') sides(coat.stripe);
    crown(coat.stripe, v(276, 324));
    if (rand() < 0.6) eyeliner(coat.stripe);
    if (face && rand() < 0.6) muzzle(coat.light);
  }
  return shapes;
}

// 在头顶 headY 处铺满这只猫的毛色。画完由调用方用照片、底色盖住头以外的部分。
// hidden：会被信息卡盖住的矩形（以头顶为 0），挡住的毛不画；face：画的是正脸还是后脑勺。
// 返回一个函数：某点的毛是不是黑的，编号签据此选深浅
function paintCoat(g, cat, seed, headY, hidden, face) {
  const coat = coatOf(cat.colour);
  const rand = seeded(seed);
  g.save();
  g.translate(0, headY);
  g.fillStyle = coat.base;
  g.fillRect(0, TOP, WIDTH, BOTTOM - TOP);
  const shapes = coat.pattern === 'tortie' ? [] : patternOf(coat, rand, face);
  if (coat.pattern === 'tortie') paintTortie(g, rand, hidden);
  else paintFur(g, shapes, coat.base, smoothNoise(seeded(seed + 'fur')), hidden, coat.pattern === 'brow');
  g.restore();
  return (x, y) => {
    const top = shapes.filter(shape => shape.inside(x, y - headY)).pop();
    return isDark(top ? top.color : coat.base);
  };
}

// 按花纹铺毛，再撒上成缕的亮毛和暗毛。ticked：雀猫，每根毛深浅相间，明暗更细更密
function paintFur(g, shapes, base, noise, hidden, ticked) {
  const layers = shapes.map(() => []);
  const strands = {};
  const threshold = ticked ? 0.46 : 0.6;
  eachHair(noise, hidden, 4, 7, (x, y, tilt) => {
    const root = x - y * tilt;   // 沿毛流方向，同一缕的 root 相近
    // 边缘整体轻微起伏，再加一缕一缕的参差
    const wx = noise(x * 0.02 + 7, y * 0.02) * 8;
    const wy = noise(x * 0.016, y * 0.016 + 5) * 10 + noise(root * 0.12 + 3, y * 0.02) * 9;
    let i = shapes.length - 1;
    while (i >= 0) {
      const wave = shapes[i].fine ? 0.25 : 0.7;
      if (shapes[i].inside(x + wx * wave, y + wy * wave)) break;
      i--;
    }
    if (i >= 0) layers[i].push(x, y, tilt);
    const light = ticked
      ? noise(root * 0.24 + 20, y * 0.06 + 9)
      : noise(root * 0.06 + 20, y * 0.012 + 9) + noise(root * 0.3, y * 0.04) * 0.45;
    if (Math.abs(light) > threshold) {
      const key = (i >= 0 ? shapes[i].color : base) + (light > 0 ? '+' : '-');
      (strands[key] = strands[key] || []).push(x, y, tilt);
    }
  });
  layers.forEach((hairs, i) => drawHairs(g, hairs, shapes[i].color, shapes[i].fine ? 9 : 13, 6, -0.3));
  Object.keys(strands).forEach(key => {
    const color = key.slice(0, 7);
    // 白毛留干净，不加明暗
    if (color === WHITE || color === '#ffffff') return;
    const dark = isDark(color);
    const amount = key[7] === '+' ? (dark ? 0.07 : (ticked ? 0.13 : 0.1)) : (dark ? -0.12 : (ticked ? -0.11 : -0.045));
    drawHairs(g, strands[key], shade(color, amount), ticked ? 10 : 12, ticked ? 1.8 : 2.2, -0.3);
  });
}

// 玳瑁：黑底上顺着毛流画橘色、浅橘的短毛，密的地方连成斑块
function paintTortie(g, rand, hidden) {
  const noise = smoothNoise(rand);
  const ox = rand() * 90;
  const oy = rand() * 90;
  // 橘黑均匀混着 / 黑多橘少 / 一边脸偏橘一边偏黑
  const kind = rand();
  const more = kind < 0.45 ? 0 : -0.26;
  const half = kind < 0.72 ? 0 : (rand() < 0.5 ? -0.55 : 0.55);
  const border = 300 + (rand() - 0.5) * 50;
  const orange = [];
  const light = [];
  eachHair(noise, hidden, 4, 8, (x, y, tilt) => {
    const wx = noise(x * 0.009 + ox, y * 0.009) * 34;
    const wy = noise(x * 0.009, y * 0.009 + oy) * 34;
    const root = x - y * tilt;
    const amount = noise((x + wx * 1.5) * 0.021 + ox, (y + wy) * 0.011 + oy)
      + noise((x + wx) * 0.05, (y + wy) * 0.022 + oy) * 0.7
      + noise(root * 0.32, y * 0.035) * 0.3 + noise(root * 0.7 + 9, y * 0.07) * 0.18
      + (half ? half * Math.max(-1, Math.min(1, (border - x + wx * 1.4) / 60)) : more);
    if (amount > 0.3) orange.push(x, y, tilt);
    if (amount > 0.67) light.push(x, y, tilt);
  });
  drawHairs(g, orange, '#c9752f', 13, 3.3, 0);
  drawHairs(g, light, '#e8b27a', 13, 3.3, 0);
}

export { eyeColor, paintCoat };
