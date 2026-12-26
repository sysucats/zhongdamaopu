// 喵ID 卡：生成正反两面，弹层里预览、换照片、保存、分享。
// 用法：给 cat 和 coverImg，然后调 startDrawing()。绘制在 card.js，毛色在 coat.js
import config from "../../config";
import { getCatCommentCount } from "../../utils/comment";
import { downloadFile, signCosUrl } from "../../utils/common";
import { generateMpCode } from "../../utils/mpcode";
import { getPhotoPopWeight } from "../../utils/page";
import { convertRatingList } from "../../utils/rating";
import { getUserInfo } from "../../utils/user";
import { drawCard, WIDTH, HEIGHT } from "./card";
import palette from "./palette";

const EXPORT_SCALE = 2;
// 「换照片」在这么多张里轮换
const PHOTO_POOL = 30;
// cat.adopt 的取值，见 config.cat_status_adopt
const ADOPTED = 1;

const joinText = value => (Array.isArray(value) ? value.join('，') : value || '').trim();

Component({
  properties: {
    cat: { type: Object, value: null },
    coverImg: { type: Object, value: null },
    picked: Boolean,   // coverImg 是用户自己选的，不给换照片
  },

  data: {
    show: false,
    front: '',
    back: '',
    flipped: false,
    changing: false,
    canChange: false,
  },

  lifetimes: {
    created() {
      // 每次打开、换照片都加一，旧的异步结果回来时对不上就丢弃
      this._task = 0;
      this._files = {};
    },
    detached() {
      this._task++;
    },
  },

  methods: {
    async startDrawing() {
      const { cat, coverImg, picked } = this.data;
      if (!cat || !cat._id) return;
      const task = ++this._task;
      this._queue = Promise.resolve();
      this._photos = coverImg ? [coverImg] : [];
      this._index = 0;
      this._loadingPhotos = picked && coverImg ? null : this.loadPhotos(cat._id, task);
      this.setData({ show: true, front: '', back: '', flipped: false, changing: false, canChange: false });
      try {
        // 没有封面的猫，等照片列表回来用第一张
        if (!coverImg) await this._loadingPhotos;
        if (task !== this._task) return;
        if (!this._photos.length) {
          this.close();
          wx.showToast({ title: '还没有照片，先拍一张吧', icon: 'none' });
          return;
        }
        const [info, codeUrl] = await Promise.all([this.buildInfo(cat), generateMpCode(cat)]);
        if (task !== this._task) return;
        this._info = info;
        this._codeUrl = codeUrl;
        const front = await this.renderFront();
        if (task !== this._task) return;
        this.setData({ front });
        const back = await this.render('back', info);
        if (task === this._task) this.setData({ back });
      } catch (err) {
        console.error('[喵ID]', err);
        if (task !== this._task) return;
        this.close();
        wx.showToast({ title: '生成失败，稍后再试', icon: 'none' });
      }
    },

    // 可以换的照片：精选优先，没有精选就用最近的
    async loadPhotos(cat_id, task) {
      try {
        const photo = getApp().cloud.db.collection('photo');
        const options = {
          projection: { _id: 1, photo_id: 1, photo_compressed: 1, photographer: 1, _openid: 1 },
          sort: { mdate: -1 },
          limit: PHOTO_POOL,
        };
        let { result } = await photo.find({ cat_id, verified: true, best: true }, options);
        if (!result || !result.length) ({ result } = await photo.find({ cat_id, verified: true }, options));
        if (task !== this._task) return;
        const current = this._photos[0];
        this._photos.push(...(result || []).filter(p => !current || p._id !== current._id));
        this.setData({ canChange: this._photos.length > 1 });
      } catch (err) {
        console.warn('[喵ID] 照片列表加载失败', err);
      }
    },

    async buildInfo(cat) {
      const [notes, fans, weight] = await Promise.all([
        cat.comment_count !== undefined ? cat.comment_count : getCatCommentCount(cat._id).catch(() => 0),
        cat.follow_count !== undefined ? cat.follow_count : this.countFans(cat._id),
        getPhotoPopWeight(),
      ]);
      const rawNo = cat._no || '';
      const no = /^c[0-9]+$/.test(rawNo) ? rawNo.slice(1).padStart(3, '0') : rawNo;
      const traits = joinText(cat.characteristics);
      const habit = joinText(cat.habit);
      const photos = cat.photo_count_total || 0;
      const { genealogy, detail_cat } = config.text;
      const adopt = config.cat_status_adopt[cat.adopt];
      const rating = cat.rating && cat.rating.count && cat.rating.scores ? cat.rating : null;
      return {
        seed: cat._id,
        no,
        name: cat.name || '',
        colour: cat.colour,
        gender: cat.gender,
        sterilized: !!cat.sterilized,
        star: !!cat.to_star,
        // 正面只标值得让人看到的状态；「未领养」「待绝育」是默认情况，不写，详情页里有
        tag: cat.to_star ? genealogy.to_star_tip : (adopt === config.cat_status_adopt_target ? adopt : ''),
        // 背面接在花色、地点后面
        states: [cat.sterilized && detail_cat.sterilized_true, !cat.to_star && cat.adopt === ADOPTED && adopt].filter(Boolean),
        facts: [cat.colour, cat.area].filter(Boolean).join('　'),
        trait: (habit || traits).split(/[，。、；！\s]+/).filter(Boolean).slice(0, 2).join('，'),
        intro: [traits, habit].filter(Boolean).map(t => t.replace(/\s*\n+\s*/g, '，').replace(/\s+/g, ' ').replace(/[，。！；\s]+$/, '') + '。').join(''),
        rating: rating && {
          avg: rating.avgScoreDisp || Number(rating.avgScore || 0).toFixed(1),
          list: convertRatingList(rating.scores).sort((a, b) => (a.key < b.key ? -1 : 1)),
        },
        photos,
        notes,
        fans,
        heat: (cat.popularity || 0) + photos * weight,
        appName: config.text.app_name,
      };
    },

    async countFans(cat_id) {
      try {
        const { result } = await getApp().cloud.db.collection('user').count({ followCats: cat_id });
        return result || 0;
      } catch (err) {
        console.warn('[喵ID] 粉丝数加载失败', err);
        return 0;
      }
    },

    // 封面图只带地址，署名要回照片表查；优先照片上填的署名，其次上传者的昵称，都没有算匿名。查询失败返回空，不署名
    async photographerOf(photo) {
      if (photo.photographer) return photo.photographer;
      const nickName = photo.userInfo && photo.userInfo.nickName;
      if (nickName) return nickName;
      try {
        let record = photo;
        if (!record._openid && record._id) {
          ({ result: record } = await getApp().cloud.db.collection('photo').findOne({ _id: photo._id }));
        }
        if (!record) return '';
        if (record.photographer) return record.photographer;
        const user = record._openid && await getUserInfo(record._openid);
        return (user && user.userInfo && user.userInfo.nickName) || config.text.genealogy.photo_by_unknow_tip;
      } catch (err) {
        console.warn('[喵ID] 拍摄者加载失败', err);
        return '';
      }
    },

    async renderFront() {
      const photo = this._photos[this._index];
      const [photoFile, codeFile, photographer] = await Promise.all([
        this.photoFile(photo),
        this.localFile(this._codeUrl),
        this.photographerOf(photo),
      ]);
      const credit = photographer && config.text.genealogy.photo_by_tip + photographer;
      return this.render('front', { ...this._info, credit }, { photo: photoFile, code: codeFile });
    },

    // 压缩图只有 500 像素，铺满卡片会糊，先用原图；原图拿不到再退回压缩图
    async photoFile(photo) {
      try {
        return await this.localFile(await signCosUrl(photo.photo_id));
      } catch (err) {
        if (!photo.photo_compressed) throw err;
        console.warn('[喵ID] 原图加载失败，改用压缩图', err);
        return this.localFile(await signCosUrl(photo.photo_compressed));
      }
    },

    // 同一地址本次页面内只下载一次；失败的不留，下次可重试
    localFile(url) {
      if (!this._files[url]) {
        this._files[url] = downloadFile(url).then(res => {
          if (!res.tempFilePath || (res.statusCode && res.statusCode !== 200)) throw new Error('图片下载失败 ' + res.statusCode);
          return res.tempFilePath;
        }).catch(err => {
          delete this._files[url];
          throw err;
        });
      }
      return this._files[url];
    },

    // 正反两面共用一张画布，排队画
    render(side, info, files = {}) {
      const run = this._queue.then(async () => {
        const canvas = await this.getCanvas();
        const images = {};
        await Promise.all(Object.keys(files).map(async key => {
          images[key] = await this.loadImage(canvas, files[key]);
        }));
        drawCard(canvas, side, info, images);
        const { tempFilePath } = await wx.canvasToTempFilePath({
          canvas,
          x: 0,
          y: 0,
          width: canvas.width,
          height: canvas.height,
          destWidth: canvas.width,
          destHeight: canvas.height,
          fileType: 'png',
        });
        return tempFilePath;
      });
      this._queue = run.catch(() => {});
      return run;
    },

    getCanvas() {
      if (this._canvas) return Promise.resolve(this._canvas);
      return new Promise((resolve, reject) => {
        this.createSelectorQuery().select('.card-canvas').node(res => {
          if (!res || !res.node) {
            reject(new Error('画布未就绪'));
            return;
          }
          const canvas = res.node;
          canvas.width = WIDTH * EXPORT_SCALE;
          canvas.height = HEIGHT * EXPORT_SCALE;
          this._canvas = canvas;
          resolve(canvas);
        }).exec();
      });
    },

    loadImage(canvas, src) {
      return new Promise((resolve, reject) => {
        const image = canvas.createImage();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('图片加载失败 ' + src));
        image.src = src;
      });
    },

    flip() {
      if (this.data.back) this.setData({ flipped: !this.data.flipped });
    },

    async changePhoto() {
      if (this.data.changing || !this.data.front || !this.data.canChange) return;
      const task = this._task;
      const previous = this._index;
      this._index = (previous + 1) % this._photos.length;
      this.setData({ changing: true });
      try {
        const front = await this.renderFront();
        if (task === this._task) this.setData({ front, changing: false });
      } catch (err) {
        console.error('[喵ID] 换照片失败', err);
        if (task !== this._task) return;
        this._index = previous;
        this.setData({ changing: false });
        wx.showToast({ title: '照片加载失败，稍后再试', icon: 'none' });
      }
    },

    // 保存、分享都针对当前朝上的那一面
    currentFile() {
      if (this.data.changing) return '';
      return this.data.flipped ? this.data.back : this.data.front;
    },

    save() {
      const filePath = this.currentFile();
      if (!filePath) return;
      wx.saveImageToPhotosAlbum({
        filePath,
        success: () => wx.showToast({ title: '已保存到相册', icon: 'success' }),
        fail: err => {
          if (/auth/.test(err.errMsg || '')) {
            wx.showModal({
              title: '需要相册权限',
              content: '去设置里允许保存到相册',
              confirmText: '去设置',
              confirmColor: palette.confirm,
              success: res => { if (res.confirm) wx.openSetting(); },
            });
          } else if (!/cancel/.test(err.errMsg || '')) {
            wx.showToast({ title: '保存失败，稍后再试', icon: 'none' });
          }
        },
      });
    },

    share() {
      const path = this.currentFile();
      if (!path) return;
      wx.showShareImageMenu({
        path,
        fail: err => {
          if (!/cancel/.test(err.errMsg || '')) wx.showToast({ title: '分享失败，可以先保存图片', icon: 'none' });
        },
      });
    },

    close() {
      this._task++;
      this.setData({ show: false });
    },
  },
});
