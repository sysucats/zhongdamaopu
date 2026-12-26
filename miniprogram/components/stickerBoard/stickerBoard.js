import api from "../../utils/cloudApi";
import { uploadFile, signCosUrl } from "../../utils/common";
import { generateUUID } from "../../utils/utils";
import { checkCanUpload } from "../../utils/user";

const app = getApp();

// 猫猫表情包（个性化功能，上游无）：详情页模块组件
// - 存储：sticker 集合 + COS /sticker/{catId}/ 前缀（与猫照片、医疗照片隔离）
// - 先审后发：上传后 verified=false 仅本人与管理员可见；审核页 pages/manage/stickerManage
// - 不走 timeTrigger 照片管线（新集合天然不被扫到），因此无水印
const STICKER_MAX_SIZE = 5 * 1024 * 1024; // 上传大小上限 5MB（微信选图压缩 + 超限二次压缩）
// 首屏只加载 3 张已通过的（逐张签名是主要开销，全量拉会拖慢详情页），展开才拉全量。
// wxml 里展开按钮的判断也用了这个数（硬编码 3，改这里时同步改 wxml）
const STICKER_PREVIEW = 3;
const ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'webp']; // 第一版只收静态图，GIF 存相册兼容性差

Component({
  properties: {
    catId: {
      type: String,
      value: ''
    },
    isManager: {
      type: Boolean,
      value: false
    }
  },

  data: {
    visible: false, // 整卡是否显示：有内容 或 管理员/可上传用户（空卡片不展示给无关用户）
    stickers: [], // 已通过的表情包（签名后 url）
    displayStickers: [], // 实际渲染的列表（JS 里算好；WXML 不能调 .slice()）
    totalCount: 0, // 已通过总数（count 查得，首屏只加载前 3 张也能显示真实数量）
    allLoaded: false, // 首屏 3 张已是全量时，无需展开按钮
    pending: [], // 待审的表情包（仅管理员与上传者本人可见）
    showAll: false, // 超过 9 张时先折叠，点「查看全部」展开
    canUpload: false,
    uploading: false,
  },

  lifetimes: {
    attached() {
      this.init();
    }
  },

  observers: {
    catId(v) {
      if (v) this.init();
    }
  },

  methods: {
    async init() {
      const catId = this.properties.catId;
      if (!catId) return;

      // 上传权限与「上传喵照」同一开关（pageSettings 控制），不开新权限位
      let canUpload = false;
      try {
        canUpload = !!(await checkCanUpload());
      } catch (e) {
        console.warn('[stickerBoard] 检查上传权限失败:', e.message);
      }
      this.setData({ canUpload });
      await this.loadStickers();
    },

    async loadStickers() {
      const catId = this.properties.catId;
      if (!catId) return;
      try {
        const db = app.cloud.db.collection('sticker');
        const isManager = this.properties.isManager;
        const canUpload = this.data.canUpload;

        // 自己的 openid，用于「待审仅本人与管理员可见」
        let myOpenid = '';
        try {
          myOpenid = await api.getCurrentUserOpenid();
        } catch (e) { }

        // 首屏性能：只拉前 3 张已通过的（逐张签名是主要开销，全量拉会拖慢详情页），
        // 总数用 count 单独取；待审数量少单独拉。三个请求 + 签名全部并发。
        const [first, totalRes, pendingRes] = await Promise.all([
          db.find({ cat_id: catId, verified: true }, { sort: { create_date: -1 }, limit: STICKER_PREVIEW }),
          db.count({ cat_id: catId, verified: true }),
          db.find({ cat_id: catId, verified: { $ne: true } }, { sort: { create_date: -1 }, limit: 50 }),
        ]);
        const approved = await Promise.all(
          ((first && first.result) || []).map(item => this.decorateSticker(item)));

        const pending = [];
        for (const item of (pendingRes && pendingRes.result) || []) {
          if (!isManager && (!myOpenid || item._openid !== myOpenid)) continue;
          await this.decorateSticker(item);
          item.isMine = !isManager && myOpenid && item._openid === myOpenid;
          pending.push(item);
        }

        // 空态只给管理员/可上传用户看（普通用户不显示空卡片）
        const visible = isManager || canUpload || approved.length > 0 || pending.length > 0;
        const total = (totalRes && totalRes.result) || approved.length;
        this.setData({
          visible,
          stickers: approved,
          displayStickers: approved,
          totalCount: total,
          // 首屏 3 张就是全量时，无需展开按钮
          allLoaded: approved.length >= total,
          pending,
          showAll: false,
        });
      } catch (e) {
        console.error('[stickerBoard] 加载表情包失败:', e);
        // 首次部署集合尚未创建（或查询失败）时，仍给管理员/可上传用户显示空卡片，
        // 保证有「上传」入口，首次上传写入时由支付宝云自动创建 sticker 集合
        if (this.properties.isManager || this.data.canUpload) {
          this.setData({
            visible: true,
            stickers: [],
            displayStickers: [],
            totalCount: 0,
            pending: [],
            allLoaded: true,
            showAll: false,
          });
        }
      }
    },

    // 签名展示地址（库里存裸地址，私有桶展示前必须签名）
    async decorateSticker(item) {
      item.signedUrl = await signCosUrl(item.url);
      return item;
    },

    // 展开/收起：展开才拉全量已通过（签名有缓存，前 3 张秒回；其余现场签）
    async toggleStickers() {
      if (this.data.showAll) {
        this.setData({ showAll: false, displayStickers: this.data.stickers.slice(0, STICKER_PREVIEW) });
        return;
      }
      if (this.data.allLoaded) {
        this.setData({ showAll: true, displayStickers: this.data.stickers });
        return;
      }
      try {
        const { result } = await app.cloud.db.collection('sticker').find(
          { cat_id: this.properties.catId, verified: true },
          { sort: { create_date: -1 } }
        );
        const approved = await Promise.all(
          (result || []).map(item => this.decorateSticker(item)));
        this.setData({ stickers: approved, displayStickers: approved, showAll: true });
      } catch (e) {
        console.error('[stickerBoard] 展开全部失败:', e);
      }
    },

    // ── 上传：选图（微信压缩）→ 超限二次压缩 → COS 直传 /sticker/{catId}/ → 入库待审 ──
    async chooseSticker() {
      if (this.data.uploading) return;
      const catId = this.properties.catId;
      if (!catId) return;
      try {
        const res = await wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sizeType: ['compressed'], // 微信选图阶段先压一遍
          sourceType: ['album', 'camera'],
        });
        const file = res.tempFiles && res.tempFiles[0];
        if (!file) return;
        let filePath = file.tempFilePath;
        const ext = (filePath.split('.').pop() || '').toLowerCase();

        if (ALLOWED_EXTS.indexOf(ext) === -1) {
          wx.showToast({ title: '第一版仅支持静态图（jpg/png/webp）', icon: 'none' });
          return;
        }

        // 超限再压一道；仍超限则拒绝
        if (file.size > STICKER_MAX_SIZE) {
          try {
            const c = await wx.compressImage({ src: filePath, quality: 80 });
            filePath = c.tempFilePath;
          } catch (e) { }
          const reSize = await new Promise((resolve) => {
            wx.getFileSystemManager().getFileInfo({
              filePath,
              success: res => resolve(res.size),
              fail: () => resolve(0),
            });
          });
          if (reSize > STICKER_MAX_SIZE) {
            wx.showToast({ title: '图片过大，请换一张', icon: 'none' });
            return;
          }
        }

        this.setData({ uploading: true });
        wx.showLoading({ title: '上传中...', mask: true });
        const upRes = await uploadFile({
          filePath,
          cloudPath: '/sticker/' + catId + '/' + generateUUID() + '.' + ext,
        });
        // curdOp 可能返回 {ok:false, errMsg}（权限拒绝等）而不抛异常，必须显式校验
        const addRes = await api.curdOp({
          operation: 'add',
          collection: 'sticker',
          data: {
            cat_id: catId,
            url: upRes.fileUrl,
            verified: false,
          }
        });
        if (!addRes || addRes.ok === false || !addRes.insertedId) {
          console.error('[stickerBoard] 入库失败:', addRes);
          throw new Error(addRes && addRes.errMsg ? addRes.errMsg : '保存失败');
        }
        wx.hideLoading();
        this.setData({ uploading: false });
        wx.showToast({ title: '已提交，审核通过后展示', icon: 'none' });
        await this.loadStickers();
      } catch (e) {
        wx.hideLoading();
        this.setData({ uploading: false });
        if (e && e.errMsg && e.errMsg.indexOf('cancel') !== -1) return; // 用户取消选图
        console.error('[stickerBoard] 上传失败:', e);
        wx.showToast({ title: '上传失败，请重试', icon: 'none' });
      }
    },

    // 点击：官方「发送给朋友 / 保存图片」面板；不支持时退化到全屏预览（长按可保存）
    async tapSticker(e) {
      const url = e.currentTarget.dataset.url;
      if (!url) return;
      if (wx.showShareImageMenu) {
        try {
          // 面板需要本地文件：先下载临时文件
          const dl = await wx.downloadFile({ url });
          if (dl.statusCode !== 200) throw new Error('download fail');
          await wx.showShareImageMenu({ path: dl.tempFilePath });
          return;
        } catch (err) {
          console.warn('[stickerBoard] 分享面板不可用，退回预览:', err);
        }
      }
      const urls = this.data.stickers.map(s => s.signedUrl);
      wx.previewImage({ urls, current: url });
    },

    // 管理员长按：快捷删除（兜底，不用跑去审核页）
    async longPressSticker(e) {
      if (!this.properties.isManager) return;
      const id = e.currentTarget.dataset.id;
      if (!id) return;
      const { confirm } = await wx.showModal({
        title: '删除表情包',
        content: '删除后将不再展示，确定删除吗？',
        confirmText: '删除',
        confirmColor: '#d84a43',
      });
      if (!confirm) return;
      wx.showLoading({ title: '删除中...' });
      try {
        await api.curdOp({ operation: 'remove', collection: 'sticker', item_id: id });
        wx.showToast({ title: '已删除', icon: 'success' });
        await this.loadStickers();
      } catch (err) {
        wx.showToast({ title: '删除失败', icon: 'none' });
      } finally {
        wx.hideLoading();
      }
    },
  }
});
