// pages/manage/pageSettings/pageSettings.js
import { checkAuth, getUserInfoMulti } from "../../../utils/user";
import { getGlobalSettings, normalizeTabOrder } from "../../../utils/page";
import { removeCacheItem } from "../../../utils/cache";
import { signCosUrl } from "../../../utils/common";
import { confirmDiscard, markSaved, syncUnsaved } from "../../../utils/popup";
import api from "../../../utils/cloudApi";
import desc from "./desc";

// 识猫相关设置已集中到「识猫服务」页（pages/debug/meowid）管理。
// 本页对它们：不展示、不填默认值、提交时原样保留数据库现值——
// 防止页面配置整树 $set 时用旧值覆盖识猫服务页刚保存的修改。
// recognize_test 组是数据库历史遗留，一并隐藏。
const HIDDEN_RECOGNIZE_GROUPS = ["recognize", "recognize_test"];
// 识猫页的两个广告位也在「识猫服务」页配：这里的 desc 带着 default: "your_ad_id"，
// 一旦由页面配置填入默认值就会覆盖库里的真实广告位，激励视频直接加载失败。
const HIDDEN_RECOGNIZE_ADS_FIELDS = ["recognize_banner", "recognize_video"];

// 从 settings 树里摘出识猫相关字段（深拷贝并移除），提交时原样合并回库
function pickHiddenRecognition(settings) {
  const groups = {};
  for (const g of HIDDEN_RECOGNIZE_GROUPS) {
    if (settings[g] !== undefined) {
      groups[g] = JSON.parse(JSON.stringify(settings[g]));
      delete settings[g];
    }
  }
  const adsFields = {};
  if (settings.ads) {
    for (const f of HIDDEN_RECOGNIZE_ADS_FIELDS) {
      if (settings.ads[f] !== undefined) {
        adsFields[f] = settings.ads[f];
        delete settings.ads[f];
      }
    }
  }
  return { groups, adsFields };
}

// 简便审核模式开着时收起来的字段；tabBarCtrl 整组收。
// ctrlVersion 不在里面：只有打开「自动版本匹配」时才收起版本号表单。
const HIDDEN_FIELDS = ["ctrlUser", "limitedFunc", "disabledFunc"];
const PICKER_PAGE_SIZE = 20;

function isOn(value) {
  return value === true || value === "true";
}

function parseOpenids(value) {
  return String(value == null ? "" : value).split(",").map(s => s.trim()).filter(Boolean);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 昵称模糊搜索：大小写不敏感，单个词按字序匹配（中间可夹其它字符），空格分隔的词须同时命中
function buildPickerQuery(keyword) {
  const terms = String(keyword || "").trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return {};
  const conditions = terms.map(term => ({
    "userInfo.nickName": {
      $regex: Array.from(term).map(escapeRegex).join(".*"),
      $options: "i",
    },
  }));
  return conditions.length === 1 ? conditions[0] : { $and: conditions };
}

// 白名单在弹窗里单独保存，不算本页的未保存内容
function formValue(settings) {
  return { ...settings, accessCtrl: { ...settings.accessCtrl, whiteList: undefined } };
}

Page({
  /**
   * 页面的初始数据
   */
  data: {
    settings: {},
    settingGroups: [],
    auditOn: false,
    autoVersionOn: false,
    desc,
    whiteListUsers: [],
    showWhiteListPicker: false,
    pickerKeyword: "",
    pickerUsers: [],
    pickerSelected: {},
    pickerScrollTop: 0,
    pickerDirty: false,
    pickerHasMore: false,
    pickerLoading: false,
    pickerSaving: false,
    dirty: false,
  },

  jsData: {
    // 页面配置不展示、但提交时需要原样写回的识猫字段（防止覆盖识猫服务页的修改）
    hiddenRecognition: null,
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
    // 摘出识猫配置组：不展示、不参与默认值填充；提交时原样合并回库
    this.jsData.hiddenRecognition = pickHiddenRecognition(settings);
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
    const accessCtrl = settings.accessCtrl || {};
    const auditRaw = accessCtrl.auditMode;
    const auditOn = !(auditRaw === false || auditRaw === "false");
    const autoVersionOn = isOn(accessCtrl.autoVersion);
    this.setData({
      settings,
      auditOn,
      autoVersionOn,
      settingGroups: this.buildGroups(settings, auditOn, autoVersionOn),
      desc
    });
    markSaved(this, formValue(settings));
    await this.loadWhiteListUsers(parseOpenids(accessCtrl.whiteList));

    // 补过默认值就写回一次，免得每次进页面都补（auditMode 这类新字段靠这一步落库）
    if (shouldUpload) {
      await this.uploadSetting();
    }
  },

  // 简便审核模式开着时只留受限版本和开关本身，其余人群/功能配置与整个 tabBarCtrl 都不渲染；
  // 关掉审核模式，这些内容自然按原顺序平铺出来。
  // 自动版本匹配开着时由运行环境判定版本，版本号表单（ctrlVersion）收起。
  buildGroups(settings, auditOn, autoVersionOn) {
    const groups = [];
    for (const key in settings) {
      if (auditOn && key === "tabBarCtrl") {
        continue;
      }
      let fields = Object.keys(settings[key]);
      if (key === "accessCtrl") {
        if (auditOn) fields = fields.filter(f => !HIDDEN_FIELDS.includes(f));
        if (autoVersionOn) fields = fields.filter(f => f !== "ctrlVersion");
      }
      if (!fields.length) {
        continue;
      }
      groups.push({ key, fields });
    }
    return groups;
  },

  // 获取输入
  inputChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    this.setData({
      [`settings.${i}.${j}`]: value
    });
    syncUnsaved(this, formValue(this.data.settings));
  },

  // 获取checkBox输入
  checkBoxChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    this.setData({
      [`settings.${i}.${j}`]: value.join(",")
    });
    syncUnsaved(this, formValue(this.data.settings));
  },

  // 获取switch输入
  switchChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    const settings = {
      ...this.data.settings,
      [i]: { ...this.data.settings[i], [j]: value }
    };
    // 审核模式 / 自动版本匹配一动，下面的人群/功能配置、版本号表单跟着收起或平铺
    if (i === "accessCtrl" && (j === "auditMode" || j === "autoVersion")) {
      const auditOn = j === "auditMode" ? isOn(value) : this.data.auditOn;
      const autoVersionOn = j === "autoVersion" ? isOn(value) : this.data.autoVersionOn;
      this.setData({
        settings,
        auditOn,
        autoVersionOn,
        settingGroups: this.buildGroups(settings, auditOn, autoVersionOn),
      });
      syncUnsaved(this, formValue(settings));
      return;
    }
    this.setData({
      [`settings.${i}.${j}`]: value
    });
    syncUnsaved(this, formValue(this.data.settings));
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

    const { settings } = this.data;

    // 把识猫配置组原样合并回去：这部分由识猫服务页管理，
    // 本页不展示也不修改，提交时保留数据库现值，避免整树 $set 覆盖
    const merged = Object.assign({}, settings);
    const hidden = this.jsData.hiddenRecognition;
    if (hidden) {
      for (const g of Object.keys(hidden.groups)) merged[g] = hidden.groups[g];
      if (hidden.adsFields && Object.keys(hidden.adsFields).length) {
        merged.ads = Object.assign({}, settings.ads, hidden.adsFields);
      }
    }

    try {
      const res = await api.curdOp({
        operation: "update",
        collection: "setting",
        item_id: "pages",
        data: merged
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

  // ---------- 受限白名单（存 openid） ----------

  // 白名单里的 openid 解析成用户资料展示；解析不到的保留 openid 占位
  async loadWhiteListUsers(openids) {
    openids = openids || [];
    if (!openids.length) {
      this.setData({ whiteListUsers: [] });
      return;
    }
    let users = [];
    try {
      users = (await getUserInfoMulti(openids)) || [];
    } catch (e) {
      console.warn("[pageSettings] 解析白名单用户失败:", e);
    }
    const rows = [];
    for (let i = 0; i < openids.length; i++) {
      const openid = openids[i];
      const info = (users[i] && users[i].userInfo) || {};
      let avatarUrl = info.avatarUrl || "";
      if (avatarUrl) {
        try {
          avatarUrl = await signCosUrl(avatarUrl);
        } catch (e) {
          // 头像签不出来就退回占位图
        }
      }
      rows.push({ openid, nickName: info.nickName || "未知用户", avatarUrl });
    }
    this.setData({ whiteListUsers: rows });
  },

  // 只改 whiteList 字段，不把页面里其它尚未提交的编辑顺带写进云端
  async saveWhiteList(openids) {
    if (this.data.pickerSaving) return false;
    const value = (openids || []).join(",");
    this.setData({ pickerSaving: true });
    try {
      const app = getApp();
      const { result: latest } = await app.cloud.db.collection("setting").findOne({ _id: "pages" });
      if (!latest) throw new Error("页面设置不存在");
      const accessCtrl = { ...(latest.accessCtrl || {}), whiteList: value };
      const res = await api.curdOp({
        operation: "update",
        collection: "setting",
        item_id: "pages",
        data: { accessCtrl }
      });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "保存失败");
      removeCacheItem("setting-pages-cache");
      this.setData({ "settings.accessCtrl.whiteList": value });
      await this.loadWhiteListUsers(openids);
      wx.showToast({ title: "保存成功", icon: "success" });
      return true;
    } catch (e) {
      console.warn("[pageSettings] 保存白名单失败:", e);
      wx.showToast({ title: "保存失败，请重试", icon: "none" });
      return false;
    } finally {
      this.setData({ pickerSaving: false });
    }
  },

  async removeWhiteListUser(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!openid || this.data.pickerSaving) return;
    const openids = parseOpenids(this.data.settings.accessCtrl && this.data.settings.accessCtrl.whiteList)
      .filter(id => id !== openid);
    await this.saveWhiteList(openids);
  },

  // ---------- 选择用户弹窗 ----------

  openWhiteListPicker() {
    const openids = parseOpenids(this.data.settings.accessCtrl && this.data.settings.accessCtrl.whiteList);
    this._pickerInitial = openids.slice();
    this._pickerOffset = 0;
    this._pickerSeq = (this._pickerSeq || 0) + 1; // 作废可能还在路上的旧搜索
    const pickerSelected = {};
    openids.forEach(id => { pickerSelected[id] = true; });
    this.setData({
      showWhiteListPicker: true,
      pickerSelected,
      pickerDirty: false,
      pickerKeyword: "",
      pickerUsers: [],
      pickerHasMore: false,
      pickerLoading: false,
      pickerScrollTop: 0,
    });
    this.loadPickerUsers(true);
  },

  async closeWhiteListPicker() {
    if (this.data.pickerSaving) return;
    if (!await confirmDiscard(this, false, this.data.pickerDirty)) return;
    clearTimeout(this._pickerSearchTimer);
    this._pickerSeq = (this._pickerSeq || 0) + 1;
    this.setData({ showWhiteListPicker: false, pickerLoading: false });
  },

  onPickerKeywordInput(e) {
    const value = (e.detail && e.detail.value) || "";
    this.setData({ pickerKeyword: value });
    clearTimeout(this._pickerSearchTimer);
    this._pickerSearchTimer = setTimeout(() => this.loadPickerUsers(true), 300);
  },

  searchPickerUsers() {
    clearTimeout(this._pickerSearchTimer);
    this.loadPickerUsers(true);
  },

  clearPickerKeyword() {
    clearTimeout(this._pickerSearchTimer);
    this.setData({ pickerKeyword: "" });
    this.loadPickerUsers(true);
  },

  loadMorePickerUsers() {
    if (this.data.pickerLoading || !this.data.pickerHasMore) return;
    this.loadPickerUsers(false);
  },

  async loadPickerUsers(reset) {
    if (!reset && this.data.pickerLoading) return;
    const keyword = (this.data.pickerKeyword || "").trim();
    if (reset) {
      this._pickerOffset = 0;
      // scroll-top 值不变不会触发滚动，用 0 / 0.01 交替强制回到顶部
      this.setData({ pickerScrollTop: this.data.pickerScrollTop === 0 ? 0.01 : 0 });
    }
    const offset = this._pickerOffset || 0;
    const seq = (this._pickerSeq = (this._pickerSeq || 0) + 1);
    this.setData({ pickerLoading: true });
    try {
      const query = buildPickerQuery(keyword);
      const { result } = await getApp().cloud.db.collection("user").find(query, {
        skip: offset,
        limit: PICKER_PAGE_SIZE,
        sort: { _id: 1 },
      });
      if (seq !== this._pickerSeq) return;
      const list = result || [];
      this._pickerOffset = offset + list.length;
      const existing = new Set(reset ? [] : this.data.pickerUsers.map(u => u.openid));
      const rows = [];
      for (const u of list) {
        const openid = (u && u.openid) || "";
        if (!openid || existing.has(openid)) continue;
        existing.add(openid);
        const info = (u && u.userInfo) || {};
        let avatarUrl = info.avatarUrl || "";
        if (avatarUrl) {
          try {
            avatarUrl = await signCosUrl(avatarUrl);
          } catch (e) {
            // 头像签不出来就退回占位图
          }
        }
        rows.push({ openid, nickName: info.nickName || "未知用户", avatarUrl });
      }
      if (seq !== this._pickerSeq) return;
      this.setData({
        pickerUsers: reset ? rows : this.data.pickerUsers.concat(rows),
        pickerHasMore: list.length >= PICKER_PAGE_SIZE,
        pickerLoading: false,
      });
    } catch (e) {
      if (seq !== this._pickerSeq) return;
      console.warn("[pageSettings] 加载用户失败:", e);
      this.setData({ pickerLoading: false, pickerHasMore: false });
      if (reset) this.setData({ pickerUsers: [] });
      wx.showToast({ title: "加载失败", icon: "none" });
    }
  },

  togglePickerUser(e) {
    if (this.data.pickerSaving) return;
    const openid = e.currentTarget.dataset.openid;
    if (!openid) return;
    const pickerSelected = { ...this.data.pickerSelected };
    if (pickerSelected[openid]) {
      delete pickerSelected[openid];
    } else {
      pickerSelected[openid] = true;
    }
    const current = Object.keys(pickerSelected).filter(id => pickerSelected[id]).sort();
    const initial = (this._pickerInitial || []).slice().sort();
    const pickerDirty = current.length !== initial.length || current.some((id, i) => id !== initial[i]);
    this.setData({ pickerSelected, pickerDirty });
  },

  async confirmWhiteListPicker() {
    if (this.data.pickerSaving) return;
    if (!this.data.pickerDirty) {
      this.closeWhiteListPicker();
      return;
    }
    const pickerSelected = this.data.pickerSelected;
    const openids = Object.keys(pickerSelected).filter(id => pickerSelected[id]);
    const ok = await this.saveWhiteList(openids);
    if (ok) this.setData({ showWhiteListPicker: false });
  },

  onUnload() {
    clearTimeout(this._pickerSearchTimer);
  },

})