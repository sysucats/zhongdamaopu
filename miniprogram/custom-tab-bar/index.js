import { getGlobalSettings } from "../utils/page";
import { getVisibleTabOrder, ALL_TABS } from "../utils/tabBar";
import tab from "./tab";

// 配置读取超过这个时间还没结果，先把默认底栏显示出来，避免首次打开长时间空白
const SHOW_TIMEOUT = 1500;

function getTabBarList() {
  var list = [];
  for (var key in tab) {
    list.push(tab[key]);
  }
  return list;
}

Component({
  data: {
    list: getTabBarList(),
    activePath: null,
    showTabBar: false
  },
  created() {
    this._showTimer = setTimeout(() => {
      this._showTimer = null;
      this.setData({ showTabBar: true });
    }, SHOW_TIMEOUT);
    this.init();
  },
  detached() {
    if (this._showTimer) {
      clearTimeout(this._showTimer);
      this._showTimer = null;
    }
  },
  methods: {
    applyList(list) {
      if (this._showTimer) {
        clearTimeout(this._showTimer);
        this._showTimer = null;
      }
      this.setData({
        list: list && list.length ? list : getTabBarList(),
        showTabBar: true,
      });
    },

    async init() {
      try {
        const settings = await this.getSettings();
        if (!settings) {
          console.log("no settings (demo/offline mode), using default tabs");
          wx.setStorageSync('tabBarOrder', ALL_TABS);
          this.applyList(getTabBarList());
          return;
        }
        // 与页面守卫同一份可见 tab 判定
        var order = (await getVisibleTabOrder(settings)) || ALL_TABS;

        // 存起来其他地方可以查看
        wx.setStorageSync('tabBarOrder', order);

        // 重新排序list
        var newList = [];
        for (const key of order) {
          const item = tab[key.trim()];
          if (!item) {
            continue;
          }
          newList.push(item);
        }
        this.applyList(newList);
      } catch (e) {
        console.warn("初始化底栏失败，使用默认列表:", e);
        this.applyList(getTabBarList());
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
