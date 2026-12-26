import { checkAuth } from '../../../utils/user';
import { confirmDiscard } from '../../../utils/popup';
import {
  DEFAULT_SHARE_COVER,
  MAX_SHARE_COVER_BYTES,
  loadShareCovers,
  migrateShareCovers,
  moveShareCover,
  saveShareCover,
} from '../../../utils/shareCovers';
import { groupRows, pageIds } from '../../../utils/sharePages.generated';

const defaultPage = { name: '全站默认封面', route: DEFAULT_SHARE_COVER, id: DEFAULT_SHARE_COVER };
const maxSizeText = MAX_SHARE_COVER_BYTES / 1024 + ' KB';
const pageRows = [].concat(...groupRows.map(group => group.rows));
const pages = [defaultPage].concat(pageRows);
const knownIds = new Set(pages.map(page => page.id));
// 关联失效封面时选目标页面；同名页面（比如两个「信息反馈」）带上路径区分。
const linkTargets = pageRows.map(page => ({
  ...page,
  label: pageRows.some(other => other !== page && other.name === page.name) ? page.name + ' · ' + page.route : page.name,
}));

// 清单靠 npm run share:scan 生成，开发者工具编译时不会自动跑。拿运行时的页面表比一比，
// 新增或删掉的页面没扫到时在页面顶部提示，免得新页面悄悄漏掉。
function countUnscanned() {
  const runtime = typeof __wxConfig !== 'undefined' && Array.isArray(__wxConfig.pages) ? __wxConfig.pages : [];
  if (!runtime.length) return 0;
  const scannedRoutes = Object.keys(pageIds);
  const scanned = new Set(scannedRoutes);
  const current = new Set(runtime);
  return runtime.filter(route => !scanned.has(route)).length
    + scannedRoutes.filter(route => !current.has(route)).length;
}

function defaultSource(page, covers) {
  if (page.route === DEFAULT_SHARE_COVER) return '没有专属封面和内容图时使用';
  if (page.timelineOnly) return '按渠道显示';
  if (page.dynamic) return page.source;
  if (covers[DEFAULT_SHARE_COVER]) return '全站默认';
  return page.source || '微信默认';
}

// 弹窗里说明「没设专属封面时，分享实际用的是什么」，也用在恢复默认的确认框里。
function describeFallback(page, covers) {
  const hasDefault = Boolean(covers[DEFAULT_SHARE_COVER]);
  if (page.route === DEFAULT_SHARE_COVER) return '未设置时，各页面分享使用微信默认的页面截图';
  if (page.timelineOnly) {
    return '聊天分享使用' + (hasDefault ? '全站默认封面' : '微信默认截图') + '，朋友圈优先使用公告配图';
  }
  if (page.dynamic) return '分享时使用' + page.source + '，取不到时再用' + (hasDefault ? '全站默认封面' : '微信默认截图');
  if (hasDefault) return '分享时使用全站默认封面';
  return '分享时使用' + (page.source || '微信默认的页面截图');
}

// 右侧只在有信息量时才写：自定义了封面，或这页本来就有自己的图（内置封面、动态图）。
// 其余页面都是走全站默认或微信默认，顶部那张卡已经说明了，行里不再重复。
function withCover(page, covers) {
  const url = covers[page.id];
  const special = page.source || page.dynamic || page.timelineOnly;
  return { ...page, url, label: url ? '' : (special ? defaultSource(page, covers) : '') };
}

// 云端有图、但编号已不对应任何页面：页面删了，或挪目录时扫描没认出来。
// 只认编号格式，云端还没迁移的旧路径条目不算（云函数没更新时也不会把它们当成失效的去删）。
function orphanRows(covers, names) {
  return Object.keys(covers)
    .filter(id => /^[0-9a-f]{8}$/.test(id) && !knownIds.has(id))
    .map(id => ({ id, name: names[id] || '未知页面', url: covers[id], orphan: true, depth: 0 }));
}

function visibleGroups({ covers, names }, keyword) {
  const query = keyword.trim().toLowerCase();
  if (!query) {
    const orphans = orphanRows(covers, names);
    return groupRows.map(group => ({ ...group, rows: group.rows.map(page => withCover(page, covers)) }))
      .concat(orphans.length ? [{ name: '失效的封面', rows: orphans }] : []);
  }
  // 搜索时不分组，平铺结果，每行带实际页面路径。
  const rows = pages
    .filter(page => page.route !== DEFAULT_SHARE_COVER)
    .filter(page => page.name.toLowerCase().includes(query) || page.route.toLowerCase().includes(query))
    .map(page => ({ ...withCover(page, covers), depth: 0 }));
  return rows.length ? [{ name: '搜索结果', rows }] : [];
}

Page({
  data: {
    loading: true,
    loadError: false,
    keyword: '',
    groups: [],
    defaultPage,
    maxSizeText,
    unscanned: countUnscanned(),
    covers: {},
    names: {},
    linkTargets,
    editing: false,
    selected: null,
    draft: '',
    busy: false,
    error: '',
  },

  async onLoad() {
    try {
      if (await checkAuth(this, 99)) await this.reload();
    } finally {
      this.setData({ loading: false });
    }
  },

  async reload() {
    this.setData({ loading: true, loadError: false });
    try {
      let state = await loadShareCovers({ fresh: true });
      // 早期按页面路径存的封面，超级管理员第一次打开时顺手换成编号
      // 迁移失败不影响查看，下次打开再试
      if (state.legacy.length) {
        const routes = Object.fromEntries(pageRows.map(page => [page.route, { id: page.id, name: page.name }]));
        try {
          await migrateShareCovers(routes);
          state = await loadShareCovers({ fresh: true });
        } catch (error) {
          console.error('[分享封面] 迁移失败', error);
        }
      }
      this.show(state);
    } catch {
      this.setData({ loadError: true });
    } finally {
      this.setData({ loading: false });
    }
  },

  show({ covers, names }) {
    this.setData({ covers, names, groups: visibleGroups({ covers, names }, this.data.keyword) });
  },

  search(event) {
    const keyword = event.detail.value;
    this.setData({ keyword, groups: visibleGroups(this.data, keyword) });
  },

  edit(event) {
    const { id } = event.currentTarget.dataset;
    const { covers, names } = this.data;
    const selected = pages.find(page => page.id === id) || orphanRows(covers, names).find(page => page.id === id);
    if (!selected) return;
    const inherited = !selected.dynamic && !selected.orphan && covers[DEFAULT_SHARE_COVER];
    this.setData({
      selected,
      description: selected.orphan ? '原页面已不在小程序里' : describeFallback(selected, covers),
      editing: true,
      draft: '',
      error: '',
      current: covers[selected.id] || inherited || '',
    });
  },

  async close() {
    if (this.data.busy) return;
    if (await confirmDiscard(this, '', this.data.draft)) this.setData({ editing: false });
  },

  preview() {
    const url = this.data.draft || this.data.current;
    if (url) wx.previewImage({ urls: [url] });
  },

  async choose() {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      const { tempFiles } = await wx.chooseMedia({
        count: 1, mediaType: ['image'], sourceType: ['album'], sizeType: ['original'],
      });
      const file = tempFiles[0];
      if (file.size > MAX_SHARE_COVER_BYTES) {
        this.setData({ error: '图片超过 ' + maxSizeText + '，请压缩后重新选择。' });
        return;
      }
      const { type } = await wx.getImageInfo({ src: file.tempFilePath });
      if (!['png', 'jpeg', 'jpg'].includes(type)) {
        this.setData({ error: '请选择 PNG 或 JPG 图片。' });
        return;
      }
      this.setData({ draft: file.tempFilePath });
    } catch (error) {
      if (!error.errMsg?.includes('cancel')) this.setData({ error: '读取图片失败，请重新选择。' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async reset() {
    const { selected, busy, covers, description } = this.data;
    if (busy || !covers[selected.id]) return;
    const global = selected.id === DEFAULT_SHARE_COVER;
    const { confirm } = await wx.showModal({
      title: global ? '移除全站默认封面？' : selected.orphan ? '删除这张封面？' : '恢复默认封面？',
      content: global
        ? '使用全站默认封面的页面将恢复原有分享方式。'
        : selected.orphan ? '图片会一并删除。'
        : '移除「' + selected.name + '」的自定义封面后，' + description + '。',
      confirmText: selected.orphan ? '删除' : '移除',
      confirmColor: '#ff383c', // 与 --color-red 一致：移除是破坏性操作
    });
    if (confirm) await this.persist('');
  },

  save() {
    if (this.data.draft) return this.persist(this.data.draft);
  },

  // 失效的封面挪到选中的页面；目标页原来有封面就替换掉
  async link(event) {
    const { busy, selected, covers } = this.data;
    const target = linkTargets[event.detail.value];
    if (busy || !target) return;
    if (covers[target.id]) {
      const { confirm } = await wx.showModal({
        title: '替换「' + target.name + '」的封面？',
        content: '它现在的封面会被删除。',
        confirmText: '替换',
        confirmColor: '#ff383c',
      });
      if (!confirm) return;
    }
    this.setData({ busy: true, error: '' });
    try {
      await moveShareCover(selected.id, target.id, target.name);
      this.show(await loadShareCovers({ fresh: true }));
      this.setData({ editing: false });
      wx.showToast({ title: '已关联' });
    } catch (error) {
      this.setData({ error: error?.message || '关联失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async persist(file) {
    const { busy, selected } = this.data;
    if (busy) return;
    this.setData({ busy: true, error: '' });
    try {
      let image;
      if (file) {
        image = wx.getFileSystemManager().readFileSync(file, 'base64');
        if (!image) throw new Error('图片读取失败');
      }
      await saveShareCover(selected.id, selected.name, image);
      this.show(await loadShareCovers({ fresh: true }));
      this.setData({ editing: false });
      wx.showToast({ title: file ? '封面已保存' : selected.orphan ? '封面已删除' : '封面已移除' });
    } catch (error) {
      // 云函数给出的原因（图片过大、权限、并发修改）比笼统的「保存失败」有用
      this.setData({ error: error?.message || '保存失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
