import { toCatBrief, MAX_NEWS_CATS } from "../../../utils/cat";
import {
  generateUUID
} from "../../../utils/utils";
import {
  getPageUserInfo,
  checkAuth
} from "../../../utils/user";
import { markSaved, setUnsaved, syncUnsaved } from "../../../utils/popup";
import api from "../../../utils/cloudApi";
import { text as text_cfg } from "../../../config";
import { uploadFile } from "../../../utils/common"
const app = getApp();
Page({
  /**
   * 页面的初始数据
   */
  data: {
    appName: text_cfg.app_name,
    auth: false,
    user: {},
    news_id: 0,
    namelength: 0,
    namemaxlength: 30,
    titlelength: 0,
    titlemaxlength: 30,
    length: 0,
    maxlength: 800,
    photos: [],
    photos_path: [],
    photos_pathId: [],
    cover: 0,
    cover_path: "",
    cover_pathId: "",
    uploading: false,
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
      checked: true,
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
    this._draft = {};
    markSaved(this, this.draftValue());
    await checkAuth(this, 2);
  },

  // 文字框的内容不在 data 里，单独记一份；其余直接取 data
  draftValue() {
    const { buttons, modalButtons, cat_ids, cover, cover_path, photos, photos_path } = this.data;
    return {
      ...this._draft, type: buttons.map(b => b.checked), modal: modalButtons[1].checked, cat_ids,
      cover: cover ? cover.path : cover_path, photos: photos.map(p => p.file.path).concat(photos_path),
    };
  },

  syncDraft(patch) {
    Object.assign(this._draft, patch);
    syncUnsaved(this, this.draftValue());
  },

  onShow: async function () {
    await getPageUserInfo(this);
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

  getUInfo: function() {
    this.setData({
    showEdit: true
    });
  },
  closeEdit: function() {
    this.setData({
    showEdit: false
    });
  },

  async chooseImg(e) {
    if (this.data.photos.length == 9) {
      wx.showToast({
        title: '已满九张',
        icon: 'error',
        duration: 1000
      });
      return;
    }
    var res = await wx.chooseMedia({
      count: 9 - this.data.photos.length,
      mediaType: ['image'],
      sizeType: ["compressed"],
      sourceType: ['album'],
    })

    var photos = this.data.photos;
    for (const file of res.tempFiles) {
      photos.push({
        file: {
          path: file.tempFilePath,
          size: file.size
        }
      });
    }
    this.setData({
      photos: photos
    });
    this.syncDraft();
    console.log("[chooseImg] -", this.data.photos);
  },

  // 还没上传的本地图片，点 × 直接移除，不再二次确认
  deleteImg(event) {
    const photos = this.data.photos.slice();
    photos.splice(Number(event.currentTarget.dataset.index), 1);
    this.setData({ photos });
    this.syncDraft();
  },

  previewImg: function (event) {
    console.log("[previewImg] -", event);
    wx.previewImage({
      urls: [event.currentTarget.dataset.url]
    })
  },

  async chooseCover(e) {
    if (this.data.cover != 0) {
      wx.showToast({
        title: '只能选择一张封面',
        icon: 'error',
        duration: 1000
      });
      return;
    }
    var res = await wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ["compressed"],
      sourceType: ['album'],
    })

    for (const file of res.tempFiles) {
      this.setData({
        cover: {
          path: file.tempFilePath,
          size: file.size
        }
      });
    }
    this.syncDraft();
    console.log("[chooseCover] -", this.data.photos);
  },

  deleteCover() {
    this.setData({ cover: 0 });
    this.syncDraft();
  },

  async uploadAllImg() {
    const photos = this.data.photos;
    if (photos.length == 0) {
      return;
    }

    for (let i = 0; i < photos.length; ++i) {
      wx.showLoading({
        title: '正在上传(' + (photos.length - i) + ')',
        mask: true,
      });
      await this.uploadImg(photos[i], 0);
    }

    this.setData({
      uploading: false,
      photos: [],
    })

    wx.hideLoading();
  },

  async uploadCover() {
    const photo = this.data.cover;
    if (photo == 0) {
      return;
    }

    wx.showLoading({
      title: '正在上传封面',
      mask: true,
    });
    await this.uploadImg(photo, 1);

    this.setData({
      uploading: false,
      cover: 0,
    })

    wx.hideLoading();
  },

  async uploadImg(photo, type) { // type = 0 时上传图片 = 1 时上传封面
    this.setData({
      uploading: true,
    });

    var tempFilePath;
    if (type == 1) {
      tempFilePath = photo.path;
    } else {
      tempFilePath = photo.file.path;
    }
    //获取后缀
    const index = tempFilePath.lastIndexOf(".");
    const ext = tempFilePath.substr(index + 1);

    const that = this;
    const upRes = await uploadFile({
      filePath: tempFilePath, // 小程序临时文件路径
      cloudPath: '/news' + '/' + generateUUID() + '.' + ext, // 上传至云端的路径
    })

    console.log("[uploadImg] - upload Result: ", upRes);
    if (type == 0) { 
      that.data.photos_path.push(upRes.fileUrl);
      that.data.photos_pathId.push(upRes.fileId);
      that.setData({
        photos_path: that.data.photos_path,
        photos_pathId: that.data.photos_pathId
      });
    } else { // 上传封面，更新路径 cover_path
      that.setData({
        cover_path: upRes.fileUrl,
        cover_pathId: upRes.fileId
      });
    }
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

  async bindSubmit(e) {
    var submitData = e.detail.value;
    const that = this;
    console.log("[bindSubmit] - submit data: ", submitData);
    if (!submitData.title) {
      wx.showToast({
        title: '请填写标题后再发布哦',
        icon: 'none'
      })
      return;
    }

    // 上传图片
    await this.uploadCover();
    await this.uploadAllImg();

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
      userNickname: (submitData.name || '').trim() || text_cfg.app_name,
      date: api.getDate(),
      title: submitData.title,
      mainContent: submitData.mainContent,
      coverPath: that.data.cover_path,
      coverPathId: that.data.cover_pathId,
      photosPath: that.data.photos_path,
      photosPathId: that.data.photos_pathId,
      class: classBelongto,
      setNewsModal: setNewsModal,
      // 新数据存 cat_ids；cat_id 留第一只，旧版本小程序也能显示
      cat_ids: that.data.cat_ids,
      cat_id: that.data.cat_ids[0] || ""
    };
    console.log("[bindSubmit] - data: ", data);

    const res = await api.curdOp({
      operation: "add",
      collection: "news",
      data: data
    });
    console.log("newOp(create) Result:", res);
    if (!res || !res.ok) {
      wx.showToast({ title: '发布失败，请重试', icon: 'none' });
      return;
    }
    setUnsaved(this, false);
    that.setData({
      news_id: res.insertedId
    });
    wx.showToast({
      title: '发布成功',
      icon: 'success',
      duration: 1000
    });
    // 让下层的详情页、列表页回来时重新拉取
    getCurrentPages().forEach(p => { p._newsDirty = true; });
    setTimeout(wx.navigateBack, 1000);
  },

  // 没有权限，返回上一页
  goBack() {
    wx.navigateBack();
  }
})
