// 分享由 app.js 在页面注册时统一补全（好友 + 朋友圈），这里只按 app.json 生成页面清单。
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tabs from '../../miniprogram/custom-tab-bar/tab.js';
import pageTitles from '../../miniprogram/utils/pageTitles.js';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = fileURLToPath(new URL('../../miniprogram/', import.meta.url));
const output = path.join(root, 'utils/sharePages.generated.js');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = JSON.parse(read('app.json'));
// tree 是归组和找父页用的路径。像 packageA 这种分包里又套了一层 pages/ 的，
// 内部目录镜像主包（pages/packageA/pages/info/badge → pages/info/badge），按镜像后的路径挂树。
const routes = [
  ...app.pages.map(route => ({ route, tree: route })),
  ...(app.subPackages || app.subpackages || []).flatMap(pkg => {
    const mirrored = pkg.pages.length && pkg.pages.every(page => page.startsWith('pages/'));
    return pkg.pages.map(page => {
      const route = path.posix.join(pkg.root, page);
      return { route, tree: mirrored ? page : route };
    });
  }),
];

// 只补充页面 JSON 未提供的名称和分享图来源，不决定页面归在哪一组。
const details = {
  'pages/genealogy/genealogy': { name: '猫谱首页' },
  'pages/genealogy/detailCat/badgeDetail/badgeDetail': { name: '徽章口袋' },
  'pages/genealogy/detailCat/ratingDetail/ratingDetail': { name: '猫猫评分详情' },
  'pages/genealogy/commentBoard/commentBoard': { name: '便利贴墙', source: '猫咪头像', dynamic: true },
  'pages/gallery/gallery': { source: '猫图缩略图', dynamic: true },
  'pages/joy/detailNews/detailNews': { source: '公告配图', dynamic: true, timelineOnly: true },
  'pages/joy/modifyNews/modifyNews': { name: '编辑公告' },
  'pages/packageA/pages/recognize/recognize': { source: '内置封面' },
  'pages/tools/inviteUser/inviteUser': { name: '邀请用户', source: '邀请封面', hint: '管理员发出' },
  'pages/tools/updateUserRole/updateUserRole': { name: '更新用户身份' },
  'pages/manage/imProcess/imProcess': { name: '照片处理' },
  'pages/manage/filters/filters': { name: '筛选设置' },
  'pages/manage/pageSettings/pageSettings': { name: '页面设置' },
  'pages/manage/badgeCode/badgeCode': { name: '兑换码管理' },
  'pages/manage/badgeCode/addBadgeCode/addBadgeCode': { name: '生成兑换码' },
  'pages/debug/debug': { name: '调试页' },
};

// —— 页面编号 ——
// 封面按编号存在云端，不按路径存：页面挪目录后编号跟着走，已设的封面不用重传。
// 编号随机生成、生成后不再变；上一次的编号就读这份生成文件，没有别的状态。
function readSection(name, text = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '') {
  const match = text.match(new RegExp(`^export const ${name} = (\\{\\}|\\{[\\s\\S]*?^\\});`, 'm'));
  return match ? JSON.parse(match[1]) : {};
}

// 这次改动里 git 认出的页面重命名（旧路径 → 新路径）。js 和 wxml 都认成同一次挪动才算：
// json、wxss 常是一样的样板，单独一个文件对上会把无关的页面当成挪动。
// 提交钩子里改动都已暂存，最可靠；手动扫描时没暂存的新文件认不出来，交给下面按文件名匹配。
function gitRenames() {
  const files = new Map();
  try {
    const diff = execFileSync('git', ['diff', 'HEAD', '-M', '--name-status', '--diff-filter=R', '--', 'miniprogram'], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parse = file => file.match(/^miniprogram\/(.+)\.(js|ts|wxml)$/);
    for (const line of diff.split('\n')) {
      const [status, from, to] = line.split('\t');
      const [, oldRoute, oldExt] = (status?.startsWith('R') && parse(from)) || [];
      const [, newRoute, newExt] = (to && parse(to)) || [];
      if (!oldRoute || !newRoute || (oldExt === 'wxml') !== (newExt === 'wxml')) continue;
      const pair = `${oldRoute}\t${newRoute}`;
      files.set(pair, (files.get(pair) || new Set()).add(newExt === 'wxml' ? 'wxml' : 'js'));
    }
  } catch {
    // 不在 git 仓库里或还没有提交，只靠文件名匹配
  }
  return [...files].filter(([, kinds]) => kinds.size === 2).map(([pair]) => pair.split('\t'));
}

// 上一次提交里的编号。两次提交之间可能扫过好几次（share:watch），git 的重命名是相对上一次提交的，
// 旧路径的编号要到那时的清单里找。
function committedIds() {
  try {
    const file = path.relative(repo, output).split(path.sep).join('/');
    return readSection('pageIds', execFileSync('git', ['show', `HEAD:${file}`], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }));
  } catch {
    return {};
  }
}

function newId(used) {
  let id;
  do id = randomBytes(4).toString('hex'); while (used.has(id));
  used.add(id);
  return id;
}

const previous = readSection('pageIds');
// 挪走后没认出去向的页面编号先留着：同一处改动下次走提交钩子时，还能按 git 重命名找回来。
const retired = readSection('retiredIds');
const current = new Set(routes.map(({ route }) => route));
const ids = {};
for (const route of current) if (previous[route]) ids[route] = previous[route];
const used = new Set([...Object.values(previous), ...Object.values(retired)]);
const renames = gitRenames();
for (const [from, id] of Object.entries(previous)) if (!current.has(from)) retired[from] = id;
for (const route of Object.keys(retired)) if (current.has(route)) delete retired[route];

const moved = [];
function inherit(from, to) {
  ids[to] = retired[from];
  delete retired[from];
  moved.push(`${from} → ${to}`);
}
// 1. git 认出的重命名优先。新路径可能已被之前的扫描（share:watch、手动扫描）当成新页面发了编号，
//    但 git 说它是这次才挪过来的，那个编号只存在于未提交的改动里，直接换回旧编号。
const committed = committedIds();
for (const [from, to] of renames) {
  const id = retired[from] ?? committed[from];
  // 上次提交里就有的页面不会是这次挪来的，保住它自己的编号
  if (!id || committed[to] || !current.has(to) || Object.entries(ids).some(([route, other]) => other === id && route !== to)) continue;
  for (const [route, other] of Object.entries(retired)) if (other === id) delete retired[route];
  ids[to] = id;
  moved.push(`${from} → ${to}`);
}
// 2. 认不出时按文件名：两边各只有一个同名页面才算同一页。
const fresh = [...current].filter(route => !ids[route]);
const base = route => path.posix.basename(route);
for (const route of fresh) {
  const from = Object.keys(retired).filter(old => base(old) === base(route));
  if (from.length === 1 && fresh.filter(other => base(other) === base(route)).length === 1) inherit(from[0], route);
}
for (const route of current) if (!ids[route]) ids[route] = newId(used);

const pages = routes.map(({ route, tree }) => {
  const config = route + '.json';
  const title = (fs.existsSync(path.join(root, config)) && JSON.parse(read(config)).navigationBarTitleText) || pageTitles[route];
  const { name, ...source } = details[route] || {};
  return { route, id: ids[route], tree, name: title || name || path.posix.basename(route), ...source };
});

// 只有祖先目录中的同名页或 index 页才是父页，跳转关系不参与分组。
const byTree = new Map(pages.map(page => [page.tree, page]));
const children = new Map();
const roots = [];
for (const page of pages) {
  let dir = path.posix.dirname(page.tree);
  let parent;
  while (dir !== '.' && dir !== '/') {
    dir = path.posix.dirname(dir);
    parent = byTree.get(`${dir}/${path.posix.basename(dir)}`) || byTree.get(`${dir}/index`);
    if (parent) break;
  }
  if (!parent) roots.push(page);
  else {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(page);
  }
}

// 层级只用缩进表达，列表里不画树形连线。
function flatten(nodes, depth = 0) {
  return nodes.flatMap(({ tree, ...page }, index) => [
    { ...page, depth }, ...flatten(children.get(nodes[index]) || [], depth + 1),
  ]);
}

// 复用项目的底栏目录和标题。其余独立目录在「其他」中保持各自的层级。
const groups = Object.values(tabs).map(tab => ({
  name: tab.text,
  prefix: path.posix.dirname(tab.pagePath) + '/',
  pages: [],
}));
const other = { name: '其他', pages: [] };
for (const page of roots) {
  const group = groups.find(group => page.tree.startsWith(group.prefix)) || other;
  group.pages.push(page);
}

// 编号按 app.json 的顺序输出，页面没变时清单逐字不变。未认领的旧编号只留最近 30 个。
const pageIds = Object.fromEntries(routes.map(({ route }) => [route, ids[route]]));
const retiredIds = Object.fromEntries(Object.entries(retired).slice(-30));
const content = [
  '// npm run share:scan 自动生成，请勿手动编辑。',
  '// 页面编号：分享封面按编号存在云端。页面挪目录时扫描会让新路径沿用旧编号，已设的封面不用重传。',
  `export const pageIds = ${JSON.stringify(pageIds, null, 2)};`,
  '// 已不在 app.json、还没找到去向的页面编号；之后认出是挪到了哪里时，新路径沿用它。',
  `export const retiredIds = ${JSON.stringify(retiredIds, null, 2)};`,
  'export const groupRows = [',
  ...[...groups, other].filter(group => group.pages.length).flatMap(group => [
    `  { name: ${JSON.stringify(group.name)}, rows: [`,
    ...flatten(group.pages).map(row => '    ' + JSON.stringify(row) + ','),
    '  ] },',
  ]),
  '];',
  '',
].join('\n');
// 开发者工具会监听文件变化，内容不变时避免触发重复编译；Windows 检出成 CRLF 时按同一份内容处理。
if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8').replace(/\r\n?/g, '\n') !== content) {
  fs.writeFileSync(output, content);
}
console.log(`[分享封面] 扫描 ${routes.length} 个页面，全部可分享给好友和朋友圈`);
for (const line of moved) console.log(`[分享封面] 页面挪了位置，沿用原编号：${line}`);
// 只提示这次才消失的页面；之前就没认领的不再重复提示。
for (const route of Object.keys(retired).filter(route => route in previous)) {
  console.warn(`[分享封面] ${route} 已不在 app.json，没认出挪到了哪里。如果它设过封面，可以在分享封面页的「失效的封面」里重新关联。`);
}
