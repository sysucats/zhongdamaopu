// 图标按需生成：扫描代码里用到的 icon-xxx，从 Tabler 全量字体抽出这些字形，
// 写出 pages/public/wxss/iconfont.wxss，并生成包外的图标目录页 maintenance/icons/index.html
//
// 用法: npm run icons              扫描并写文件
//       npm run icons:check        只校验，iconfont.wxss 与代码不一致时退出码 1
//       ... -- --root <dir>        指定扫描目录（默认 miniprogram/），wxss 也读写该目录下的
//
// 规则：图标元素必须带 iconfont 类，类名用 Tabler 官方名，实心图标加 -filled 后缀
import fe from 'fonteditor-core';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { Font } = fe;
const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const rootArg = args.indexOf('--root');
const SRC = path.resolve(rootArg >= 0 ? args[rootArg + 1] : path.join(ROOT, 'miniprogram'));
const WXSS = path.join(SRC, 'pages/public/wxss/iconfont.wxss');
const PAGE = path.join(ROOT, 'maintenance/icons/index.html');

const TABLER_VERSION = require('@tabler/icons-webfont/package.json').version;
const ICONS = require('@tabler/icons/icons.json');
const FONT_DIR = path.join(path.dirname(require.resolve('@tabler/icons-webfont/package.json')), 'dist/fonts');

// 补充平面码位挪到 BMP 私用区，避开真机对补充平面的兼容风险；Tabler 在 BMP 内从 U+EA02 起
const PUA_BASE = 0xe000;
const PUA_MAX = 0xe9ff;

function remap(cp) {
  if (cp <= 0xffff) return cp;
  const mapped = PUA_BASE + (cp - 0x10000);
  if (mapped > PUA_MAX) {
    console.error('✗ 补充平面图标过多，重映射超出 U+E9FF，请联系维护者');
    process.exit(1);
  }
  return mapped;
}

// ---------- 扫描 ----------

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'miniprogram_npm' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(wxml|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

// 返回 [{ name: 'icon-xxx', file, line }]
function scan() {
  const hits = [];
  for (const file of walk(SRC).sort()) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(SRC, file);
    if (file.endsWith('.wxml')) {
      // 只看带 iconfont 的 class 属性，icon-wrap、icon-box 这类布局类自然排除
      for (const m of text.matchAll(/(?<![\w-])class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const value = m[1] ?? m[2];
        if (!/(?<![\w-])iconfont(?![\w-])/.test(value)) continue;
        const start = m.index + m[0].indexOf(value);
        for (const n of value.matchAll(/(?<![\w-])icon-[a-z0-9-]+/g)) {
          hits.push({ name: n[0], file: rel, line: lineAt(text, start + n.index) });
        }
      }
    } else {
      // JS 里只认整串就是 icon-xxx 的字符串字面量
      for (const m of text.matchAll(/(['"`])(icon-[a-z0-9-]+)\1/g)) {
        hits.push({ name: m[2], file: rel, line: lineAt(text, m.index) });
      }
    }
  }
  return hits;
}

// icon-x → 线性；icon-x-filled → 实心。返回 { style, unicode } 或 null
function resolve(cls) {
  const n = cls.slice('icon-'.length);
  const outline = ICONS[n]?.styles?.outline;
  if (outline) return { style: 'outline', cp: parseInt(outline.unicode, 16) };
  if (n.endsWith('-filled')) {
    const filled = ICONS[n.slice(0, -'-filled'.length)]?.styles?.filled;
    if (filled) return { style: 'filled', cp: parseInt(filled.unicode, 16) };
  }
  return null;
}

// 编辑距离，相邻两字母互换也算一步（fier → fire）
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// 相近名：先找 tags 里有这个词的（fire → flame），再按编辑距离补足 3 个；实心名也参与比较
function suggest(cls) {
  const raw = cls.slice('icon-'.length);
  const wantFilled = raw.endsWith('-filled');
  const q = raw.replace(/-filled$/, '');
  const candidates = [];
  for (const [name, icon] of Object.entries(ICONS)) {
    const tags = (icon.tags || []).map(String);
    if (icon.styles.outline) candidates.push({ name, tags, filled: false });
    if (icon.styles.filled) candidates.push({ name: name + '-filled', tags, filled: true });
  }
  const out = candidates
    .filter(c => c.filled === wantFilled && c.tags.includes(q))
    .map(c => c.name)
    .sort((x, y) => x.length - y.length || x.localeCompare(y))
    .slice(0, 3);
  if (out.length < 3) {
    const scored = candidates
      .filter(c => !out.includes(c.name))
      .map(c => [Math.min(editDistance(raw, c.name), ...c.tags.map(t => editDistance(q, t) + 0.5)), c.name])
      .sort((x, y) => x[0] - y[0] || x[1].length - y[1].length || x[1].localeCompare(y[1]));
    for (const [, name] of scored.slice(0, 3 - out.length)) out.push(name);
  }
  return out.map(n => 'icon-' + n);
}

// ---------- 字体与 wxss ----------

function subset(file, cps) {
  return Font.create(fs.readFileSync(path.join(FONT_DIR, file)), {
    type: 'ttf', subset: cps, hinting: false, compound2simple: true,
  });
}

// 线性和实心合并进同一个 "iconfont" 家族：页面里写死 font-family 的地方和 .iconfont 优先级都不受影响
function buildWoff(used) {
  const outline = used.filter(u => u.style === 'outline').map(u => u.cp);
  const filled = used.filter(u => u.style === 'filled').map(u => u.cp);
  let font = null;
  for (const [file, cps] of [['tabler-icons.ttf', outline], ['tabler-icons-filled.ttf', filled]]) {
    if (!cps.length) continue;
    const f = subset(file, cps);
    if (font) font.merge(f, { scale: 1 });
    else font = f;
  }
  if (!font) return null;
  const data = font.get();
  // 去掉行间距，行盒与原 iconfont 一样是 1em，垂直位置不变
  data['OS/2'].sTypoLineGap = 0;
  data.hhea.lineGap = 0;
  for (const g of data.glyf) if (g.unicode) g.unicode = g.unicode.map(remap);
  const deflate = bytes => Array.from(zlib.deflateSync(Buffer.from(bytes), { level: 9 }));
  return Buffer.from(font.write({ type: 'woff', hinting: false, deflate }));
}

function buildWxss(used) {
  const woff = buildWoff(used);
  const lines = [
    '/*',
    ' * 由 npm run icons 生成，勿手改；新增图标直接在代码里写 iconfont icon-<Tabler 名>，再运行 npm run icons',
    ` * Tabler Icons ${TABLER_VERSION} · MIT License · https://tabler.io/icons`,
    ` * 共 ${used.length} 个图标`,
    ' */',
    '',
  ];
  if (woff) {
    lines.push(
      '@font-face {',
      '  font-family: "iconfont";',
      `  src: url('data:application/x-font-woff;charset=utf-8;base64,${woff.toString('base64')}') format('woff');`,
      '}',
      '',
    );
  }
  lines.push(
    '.iconfont {',
    '  font-family: "iconfont" !important;',
    '  font-size: 16px;',
    '  font-style: normal;',
    '  -webkit-font-smoothing: antialiased;',
    '  -moz-osx-font-smoothing: grayscale;',
    '}',
  );
  for (const u of used) {
    lines.push('', `.${u.name}:before {`, `  content: "\\${remap(u.cp).toString(16)}";`, '}');
  }
  return lines.join('\n') + '\n';
}

// 解出 wxss 里 woff 各表的原始字节。zlib 的压缩结果可能随 Node 版本不同，
// 所以 --check 比较解压后的表和其余文本，不比较 base64 字节。
// 换行先归一，避免 Windows 检出成 CRLF 时误判过期
function normalize(wxss) {
  const text = wxss.replace(/\r\n?/g, '\n');
  const m = text.match(/base64,([A-Za-z0-9+/=]+)/);
  if (!m) return { text, tables: '' };
  const woff = Buffer.from(m[1], 'base64');
  const tables = [];
  for (let i = 0, n = woff.readUInt16BE(12); i < n; i++) {
    const e = 44 + i * 20;
    const offset = woff.readUInt32BE(e + 4);
    const compLength = woff.readUInt32BE(e + 8);
    const origLength = woff.readUInt32BE(e + 12);
    const raw = woff.subarray(offset, offset + compLength);
    const data = compLength < origLength ? zlib.inflateSync(raw) : raw;
    tables.push(woff.toString('latin1', e, e + 4) + ':' + data.toString('base64'));
  }
  return { text: text.replace(m[1], ''), tables: tables.join('\n') };
}

// ---------- 目录页 ----------

function themeVars() {
  const appWxss = path.join(SRC, 'app.wxss');
  const css = fs.existsSync(appWxss) ? fs.readFileSync(appWxss, 'utf8') : '';
  return ['--color-primary', '--color-primary-light', '--color-primary-text']
    .map(k => {
      const m = css.match(new RegExp(`${k}\\s*:\\s*([^;]+);`));
      return m ? `${k}: ${m[1].trim()};` : '';
    })
    .join(' ');
}

function buildPage(used, hits) {
  const font = f => fs.readFileSync(path.join(FONT_DIR, f)).toString('base64');
  const where = {};
  for (const h of hits) (where[h.name] ||= []).push(`${h.file}:${h.line}`);
  const icons = Object.values(ICONS).map(i => [
    i.name, i.category || '', (i.tags || []).map(String).join(' '),
    i.styles.outline ? parseInt(i.styles.outline.unicode, 16) : 0,
    i.styles.filled ? parseInt(i.styles.filled.unicode, 16) : 0,
  ]);
  const data = JSON.stringify({ version: TABLER_VERSION, icons, where }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>图标目录</title>
<style>
@font-face { font-family: "ti"; src: url(data:font/woff2;base64,${font('tabler-icons.woff2')}) format("woff2"); }
@font-face { font-family: "ti-filled"; src: url(data:font/woff2;base64,${font('tabler-icons-filled.woff2')}) format("woff2"); }
:root { ${themeVars()} color-scheme: light; --line: color-mix(in srgb, CanvasText 12%, transparent); --muted: color-mix(in srgb, CanvasText 55%, transparent); }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; background: Canvas; color: CanvasText; }
h1 { margin: 0; font-size: 22px; }
.sub, .hint { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
.bar { position: sticky; top: 0; z-index: 1; margin: 16px -24px 0; padding: 12px 24px; background: Canvas; border-bottom: 1px solid var(--line); }
#q { width: 100%; padding: 10px 12px; font: inherit; border: 1px solid var(--line); border-radius: 8px; outline: none; }
#q:focus { border-color: var(--color-primary); }
.filters { display: flex; gap: 8px; margin-top: 10px; }
.filters button { padding: 4px 14px; font: inherit; color: inherit; background: Canvas; border: 1px solid var(--line); border-radius: 999px; cursor: pointer; }
.filters button[aria-pressed="true"] { background: var(--color-primary-light); border-color: var(--color-primary); color: var(--color-primary-text); }
#grid { display: grid; grid-template-columns: repeat(auto-fill, 88px); gap: 8px; margin-top: 16px; }
.cell { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px 4px; border: 2px solid transparent; border-radius: 8px; cursor: pointer; outline: none; }
.cell:hover, .cell:active, .cell:focus-visible { background: var(--color-primary-light); }
.cell:focus-visible { border-color: var(--color-primary-text); }
.cell.used { background: var(--color-primary-light); border-color: var(--color-primary); }
.glyph { font-family: "ti"; font-size: 32px; line-height: 1; }
.glyph.filled { font-family: "ti-filled"; }
.name { font-size: 11px; text-align: center; overflow-wrap: anywhere; }
.empty { grid-column: 1 / -1; padding: 40px 0; text-align: center; color: var(--muted); }
#toast { position: fixed; left: 50%; bottom: 32px; transform: translateX(-50%); padding: 8px 16px; border-radius: 8px; background: CanvasText; color: Canvas; opacity: 0; pointer-events: none; transition: opacity .2s; }
#toast.show { opacity: 1; }
</style>
</head>
<body>
<h1>图标目录</h1>
<p class="sub" id="sub"></p>
<div class="bar">
  <input id="q" type="search" placeholder="搜索英文名或关键词，如 close、fire、heart" autocomplete="off" autofocus>
  <div class="filters" role="group">
    <button data-f="all" aria-pressed="true">全部</button>
    <button data-f="used" aria-pressed="false">已用</button>
    <button data-f="filled" aria-pressed="false">实心</button>
  </div>
  <p class="hint">点击图标复制类名，写成 class="iconfont icon-xxx" 后运行 npm run icons</p>
</div>
<div id="grid"></div>
<div id="toast" role="status"></div>
<script>
const D = ${data};
const usedCount = Object.keys(D.where).length;
const list = [];
for (const [name, category, tags, o, f] of D.icons) {
  if (o) list.push({ cls: 'icon-' + name, label: name, cp: o, filled: false, text: (name + ' ' + tags + ' ' + category).toLowerCase() });
  if (f) list.push({ cls: 'icon-' + name + '-filled', label: name + '-filled', cp: f, filled: true, text: (name + '-filled ' + tags + ' ' + category).toLowerCase() });
}
for (const i of list) i.where = D.where[i.cls];
// 已用的排最前
list.sort((a, b) => (b.where ? 1 : 0) - (a.where ? 1 : 0));
document.getElementById('sub').textContent = 'Tabler Icons ' + D.version + ' · 共 ' + D.icons.filter(i => i[3]).length + ' 个线性 / ' + D.icons.filter(i => i[4]).length + ' 个实心 · 本项目已用 ' + usedCount + ' 个';

const grid = document.getElementById('grid');
const q = document.getElementById('q');
let filter = 'all';
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function tip(w) {
  if (!w) return '';
  return '已用于：' + w.slice(0, 5).join('、') + (w.length > 5 ? '…等 ' + w.length + ' 处' : '');
}
function render() {
  const k = q.value.trim().toLowerCase();
  const rows = list.filter(i => (filter === 'all' || (filter === 'used' ? i.where : i.filled)) && (!k || i.text.includes(k)));
  if (!rows.length) {
    const msg = k ? '没有匹配“' + q.value.trim() + '”的图标，试试英文关键词，如 close、fire' : (filter === 'used' ? '还没有用到任何图标' : '');
    grid.innerHTML = '<div class="empty">' + esc(msg) + '</div>';
    return;
  }
  grid.innerHTML = rows.map(i => '<div class="cell' + (i.where ? ' used' : '') + '" tabindex="0" data-cls="' + i.cls + '"' + (i.where ? ' title="' + esc(tip(i.where)) + '"' : '') + '><span class="glyph' + (i.filled ? ' filled' : '') + '">&#x' + i.cp.toString(16) + ';</span><span class="name">' + i.label + '</span></div>').join('');
}

const toastEl = document.getElementById('toast');
let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1500);
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) {}
  ta.remove();
  return ok;
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return toast('已复制 ' + text);
  } catch (e) {}
  toast(fallbackCopy(text) ? '已复制 ' + text : '复制失败，请手动选中名字');
}

grid.addEventListener('click', e => {
  const cell = e.target.closest('.cell');
  if (cell) copy(cell.dataset.cls);
});
grid.addEventListener('keydown', e => {
  const cell = e.target.closest('.cell');
  if (cell && e.key === 'Enter') copy(cell.dataset.cls);
});
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== q) { e.preventDefault(); q.focus(); }
});
document.querySelectorAll('.filters button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.f;
  document.querySelectorAll('.filters button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  render();
}));
q.addEventListener('input', render);
render();
q.focus();
</script>
</body>
</html>
`;
}

// ---------- 主流程 ----------

const hits = scan();
const unknown = [];
const byName = new Map();
for (const h of hits) {
  if (byName.has(h.name)) continue;
  const r = resolve(h.name);
  if (r) byName.set(h.name, { name: h.name, ...r });
  else if (!unknown.some(u => u.name === h.name)) unknown.push(h);
}

if (unknown.length) {
  for (const u of unknown) {
    console.error(`✗ 未知图标 ${u.name}（${u.file}:${u.line}）。相近：${suggest(u.name).join('、')}`);
  }
  console.error('未生成任何文件，请改正后重试');
  process.exit(1);
}

const used = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
const wxss = buildWxss(used);

if (CHECK) {
  const current = normalize(fs.existsSync(WXSS) ? fs.readFileSync(WXSS, 'utf8') : '');
  const expected = normalize(wxss);
  if (current.text !== expected.text || current.tables !== expected.tables) {
    console.error('✗ iconfont.wxss 已过期，请运行 npm run icons 并提交');
    process.exit(1);
  }
  console.log('✓ iconfont.wxss 与代码中的图标一致');
} else {
  fs.writeFileSync(WXSS, wxss);
  fs.mkdirSync(path.dirname(PAGE), { recursive: true });
  fs.writeFileSync(PAGE, buildPage(used, hits));
  const filledCount = used.filter(u => u.style === 'filled').length;
  const kb = (Buffer.byteLength(wxss) / 1024).toFixed(1);
  console.log(`图标：${used.length} 个（实心 ${filledCount} 个），iconfont.wxss ${kb} KB；目录页 ${path.relative(ROOT, PAGE)}`);
}
