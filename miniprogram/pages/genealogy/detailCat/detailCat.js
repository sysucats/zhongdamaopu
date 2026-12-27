import config from "../../../config";
import { formatMedicalRecord, sortMedicalRecords } from "../../../utils/medical";
import {
  shareTo,
  getCurrentPath,
  checkMultiClick,
  formatDate,
  deepcopy
} from "../../../utils/utils";
import {
  checkCanUpload,
  checkCanComment,
  checkCanFeedback,
  checkCanRating,
  checkCanAdopt,
  isManagerAsync,
  getUser
} from "../../../utils/user";
import {
  getCatCommentCount
} from "../../../utils/comment";
import {
  setVisitedDate,
  getAvatar,
  getCatItem,
  getCatItemMulti
} from "../../../utils/cat";
import {
  getGlobalSettings
} from "../../../utils/page";
import { convertRatingList, genDefaultRating } from "../../../utils/rating";
import { showMpcode } from "../../../utils/mpcode";
import { signCosUrl } from "../../../utils/common";
import api from "../../../utils/cloudApi";
import { isDemoMode, getDemoCat } from "../../../utils/demo";
import { trackViewCat, refreshAchievements } from "../../../utils/achievement";

const app = getApp();

import { loadUserBadge, loadBadgeDefMap, loadCatBadge, mergeAndSortBadges, } from "../../../utils/badge";
import { toTime } from "../../../utils/dateQuery";

const max_follow_cats = 30; // 最大的猫猫关注数量

// 档案里的 nickname 可能是数组、顿号/逗号串或空，统一拼成展示用字符串
function formatNickname(raw) {
  if (!raw) return '';
  const list = Array.isArray(raw) ? raw : String(raw).split(/[、,，/|]+/);
  return list.map(x => String(x || '').trim()).filter(Boolean).join('、');
}

// 获取照片的排序功能
const photoOrder = [{
  key: 'shooting_date',
  order: 'desc',
  name: '最近拍摄'
},
{
  key: 'shooting_date',
  order: 'asc',
  name: '最早拍摄'
},
{
  key: 'mdate',
  order: 'desc',
  name: '最近收录'
},
{
  key: 'mdate',
  order: 'asc',
  name: '最早收录'
},
]

Page({

  /**
   * 页面的初始数据
   */
  data: {
    cat: {},
    album: [], // 所有照片
    bottomText: config.text.detail_cat.bottom_text_loading,
    showHoverHeader: false, // 显示浮动的相册标题
    // 自定义顶栏：按钮行位置随胶囊定，bottom 为顶栏总高（px），用来给精选图加高
    nav: { top: 24, height: 32, bottom: 0, right: 0 },
    navSolid: false, // 滚出精选图后顶栏是否垫底色
    headerStuck: false, // 相册标题是否吸顶贴在顶栏下沿
    plusHidden: false, // 悬浮 + 按钮是否已滑出屏幕右侧（向下滑时隐藏）
    canvas: {}, // 画布的宽高
    canUpload: false, // 是否可以上传照片
    canComment: false, // 是否可以使用便利贴墙
    canFeedback: false, // 是否可以反馈
    canRating: false, // 是否可以评分
    canAdopt: false, // 是否可以提交领养申请
    showGallery: false,
    galleryPhotos: [],
    currentImg: 0, // 预览组件当前预览的图片
    photoOrderSelectorRange: photoOrder,
    photoOrderSelectorKey: "name",
    photoOrderSelected: 0,

    // 领养状态
    adopt_desc: config.cat_status_adopt,
    text_cfg: config.text,

    activeUserBadge: -1,

    // 是否展开评分详情
    showDetailRating: false,

    // 医疗记录相关
    showMedicalHistory: false,
    medicalTimeline: [],

  },

  jsData: {
    // 页面设置，从global读取
    page_settings: {},
    photoMax: 0,
    albumMax: 0,
    loadingAlbum: false,
    whichGallery: "", // 预览时记录展示的gallery是精选还是相册
    infoHeight: 0, // 单位是px
    heights: {}, // 系统的各种heights
    cat_id: "",
    album_raw: [],
    badgeDefMap: null,
    lastScrollTop: 0 // 上一次滚动位置，用来判断滑动方向
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    this.jsData.cat_id = options.cat_id;
    this.initNavBar();

    // 首屏加速：同步读取列表页塞进 globalData 的猫数据，立即渲染基础信息，
    // 之后 loadCat 从数据库拉全量数据覆盖刷新
    const init = app.globalData.pendingCatDetail;
    app.globalData.pendingCatDetail = null;
    if (init && init.cat && init.cat._id === this.jsData.cat_id
      && Date.now() - (init.ts || 0) < 30000) {
      this.setData({ cat: this.buildInitCat(init.cat) });
    }

    // 判断是否为管理员：不阻塞加载，结果回来再刷新视图
    isManagerAsync(3).then(is_manager => {
      this.setData({ is_manager });
    }).catch(e => console.warn('isManagerAsync failed:', e));

    // 先判断一下这个用户在12小时之内有没有点击过这只猫
    if (!checkMultiClick(this.jsData.cat_id)) {
      console.log("[onLoad] - Add click for cat", this.jsData.cat_id);
      wx.setStorage({
        key: this.jsData.cat_id,
        data: new Date(),
      });
      // 增加click数：写操作，不阻塞页面加载
      api.curdOp({
        operation: "inc",
        type: "pop",
        collection: "cat",
        item_id: this.jsData.cat_id
      }).catch(e => console.warn('inc pop failed:', e));
    }

    // 记录访问时间，消除"有新相片"
    setVisitedDate(this.jsData.cat_id);

    // 成就：浏览猫猫
    trackViewCat(this.jsData.cat_id);

    // 页面设置（带缓存），与猫数据加载并行
    this.jsData.settingsPromise = getGlobalSettings('detailCat').then(s => {
      this.jsData.page_settings = s || {};
      this.setData({
        photoPopWeight: this.jsData.page_settings['photoPopWeight'] || 10
      });
    }).catch(() => {
      this.jsData.page_settings = this.jsData.page_settings || {};
    });

    // 加载猫猫、是否开启上传、便利贴留言功能：全部并行，不再串行等待
    Promise.all([
      this.loadCat(),
      checkCanUpload(),
      checkCanComment(),
      checkCanFeedback(),
      checkCanRating(),
      checkCanAdopt(),
      this.reloadUserBadge(),
    ]).then(([_, canUpload, canComment, canFeedback, canRating, canAdopt]) => {
      this.setData({
        canUpload: !!canUpload,
        canComment: !!canComment,
        canFeedback: !!canFeedback,
        canRating: !!canRating,
        canAdopt: !!canAdopt
      });
    });
  },

  // 自定义导航栏：按胶囊位置算出按钮行的 top 和行高，顶栏总高用于让精选图铺到状态栏下
  initNavBar() {
    const win = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const statusBar = win.statusBarHeight || 20;
    // 和系统导航栏同高：状态栏 + iOS 44 / 安卓 48；胶囊在这一行里偏上，取两者下沿较大值
    const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
    const rowHeight = platform === 'android' ? 48 : 44;
    const bottom = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
    // 右边按钮止于胶囊左侧，留 8px 间隙
    const right = Math.round(win.windowWidth - capsule.left + 8);
    this.setData({ nav: { top: capsule.top, height: capsule.height, bottom, right } });
  },

  // 自定义返回：从分享或深链直达时没有上一页，退回猫谱首页
  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.switchTab({ url: '/pages/genealogy/genealogy' });
    }
  },

  // 用列表页传入的猫对象构造详情页首屏数据（结构与 loadCat 的处理保持一致）
  buildInitCat(cat) {
    const avatar = cat.photo || { photo_compressed: "/pages/public/images/info/default_avatar.png" };
    const c = { ...cat };
    c.nickname = formatNickname(c.nickname);
    c.photo = [];
    c.avatar = avatar;
    let chars = c.characteristics;
    if (Array.isArray(chars)) chars = chars.join('，');
    c.characteristics_string = chars ? (chars + '\n') : '';
    if (c.habit) c.characteristics_string += c.habit;
    if (c.rating) {
      // 浅拷贝 rating，避免写 catRatings 污染列表页的数据
      c.rating = { ...c.rating, catRatings: convertRatingList(c.rating.scores) };
    }
    return c;
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady: async function () {
    // 获取一下屏幕高度
    wx.getSystemInfo({
      success: res => {
        console.log("[onReady] -", res);
        this.jsData.heights = {
          "screenHeight": res.screenHeight,
          "windowHeight": res.windowHeight,
          "rpx2px": res.windowWidth / 750,
          "pixelRatio": res.pixelRatio
        }
      }
    });
  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow: function () {
    if (!this.jsData.medicalTabOpened) return;
    this.jsData.medicalTabOpened = false;
    // 不先清空列表：新数据回来前继续显示旧的，否则会闪一下「暂无医疗记录」
    app.cloud.db.collection('cat').findOne({ _id: this.jsData.cat_id }).then(({ result: cat }) => {
      if (cat) this.setData({
        'cat.sterilized': cat.sterilized,
        'cat.sterilized_time': cat.sterilized_time || null
      });
    }).catch(error => console.error('刷新绝育状态失败:', error));
    this.getMedicalTimeline(this.jsData.cat_id);
  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide: function () {

  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload: function () { },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh: function () {

  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom: function () { },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    const pagesStack = getCurrentPages();
    const path = getCurrentPath(pagesStack);
    const share_text = `${this.data.cat.name} - ${config.text.app_name}`;
    console.log("[onShareAppMessage] -", shareTo(share_text, path))
    return shareTo(share_text, path);
  },
  onShareTimeline: function () {
    return this.onShareAppMessage();
  },

  swiperLast(e) {
    const current = e.detail.current;
    if (current === this.data.cat.photo.length - 1) {
      this.loadMorePhotos(this.data.cat._id);
    }
  },

  async loadCat() {
    let { result: cat } = await app.cloud.db.collection('cat').findOne({
      _id: this.jsData.cat_id,
      deleted: { $ne: 1 }
    });
    if (!cat && isDemoMode()) {
      cat = getDemoCat(this.jsData.cat_id);
      cat.photo = [];
      cat.characteristics = '';
      cat.habit = '';
      cat.rating = null;
    } else {
      cat.photo = [];
    }
    cat.nickname = formatNickname(cat.nickname);
    if (!cat.characteristics) cat.characteristics = '';
    if (cat.characteristics.length) {
      cat.characteristics_string = cat.characteristics + '\n';
    } else {
      cat.characteristics_string = '';
    }
    if (cat.habit) {
      cat.characteristics_string += cat.habit;
    }
    
    const avatar = await getAvatar(cat._id);
    cat.avatar = avatar || { photo_compressed: "/pages/public/images/info/default_avatar.png" };

    if (cat.rating) {
      cat.rating.catRatings = convertRatingList(cat.rating.scores);
    }
    // 关系等补上猫名后再显示，免得失效的关系先闪一下空名字
    this.setData({
      cat: { ...cat, relations: [] }
    });

    await Promise.all([
      this.reloadPhotos(),
      this.loadCommentCount(),
      this.loadFollowCount(),
      this.loadRelations(cat.relations),
      this.reloadCatBadge(),
      this.getMedicalTimeline(cat._id),
    ]);

    var query = wx.createSelectorQuery();
    query.select('#info-box').boundingClientRect();
    query.exec((res) => {
      console.log("[loadCat] - ", res[0]);
      if (!res[0]) {
        return;
      }
      this.jsData.infoHeight = res[0].height;
    })
  },

  // 更新关系列表
  async loadRelations(relations) {
    if (!relations?.length) return;

    const ids = relations.map(r => r.cat_id);
    const [cats, avatars] = await Promise.all([
      getCatItemMulti(ids),
      getAvatar(ids)
    ]);
    for (let i = 0; i < relations.length; i++) {
      relations[i].cat = cats[i];
      if (relations[i].cat) {
        relations[i].cat.avatar = avatars[i];
      }
    }

    this.setData({
      "cat.relations": relations.filter(r => r.cat),
    });
  },

  async reloadPhotos() {
    // photoStep/albumStep 依赖页面设置，先等设置（与 loadCat 并行加载，通常命中缓存）
    if (this.jsData.settingsPromise) await this.jsData.settingsPromise;
    // 这些是精选照片
    const qf = {
      cat_id: this.jsData.cat_id,
      verified: true,
      best: true
    };
    this.jsData.photoMax = (await app.cloud.db.collection('photo').count(qf)).result;
    await Promise.all([
      this.loadMorePhotos(),
      this.reloadAlbum(),
    ]);
  },

  async loadCommentCount() {
    this.setData({
      "cat.comment_count": await getCatCommentCount(this.jsData.cat_id)
    });
  },

  async loadFollowCount() {
    const { cat_id } = this.jsData;
    const { result: total } = await app.cloud.db.collection('user').count({
      followCats: cat_id
    });

    this.setData({
      "cat.follow_count": total
    });
  },

  async reloadAlbum() {
    // 下面是相册的
    const qf_album = {
      cat_id: this.jsData.cat_id,
      verified: true
    };
    this.jsData.albumMax = (await app.cloud.db.collection('photo').count(qf_album)).result;
    this.jsData.album_raw = [];
    await this.loadMoreAlbum();
    this.setData({
      albumMax: this.jsData.albumMax
    });
  },

  async loadMorePhotos() {
    // 防止滑动与自动轮播同时触底时重复拉取
    if (this.jsData.loadingPhotos) return false;
    var cat = this.data.cat;
    if (this.data.cat.photo.length >= this.jsData.photoMax) {
      return false;
    }
    this.jsData.loadingPhotos = true;
    try {
      const qf = {
        cat_id: this.jsData.cat_id,
        verified: true,
        best: true
      };
      const step = this.jsData.page_settings.photoStep;
      const now = cat.photo.length;

      // wx.showLoading({
      //   title: '加载中...',
      //   mask: true
      // })

      let { result: res } = await app.cloud.db.collection('photo').find(
        qf,
        { sort: { mdate: -1 }, skip: now, limit: step } // 按时间倒序，先展示最新的
      )
      console.log("[loadMorePhotos] -", res);
      const offset = cat.photo.length;
      res.forEach((p, i) => {
        p.index = offset + i; // 把index加上，gallery预览要用到
      });
      // 签名处理：并行签名，避免逐张 await 串行拖慢首屏
      await Promise.all(res.map(async p => {
        if (p.photo_id) {
          p.photo_id = await signCosUrl(p.photo_id);
        }
        if (p.photo_compressed) {
          p.photo_compressed = await signCosUrl(p.photo_compressed);
        }
        if (p.photo_watermark) {
          p.photo_watermark = await signCosUrl(p.photo_watermark);
        }
      }));
      cat.photo = cat.photo.concat(res);
      this.setData({
        cat: cat
      });
    } finally {
      this.jsData.loadingPhotos = false;
    }
  },

  bindTapFeedback() {
    wx.navigateTo({
      url: '/pages/genealogy/feedbackDetail/feedbackDetail?cat_id=' + this.data.cat._id,
    });
  },

  bindAddPhoto() {
    wx.navigateTo({
      url: '/pages/genealogy/addPhoto/addPhoto?cat_id=' + this.data.cat._id,
    });
  },

  // 查看关系图谱
  toRelationGraph() {
    const cat_id = this.data.cat && this.data.cat._id;
    if (!cat_id) {
      wx.showToast({ title: '猫猫信息未加载', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/relationGraph/relationGraph?cat_id=' + cat_id,
    });
  },

  bindRating() {
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/ratingDetail/ratingDetail?cat_id=' + this.data.cat._id,
      events: {
        // 评分页提交后把新的评分传回来，返回时不用重新进页面
        ratingUpdated: rating => this.setData({ 'cat.rating': rating }),
      },
    });
  },

  async bindTapPhoto(e) {
    wx.showLoading({
      title: '正在加载...',
      mask: true,
    })
    this.currentImg = e.currentTarget.dataset.index;
    // 预览到最后preload张照片时预加载
    const preload = this.jsData.page_settings.galleryPreload;
    this.jsData.whichGallery = e.currentTarget.dataset.kind;
    if (this.jsData.whichGallery == 'best') {
      if (this.data.cat.photo.length - this.currentImg <= preload) await this.loadMorePhotos(); //preload
      var photos = this.data.cat.photo;
    } else if (this.jsData.whichGallery == 'album') {
      if (this.jsData.album_raw.length - this.currentImg <= preload) await this.loadMoreAlbum(); // preload
      var photos = this.jsData.album_raw;
    }

    this.setData({
      showGallery: true,
      galleryPhotos: photos,
      currentImg: this.currentImg,
    });
    wx.hideLoading();
  },

  async bindGalleryChange(e) {
    const index = e.detail.current;
    this.currentImg = index; // 这里得记一下，保存的时候需要
    // preload逻辑
    const preload = this.jsData.page_settings.galleryPreload;
    const photo_count = this.data.galleryPhotos.length;
    if (this.jsData.whichGallery == 'best' && photo_count - index <= preload && photo_count < this.jsData.photoMax) {
      console.log("[bindGalleryChange] - 加载更多精选图");
      await this.loadMorePhotos(); //preload

      var photos = this.data.cat.photo;
    } else if (this.jsData.whichGallery == 'album' && photo_count - index <= preload && photo_count < this.jsData.albumMax) { //album
      await this.loadMoreAlbum(); // preload
      var photos = this.jsData.album_raw;
    } else {
      return;
    }

    this.setData({
      galleryPhotos: photos,
    });
  },

  bindImageLoaded(e) {
    // wx.hideLoading();
  },

  // 下面开始加载相册咯
  // 相册和上面的photo不同的地方在于，有没有best=true这个条件
  // 而且相册的东西还要再处理一下，分开拍摄年月
  async loadMoreAlbum() {
    if (this.jsData.loadingAlbum) {
      return false;
    }

    if (this.jsData.album_raw.length >= this.jsData.albumMax) {
      this.setData({
        bottomText: config.text.detail_cat.bottom_text_end
      })
      return false;
    }
    const qf = {
      cat_id: this.jsData.cat_id,
      verified: true
    };
    const step = this.jsData.page_settings.albumStep;
    const now = this.jsData.album_raw.length;


    this.jsData.loadingAlbum = true;
    const orderItem = photoOrder[this.data.photoOrderSelected];

    let res;
    // 使用聚合查询来排序(同一月份内按收录时间倒序)
    if (orderItem.key === 'shooting_date') {
      const sortOrder = orderItem.order === 'asc' ? 1 : -1;
      res = (await app.cloud.db.collection('photo').aggregate([
        { $match: qf },
        // 提取月份 (YYYY-MM)
        { $addFields: { month: { $substr: ["$shooting_date", 0, 7] } } },
        // 先按月份排序，同月份内按收录时间倒序（最近收录在前）
        { $sort: { month: sortOrder, mdate: -1 } },
        { $skip: now },
        { $limit: step }
      ])).result;
    } else {
      // 按收录时间排序
      const sortOrder = orderItem.order === 'asc' ? 1 : -1;
      res = (await app.cloud.db.collection('photo').find(
        qf, 
        { 
          sort: { mdate: sortOrder }, 
          skip: now, 
          limit: step 
        }
      )).result;
    }

    const offset = this.jsData.album_raw.length;
    res.forEach((p, i) => {
      p.index = offset + i; // 把index加上，gallery预览要用到
    });
    // 签名处理：并行签名，避免逐张 await 串行拖慢相册展示
    await Promise.all(res.map(async p => {
      if (p.photo_id) {
        p.photo_id = await signCosUrl(p.photo_id);
      }
      if (p.photo_compressed) {
        p.photo_compressed = await signCosUrl(p.photo_compressed);
      }
      if (p.photo_watermark) {
        p.photo_watermark = await signCosUrl(p.photo_watermark);
      }
    }));
    this.jsData.album_raw = this.jsData.album_raw.concat(res);
    this.updateAlbum();
  },

  async updateAlbum() {
    // 为了页面显示，要把这个结构处理一下
    // 先按日期分类，分为拍摄日期、上传日期
    var orderIdx = this.data.photoOrderSelected;
    var orderKey = photoOrder[orderIdx].key;
    var group = {};
    for (const pic of this.jsData.album_raw) {
      var date;
      if (orderKey == 'shooting_date') {
        // 按年月分组（取前7字符），保持相册展示整洁，排序依赖完整年月日
        date = pic.shooting_date ? pic.shooting_date.substring(0, 7) : null;
      } else if (orderKey == 'mdate') {
        date = formatDate(pic.mdate, 'yyyy-MM');
      }
      if (!date) {
        continue;
      }
      if (!(date in group)) {
        group[date] = [];
      }
      group[date].push(pic);
    }
    // 下面整理一下，变成页面能展示的
    var result = [];
    var keys = Object.keys(group);
    var order = photoOrder[orderIdx].order == 'asc' ? 1 : -1;
    keys.sort((a, b) => order * a.localeCompare(b));
    for (const key of keys) {
      const shooting_date = key.split('-');
      var birth = this.data.cat.birthday;
      var age = [-1, -1];
      if (birth && orderKey == 'shooting_date') {
        birth = birth.split('-');
        var month = parseInt(shooting_date[1]) - parseInt(birth[1]);
        var year = parseInt(shooting_date[0]) - parseInt(birth[0]);
        if (month < 0) {
          month += 12;
          year -= 1;
        }
        age[0] = year;
        age[1] = month;
      }
      result.push({
        date: shooting_date,
        photos: group[key],
        age: age
      });
    }
    this.jsData.loadingAlbum = false;
    this.setData({
      album: result
    });
  },

  bindphotoOrderChange(e) {
    var selected = e.detail.value;
    this.setData({
      photoOrderSelected: selected
    }, function () {
      this.reloadAlbum();
    })
  },

  // 处理主容器滑动时的行为
  bindContainerScroll(e) {
    const rpx2px = this.jsData.heights.rpx2px;
    // 悬浮 + 按钮：向下滑躲到屏幕右侧外，向上滑出来
    const scrollTop = e.detail.scrollTop;
    const lastTop = this.jsData.lastScrollTop;
    if (scrollTop > lastTop + 4) {
      if (!this.data.plusHidden) this.setData({ plusHidden: true });
    } else if (scrollTop < lastTop - 4) {
      if (this.data.plusHidden) this.setData({ plusHidden: false });
    }
    this.jsData.lastScrollTop = scrollTop;
    // 滚出精选图（600rpx 高的图片）后，顶栏垫底色，接住下方吸顶的相册标题
    const solid = e.detail.scrollTop > 600 * (rpx2px || 0.5);
    if (solid !== this.data.navSolid) {
      this.setData({ navSolid: solid });
    }
    // 相册标题贴到顶栏下沿：头图 + 信息栏都滚过（头图高 600rpx + nav.bottom，标题吸顶在 nav.bottom）
    const stuck = !!this.jsData.infoHeight && e.detail.scrollTop > 600 * (rpx2px || 0.5) + this.jsData.infoHeight;
    if (stuck !== this.data.headerStuck) {
      this.setData({ headerStuck: stuck });
    }
    // 先保证这两个数字拿到了，再开始逻辑
    if (rpx2px && this.jsData.infoHeight) {
      const showHoverHeader = this.data.showHoverHeader;
      // 这个是rpx为单位的
      const to_top = e.detail.scrollTop / rpx2px;
      // 判断是否要显示/隐藏悬浮标题（精选图的高度+信息栏的高度）
      const hover_thred = 470 + (this.jsData.infoHeight / rpx2px);
      if ((to_top > hover_thred && showHoverHeader == false) || (to_top < hover_thred && showHoverHeader == true)) {
        this.setData({
          showHoverHeader: !showHoverHeader
        });
      }
    }
  },

  // 展示mpcode
  async bingMpTap() {
    await showMpcode(this.data.cat);
  },

  showPopTip(e) {
    let { tip } = e.currentTarget.dataset;
    wx.showToast({
      title: tip,
      icon: "none"
    });
  },

  toComment() {
    const url = `/pages/genealogy/commentBoard/commentBoard?cat_id=${this.jsData.cat_id}`
    wx.navigateTo({
      url: url,
    })
  },

  likeCountChanged(e) {
    console.log("[likeCountChanged] -", e);
    const current = e.detail.current;
    const like_count = e.detail.like_count;
    if (this.jsData.whichGallery == "best") {
      console.log("[likeCountChanged] - update best photo", e.detail);
      this.setData({
        [`cat.photo[${current}].like_count`]: like_count,
      });
    } else if (this.jsData.whichGallery == "album") {
      this.jsData.album_raw[current].like_count = like_count;
      this.updateAlbum();
    }
  },

  toRelationCat(e) {
    var cat_id = e.currentTarget.dataset.cat_id;
    const url = `/pages/genealogy/detailCat/detailCat?cat_id=${cat_id}`;
    wx.navigateTo({
      url: url,
    });
  },

  toAddRelation() {
    var cat_id = this.data.cat._id;
    const url = `/pages/manage/catManage/catManage?cat_id=${cat_id}&activeTab=relation`;
    wx.navigateTo({
      url: url,
    });
  },

  //弹出层
  showFunction() {
    this.setData({ showFunc: true });
  },
  closeFunction() {
    this.setData({ showFunc: false });
  },
  async loadUser() {
    var user = await getUser({
      nocache: true,
    });
    user = deepcopy(user);
    if (!user.userInfo) {
      user.userInfo = {};
    }
    // 处理关注
    let followedCat;
    if (!user.followCats || !user.followCats.includes(this.data.cat._id)) {
      followedCat = false;
    } else {
      followedCat = true;
    }
    this.setData({
      user,
      followedCat
    });
  },

  // 检查是否配置了徽章
  async checkBadgeDefEmpty() {
    const m = this.jsData.badgeDefMap;
    if (!Object.keys(m).length) {
      return;
    }

    this.setData({ showBadge: true });
  },

  // 更新用户的徽章库存（不需要onload）
  async reloadUserBadge() {
    if (!this.jsData.badgeDefMap) {
      this.jsData.badgeDefMap = await loadBadgeDefMap();
      await this.checkBadgeDefEmpty();
    }
    if (!this.data.user) {
      await this.loadUser();
    }
    this.setData({
      userBadges: await loadUserBadge(this.data.user.openid, this.jsData.badgeDefMap, { keepZero: true }),
    });
  },

  // 赠予徽章
  async doGiveBadge() {
    if (this.jsData.badgeGiving) {
      return;
    }
    this.jsData.badgeGiving = true;

    const index = this.data.activeUserBadge;
    const badgeDef = this.data.userBadges[index]._id;
    const res = await api.giveBadge({
      catId: this.data.cat._id,
      badgeDef: badgeDef
    });
    if (res.ok) {
      wx.showToast({
        title: '赠予成功',
        icon: "success"
      });
    } else {
      wx.showToast({
        title: '赠予失败',
        icon: "error"
      });
    }

    this.setData({
      activeUserBadge: -1,
    });

    await Promise.all([
      this.reloadUserBadge(),
      this.reloadCatBadge()
    ]);

    this.jsData.badgeGiving = false;
  },

  // 点击赠予徽章
  async toGiveBadge(e) {
    if (this.data.activeUserBadge === -1) {
      return;
    }
    await this.doGiveBadge();
  },

  // 点击获取徽章
  async toGetBadge(e) {
    wx.navigateTo({
      url: '/pages/packageA/pages/info/badge/badge',
    });
  },

  // 更新猫的徽章，TODO(zing): 减少调用次数，考虑做个中间表
  async reloadCatBadge() {
    const catId = this.data.cat._id;
    if (!this.jsData.badgeDefMap) {
      this.jsData.badgeDefMap = await loadBadgeDefMap();
      await this.checkBadgeDefEmpty();
    }
    let badges = await loadCatBadge(catId);
    badges.sort((a, b) => toTime(b.givenTime) - toTime(a.givenTime));
    let mergedBadges = await mergeAndSortBadges(badges, this.jsData.badgeDefMap);
    this.setData({
      catBadges: mergedBadges,
      detailBadges: badges,
    });
  },

  async bindTapUserBadge(e) {
    let { index } = e.currentTarget.dataset;
    if (this.data.userBadges[index].count === 0) {
      wx.showToast({
        title: '请先获取该徽章~',
        icon: "none"
      });
      return;
    }
    if (this.data.activeUserBadge === index) {
      index = -1;
    }
    this.setData({
      activeUserBadge: index,
    });
  },

  async showGiveBadge() {
    this.setData({
      showGiveBadge: true,
    })
  },

  async hideGiveBadge() {
    this.setData({
      showGiveBadge: false,
    })
  },

  async toBadgeDetail() {
    if (this.data.detailBadges.length === 0) {
      wx.showToast({
        title: '暂无徽章~',
        icon: 'none'
      });
      return;
    }
    // 新开一个页面，用缓存来传值
    wx.setStorageSync('cat-badge-info', {
      catName: this.data.cat.name,
      userOpenid: this.data.user.openid
    });
    wx.setStorageSync('cat-badge-detail', this.data.detailBadges);
    // 跳转
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/badgeDetail/badgeDetail',
    });
  },

  // 展示弹窗
  showBadgeModal(e) {
    const { index } = e.currentTarget.dataset;
    const badge = this.data.catBadges[index];
    const modal = {
      show: true,
      title: "徽章详情",
      name: badge.name,
      img: badge.img,
      desc: badge.desc,
      level: badge.level,
      tip: `共拥有${badge.count}枚`,
    };
    this.setData({ modal });
  },
  hideBadgeModal() {
    this.triggerEvent('close');
  },
  bindDetailRating(e) {
    let { showDetailRating } = this.data;

    this.setData({
      showDetailRating: !showDetailRating,
    });
  },

  // 展示分享海报
  async showPoster() {
    // 关掉弹窗
    this.closeFunction();
    let posterComponent = this.selectComponent('#posterComponent');
    if (posterComponent) {
      posterComponent.startDrawing();
    }
  },

  async followCat() {
    if (this.jsData.updatingFollowCats) {
      return;
    }

    // 如果关注过多，禁止再继续新增关注
    let { followCats } = this.data.user;
    if (followCats && followCats.length > max_follow_cats) {
      wx.showModal({
        title: '关注已满',
        content: `最多关注${max_follow_cats}只猫猫，请到关于页-个人中心管理已关注的猫猫。`,
      });
      return false;
    }

    this.jsData.updatingFollowCats = true;

    let { followedCat } = this.data;
    let res = await api.updateFollowCats({
      updateCmd: followedCat ? "del" : "add",
      catId: this.data.cat._id,
    })

    await Promise.all([
      await this.loadUser(),
      await this.loadFollowCount(),
    ]);

    wx.showToast({
      title: `${followedCat ? "取关" : "关注"}${res ? "成功" : "失败"}`,
      icon: res ? "success" : "error"
    });
    this.jsData.updatingFollowCats = false;

    // 成就：关注猫猫
    if (res && !followedCat) {
      refreshAchievements();
    }
  },

  // 获取统一的医疗记录时间线（包含疫苗）
  async getMedicalTimeline(cat_id) {
    try {
      const result = await api.medicalOp({
        operation: 'list',
        cat_id: cat_id
      });

      if (result?.result === true && Array.isArray(result.data)) {
        // 按日期倒序；类型名、日期、到期状态（疫苗过期 / 下次驱虫）统一由 utils/medical 算
        const medicalTimeline = sortMedicalRecords(result.data).map(formatMedicalRecord);
        this.setData({ medicalTimeline });
      }
    } catch (error) {
      console.error('获取医疗记录失败:', error);
    }
  },

  // 显示医疗记录时间线
  toMedicalDetail() {
    this.setData({
      showMedicalHistory: true
    });
  },

  // 隐藏医疗记录时间线
  hideMedicalHistory() {
    this.setData({
      showMedicalHistory: false
    });
  },

  // 打开单条医疗记录详情页（疫苗照片在这里查看，列表不默认展开图片）
  openMedicalRecord(e) {
    const recordId = e.currentTarget.dataset.id;
    if (!recordId) return;
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/medicalDetail/medicalDetail?record_id=' + recordId + '&cat_id=' + this.jsData.cat_id,
    });
  },

  // 医疗记录详情页里编辑或删除后回调：回到本页时刷新时间线
  onMedicalRecordsChanged() {
    this.jsData.medicalTabOpened = true;
  },

  // 跳转猫猫管理的医疗选项卡（管理员）
  toMedicalManage() {
    this.jsData.medicalTabOpened = true;
    wx.navigateTo({
      url: '/pages/manage/catManage/catManage?cat_id=' + this.jsData.cat_id + '&activeTab=medical',
    });
  },

  // 跳转领养申请页
  toApplyAdoption() {
    wx.navigateTo({
      url: '/pages/adoption/applyAdoption/applyAdoption?cat_id=' + this.jsData.cat_id,
    });
  },
})
