// 命令行上传小程序（等价开发者工具「上传」），版本号默认取 config.js 的 app_version
// 用法: npm run upload -- ["版本号"] ["备注"]
// 私钥: 环境变量 MP_PRIVATE_KEY_PATH，缺省用仓库根目录 private.<appid>.key
// 机器人: 环境变量 MP_ROBOT，缺省 1
//
// 上传只把开发版放进微信后台，真正对外生效要人工去「版本管理 → 提交审核 → 发布」。
// 后台需放行本机公网 IP（开发管理 → 开发设置 → 小程序代码上传 → IP 白名单），否则报 80082。
import ci from 'miniprogram-ci';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { appid } = JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8'));
const privateKeyPath = process.env.MP_PRIVATE_KEY_PATH || path.join(ROOT, `private.${appid}.key`);

if (!fs.existsSync(privateKeyPath)) {
  console.error(`[error] 未找到上传密钥: ${privateKeyPath}`);
  console.error('  小程序后台 → 开发管理 → 开发设置 → 小程序代码上传 → 生成并下载密钥');
  console.error(`  下载后放到仓库根目录 private.${appid}.key，或用 MP_PRIVATE_KEY_PATH 指定路径`);
  process.exit(1);
}

const cfg = fs.readFileSync(path.join(ROOT, 'miniprogram/config.js'), 'utf8');
const fromConfig = (cfg.match(/app_version:\s*"v?([\d.]+)"/) || [])[1];
const version = process.argv[2] || fromConfig;
if (!version) {
  console.error('[error] 未能确定版本号，请显式传入，例如: npm run upload -- 1.20.7 "改动说明"');
  process.exit(1);
}

// 备注优先级：命令行 > release-notes-<版本>.md 的一级标题 > 「v<版本> 更新」
function defaultDesc() {
  const notes = path.join(ROOT, `release-notes-v${version}.md`);
  if (fs.existsSync(notes)) {
    const title = fs.readFileSync(notes, 'utf8').split('\n').find((l) => l.startsWith('# '));
    if (title) return title.replace(/^#\s+/, '').trim();
  }
  return `v${version} 更新`;
}

const desc = process.argv[3] || defaultDesc();

// 只把小程序本体送上去：云函数、脚本、维护文档、密钥都不进包
const project = new ci.Project({
  appid,
  type: 'miniProgram',
  projectPath: ROOT,
  privateKeyPath,
  ignores: [
    'node_modules/**/*',
    'functionsCloud/**/*',
    'functionsEMAS/**/*',
    'wb_code/**/*',
    'data-migration/**/*',
    'readme/**/*',
    'maintenance/**/*',
    'badgeAssets/**/*',
    '.git/**/*',
    'preview-qrcode.png',
    'cpt.exe',
    'cloudbaserc*.json',
    'release-notes-*.md',
    'private.*',
    '*.key',
  ],
});

const start = Date.now();
const res = await ci.upload({
  project,
  version,
  desc,
  // 走 project.config.json 的编译设置（含 minified:true），与开发者工具上传口径一致；
  // 手动 minify:false 会因源码体积超 2048KB 被微信拒绝
  setting: { useProjectConfig: true },
  robot: Number(process.env.MP_ROBOT || 1),
  onProgressUpdate: (t) => {
    process.stdout.write(`\r[${t._msg || ''}] ${t._status === 'done' ? 100 : t._progress || 0}%    `);
  },
});

// miniprogram-ci 会在根目录建一个 32 位 hex 的空临时目录且不清理，跑完顺手删掉
for (const name of fs.readdirSync(ROOT)) {
  if (!/^[0-9a-f]{32}$/.test(name)) continue;
  const dir = path.join(ROOT, name);
  try {
    if (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch { /* 被占用就算了 */ }
}

console.log(`\n上传完成 v${version}（${desc}），耗时 ${((Date.now() - start) / 1000).toFixed(1)}s`);
for (const p of res?.subPackageInfo || []) {
  if (!/^__(APP|FULL)__$/.test(p.name || '')) continue;
  console.log(`${p.name === '__FULL__' ? '总包' : '主包'}: ${(p.size / 1024 / 1024).toFixed(2)} MB`);
}
console.log('下一步: 小程序后台 → 管理 → 版本管理 → 开发版本 → 提交审核');
