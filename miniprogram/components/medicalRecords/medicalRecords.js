import api from "../../utils/cloudApi";
import { signCosUrl } from "../../utils/common";
import { MEDICAL_TYPE_NAMES, formatMedicalRecord, sortMedicalRecords, ymd } from "../../utils/medical";

// 左滑露出的删除按钮宽度（rpx）
const SWIPE_WIDTH = 150;

const app = getApp();

// 绝育信息原来存在 cat 文档上，后来改为医疗记录；老猫只有标记没有记录，
// 医疗 tab 里就完全看不到这条历史，需要提示管理员补一条。
function buildSterilizeHint(info, records) {
  if (!info || !info.sterilized) return null;
  if (records.some(record => record.type === 'sterilize')) return null;
  return { date: info.date };
}

function displayRecord(record) {
  return { ...formatMedicalRecord(record), offsetX: 0, thumbs: [] };
}

Component({
  properties: {
    catId: {
      type: String,
      value: '',
      observer(catId) {
        if (catId && this._attached) this.refresh();
      },
    },
  },

  data: {
    records: [],
    loading: true,
    // 原始绝育标记（cat.sterilized / sterilized_time）尚未生成医疗记录时的提示，{ date } 或 null
    sterilizeHint: null,
  },

  lifetimes: {
    attached() {
      this._attached = true;
      if (this.properties.catId) this.refresh();
    },
    detached() {
      this._attached = false;
      this._requestId = (this._requestId || 0) + 1;
    },
  },

  methods: {
    async refresh() {
      const catId = this.properties.catId;
      if (!catId) return;
      const requestId = this._requestId = (this._requestId || 0) + 1;
      this.setData({ loading: true });
      try {
        const [res, sterilizeInfo] = await Promise.all([
          api.medicalOp({ operation: 'list', cat_id: catId }),
          this.loadSterilizeInfo(catId),
        ]);
        if (requestId !== this._requestId) return;
        if (!res?.result) throw new Error(res?.msg || '加载失败');
        const records = sortMedicalRecords(res.data || []).map(displayRecord);
        this.setData({
          records,
          loading: false,
          sterilizeHint: buildSterilizeHint(sterilizeInfo, records),
        });
        this.signThumbs(records, requestId);
      } catch (error) {
        if (requestId !== this._requestId) return;
        console.error('[medicalRecords] 加载失败', error);
        wx.showToast({ title: '加载医疗记录失败', icon: 'none' });
        this.setData({ loading: false, sterilizeHint: null });
      }
    },

    // 读 cat 上的旧绝育标记（只读，失败不影响医疗记录列表）
    async loadSterilizeInfo(catId) {
      try {
        const { result } = await app.cloud.db.collection('cat').findOne({ _id: catId });
        if (!result) return null;
        return {
          // 只填了日期没勾「已绝育」的老数据同样算已绝育
          sterilized: !!result.sterilized || !!result.sterilized_time,
          date: ymd(result.sterilized_time),
        };
      } catch (error) {
        console.warn('[medicalRecords] 读取绝育标记失败', error);
        return null;
      }
    },

    // 卡片上的缩略图：私有读桶的裸地址要签名才能显示，签好一条填一条
    async signThumbs(records, requestId) {
      await Promise.all(records.map(async (record, index) => {
        if (!record.photos.length) return;
        const thumbs = await Promise.all(record.photos.map(url => signCosUrl(url).catch(() => url)));
        if (requestId !== this._requestId) return;
        this.setData({ [`records[${index}].thumbs`]: thumbs });
      }));
    },

    editor() {
      return this.selectComponent('#medicalEditor');
    },

    // 用原始绝育信息开一条绝育记录：有原日期就带进来，没有就让管理员自己选（不默认今天）
    addSterilizeRecord() {
      const hint = this.data.sterilizeHint;
      if (!hint) return;
      this.editor().open(null, { typeKey: 'sterilize', recordDate: hint.date || '' });
      // 没有原日期时日期留空、保存按钮禁用，这里说明一下原因
      if (!hint.date) wx.showToast({ title: '请先确认绝育日期', icon: 'none' });
    },

    addRecord() {
      this.closeSwipeActions();
      this.editor().open();
    },

    // 点卡片直接编辑；刚左滑过的这次点击不算
    tapRecord(e) {
      if (this._suppressRecordTap) return;
      const record = this.data.records.find(item => item._id === e.currentTarget.dataset.id);
      if (!record) return;
      if (this.data.records.some(item => item.offsetX)) {
        this.closeSwipeActions();
        return;
      }
      this.editor().open(record);
    },

    async onSaved() {
      await this.refresh();
      this.triggerEvent('recordsChanged');
    },

    async deleteRecord(e) {
      const record = this.data.records.find(item => item._id === e.currentTarget.dataset.id);
      if (!record) return;
      this.closeSwipeActions();
      const confirmation = await wx.showModal({
        title: '删除记录',
        content: `确定删除「${record.title || MEDICAL_TYPE_NAMES[record.type]}」吗？`,
        confirmText: '删除',
        confirmColor: '#d84a43',
      });
      if (!confirmation.confirm) return;
      wx.showLoading({ title: '删除中...', mask: true });
      try {
        const res = await api.medicalOp({ operation: 'remove', record_id: record._id });
        if (!res?.result) throw new Error(res?.msg || '删除失败');
        wx.hideLoading();
        wx.showToast({ title: '已删除', icon: 'success' });
        await this.refresh();
        this.triggerEvent('recordsChanged');
      } catch (error) {
        console.error('[medicalRecords] 删除失败', error);
        // 先关 loading 再提示：hideLoading 会连同 toast 一起关掉
        wx.hideLoading();
        wx.showToast({ title: error.message || '删除失败', icon: 'none' });
      }
    },

    closeSwipeActions(exceptIndex = -1) {
      const changes = {};
      this.data.records.forEach((record, index) => {
        if (index !== exceptIndex && record.offsetX) {
          changes[`records[${index}].offsetX`] = 0;
        }
      });
      if (Object.keys(changes).length) this.setData(changes);
    },

    touchStart(e) {
      this._suppressRecordTap = false;
      if (this.data.loading || !e.touches.length) return;
      const index = Number(e.currentTarget.dataset.index);
      const record = this.data.records[index];
      if (!record) return;
      const touch = e.touches[0];
      this.closeSwipeActions(index);
      this._swipe = {
        index,
        startX: touch.clientX,
        startY: touch.clientY,
        startOffset: record.offsetX || 0,
        windowWidth: wx.getSystemInfoSync().windowWidth || 375,
        moved: false,
        vertical: false,
      };
    },

    touchMove(e) {
      const swipe = this._swipe;
      if (!swipe || !e.touches.length || swipe.vertical) return;
      const touch = e.touches[0];
      const dx = touch.clientX - swipe.startX;
      const dy = touch.clientY - swipe.startY;
      if (!swipe.moved && Math.abs(dy) > Math.abs(dx)) {
        swipe.vertical = true;
        return;
      }
      if (Math.abs(dx) < 5) return;
      swipe.moved = true;
      const offsetX = Math.max(-SWIPE_WIDTH, Math.min(0, Math.round(swipe.startOffset + dx * 750 / swipe.windowWidth)));
      this.setData({ [`records[${swipe.index}].offsetX`]: offsetX });
    },

    touchEnd(e) {
      const swipe = this._swipe;
      if (!swipe) return;
      this._suppressRecordTap = swipe.moved || swipe.vertical || e.type === 'touchcancel';
      if (swipe.moved) {
        const dx = (e.changedTouches?.[0]?.clientX ?? swipe.startX) - swipe.startX;
        const deltaRpx = dx * 750 / swipe.windowWidth;
        const offsetX = swipe.startOffset === 0
          ? (deltaRpx < -60 ? -SWIPE_WIDTH : 0)
          : (deltaRpx > 60 ? 0 : -SWIPE_WIDTH);
        this.setData({ [`records[${swipe.index}].offsetX`]: offsetX });
      }
      this._swipe = null;
    },

  },
});
