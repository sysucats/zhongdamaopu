// 只读页面定义，不执行依赖 wx 环境的页面代码。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import tabs from '../../miniprogram/custom-tab-bar/tab.js';

const root = fileURLToPath(new URL('../../miniprogram/', import.meta.url));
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

// 只补充页面 JSON 未提供的名称和分享图来源，不决定页面是否入选、归在哪一组。
const details = {
  'pages/genealogy/genealogy': { name: '猫谱首页' },
  'pages/genealogy/detailCat/ratingDetail/ratingDetail': { name: '猫猫评分详情' },
  'pages/genealogy/commentBoard/commentBoard': { name: '便利贴墙', source: '猫咪头像', dynamic: true },
  'pages/gallery/gallery': { source: '猫图缩略图', dynamic: true },
  'pages/joy/detailNews/detailNews': { source: '公告配图', dynamic: true, timelineOnly: true },
  'pages/packageA/pages/recognize/recognize': { source: '内置封面' },
  'pages/tools/inviteUser/inviteUser': { name: '邀请用户', source: '邀请封面', hint: '管理员发出' },
  'pages/debug/debug': { name: '调试页' },
};

// 收集页面对象的键：支持 Page(变量) 和 Page({ ...同文件里的对象 })，
// 展开的是外部导入或函数返回值时无法静态判断，返回 null 交给调用方提示。
function objectKeys(node, declarations, seen = new Set()) {
  if (node?.type === 'Identifier' && !seen.has(node.name)) {
    seen.add(node.name);
    node = declarations.find(decl => decl.id?.name === node.name)?.init;
  }
  if (node?.type !== 'ObjectExpression') return null;
  const keys = new Set();
  for (const prop of node.properties) {
    if (prop.type !== 'SpreadElement') {
      keys.add(prop.key?.name ?? prop.key?.value);
      continue;
    }
    const spread = objectKeys(prop.argument, declarations, seen);
    if (!spread) return null;
    spread.forEach(key => keys.add(key));
  }
  return keys;
}

function scan({ route, tree }) {
  const { program } = parse(read(route + '.js'), {
    sourceType: 'unambiguous', sourceFilename: route + '.js',
  });
  const call = program.body.find(node => node.expression?.callee?.name === 'Page')?.expression;
  const declarations = program.body.flatMap(node => node.declarations || node.declaration?.declarations || []);
  const keys = objectKeys(call?.arguments[0], declarations);
  if (!keys) {
    // 运行时 app.js 仍会给它套封面，只是管理页列不出来
    console.warn(`[分享封面] 无法静态解析 ${route} 的页面定义，分享回调请直接写在 Page({...}) 或同文件的对象里`);
    return;
  }
  const timeline = keys.has('onShareTimeline');
  if (!timeline && !keys.has('onShareAppMessage')) return;

  const config = route + '.json';
  const title = fs.existsSync(path.join(root, config)) && JSON.parse(read(config)).navigationBarTitleText;
  const { name, ...source } = details[route] || {};
  return { route, tree, name: title || name || path.posix.basename(route), timeline, ...source };
}

const pages = routes.map(scan).filter(Boolean);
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

const output = path.join(root, 'pages/manage/shareCovers/sharePages.generated.js');
const content = [
  '// npm run share:scan 自动生成，请勿手动编辑。',
  'export const groupRows = [',
  ...[...groups, other].filter(group => group.pages.length).flatMap(group => [
    `  { name: ${JSON.stringify(group.name)}, rows: [`,
    ...flatten(group.pages).map(row => '    ' + JSON.stringify(row) + ','),
    '  ] },',
  ]),
  '];',
  '// 扫描时 app.json 里的全部页面。管理页拿它和运行时的页面表比对，发现新页面没扫到就提示重新扫描。',
  `export const scannedRoutes = ${JSON.stringify(routes.map(({ route }) => route))};`,
  '',
].join('\n');
// 开发者工具会监听文件变化，内容不变时避免触发重复编译；Windows 检出成 CRLF 时按同一份内容处理。
if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8').replace(/\r\n?/g, '\n') !== content) {
  fs.writeFileSync(output, content);
}
console.log(`[分享封面] 扫描 ${routes.length} 个页面，已接入 ${pages.length} 个，其中 ${pages.filter(p => p.timeline).length} 个支持朋友圈`);
