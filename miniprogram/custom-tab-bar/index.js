import { getGlobalSettings, getCurrentPath, normalizeTabOrder } from "../utils/page";
import { sleep } from "../utils/utils";
import { checkCanFullTabBar, checkCanJoy } from "../utils/user";
import tab from "./tab";

function getTabBarList() {
  console.log(tab);
  var list = [];
  for (var key in tab) {
    list.push(tab[key]);
  }
  return list;
}

function isTabPath(path) {
  for (var key in tab) {
    if (tab[key]["pagePath"] === path) {
      return true;
    }
  }
  return false;
}

Component({
  data: {
    list: getTabBarList(),
    activePath: null
  },
  async created() {
    const currentPath = getCurrentPath();
    if (!currentPath) {
      await sleep(100);
    }
    const settings = await this.getSettings();
    if (!settings) {
      console.log("no settings (demo/offline mode), using default tabs");
      const defaultList = getTabBarList();
      this.setData({
        list: defaultList,
        showTabBar: true,
      });
      wx.setStorageSync('tabBarOrder', Object.keys(tab));
      return;
    }
    const fullTab = normalizeTabOrder(settings.fullTab).split(',');
    const ctrlTab = new Map(normalizeTabOrder(settings.ctrlTab).split(',').map(i => [i, true]));
    var minTab = fullTab.filter(x => ctrlTab.get(x) === undefined);
    // console.log("tabBar", ctrlTab, minTab, fullTab);
    // 根据用户类型来确定底Tab
    var order = minTab;
    const [canFullTab, canJoy] = await Promise.all([checkCanFullTabBar(), checkCanJoy()]);
    if (canFullTab || !order) {
      order = fullTab;
    }
    // 猫乐园单独判一次：审核模式下非管理员看不到，不依赖 ctrlTab 有没有配 joy
    if (!canJoy) {
      order = order.filter(k => k !== "joy");
    }

    if (!order && isTabPath(currentPath)) {
      console.log("no order");
      wx.showModal({
        title: 'TabBar错误002',
        content: `请重进小程序。当前页面：${currentPath}`,
        showCancel: false
      });
      return;
    }

    // 存起来其他地方可以查看
    wx.setStorageSync('tabBarOrder', order)
    
    // 重新排序list
    var newList = [];
    for (const key of order) {
      const item = tab[key.trim()];
      if (!item) {
        continue;
      }
      newList.push(item);
    }
    this.setData({
      list: newList,
      showTabBar: true,
    });
  },
  methods: {
    async switchTab(e) {
      const {path} = e.currentTarget.dataset;
      if (path == this.data.activePath) {
        return;
      }

      const url = `/${path}`;
      wx.switchTab({url});
    },
    
    // 带有重试机制的读取设置
    async getSettings() {
      let maxTry = 3;
      let res = undefined;
      while (res === undefined && maxTry > 0) {
        res = await getGlobalSettings("tabBarCtrl");
        maxTry --;
        await sleep(300);
      }
      return res;
    },
  }
})