// 医疗记录编辑弹窗：管理页列表和记录详情页共用。
// 用法：selectComponent 拿到实例后调 open(record?, options?)；保存成功触发 saved 事件。
// 照片选好后先只在本地预览，点保存时才上传，取消编辑不会在存储上留下没用的文件。
import { confirmDiscard } from "../../utils/popup";
import api from "../../utils/cloudApi";
import { formatDate } from "../../utils/utils";
import { signCosUrl } from "../../utils/common";
import { MEDICAL_TYPES, MEDICAL_TYPE_NAMES, MAX_MEDICAL_PHOTOS, ymd, pickMedicalPhotos, uploadMedicalPhoto } from "../../utils/medical";
// 有「下次时间」的类型：疫苗是有效期，驱虫是下次驱虫时间，都存在 expire_date
const EXPIRE_TYPES = ['vaccine', 'deworm'];

function emptyForm() {
  return {
    typeIndex: 0,
    title: '',
    record_date: formatDate(new Date(), 'yyyy-MM-dd'),
    hospital: '',
    description: '',
    expire_date: '',
    next_vaccine_date: '',
    // 每项 { url } 是已入库的原始地址，{ path } 是还没上传的本地临时文件
    photos: [],
    // 主导人：非必填。owner 是展示名，owner_openid 仅在「从用户中选择」时回填
    owner: '',
    owner_openid: '',
  };
}

function formFromRecord(record) {
  const form = emptyForm();
  const typeIndex = MEDICAL_TYPES.findIndex(type => type.key === record.type);
  return {
    ...form,
    typeIndex: Math.max(0, typeIndex),
    title: record.title || '',
    record_date: ymd(record.record_date),
    hospital: record.hospital || '',
    description: record.description || '',
    // 老的驱虫记录可能把下次时间存在 next_vaccine_date，编辑时并到 expire_date，保存不丢
    expire_date: ymd(record.expire_date) || (record.type === 'deworm' ? ymd(record.next_vaccine_date) : ''),
    next_vaccine_date: record.type === 'vaccine' ? ymd(record.next_vaccine_date) : '',
    photos: (record.photos || []).filter(url => typeof url === 'string' && url)
      .slice(0, MAX_MEDICAL_PHOTOS).map(url => ({ url })),
    owner: record.owner || '',
    owner_openid: record.owner_openid || '',
  };
}

Component({
  properties: {
    catId: { type: String, value: '' },
  },

  data: {
    show: false,
    editingId: '',
    form: emptyForm(),
    // 与 form.photos 一一对应的展示地址：已入库的签名后地址，或本地临时路径
    photoViews: [],
    types: MEDICAL_TYPES,
    maxPhotos: MAX_MEDICAL_PHOTOS,
    expireTypes: EXPIRE_TYPES,
    showUserPicker: false,
    pickerKeyword: '',
    pickerUsers: [],
    pickerLoading: false,
    submitting: false,
    canSave: false,
  },

  observers: {
    'form.**': function () {
      const form = this.data.form;
      const type = MEDICAL_TYPES[form.typeIndex]?.key;
      this.setData({ canSave: !!(type && form.record_date && (type === 'sterilize' || form.title.trim())) });
    },
  },

  methods: {
    // record 为空表示新增；options.typeKey / recordDate 用于预填（如补绝育记录）
    async open(record, options = {}) {
      let form;
      if (record) {
        form = formFromRecord(record);
      } else {
        form = emptyForm();
        if (options.typeKey) form.typeIndex = Math.max(0, MEDICAL_TYPES.findIndex(type => type.key === options.typeKey));
        if (options.recordDate !== undefined) form.record_date = options.recordDate;
      }
      this._initialForm = JSON.parse(JSON.stringify(form));
      this.setData({
        show: true,
        editingId: record ? record._id : '',
        form,
        photoViews: form.photos.map(() => ''),
        showUserPicker: false,
        pickerKeyword: '',
        pickerUsers: [],
      });
      // 私有读桶：库里存的是裸地址，展示前必须签名，否则 403（图片空白）
      this.signPhotoViews();
    },

    async close() {
      if (this.data.submitting) return;
      if (await confirmDiscard(this, this._initialForm, this.data.form)) this.setData({ show: false });
    },

    async signPhotoViews() {
      const photos = this.data.form.photos;
      const views = await Promise.all(photos.map(async item => {
        if (item.path) return item.path;
        try {
          return await signCosUrl(item.url);
        } catch (error) {
          console.warn('[medicalEditor] 照片签名失败', error);
          return item.url;
        }
      }));
      // 签名期间照片可能被删改，只在列表没变时写回
      if (JSON.stringify(this.data.form.photos) === JSON.stringify(photos)) {
        this.setData({ photoViews: views });
      }
    },

    onTypeChange(e) {
      this.setData({ 'form.typeIndex': Number(e.detail.value) });
    },

    onDateChange(e) {
      this.setData({ [`form.${e.currentTarget.dataset.field}`]: e.detail.value });
    },

    onInput(e) {
      this.setData({ [`form.${e.currentTarget.dataset.field}`]: e.detail.value });
    },

    // ---- 主导人（非必填）：手输 or 从用户里勾选 ----
    onOwnerInput(e) {
      // 手输后清掉之前勾选的 openid，避免「显示名和账号对不上」
      this.setData({ 'form.owner': e.detail.value, 'form.owner_openid': '' });
    },

    clearOwner() {
      this.setData({ 'form.owner': '', 'form.owner_openid': '' });
    },

    async toggleUserPicker() {
      const next = !this.data.showUserPicker;
      this.setData({ showUserPicker: next });
      if (next && !this.data.pickerUsers.length) await this.loadPickerUsers('');
    },

    async loadPickerUsers(keyword) {
      if (this._loadingUsers) return;
      this._loadingUsers = true;
      this.setData({ pickerLoading: true });
      try {
        const res = await api.userOp({ op: 'list', keyword: keyword || '', limit: 30 });
        const list = (res && res.result) || [];
        const users = await Promise.all(list.map(async item => {
          let avatar = item.avatarUrl || '';
          if (avatar) {
            try {
              avatar = await signCosUrl(avatar);
            } catch (error) {
              console.warn('[medicalEditor] 头像签名失败', error);
            }
          }
          return { openid: item.openid || '', name: item.name || '', avatar };
        }));
        this.setData({ pickerUsers: users.filter(item => item.name) });
      } catch (error) {
        console.error('[medicalEditor] 用户列表加载失败', error);
        wx.showToast({ title: '用户列表加载失败', icon: 'none' });
        this.setData({ pickerUsers: [] });
      } finally {
        this._loadingUsers = false;
        this.setData({ pickerLoading: false });
      }
    },

    onPickerKeyword(e) {
      const keyword = e.detail.value;
      this.setData({ pickerKeyword: keyword });
      clearTimeout(this._pickerTimer);
      this._pickerTimer = setTimeout(() => this.loadPickerUsers(keyword.trim()), 350);
    },

    pickUser(e) {
      const { openid, name } = e.currentTarget.dataset;
      this.setData({ 'form.owner': name || '', 'form.owner_openid': openid || '', showUserPicker: false });
    },

    // ---- 照片 ----
    previewPhoto(e) {
      const views = this.data.photoViews.filter(Boolean);
      if (!views.length) return;
      wx.previewImage({ current: this.data.photoViews[Number(e.currentTarget.dataset.index) || 0], urls: views });
    },

    removePhoto(e) {
      const index = Number(e.currentTarget.dataset.index);
      const photos = this.data.form.photos.slice();
      const views = this.data.photoViews.slice();
      photos.splice(index, 1);
      views.splice(index, 1);
      this.setData({ 'form.photos': photos, photoViews: views });
    },

    // 选照片只压缩、不上传
    async chooseRecordPhotos() {
      const paths = await pickMedicalPhotos(MAX_MEDICAL_PHOTOS - this.data.form.photos.length);
      if (!paths.length) return;
      const photos = this.data.form.photos.concat(paths.map(path => ({ path }))).slice(0, MAX_MEDICAL_PHOTOS);
      const views = this.data.photoViews.concat(paths).slice(0, MAX_MEDICAL_PHOTOS);
      this.setData({ 'form.photos': photos, photoViews: views });
    },

    // 保存时才上传本地照片，返回入库用的原始地址列表
    async uploadPendingPhotos() {
      const urls = [];
      for (const item of this.data.form.photos) {
        if (item.url) {
          urls.push(item.url);
          continue;
        }
        urls.push(await uploadMedicalPhoto(this.properties.catId, item.path));
      }
      // 已上传的换成入库地址：保存失败后重试不会重复上传（展示地址仍用本地路径，不用重新签名）
      this.setData({ 'form.photos': urls.map(url => ({ url })) });
      return urls;
    },

    async save() {
      if (this.data.submitting || !this.data.canSave) return;
      const { form, editingId } = this.data;
      const type = MEDICAL_TYPES[form.typeIndex].key;
      this.setData({ submitting: true });
      wx.showLoading({ title: '保存中...', mask: true });
      try {
        const photos = await this.uploadPendingPhotos();
        const data = {
          type,
          title: form.title.trim() || MEDICAL_TYPE_NAMES[type],
          record_date: form.record_date,
          hospital: form.hospital.trim(),
          description: form.description.trim(),
          expire_date: EXPIRE_TYPES.includes(type) ? form.expire_date : '',
          next_vaccine_date: type === 'vaccine' ? form.next_vaccine_date : '',
          photos,
          owner: (form.owner || '').trim(),
          owner_openid: form.owner_openid || '',
        };
        const request = editingId
          ? { operation: 'update', record_id: editingId, data }
          : { operation: 'add', data: { ...data, cat_id: this.properties.catId } };
        const res = await api.medicalOp(request);
        if (!res?.result) throw new Error(res?.msg || '保存失败');
        wx.hideLoading();
        this.setData({ show: false, submitting: false });
        this.triggerEvent('saved', { recordId: editingId || res.data?._id || '' });
        wx.showToast({ title: '保存成功', icon: 'success' });
      } catch (error) {
        console.error('[medicalEditor] 保存失败', error);
        // 先关 loading 再提示：hideLoading 会连同 toast 一起关掉
        wx.hideLoading();
        this.setData({ submitting: false });
        wx.showToast({ title: error.message || '保存失败', icon: 'none' });
      }
    },
  },
});
