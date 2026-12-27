import { getGlobalSettings } from "../utils/page";
import { getVisibleTabOrder, ALL_TABS } from "../utils/tabBar";
import tab from "./tab";

function buildList(order) {
  const list = [];
  for (const key of order) {
    const item = tab[key.trim()];
    if (item) list.push(item);
  }
  return list;
}

Component({
  data: {
    // 可见 Tab 判定完成前一个也不渲染，避免受限/审核模式下先露出全部底栏
    list: [],
    activePath: null,
    activeIndex: -1,
    pillPop: true,
    // 页面往下滑时收起成小图标状态，由页面滚动联动（见 utils/page.js syncTabBarScroll）
    compact: false
  },
  observers: {
    // 选中项由 activePath 换算成下标，样式与水滴位移都按下标走
    "list, activePath": function (list, activePath) {
      const activeIndex = (list || []).findIndex(item => item.pagePath === activePath);
      if (activeIndex !== this.data.activeIndex) {
        this.setData({ activeIndex });
      }
    }
  },
  lifetimes: {
    detached() {
      if (this.popTimer) {
        clearTimeout(this.popTimer);
        this.popTimer = null;
      }
    }
  },
  pageLifetimes: {
    // 每次切回 tab 页重播一次水滴浮起，液态回弹要在切 tab 时被感知到
    show() {
      if (!this.data.list.length || this.data.activeIndex < 0) return;
      this.setData({ pillPop: false });
      if (this.popTimer) clearTimeout(this.popTimer);
      this.popTimer = setTimeout(() => {
        this.popTimer = null;
        this.setData({ pillPop: true });
      }, 40);
    }
  },
  created() {
    this.init();
  },
  methods: {
    async init() {
      try {
        const settings = await this.getSettings();
        if (!settings) {
          console.log("no settings (demo/offline mode), using default tabs");
          wx.setStorageSync('tabBarOrder', ALL_TABS);
          this.setData({ list: buildList(ALL_TABS) });
          return;
        }
        // 与页面守卫同一份可见 tab 判定
        const order = (await getVisibleTabOrder(settings)) || ALL_TABS;
        wx.setStorageSync('tabBarOrder', order);
        this.setData({ list: buildList(order) });
      } catch (e) {
        console.warn("初始化底栏失败，使用默认列表:", e);
        this.setData({ list: buildList(ALL_TABS) });
      }
    },

    async switchTab(e) {
      const {path} = e.currentTarget.dataset;
      if (path == this.data.activePath) {
        return;
      }

      const url = `/${path}`;
      wx.switchTab({url});
    },

    // 读取底栏配置：网络抖动由 getGlobalSettings 内部重试，仍失败则返回空配置用默认列表
    async getSettings() {
      try {
        return await getGlobalSettings("tabBarCtrl");
      } catch (e) {
        console.warn("读取 tabBar 配置失败:", e);
        return undefined;
      }
    },
  }
})
