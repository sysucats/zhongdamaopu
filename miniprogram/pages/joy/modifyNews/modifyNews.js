import {
  getPageUserInfo,
  checkAuth
} from "../../../utils/user";
import { markSaved, setUnsaved, syncUnsaved } from "../../../utils/popup";
import api from "../../../utils/cloudApi";
import { signCosUrl } from "../../../utils/common";
import { getCatBrief, toCatBrief, catIdsOf, MAX_NEWS_CATS } from "../../../utils/cat";
const app = getApp();
Page({

  /**
   * 页面的初始数据
   */
  data: {
    news_id: 0,
    news: 0,
    isAuth: false,
    auth: false,
    user: {},
    namelength: 0,
    namemaxlength: 30,
    titlelength: 0,
    titlemaxlength: 30,
    length: 0,
    maxlength: 800,
    photos_path: [],
    // 关联猫猫（选填）
    cat_ids: [],
    cats: [],
    maxCats: MAX_NEWS_CATS,
    showCatPicker: false,
    dirty: false,
    buttons: [{
      id: 0,
      name: '领养',
      checked: false,
    }, {
      id: 1,
      name: '救助',
      checked: false,
    }, {
      id: 2,
      name: '活动',
      checked: false,
    }, {
      id: 3,
      name: '其他',
      checked: false,
    }],
    modalButtons: [{
      id: 0,
      name: '否',
      checked: true,
    }, {
      id: 1,
      name: '是',
      checked: false,
    }],
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    this.setData({
      news_id: options.news_id
    })
    await Promise.all([
      this.loadNews(),
      checkAuth(this, 2)
    ])
  },

  onShow: async function () {
    await getPageUserInfo(this);
  },

  async loadNews() {
    const that = this;
    const { result } = await app.cloud.db.collection('news').findOne({
      _id: this.data.news_id
    })
    console.log("[loadNews] - NewsDetail:", result);

    if (result.coverPath) {
      result.coverPath = await signCosUrl(result.coverPath);
    }
    const signedPhotosPath = await Promise.all((result.photosPath || []).map(val => signCosUrl(val)));

    for (var i = 0; i < that.data.buttons.length; i++) {
      if (that.data.buttons[i].name == result.class) {
        that.data.buttons[i].checked = true;
      }
    }
    var modalButtons = [{
      id: 0,
      name: '否',
      checked: true,
    }, {
      id: 1,
      name: '是',
      checked: false,
    }];
    if (result.setNewsModal == true) {
      modalButtons = [{
        id: 0,
        name: '否',
        checked: false,
      }, {
        id: 1,
        name: '是',
        checked: true,
      }];
    }
    that.setData({
      news: result,
      photos_path: signedPhotosPath,
      titlelength: result.title.length,
      length: result.mainContent.length,
      buttons: that.data.buttons,
      modalButtons: modalButtons,
    })

    await that.loadCatInfo(result);
    this._draft = {
      name: result.userNicknameLastModify || result.userNickname,
      title: result.title,
      content: result.mainContent,
    };
    markSaved(this, this.draftValue());
  },

  // 文字框的内容不在 data 里，单独记一份；分类、弹窗、猫猫直接取 data
  draftValue() {
    const { buttons, modalButtons, cat_ids } = this.data;
    return { ...this._draft, type: buttons.map(b => b.checked), modal: modalButtons[1].checked, cat_ids };
  },

  syncDraft(patch) {
    if (!this._draft) return;
    Object.assign(this._draft, patch);
    syncUnsaved(this, this.draftValue());
  },

  // 读取已有公告关联的猫猫（兼容只有 cat_id 的老公告）；已删除的猫静默去掉
  async loadCatInfo(news) {
    const ids = catIdsOf(news);
    const briefs = ids.length ? await getCatBrief(ids) : {};
    const cats = ids.map(id => briefs[id]).filter(Boolean);
    this.setData({ cats, cat_ids: cats.map(c => c._id) });
  },

  openCatPicker() {
    this.setData({ showCatPicker: true });
  },

  closeCatPicker() {
    this.setData({ showCatPicker: false });
  },

  // 选一只就追加一只（已选的在列表里标「已添加」），满了不再追加
  onCatSelected(e) {
    const cat = e.detail || {};
    const picker = this.selectComponent("#newsCatPicker");
    if (picker) {
      picker.hide();
    }
    this.setData({ showCatPicker: false });
    const brief = toCatBrief(cat, cat.avatar);
    if (!brief || this.data.cat_ids.includes(brief._id) || this.data.cat_ids.length >= MAX_NEWS_CATS) {
      return;
    }
    this.setData({
      cat_ids: this.data.cat_ids.concat(brief._id),
      cats: this.data.cats.concat(brief),
    });
    this.syncDraft();
  },

  removeCat(e) {
    const id = e.detail.id;
    this.setData({
      cat_ids: this.data.cat_ids.filter(x => x !== id),
      cats: this.data.cats.filter(c => c._id !== id),
    });
    this.syncDraft();
  },

  previewImg: function (event) {
    const that = this;
    console.log("[previewImg] -", event);
    wx.previewImage({
      current: that.data.photos_path[event.currentTarget.dataset.index],
      urls: that.data.photos_path
    })
  },

  previewCover: function (event) {
    console.log("[previewCover] -", event);
    wx.previewImage({
      urls: [event.currentTarget.dataset.url]
    })
  },

  bindInputName(e) {
    var inputData = e.detail.value;
    this.setData({
      namelength: inputData.length
    })
    this.syncDraft({ name: inputData });
  },

  bindInputTitle(e) {
    var inputData = e.detail.value;
    this.setData({
      titlelength: inputData.length
    })
    this.syncDraft({ title: inputData });
  },

  bindInput(e) {
    var inputData = e.detail.value;
    this.setData({
      length: inputData.length
    })
    this.syncDraft({ content: inputData });
  },

  async getUInfo() {
    await getPageUserInfo(this);
  },

  radioButtonTap: function (e) {
    console.log("[radioButtonTap] -", e);
    let id = e.currentTarget.dataset.id;
    for (let i = 0; i < this.data.buttons.length; i++) {
      if (this.data.buttons[i].id == id) {
        this.data.buttons[i].checked = true;
      } else {
        this.data.buttons[i].checked = false;
      }
    }
    this.setData({
      buttons: this.data.buttons
    })
    this.syncDraft();
  },

  onModalSwitchChange(e) {
    const selectedId = e.detail.value ? 1 : 0;
    this.setData({
      modalButtons: this.data.modalButtons.map(item => ({ ...item, checked: item.id === selectedId })),
    });
    this.syncDraft();
  },

  async bindSubmit(e) {
    var submitData = e.detail.value;
    console.log(submitData);
    if (!submitData.title) {
      wx.showToast({
        title: '标题不能为空',
        icon: 'none'
      })
      return;
    }

    var classBelongto = "";
    for (let i = 0; i < this.data.buttons.length; i++) {
      if (this.data.buttons[i].checked == true) {
        classBelongto = this.data.buttons[i].name;
      }
    }

    var setNewsModal = false;
    if (this.data.modalButtons[1].checked == true) {
      setNewsModal = true;
    }

    var data = {
      openidLastModify: this.data.user.openid,
      userNicknameLastModify: submitData.name,
      dateLastModify: api.getDate(),
      title: submitData.title,
      mainContent: submitData.mainContent,
      class: classBelongto,
      setNewsModal: setNewsModal,
      // 新数据存 cat_ids；cat_id 留第一只，旧版本小程序也能显示
      cat_ids: this.data.cat_ids,
      cat_id: this.data.cat_ids[0] || "",
    }

    const resModal = await wx.showModal({
      content: '确认修改'
    })
    if (resModal.confirm) {
      await this.doModify(this.data.news_id, data)
    }
  },

  async doModify(item_id, item_data) {
    console.log(item_id, item_data);
    const res = (await api.curdOp({
      operation: "update",
      collection: "news",
      item_id: item_id,
      data: item_data
    })).result;
    console.log("[doModify] - 修改成功", res);
    setUnsaved(this, false);
    wx.showToast({
      title: '修改成功',
      icon: 'success',
      duration: 1000
    })
    // 让下层的详情页、列表页回来时重新拉取
    getCurrentPages().forEach(p => { p._newsDirty = true; });
    setTimeout(wx.navigateBack, 1000)
  },
})