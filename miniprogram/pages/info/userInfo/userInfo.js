import { confirmDiscard } from "../../../utils/popup";
import { getUser, checkCanFeedback, checkCanAchievement } from "../../../utils/user";
import { deepcopy, formatDate } from "../../../utils/utils";
import { getUnlockedList, getShowcase, highestUnlockedByCategory, resolveShowcase, setShowcase } from "../../../utils/achievement";
import config from "../../../config";

const app = getApp();
const defaultAvatarUrl = "/pages/public/images/info/default_avatar.png"
// 分享的标语
const share_text = config.text.app_name + ' - ' + config.text.genealogy.share_tip;

Page({
  data: {
    defaultAvatarUrl: defaultAvatarUrl,
    user: null,
    showEdit: false,

    // 成就展示位
    showcase: [],
    hasUnlockedAchv: false,
    showAchvPicker: false,
    pickerDirty: false,
    savingPicker: false,
    showAchvDetail: false,
    selectedAchievement: null,
    unlockedAchv: [],
    pickerSelected: [],
    canFeedback: false,
    canAchievement: false,

    // 一些菜单选项
    menu: [
      {
        type: 'option',
        items: [
          {
            label:"邀请好友",
            icon:"icon-users-plus",
            action:"shareApp",
            btnAble: true,
            btnType: "share",
          }, {
            label:"我的领养",
            icon:"icon-user-share",
            action:"/pages/info/myAdoption/myAdoption",
            btnAble: false,
          }, {
            label:"信息反馈",
            icon:"icon-mail",
            action:"/pages/info/feedback/feedback",
            btnAble: false,
          },
        ]
      },{
        type: 'tool',
        items: [
          {
            label:"清除缓存",
            icon:"icon-delete",
            action:"clearCache",
            btnAble: false,
          }
        ]
      }
    ],
  },
  clickbtn(e) {
    const to = e.currentTarget.dataset.to;
    if (this[to] && typeof this[to] === 'function') {
      this[to]();
    }
    if (to == "clearCache") {
      // 清理缓存
      return this.clearCache();
    }
    wx.navigateTo({
      url: to,
    });
  },

  openStat(e) {
    const type = e.currentTarget.dataset.type;
    const url = type === 'follows'
      ? '/pages/info/myFollowCats/myFollowCats'
      : `/pages/info/myFootprint/myFootprint?type=${type}${type === 'photos' ? '&sort=likes' : ''}`;
    wx.navigateTo({ url });
  },

  onFootprintStats(e) {
    this.setData(e.detail);
  },
  
  // 编辑个人信息弹窗
  editProfile: function() {
    if (!this.data.user) {
      this.setData({
        showEdit: true,
      });
    } else {
      this.setData({
        showEdit: !this.data.showEdit,
      });
    }
  },
  closeEdit: function() {
    if (this.data.user) {
      this.setData({
        showEdit: false,
      });
    }
  },

  onShareAppMessage: function () {
    return {
      title: share_text,
      path: "/pages/genealogy/genealogy",
      imageUrl: "",
    };
  },
  
  clearCache() {
    wx.clearStorageSync();
    wx.showToast({
      title: '清理完成',
    })
  },
  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad() {
    await this.loadUser();
    
    this.setData({ numFollowCats: (this.data.user.followCats || []).length });

    // 监听用户信息更新事件
    this.boundLoadUser = this.loadUser.bind(this);
    app.globalData.eventBus.$on('userInfoUpdated', this.boundLoadUser);

    // 加载成就展示位（不可用时连请求都不发）
    if (await checkCanAchievement()) {
      this.loadShowcase();
    }
  },

  // 每个成就类目只展示当前已解锁的最高等级
  async loadShowcase() {
    try {
      const openid = this.data.user.openid;
      const unlocked = await getUnlockedList();
      const saved = await getShowcase(openid);
      const showcase = resolveShowcase(unlocked, saved).map(item => ({
        ...item,
        unlock_time_text: item.unlock_time ? formatDate(new Date(item.unlock_time), 'yyyy-MM-dd') : '',
      }));
      this.setData({ showcase, hasUnlockedAchv: unlocked.length > 0 });
    } catch (e) {
      console.log('加载成就展示位失败', e);
    }
  },

  // 打开展示位选择器
  async openAchvPicker() {
    const unlocked = highestUnlockedByCategory(await getUnlockedList());
    if (unlocked.length === 0) {
      wx.showToast({ title: '还没有解锁成就，先去互动吧~', icon: 'none' });
      return;
    }
    const curKeys = this.data.showcase.map(s => s.key);
    this._initialPicker = curKeys.slice();
    this.setData({
      showAchvPicker: true,
      unlockedAchv: unlocked,
      pickerSelected: curKeys,
    });
    this._refreshPickerList();
  },

  // 刷新选择器列表的选中标记
  _refreshPickerList() {
    const sel = this.data.pickerSelected;
    const list = this.data.unlockedAchv.map(a => ({ ...a, selected: sel.indexOf(a.key) >= 0 }));
    this.setData({ unlockedAchv: list, pickerDirty: JSON.stringify(sel) !== JSON.stringify(this._initialPicker) });
  },

  // 选择/取消一个成就（最多3个）
  toggleAchvPick(e) {
    if (this.data.savingPicker) return;
    const key = e.currentTarget.dataset.key;
    let selected = this.data.pickerSelected.slice();
    const idx = selected.indexOf(key);
    if (idx >= 0) {
      selected.splice(idx, 1);
    } else {
      if (selected.length >= 3) {
        wx.showToast({ title: '最多展示3个成就', icon: 'none' });
        return;
      }
      selected.push(key);
    }
    this.setData({ pickerSelected: selected });
    this._refreshPickerList();
  },

  async closeAchvPicker() {
    if (this.data.savingPicker) return;
    if (await confirmDiscard(this, this._initialPicker, this.data.pickerSelected)) this.setData({ showAchvPicker: false });
  },

  openAchvDetail(e) {
    const achievement = this.data.showcase.find(item => item.key === e.currentTarget.dataset.key);
    if (achievement) {
      this.setData({ selectedAchievement: achievement, showAchvDetail: true });
    }
  },

  closeAchvDetail() {
    this.setData({ showAchvDetail: false, selectedAchievement: null });
  },

  toMyAchievement() {
    this.closeAchvDetail();
    wx.navigateTo({ url: '/pages/info/myAchievement/myAchievement' });
  },

  // 保存展示位
  async saveAchvPicker() {
    if (this.data.savingPicker || !this.data.pickerDirty) return;
    this.setData({ savingPicker: true });
    try {
      const keys = this.data.pickerSelected;
      const ok = await setShowcase(keys);
      if (!ok) {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
        return;
      }
      this.setData({ showAchvPicker: false });
      await this.loadShowcase();
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    } finally {
      this.setData({ savingPicker: false });
    }
  },

  onUnload() {
    // 移除用户信息更新事件监听
    app.globalData.eventBus.$off('userInfoUpdated', this.boundLoadUser);
  },

  async onShow() {
    // 反馈、成就入口跟着权限走：受限时连入口都不显示，而不是点进去才拦
    const [canFeedback, canAchievement] = await Promise.all([checkCanFeedback(), checkCanAchievement()]);
    this.setData({ canFeedback: !!canFeedback, canAchievement: !!canAchievement });
    // 从成就页返回时刷新展示位
    if (this.data.user) {
      if (canAchievement) {
        this.loadShowcase();
      }
      this.loadUser().then(() => {
        this.setData({ numFollowCats: (this.data.user.followCats || []).length });
        this.selectComponent('#footprint-overview')?.refresh();
      });
    }
  },

  async loadUser() {
    var user = await getUser({
      nocache: true,
    });
    user = deepcopy(user);

    if (!user.userInfo) {
      user.userInfo = {};
    }
    
    // 创建角色映射便于管理和自定义
    const roleMapping = {
      visitor: { displayName: "访客", className: "visitor" },     // displayName: "游客"
      manager: { displayName: "管理员", className: "manager" },   // displayName: "管理员"
      pro: { displayName: "特邀用户", className: "pro" }          // displayName: "特邀用户"
    };
    
    let roleKey = 'visitor'; // 默认值
    if (user.manager > 0) {
      roleKey = 'manager';
    } else if (user.role === 1) {
      roleKey = 'pro';
    }
    
    const badgeInfo = roleMapping[roleKey];
    
    this.setData({
      user: user,
      badgeName: badgeInfo.displayName,
      badgeClass: badgeInfo.className,
    });
  },
})
