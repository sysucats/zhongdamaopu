// pages/manage/friendLinks/friendLinks.js
//
// 友链管理：本机对中心的上报状态、本机信息、友链列表、展示策略。
// 所有对外网络请求都走云函数代理（unionOp → friendLinkOp），
// 小程序端不持有中心密钥，也不用配 request 合法域名。

import { checkAuth } from "../../../utils/user";
import api from "../../../utils/cloudApi";

const DEFAULT_DISPLAY = {
  maxCount: 8,
  columns: 3,
  sortBy: "manual",
  fields: ["cats"],
  hideSilent: true,
  showSelf: false,
};

const DEFAULT_LOGO = "/pages/public/images/system/zdmp.png";
const MAX_LOGO_BYTES = 100 * 1024;
const APPID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// 展示字段的候选，顺序即页面上的顺序
const FIELD_OPTIONS = [
  { key: "desc", label: "简介" },
  { key: "cats", label: "猫猫数" },
  { key: "photos", label: "照片数" },
  { key: "notes", label: "便利贴数" },
];

const SORT_OPTIONS = [
  { key: "manual", label: "手动排序" },
  { key: "cats", label: "猫猫数" },
  { key: "lastReportAt", label: "最近活跃" },
  { key: "name", label: "名称" },
];

// 报自己的 appid 用：云函数侧据此生成密钥、绑身份，前端不用手填
function currentAppId() {
  try {
    const info = typeof wx.getAccountInfoSync === "function" ? wx.getAccountInfoSync() : null;
    return (info && info.miniProgram && info.miniProgram.appId) || "";
  } catch (e) {
    return "";
  }
}

// wxml 里不能可靠地调用 indexOf，选中态在这里算好
function decorateDisplay(display) {
  const fields = display.fields || [];
  return {
    fieldOptions: FIELD_OPTIONS.map((o) => Object.assign({}, o, { checked: fields.indexOf(o.key) >= 0 })),
    sortOptions: SORT_OPTIONS.map((o) => Object.assign({}, o, { active: display.sortBy === o.key })),
  };
}

function fmtTime(value) {
  if (!value) return "";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "";
  const pad = (n) => (n < 10 ? "0" + n : "" + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 友链条目的展示文案，纯前端拼，info 页也用同一套口径
function decorate(app) {
  const stats = app.stats || {};
  const parts = [];
  if (stats.cats) parts.push(`${stats.cats} 只猫`);
  if (stats.photos) parts.push(`${stats.photos} 张照片`);
  if (stats.notes) parts.push(`${stats.notes} 张便利贴`);
  return Object.assign({}, app, {
    logo: app.logo || app.logoUrl || DEFAULT_LOGO,
    statsText: parts.join(" · "),
    sourceText: app.source === "manual" ? "手动添加" : "友链中心",
    lastReportText: fmtTime(app.lastReportAt),
  });
}

Page({
  data: {
    auth: false,
    loading: true,
    tipText: "正在鉴权...",
    configured: false,
    appid: "",
    hubUrl: "",
    enabling: false,
    state: null,
    lastReportText: "",
    stateText: "",
    stateTagClass: "",

    profile: { name: "", desc: "", campus: "", city: "" },
    apps: [],
    display: Object.assign({}, DEFAULT_DISPLAY),

    fieldOptions: FIELD_OPTIONS,
    sortOptions: SORT_OPTIONS,

    saving: false,    reporting: false,
    logoUploading: false,

    hubVisible: false,
    hubLoading: false,
    hubError: "",
    hubApps: [],

    manualVisible: false,
    manualSaving: false,
    manual: { appid: "", name: "" },
  },

  async onLoad() {
    if (!(await checkAuth(this, 99))) {
      this.setData({ loading: false });
      return;
    }
    await this.reload();
  },

  async reload() {
    this.setData({ loading: true });
    try {
      const res = await api.friendLinkOp({ op: "state" });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "加载失败");

      const profile = Object.assign({ name: "", desc: "", campus: "", city: "" }, res.profile || {});
      const display = Object.assign({}, DEFAULT_DISPLAY, res.display || {});
      const state = res.state || null;

      let stateText = "已启用，待上报";
      let stateTagClass = "pending";
      if (!res.configured) {
        stateText = res.hasKey || res.appid ? "已停用" : "未启用";
        stateTagClass = "off";
      } else if (state && state.status === "pending") {
        stateText = "等待审核";
        stateTagClass = "pending";
      } else if (state && state.status === "active") {
        stateText = "已上线";
        stateTagClass = "active";
      } else if (state && state.status === "needProfile") {
        stateText = "缺名称";
        stateTagClass = "pending";
      } else if (state && state.status === "unconfigured") {
        stateText = "未启用";
        stateTagClass = "off";
      } else if (state && (state.status === "rejected" || state.status === "error")) {
        stateText = "上报异常";
        stateTagClass = "error";
      }

      this.setData({
        configured: !!res.configured,
        appid: res.appid || currentAppId(),
        hubUrl: res.hubUrl || "",
        state,
        stateText,
        stateTagClass,
        lastReportText: fmtTime(state && state.lastReportAt),
        profile,
        display,
        apps: (res.apps || []).map(decorate),
        loading: false,
        ...decorateDisplay(display),
      });
    } catch (e) {
      this.setData({ loading: false });
      wx.showToast({ title: (e && e.message) || "加载失败", icon: "none" });
    }
  },

  // ---------- 本机信息 ----------

  onProfileInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["profile." + field]: e.detail.value });
  },

  async chooseLogo() {
    let picked;
    try {
      picked = await wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sizeType: ["compressed"],
        sourceType: ["album", "camera"],
      });
    } catch (e) {
      return; // 用户取消
    }
    const filePath = picked.tempFiles[0].tempFilePath;
    let base64;
    try {
      base64 = wx.getFileSystemManager().readFileSync(filePath, "base64");
    } catch (e) {
      wx.showToast({ title: "读取图片失败", icon: "none" });
      return;
    }
    if (Math.floor(base64.length * 0.75) > MAX_LOGO_BYTES) {
      wx.showToast({ title: "图片超过 100KB，换一张小一点的", icon: "none" });
      return;
    }

    this.setData({ logoUploading: true });
    wx.showLoading({ title: "上传中..." });
    try {
      // 先落库（中心要读 profile.name 才愿意接收）
      await this.save({ silent: true });
      const res = await api.friendLinkOp({ op: "report", logo: base64 });
      wx.hideLoading();
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "上传失败");
      wx.showToast({ title: "logo 已更新", icon: "success" });
      await this.reload();
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: (e && e.message) || "上传失败", icon: "none" });
    } finally {
      this.setData({ logoUploading: false });
    }
  },

  // ---------- 友链列表 ----------

  openHub() {
    this.setData({ hubVisible: true });
    this.loadHub();
  },

  closeHub() {
    this.setData({ hubVisible: false });
  },

  async loadHub() {
    this.setData({ hubLoading: true, hubError: "" });
    try {
      const res = await api.friendLinkOp({ op: "list", days: 7, limit: 30 });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "加载失败");
      const exist = {};
      this.data.apps.forEach((a) => { exist[a.appid] = true; });
      this.setData({
        hubApps: (res.apps || []).map((a) => Object.assign(decorate(a), {
          added: !!exist[a.appid],
        })),
        hubLoading: false,
      });
    } catch (e) {
      this.setData({ hubLoading: false, hubError: (e && e.message) || "加载失败" });
    }
  },

  addFromHub(e) {
    const appid = e.currentTarget.dataset.appid;
    if (!appid) return;
    if (this.data.apps.some((a) => a.appid === appid)) {
      wx.showToast({ title: "已经在友链里了", icon: "none" });
      return;
    }
    const hit = this.data.hubApps.find((a) => a.appid === appid);
    if (!hit) return;
    const entry = {
      appid: hit.appid,
      name: hit.name,
      desc: hit.desc || "",
      logo: hit.logoUrl || "",
      stats: hit.stats || {},
      lastReportAt: hit.lastReportAt || null,
      source: "hub",
      addedAt: new Date().toISOString(),
    };
    this.setData({
      apps: this.data.apps.concat(decorate(entry)),
      hubApps: this.data.hubApps.map((a) => (a.appid === appid ? Object.assign({}, a, { added: true }) : a)),
    });
  },

  openManual() {
    this.setData({ manualVisible: true, manual: { appid: "", name: "" } });
  },

  closeManual() {
    this.setData({ manualVisible: false });
  },

  onManualInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["manual." + field]: e.detail.value });
  },

  async confirmManual() {
    const appid = String(this.data.manual.appid || "").trim();
    const name = String(this.data.manual.name || "").trim();
    if (!APPID_RE.test(appid)) {
      wx.showToast({ title: "appid 格式不对", icon: "none" });
      return;
    }
    if (!name) {
      wx.showToast({ title: "填一个名称", icon: "none" });
      return;
    }
    if (this.data.apps.some((a) => a.appid === appid)) {
      wx.showToast({ title: "已经在友链里了", icon: "none" });
      return;
    }

    this.setData({ manualSaving: true });
    let entry = {
      appid, name, desc: "", logo: "", stats: {},
      lastReportAt: null, source: "manual", addedAt: new Date().toISOString(),
    };
    // 中心有这个 appid 就顺手补全 logo 和统计，没有也不影响
    try {
      const res = await api.friendLinkOp({ op: "list", ids: appid });
      const hit = res && res.ok && res.apps && res.apps[0];
      if (hit) {
        entry = Object.assign(entry, {
          name: hit.name || name,
          desc: hit.desc || "",
          logo: hit.logoUrl || "",
          stats: hit.stats || {},
          lastReportAt: hit.lastReportAt || null,
          source: "hub",
        });
      }
    } catch (e) {
      // 忽略：手动添加不依赖中心可用性
    }

    this.setData({
      apps: this.data.apps.concat(decorate(entry)),
      manualVisible: false,
      manualSaving: false,
    });
  },

  moveApp(e) {
    const index = Number(e.currentTarget.dataset.index);
    const direct = e.currentTarget.dataset.direct;
    const apps = this.data.apps.slice();
    const to = direct === "up" ? index - 1 : index + 1;
    if (to < 0 || to >= apps.length) return;
    const [item] = apps.splice(index, 1);
    apps.splice(to, 0, item);
    this.setData({ apps });
  },

  removeApp(e) {
    const index = Number(e.currentTarget.dataset.index);
    const apps = this.data.apps.slice();
    const removed = apps.splice(index, 1)[0];
    this.setData({ apps });
    wx.showToast({ title: `已移除 ${removed ? removed.name : ""}`, icon: "none" });
  },

  // ---------- 展示设置 ----------

  onColumnsChange(e) {
    this.setData({ "display.columns": Number(e.currentTarget.dataset.value) });
  },

  onSortChange(e) {
    const sortBy = e.currentTarget.dataset.value;
    this.setData({
      "display.sortBy": sortBy,
      sortOptions: SORT_OPTIONS.map((o) => Object.assign({}, o, { active: o.key === sortBy })),
    });
  },

  onMaxCountChange(e) {
    this.setData({ "display.maxCount": Number(e.detail.value) });
  },

  toggleField(e) {
    const key = e.currentTarget.dataset.key;
    const fields = (this.data.display.fields || []).slice();
    const i = fields.indexOf(key);
    if (i >= 0) fields.splice(i, 1);
    else fields.push(key);
    this.setData({
      "display.fields": fields,
      fieldOptions: FIELD_OPTIONS.map((o) => Object.assign({}, o, { checked: fields.indexOf(o.key) >= 0 })),
    });
  },

  toggleSilent() {
    this.setData({ "display.hideSilent": !this.data.display.hideSilent });
  },

  toggleSelf() {
    this.setData({ "display.showSelf": !this.data.display.showSelf });
  },

  // ---------- 保存 / 上报 ----------

  // 落库：服务端只认 apps / profile / display，并做长度与来源清洗
  async save({ silent = false } = {}) {
    const { apps, profile, display } = this.data;
    const name = String(profile.name || "").trim();
    if (!name) {
      wx.showToast({ title: "先给小程序起个名字", icon: "none" });
      throw new Error("名称为空");
    }

    if (!silent) this.setData({ saving: true });
    try {
      const res = await api.friendLinkOp({
        op: "save",
        apps,
        profile,
        display,
      });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "保存失败");
      if (!silent) wx.showToast({ title: "已保存", icon: "success" });
      return true;
    } finally {
      if (!silent) this.setData({ saving: false });
    }
  },

  async onSave() {
    try {
      await this.save();
    } catch (e) {
      // save 里已经提示过
    }
  },

  async reportNow() {
    this.setData({ reporting: true });
    wx.showLoading({ title: "上报中..." });
    try {
      await this.save({ silent: true });
      const res = await api.friendLinkOp({ op: "report" });
      wx.hideLoading();
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "上报失败");
      const tip = res.status === "pending" ? "已上报，等待中心审核" : "上报成功";
      wx.showToast({ title: tip, icon: "none" });
      await this.reload();
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: (e && e.message) || "上报失败", icon: "none" });
      await this.reload();
    } finally {
      this.setData({ reporting: false });
    }
  },

  // 启用：云函数侧生成密钥并存库，前端只需把自己的 appid 交上去
  async enableHub() {
    const appid = currentAppId();
    if (!appid) {
      wx.showToast({ title: "读不到本机 appid，请用真机或开发者工具打开", icon: "none" });
      return;
    }
    this.setData({ enabling: true });
    wx.showLoading({ title: "启用中..." });
    try {
      const res = await api.friendLinkOp({ op: "enable", appid });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "启用失败");
      // 启用后立刻上报一次，省得等定时任务
      await this.save({ silent: true });
      const rep = await api.friendLinkOp({ op: "report" });
      wx.hideLoading();
      const tip = rep && rep.ok
        ? (rep.status === "pending" ? "已启用，等待中心审核" : "已启用并上报")
        : ((rep && rep.errMsg) || "已启用，稍后自动上报");
      wx.showToast({ title: tip, icon: "none" });
      await this.reload();
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: (e && e.message) || "启用失败", icon: "none" });
      await this.reload();
    } finally {
      this.setData({ enabling: false });
    }
  },

  async disableHub() {
    const confirm = await new Promise((resolve) => {
      wx.showModal({
        title: "停用友链上报",
        content: "停用后本机不再向中心上报，已选友链的本地展示不受影响。密钥会保留，重新启用不会变。",
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this.setData({ enabling: true });
    try {
      const res = await api.friendLinkOp({ op: "disable" });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "停用失败");
      wx.showToast({ title: "已停用", icon: "none" });
      await this.reload();
    } catch (e) {
      wx.showToast({ title: (e && e.message) || "停用失败", icon: "none" });
    } finally {
      this.setData({ enabling: false });
    }
  },

  noop() {},
});
