// pages/manage/pageSettings/pageSettings.js
import { checkAuth } from "../../../utils/user";
import { getGlobalSettings, normalizeTabOrder } from "../../../utils/page";
import { removeCacheItem } from "../../../utils/cache";
import api from "../../../utils/cloudApi";
import desc from "./desc";

// 审核模式开着时要收进「深度配置」的字段；tabBarCtrl 整组收。
// ctrlVersion 留在外面：审核期还要靠它决定「这次收紧只作用于当前版本，还是所有版本」。
const DEEP_FIELDS = ["ctrlUser", "limitedFunc", "disabledFunc"];

Page({
  /**
   * 页面的初始数据
   */
  data: {
    settings: {},
    settingGroups: [],
    auditOn: false,
    deepOpen: false,
    desc,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad(options) {
    if (await checkAuth(this, 99)) {
      await this.reloadSettings();
      if (options.tip) {
        wx.showModal({
          title: "请修改设置",
          content: decodeURIComponent(options.tip),
          showCancel: false
        });
      }
    }
  },


  // 补齐缺失的默认值，返回「是否需要写回云端」。
  // 写回必须等 setData 之后再调 uploadSetting：uploadSetting 读的是 this.data.settings，
  // 在这里直接调会把上一次的（首次是空的）设置推上去。
  setDefaultValues(settings) {
    let shouldUpload = false;
    for (const i in desc) {
      for (const j in desc[i]) {
        var defaultValue = desc[i][j].default;
        if (defaultValue == undefined) {
          continue;
        }
        if (typeof defaultValue === "string" && defaultValue.startsWith("#copy")) {
          var [_, ci, cj] = defaultValue.split("-");
          defaultValue = settings[ci][cj];
        }
        if (settings[i] == undefined) {
          shouldUpload = true;
          settings[i] = {}
        }
        if (settings[i][j] == undefined) {
          settings[i][j] = defaultValue;
        }
      }
    }

    return shouldUpload;
  },

  // 排序一下Map，target为需要排序的东西，example是参考的标准
  sortMap(target, example) {
    if (typeof target !== "object") {
      return target;
    }
    var res = {};
    for (const key in example) {
      if (target[key] === undefined) {
        continue;
      }
      res[key] = this.sortMap(target[key], example[key]);
    }

    for (const key in target) {
      if (res[key] === undefined) {
        res[key] = target[key];
      }
    }

    return res;
  },

  // 加载数据库设置
  async reloadSettings() {
    let settings = await getGlobalSettings(null, { nocache: true });
    console.log(JSON.stringify(settings));
    delete settings._id;
    delete settings.openid;
    delete settings.mdate;
    // tab 的 key 改过名，旧配置里还是旧 key，这里翻成新 key 再渲染，
    // 管理员一保存就会把新 key 写回云端。
    if (settings.tabBarCtrl) {
      settings.tabBarCtrl.fullTab = normalizeTabOrder(settings.tabBarCtrl.fullTab);
      settings.tabBarCtrl.ctrlTab = normalizeTabOrder(settings.tabBarCtrl.ctrlTab);
    }
    const shouldUpload = this.setDefaultValues(settings);
    settings = this.sortMap(settings, desc);
    for (const i in settings) {
      if (desc[i] == undefined) {
        desc[i] = {
          tip: "未知配置，请在desc.js中添加描述",
        }
      }
      for (const j in settings[i]) {
        // console.log(desc[i][j], settings[i][j])
        if (desc[i][j] == undefined) {
          desc[i][j] = {
            tip: "未知字段，请在desc.js中添加描述，该值无法被修改",
            type: "origin",
            disabled: true,
          }
        }
      }
    }
    const auditRaw = settings.accessCtrl ? settings.accessCtrl.auditMode : false;
    const auditOn = !(auditRaw === false || auditRaw === "false");
    this.setData({
      settings,
      auditOn,
      settingGroups: this.buildGroups(settings, auditOn, this.data.deepOpen),
      desc
    });

    // 补过默认值就写回一次，免得每次进页面都补（auditMode 这类新字段靠这一步落库）
    if (shouldUpload) {
      await this.uploadSetting();
    }
  },

  // 审核模式开着、深度配置没展开时，只留开关本身；
  // 人群/版本/受限功能与整个 tabBarCtrl 都收进折叠区。
  buildGroups(settings, auditOn, deepOpen) {
    const collapsed = auditOn && !deepOpen;
    const groups = [];
    for (const key in settings) {
      if (collapsed && key === "tabBarCtrl") {
        continue;
      }
      let fields = Object.keys(settings[key]);
      if (collapsed && key === "accessCtrl") {
        fields = fields.filter(f => !DEEP_FIELDS.includes(f));
      }
      if (!fields.length) {
        continue;
      }
      groups.push({ key, fields });
    }
    return groups;
  },

  // 展开 / 收起深度配置
  toggleDeep() {
    const deepOpen = !this.data.deepOpen;
    this.setData({
      deepOpen,
      settingGroups: this.buildGroups(this.data.settings, this.data.auditOn, deepOpen),
    });
  },

  // 获取输入
  inputChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    this.setData({
      [`settings.${i}.${j}`]: value
    });
  },

  // 获取checkBox输入
  checkBoxChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    this.setData({
      [`settings.${i}.${j}`]: value.join(",")
    });
  },

  // 获取switch输入
  switchChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    const settings = {
      ...this.data.settings,
      [i]: { ...this.data.settings[i], [j]: value }
    };
    // 审核模式一动，深度配置要跟着收起来/放出来
    if (i === "accessCtrl" && j === "auditMode") {
      const on = value === true || value === "true";
      this.setData({
        settings,
        auditOn: on,
        deepOpen: false,
        settingGroups: this.buildGroups(settings, on, false),
      });
      return;
    }
    this.setData({
      [`settings.${i}.${j}`]: value
    });
  },

  // 检查设置类型有效
  checkAvaliable() {
    var { settings, desc } = this.data;
    for (const i in settings) {
      for (const j in settings[i]) {
        const type = desc[i][j].type;
        var value = settings[i][j];
        // console.log(i, j, value, type);
        if (type == "number") {
          if (isNaN(value)) {
            wx.showModal({
              title: '提示',
              content: `字段${i}.${j}无效，值为"${value}"`,
              showCancel: false
            });
            return false;
          }
          settings[i][j] = parseFloat(value);
        }
        if (type == "bool") {
          // 规范化为布尔值，兼容历史数据中可能存的字符串 "true"/"false"
          settings[i][j] = (value === true || value === "true");
        }
        // 不允许关闭info Tabbar，以防不能再调回去
        if (i == "tabBarCtrl") {
          if ((j == "ctrlTab" && value.includes("info")) || (j == "fullTab" && !value.includes("info"))) {
            wx.showModal({
              title: '提示',
              content: `不可隐藏关于页`,
              showCancel: false
            });
            return false;
          }
        }
      }
    }

    return true;
  },

  // 上传设置
  async uploadSetting() {
    if (!await this.checkAvaliable()) {
      return false;
    }

    wx.showLoading({
      title: '上传中...',
    })

    try {
      const { settings } = this.data;
      const res = await api.curdOp({
        operation: "update",
        collection: "setting",
        item_id: "pages",
        data: settings
      })
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || '保存失败');
      // 页面设置缓存默认 7 天，不清掉的话本机还会按旧配置判断权限，
      // 看起来就是「管理员已经放开了，却还看不到」。
      removeCacheItem("setting-pages-cache");
      wx.showToast({
        title: '保存成功',
        icon: "success"
      });
      await this.reloadSettings();
    } catch (error) {
      // 失败时没人关 loading，用户会一直看到「上传中」
      wx.hideLoading();
      wx.showToast({
        title: '保存失败，请重试',
        icon: "none"
      });
    }
  },

})