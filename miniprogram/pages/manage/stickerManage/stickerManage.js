// 表情包审核（个性化功能，上游无）：先审后发
// 待审核：sticker 集合 verified=false；通过=update verified:true + check_time + manager_openid（与照片审核字段一致）
// 驳回/删除：curdOp remove（物理删记录；COS 文件保留不清理，量小无碍）
import { checkAuth, fillUserInfo } from "../../../utils/user";
import { getCatItem } from "../../../utils/cat";
import { formatDate } from "../../../utils/utils";
import { signCosUrl } from "../../../utils/common";
import api from "../../../utils/cloudApi";

const PAGE_SIZE = 20;
const app = getApp();

Page({
  data: {
    mode: 'pending', // pending 待审核 | history 审核记录
    pendingList: [],
    pendingLoading: false,
    historyList: [],
    historyLoading: false,
    historyNoMore: false,
    reviewing: false, // 单条操作锁
  },

  async onLoad() {
    if (await checkAuth(this, 1)) {
      await this.loadPending();
    }
  },

  async onShow() {
    // 从详情页等返回时刷新，红点/列表保持最新
    if (this.data.mode === 'pending') await this.loadPending();
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.mode || this.data.reviewing) return;
    this.setData({ mode });
    if (mode === 'history' && !this.data.historyList.length) this.loadHistory(true);
  },

  async onReachBottom() {
    if (this.data.mode === 'history') await this.loadHistory();
  },

  async loadPending() {
    if (this.data.pendingLoading) return;
    this.setData({ pendingLoading: true });
    try {
      const { result } = await app.cloud.db.collection('sticker').find(
        { verified: false },
        { sort: { create_date: -1 } }
      );
      const list = result || [];
      for (const item of list) {
        item.signedUrl = await signCosUrl(item.url);
        item.timeText = item.create_date ? formatDate(new Date(item.create_date), 'yyyy-MM-dd hh:mm') : '';
        try {
          const cat = await getCatItem(item.cat_id);
          item.catName = cat ? cat.name : '未知猫猫';
        } catch (e) {
          item.catName = '未知猫猫';
        }
      }
      await fillUserInfo(list, '_openid', 'userInfo');
      this.setData({ pendingList: list });
    } catch (e) {
      console.error('[stickerManage] 待审核加载失败:', e);
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    } finally {
      this.setData({ pendingLoading: false });
    }
  },

  async loadHistory(reset = false) {
    if (this.data.historyLoading || (!reset && this.data.historyNoMore)) return;
    const previous = reset ? [] : this.data.historyList;
    this.setData({ historyLoading: true });
    try {
      const { result: list } = await app.cloud.db.collection('sticker').find(
        { verified: true },
        { sort: { check_time: -1, create_date: -1, _id: -1 }, skip: previous.length, limit: PAGE_SIZE }
      );
      for (const item of list) {
        item.signedUrl = await signCosUrl(item.url);
        item.timeText = item.check_time ? formatDate(new Date(item.check_time), 'yyyy-MM-dd hh:mm') : '';
        try {
          const cat = await getCatItem(item.cat_id);
          item.catName = cat ? cat.name : '未知猫猫';
        } catch (e) {
          item.catName = '未知猫猫';
        }
      }
      await fillUserInfo(list, 'manager_openid', 'managerInfo');
      this.setData({
        historyList: previous.concat(list),
        historyNoMore: list.length < PAGE_SIZE,
      });
    } catch (e) {
      console.error('[stickerManage] 审核记录加载失败:', e);
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    } finally {
      this.setData({ historyLoading: false });
    }
  },

  previewSticker(e) {
    const url = e.currentTarget.dataset.url;
    const urls = (this.data.mode === 'pending' ? this.data.pendingList : this.data.historyList)
      .map(item => item.signedUrl).filter(Boolean);
    if (url) wx.previewImage({ urls, current: url });
  },

  async approve(e) {
    if (this.data.reviewing) return;
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    this.setData({ reviewing: true });
    wx.showLoading({ title: '通过中...', mask: true });
    try {
      let managerOpenid = '';
      try { managerOpenid = await api.getCurrentUserOpenid(); } catch (err) { }
      const result = await api.curdOp({
        operation: 'update',
        collection: 'sticker',
        item_id: id,
        data: {
          verified: true,
          check_time: new Date(),
          manager_openid: managerOpenid,
        }
      });
      if (!result || result.ok === false || result.matchedCount === 0 || result.n === 0) throw new Error('保存失败');
      this.setData({ pendingList: this.data.pendingList.filter(item => item._id !== id) });
      wx.showToast({ title: '已通过', icon: 'success' });
    } catch (err) {
      console.error('[stickerManage] 审核通过失败:', err);
      wx.showToast({ title: '操作失败，请重试', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ reviewing: false });
    }
  },

  async reject(e) {
    if (this.data.reviewing) return;
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const { confirm } = await wx.showModal({
      title: '驳回表情包',
      content: '驳回后该图将删除且不展示，确定吗？',
      confirmText: '驳回',
      confirmColor: '#d84a43',
    });
    if (!confirm) return;
    this.setData({ reviewing: true });
    wx.showLoading({ title: '驳回中...', mask: true });
    try {
      await api.curdOp({ operation: 'remove', collection: 'sticker', item_id: id });
      this.setData({ pendingList: this.data.pendingList.filter(item => item._id !== id) });
      wx.showToast({ title: '已驳回', icon: 'success' });
    } catch (err) {
      console.error('[stickerManage] 驳回失败:', err);
      wx.showToast({ title: '操作失败，请重试', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ reviewing: false });
    }
  },

  async deleteHistory(e) {
    if (this.data.reviewing) return;
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const { confirm } = await wx.showModal({
      title: '删除表情包',
      content: '删除后将不再展示，确定删除吗？',
      confirmText: '删除',
      confirmColor: '#d84a43',
    });
    if (!confirm) return;
    this.setData({ reviewing: true });
    wx.showLoading({ title: '删除中...', mask: true });
    try {
      await api.curdOp({ operation: 'remove', collection: 'sticker', item_id: id });
      this.setData({ historyList: this.data.historyList.filter(item => item._id !== id) });
      wx.showToast({ title: '已删除', icon: 'success' });
    } catch (err) {
      console.error('[stickerManage] 删除失败:', err);
      wx.showToast({ title: '删除失败，请重试', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ reviewing: false });
    }
  },
});
