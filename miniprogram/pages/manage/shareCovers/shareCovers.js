import { checkAuth } from '../../../utils/user';
import { confirmDiscard } from '../../../utils/popup';
import {
  DEFAULT_SHARE_COVER,
  MAX_SHARE_COVER_BYTES,
  loadShareCovers,
  saveShareCover,
} from '../../../utils/shareCovers';
import { groupRows, scannedRoutes } from './sharePages.generated';

const defaultPage = { name: '全站默认封面', route: DEFAULT_SHARE_COVER };
const maxSizeText = MAX_SHARE_COVER_BYTES / 1024 + ' KB';
const pages = [defaultPage].concat(...groupRows.map(group => group.rows));

// 清单靠 npm run share:scan 生成，开发者工具编译时不会自动跑。拿运行时的页面表比一比，
// 新增或删掉的页面没扫到时在页面顶部提示，免得新页面悄悄漏掉。
function countUnscanned() {
  const runtime = typeof __wxConfig !== 'undefined' && Array.isArray(__wxConfig.pages) ? __wxConfig.pages : [];
  if (!runtime.length) return 0;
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
  const url = covers[page.route];
  const special = page.source || page.dynamic || page.timelineOnly;
  return { ...page, url, label: url ? '' : (special ? defaultSource(page, covers) : '') };
}

function visibleGroups(covers, keyword) {
  const query = keyword.trim().toLowerCase();
  if (!query) {
    return groupRows.map(group => ({ ...group, rows: group.rows.map(page => withCover(page, covers)) }));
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
      const covers = await loadShareCovers({ fresh: true });
      this.setData({ covers, groups: visibleGroups(covers, this.data.keyword) });
    } catch {
      this.setData({ loadError: true });
    } finally {
      this.setData({ loading: false });
    }
  },

  search(event) {
    const keyword = event.detail.value;
    this.setData({ keyword, groups: visibleGroups(this.data.covers, keyword) });
  },

  edit(event) {
    const selected = pages.find(page => page.route === event.currentTarget.dataset.route);
    const { covers } = this.data;
    const inherited = !selected.dynamic && covers[DEFAULT_SHARE_COVER];
    this.setData({
      selected,
      description: describeFallback(selected, covers),
      editing: true,
      draft: '',
      error: '',
      current: covers[selected.route] || inherited || '',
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
    if (busy || !covers[selected.route]) return;
    const global = selected.route === DEFAULT_SHARE_COVER;
    const { confirm } = await wx.showModal({
      title: global ? '移除全站默认封面？' : '恢复默认封面？',
      content: global
        ? '使用全站默认封面的页面将恢复原有分享方式。'
        : '移除「' + selected.name + '」的自定义封面后，' + description + '。',
      confirmText: '移除',
      confirmColor: '#ff383c', // 与 --color-red 一致：移除是破坏性操作
    });
    if (confirm) await this.persist('');
  },

  save() {
    if (this.data.draft) return this.persist(this.data.draft);
  },

  async persist(file) {
    const { busy, selected, keyword } = this.data;
    if (busy) return;
    this.setData({ busy: true, error: '' });
    try {
      let image;
      if (file) {
        image = wx.getFileSystemManager().readFileSync(file, 'base64');
        if (!image) throw new Error('图片读取失败');
      }
      const updated = await saveShareCover(selected.route, image);
      this.setData({ covers: updated, groups: visibleGroups(updated, keyword), editing: false });
      wx.showToast({ title: file ? '封面已保存' : '封面已移除' });
    } catch (error) {
      // 云函数给出的原因（图片过大、权限、并发修改）比笼统的「保存失败」有用
      this.setData({ error: error?.message || '保存失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
