import api from "../../../../utils/cloudApi";
import { signCosUrl } from "../../../../utils/common";
import { isManagerAsync } from "../../../../utils/user";
import { formatMedicalRecord, MAX_MEDICAL_PHOTOS, pickMedicalPhotos, uploadMedicalPhoto } from "../../../../utils/medical";

Page({
  data: {
    loading: true,
    errorText: '',
    record: null,
    photos: [],
    maxPhotos: MAX_MEDICAL_PHOTOS,
    isManager: false,
  },

  onLoad(options) {
    this.recordId = options.record_id || '';
    this.catId = options.cat_id || '';
    this.loadRecord();
    // 管理员：底部有编辑、删除，照片区可以直接添加
    isManagerAsync().then(isManager => {
      this.setData({ isManager: !!isManager });
    }).catch(error => {
      console.warn('[medicalDetail] 管理员身份判定失败', error);
    });
  },

  async loadRecord() {
    if (!this.recordId) {
      this.setData({ loading: false, errorText: '缺少记录ID' });
      return;
    }
    this.setData({ loading: true, errorText: '' });
    try {
      const res = await api.medicalOp({ operation: 'get', record_id: this.recordId });
      if (!res || res.result !== true || !res.data) {
        throw new Error((res && res.msg) || '加载失败');
      }
      const record = formatMedicalRecord(res.data);
      if (!this.catId) this.catId = record.cat_id || '';
      // 私有读桶：库里的裸地址必须签名后才能加载，否则 403（图片空白）
      const photos = await Promise.all(record.photos.map(async url => {
        try {
          return await signCosUrl(url);
        } catch (error) {
          console.warn('[medicalDetail] 照片签名失败', error);
          return url;
        }
      }));
      this.setData({ loading: false, record, photos });
      wx.setNavigationBarTitle({ title: record.type === 'vaccine' ? '疫苗详情' : '医疗记录' });
    } catch (error) {
      console.error('[medicalDetail] 加载失败', error);
      this.setData({ loading: false, record: null, errorText: error.message || '加载失败' });
    }
  },

  previewPhoto(e) {
    const current = e.currentTarget.dataset.src;
    if (!current) return;
    wx.previewImage({ current, urls: this.data.photos });
  },

  editRecord() {
    if (this.data.record) this.selectComponent('#medicalEditor').open(this.data.record);
  },

  // 照片区的「添加」格：选完直接上传并追加到这条记录，不经过编辑弹窗
  async addPhotos() {
    const record = this.data.record;
    if (!record || this.addingPhotos) return;
    const paths = await pickMedicalPhotos(MAX_MEDICAL_PHOTOS - record.photos.length);
    if (!paths.length) return;
    this.addingPhotos = true;
    wx.showLoading({ title: '上传中...', mask: true });
    try {
      const urls = [];
      for (const path of paths) urls.push(await uploadMedicalPhoto(record.cat_id || this.catId, path));
      const res = await api.medicalOp({ operation: 'update', record_id: record._id, data: { photos: record.photos.concat(urls) } });
      if (!res?.result) throw new Error(res?.msg || '保存失败');
      wx.hideLoading();
      wx.showToast({ title: '已添加', icon: 'success' });
      this.onSaved();
    } catch (error) {
      console.error('[medicalDetail] 添加照片失败', error);
      wx.hideLoading();
      wx.showToast({ title: error.message || '添加失败', icon: 'none' });
    } finally {
      this.addingPhotos = false;
    }
  },

  onSaved() {
    this.loadRecord();
    this.notifyChanged();
  },

  async deleteRecord() {
    const record = this.data.record;
    if (!record) return;
    const confirmation = await wx.showModal({
      title: '删除记录',
      content: `确定删除「${record.title || record.typeName}」吗？`,
      confirmText: '删除',
      confirmColor: '#d84a43',
    });
    if (!confirmation.confirm) return;
    wx.showLoading({ title: '删除中...', mask: true });
    try {
      const res = await api.medicalOp({ operation: 'remove', record_id: record._id });
      if (!res?.result) throw new Error(res?.msg || '删除失败');
      wx.hideLoading();
      this.notifyChanged();
      wx.navigateBack();
      wx.showToast({ title: '已删除', icon: 'success' });
    } catch (error) {
      console.error('[medicalDetail] 删除失败', error);
      wx.hideLoading();
      wx.showToast({ title: error.message || '删除失败', icon: 'none' });
    }
  },

  // 让上一页（猫详情的时间线、管理页的医疗 tab）回来时刷新
  notifyChanged() {
    const pages = getCurrentPages();
    const prev = pages[pages.length - 2];
    if (prev && typeof prev.onMedicalRecordsChanged === 'function') prev.onMedicalRecordsChanged();
  },

  retry() {
    this.loadRecord();
  },
});
