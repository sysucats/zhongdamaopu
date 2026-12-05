// pages/manage/friendLinks/friendLinks.js
//
// 友链管理：本机对中心的上报状态、本机信息、友链列表、展示策略。
// 所有对外网络请求都走云函数代理（unionOp → friendLinkOp），
// 小程序端不持有中心密钥，也不用配 request 合法域名。

import { checkAuth } from "../../../utils/user";
import api from "../../../utils/cloudApi";
import { uploadFile, signCosUrl, downloadFile, formatCount } from "../../../utils/common";
import { mpcode_img } from "../../../config";
import { fallbackLogo, appLogo } from "../../../utils/assets";

// 弹窗确认按钮用纯黑，不跟主题色走：这里多是错误提示，主题色（黄）压在深色底上看不清
const MODAL_CONFIRM_COLOR = "#000000";

const DEFAULT_DISPLAY = {
  maxCount: 8,
  sortBy: "manual",
  hideSilent: true,
  showSelf: false,
  // 两个互斥的开关：勾一个自动关掉另一个；都关着才轮得到 maxCount 说话
  unlimited: false,
  hideAll: false,
};

const DEFAULT_LOGO = fallbackLogo;
// 与「关于」页顶部点开的那个 logo 是同一个文件；各校改造时通常直接替换这张图
const APP_LOGO_PATH = appLogo;
const MAX_LOGO_BYTES = 100 * 1024;
// 手动添加的图标存本机 COS，只在本机「关于」页画 88rpx，给到 300KB 已经很宽裕
const MAX_MANUAL_LOGO_BYTES = 300 * 1024;
const APPID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// 中心侧的状态文案；和网页「我的实例」保持同一套口径
const CENTER_STATUS_TEXT = {
  pending: "待审核",
  active: "已上线",
  hidden: "已隐藏",
  blocked: "已屏蔽",
  rejected: "已驳回",
};

// 标签配色沿用页面上报状态那套 class
const CENTER_STATUS_CLASS = {
  pending: "pending",
  active: "active",
  hidden: "off",
  blocked: "error",
  rejected: "error",
};

// 状态下面那句话：把「接下来该干什么」说清楚，比只放一个标签有用
function centerHint(app) {
  switch (app && app.status) {
    case "pending":
      return "已提交到猫谱宇宙，等中心审核。通过后会自动出现在其他猫谱的友链里。";
    case "active":
      return "已上线。资料改动重新提交即刻生效，不用再走一次审核。";
    case "hidden":
      return "已被中心隐藏，暂时不出现在友链墙。需要恢复就联系中心管理员。";
    case "blocked":
      return "已被中心屏蔽。按审核备注改完也无法自助提交，请联系中心管理员。";
    case "rejected":
      return "被中心驳回。按下面的审核备注改完，再提交一次就会重新进入审核队列。";
    default:
      return "";
  }
}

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
  return {
    sortOptions: SORT_OPTIONS.map((o) => Object.assign({}, o, { active: display.sortBy === o.key })),
  };
}

/**
 * 老数据用 maxCount=0 表示「隐藏整块」，新语义拆成独立的 hideAll 开关。
 * 只有「库里有 maxCount 但没有 hideAll 字段」才迁移，避免把新数据里的 0 误读。
 */
function normalizeDisplay(raw) {
  const d = Object.assign({}, DEFAULT_DISPLAY, raw || {});
  if (raw && raw.hideAll === undefined && Number(d.maxCount) === 0) d.hideAll = true;
  d.hideAll = !!d.hideAll;
  // hideAll 时库里存的是 maxCount=0（老版本客户端只认这个值表示隐藏），不要提升成 1；
  // 其余情况才要求最小 1
  if (!d.hideAll) d.maxCount = Math.max(1, Number(d.maxCount) || DEFAULT_DISPLAY.maxCount);
  // 互斥优先：隐藏整块压过不限制，避免保存出「又全显示又全隐藏」的矛盾配置
  d.unlimited = !!d.unlimited && !d.hideAll;
  return d;
}

function fmtTime(value) {
  if (!value) return "";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "";
  const pad = (n) => (n < 10 ? "0" + n : "" + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 失败与关键结果用弹窗：toast 一两秒就消失，后端返回的错误又往往偏长，
 * 用户根本来不及看，更没法复制去查。弹窗要点「知道了」才关，看得完。
 */
function alertResult(title, content) {
  const body = String(content || "").trim();
  // modal 与 loading 共用原生弹层，先收掉 loading，免得弹窗被压住不显示
  wx.hideLoading();
  wx.showModal({
    title: String(title || "提示").slice(0, 20),
    content: body || "没有更多信息，请重试",
    showCancel: false,
    confirmText: "知道了",
    confirmColor: MODAL_CONFIRM_COLOR,
  });
}

function fileSize(filePath) {
  try {
    const st = wx.getFileSystemManager().statSync(filePath);
    return (st && st.size) || 0;
  } catch (e) {
    return 0;
  }
}

function readBase64(filePath) {
  return wx.getFileSystemManager().readFileSync(filePath, "base64");
}

/**
 * 读小程序代码包内的图片。代码包路径在部分基础库里带不带前导 `/` 表现不同，
 * 这里两种都试，读不出来再抛错（错误信息带上真实原因，别只丢一句「失败」）。
 */
function readPackBase64(filePath) {
  const fs = wx.getFileSystemManager();
  let lastError = null;
  for (const candidate of [filePath, String(filePath).replace(/^\//, "")]) {
    try {
      return fs.readFileSync(candidate, "base64");
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error((lastError && lastError.errMsg) || "读不到小程序 logo");
}

function compressImage(src, quality) {
  return new Promise((resolve) => {
    wx.compressImage({
      src,
      quality,
      success: (r) => resolve(r.tempFilePath),
      fail: () => resolve(src),
    });
  });
}

/**
 * 把图压到 100KB 以内并转 base64。
 * 先看原图，超了就逐级降质量；png 压不动（微信对 png 的 compressImage 可能原样返回），
 * 这时候只能提示换图 —— 比传上去被服务端拒掉、还不知道为什么强。
 */
async function imageWithinLimit(filePath, limit) {
  let path = filePath;
  if (fileSize(path) <= limit) return readBase64(path);

  for (const quality of [80, 60, 40, 20]) {
    path = await compressImage(filePath, quality);
    if (fileSize(path) <= limit) return readBase64(path);
  }
  const size = fileSize(path);
  throw new Error(
    `这张图压完还有 ${Math.max(1, Math.round(size / 1024))}KB，超过 ${Math.round(limit / 1024)}KB。换一张小一点的，或先用手机截图再试`
  );
}

/**
 * 同理，但返回压缩后的本地路径 —— 手动添加的图标要走 COS 上传，需要文件而不是 base64。
 */
async function compressToLocal(filePath, limit) {
  let path = filePath;
  if (fileSize(path) <= limit) return path;

  for (const quality of [80, 60, 40, 20]) {
    path = await compressImage(filePath, quality);
    if (fileSize(path) <= limit) return path;
  }
  const size = fileSize(path);
  throw new Error(
    `这张图压完还有 ${Math.max(1, Math.round(size / 1024))}KB，超过 ${Math.round(limit / 1024)}KB。换一张小一点的`
  );
}

// 友链条目的展示文案，纯前端拼，info 页也用同一套口径
const SILENT_DAYS = 14; // 与 info 页 hideSilent 的判定保持一致

function daysSince(value) {
  const t = value ? new Date(value).getTime() : 0;
  if (!t || isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86400000);
}

/**
 * 只有「猫谱宇宙」来的实例才有活跃度可言：它的 lastReportAt 是每天上报刷新的。
 * 手动添加的条目没有上报通道，说「沉默多少天」等于骂人，所以只标来源。
 */
function hubState(app, manual) {
  if (manual) return { statusText: "", statusClass: "" };
  const days = daysSince(app.lastReportAt);
  if (days === null) return { statusText: "还没上报过", statusClass: "off" };
  if (days >= SILENT_DAYS) return { statusText: `已沉默 ${days} 天`, statusClass: "off" };
  if (days <= 0) return { statusText: "活跃 · 今天有上报", statusClass: "active" };
  return { statusText: `活跃 · ${days} 天前上报`, statusClass: "active" };
}

/**
 * 库里的 logo 只能是稳定地址：签名参数、临时链接一旦过期就是永久裂图。
 * 本机 COS 原址去掉 query 即可复用（展示时再签）；中心临时链接直接丢掉，
 * 宇宙条目的图由 refreshHubLogos 每次现取。
 */
const CENTER_URL_RE = /cloudstatic\.cn|tcb\.qcloud\.la|tcb-api\.tencentcloudapi\.com/;

function stableLogo(url) {
  const s = String(url || "");
  if (!s) return "";
  if (CENTER_URL_RE.test(s)) return "";
  if (s.indexOf("myqcloud.com") >= 0) return s.split("?")[0];
  return s;
}

/**
 * 来源判定。
 * 手动添加的条目没有上报通道，lastReportAt 恒空；宇宙条目每天上报，一定有值。
 * 另外「图存在本机 COS」是手动的硬证据——中心的图在它自己的私有桶，不会落本机。
 * 之所以不直接信 source：老版本没这个字段，服务端又把手动条目固化成了 hub。
 */
function isManual(app) {
  if (!app) return true;
  if (app.source === "manual") return true;
  if (app.lastReportAt) return false;
  if (String(app.logo || "").indexOf("myqcloud.com") >= 0) return true;
  return app.source !== "hub";
}

// 本机上报统计的同一套写法：概数 + 单字单位
function statsLine(stats) {
  const s = stats || {};
  return [
    s.cats ? formatCount(s.cats) + "猫" : "",
    s.photos ? formatCount(s.photos) + "照" : "",
    s.notes ? formatCount(s.notes) + "贴" : "",
  ].filter(Boolean).join(" · ");
}

function decorate(app) {
  const stats = app.stats || {};
  const parts = [];
  if (stats.cats) parts.push(`${formatCount(stats.cats)}猫`);
  if (stats.photos) parts.push(`${formatCount(stats.photos)}照`);
  if (stats.notes) parts.push(`${formatCount(stats.notes)}贴`);
  const manual = isManual(app);
  // logo 存稳定地址（入库用），logoSrc 是展示地址（签名后 / 中心现取 / 默认图）。
  // 两者必须分开：之前把展示地址写回 logo，保存一次就把签名链接存进库，过期后永久裂图。
  const stored = stableLogo(app.logo);
  const shown = stored || app.logoUrl || "";
  return Object.assign({}, app, {
    logo: stored,
    logoSrc: shown || DEFAULT_LOGO,
    statsText: parts.join(" · "),
    manual,
    sourceTag: manual ? "手动添加" : "猫谱宇宙",
    sourceText: manual ? "手动添加" : "友链中心",
    ...hubState(app, manual),
    lastReportText: fmtTime(app.lastReportAt),
  });
}

/**
 * 手动添加的图标存在本机 COS，库里是没签名的原址，展示前统一签一次。
 * 只改 logoSrc（wxml 优先读它），logo 留给保存用——之前改的是 logo，
 * 签名结果被 logoSrc 遮蔽，等于白签，列表里永远是 403。
 */
async function signAppLogos(apps) {
  return Promise.all(
    apps.map(async (item) => {
      const src = item.logoSrc || item.logo || "";
      if (src.indexOf("myqcloud.com") < 0) return item;
      // 已有签名但没过期时 signCosUrl 会原样返回，不必自己判断
      try {
        const signed = await signCosUrl(src);
        return signed ? Object.assign({}, item, { logoSrc: signed }) : item;
      } catch (e) {
        return item;
      }
    })
  );
}

/** 发往云端的载荷：只留白名单字段，展示地址一律不带，logo 去签名 */
function toStored(apps) {
  return (apps || []).map((a) => ({
    appid: a.appid,
    name: a.name,
    desc: a.desc || "",
    logo: stableLogo(a.logo),
    stats: a.stats || {},
    lastReportAt: a.lastReportAt || null,
    source: a.manual ? "manual" : "hub",
    missing: !!a.missing,
    addedAt: a.addedAt,
  }));
}

Page({
  data: {
    auth: false,
    loading: true,
    tipText: "正在鉴权...",
    // 顶部 Tab：hub 登录前只放账号，links / display 需要登录后解锁
    tab: "hub",
    configured: false,
    appid: "",
    hubUrl: "",
    enabling: false,
    state: null,
    lastReportText: "",
    stateStatsText: "",
    stateText: "",
    stateTagClass: "",

    profile: { name: "", desc: "", campus: "", city: "" },
    apps: [],
    display: Object.assign({}, DEFAULT_DISPLAY),

    sortOptions: SORT_OPTIONS,

    saving: false,    reporting: false,
    logoUploading: false,

    // 猫谱宇宙账号
    account: { logged: false },
    accountMode: "login",
    accountForm: { username: "", password: "", password2: "" },
    accountBusy: false,
    accountError: "",
    center: null,
    centerApp: null,
    centerAppsText: "",
    // 中心实例的审核状态（跟「上报状态」是两件事，前者是人提交的审核，后者是机器上报的通道状态）
    centerStatusText: "",
    centerStatusClass: "",
    centerNote: "",
    centerHint: "",
    centerSubmittedText: "",
    centerBusy: false,
    logoSrc: DEFAULT_LOGO,
    qrSrc: "",
    // 本机 config 里配的小程序码（关于页点 logo 打开的就是它），可以直接拿过来当实例码
    // 两张图默认取本机那张：还没创建实例记录时先挂着，提交时一起传
    pendingLogo: null,
    pendingQr: null,
    filling: false,

    hubVisible: false,
    hubLoading: false,
    hubError: "",
    hubApps: [],

    manualVisible: false,
    manualSaving: false,
    manualLogoSaving: false,
    manual: { appid: "", name: "", logo: "", logoSrc: "", logoError: "" },
  },

  async onLoad() {
    if (!(await checkAuth(this, 99))) {
      this.setData({ loading: false });
      return;
    }
    await this.reload();
  },

  // ---------- 顶部 Tab ----------

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (["hub", "links", "display"].indexOf(tab) < 0) return;
    if (tab !== "hub" && !this.data.account.logged) {
      wx.showToast({ title: "先注册或登录猫谱宇宙账号", icon: "none", duration: 2400 });
      return;
    }
    if (tab === this.data.tab) return;
    this.setData({ tab });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  async reload() {
    this.setData({ loading: true });
    try {
      const res = await api.friendLinkOp({ op: "state" });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "加载失败");

      let profile = Object.assign({ name: "", desc: "", campus: "", city: "" }, res.profile || {});
      const display = normalizeDisplay(res.display);
      const state = res.state || null;
      const cv = this.centerView(res);

      /**
       * 账号下已经有本机 appid 的实例：把中心里填过的资料带回来。
       * 换手机、重装、清缓存后本地 profile 是空的，靠这一步才不至于让用户重填。
       * 只在首次进入时覆盖（`_filledAppid`），否则用户改了一半被 reload 冲掉。
       */
      if (cv.centerApp && this._filledAppid !== cv.appid) {
        this._filledAppid = cv.appid;
        profile = {
          name: cv.centerApp.name || profile.name,
          desc: cv.centerApp.desc || profile.desc,
          campus: cv.centerApp.campus || profile.campus,
          city: cv.centerApp.city || profile.city,
        };
      }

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

      // 手动添加的图标存在本机私有桶，先换成带签名的临时地址再渲染
      const decorated = (res.apps || []).map(decorate);
      const fresh = await this.refreshHubLogos(decorated);
      const apps = await signAppLogos(fresh);

      this.setData({
        configured: !!res.configured,
        appid: res.appid || currentAppId(),
        hubUrl: res.hubUrl || "",
        state,
        stateText,
        stateTagClass,
        lastReportText: fmtTime(state && state.lastReportAt),
        stateStatsText: statsLine(state && state.stats),
        profile,
        display,
        apps,
        loading: false,
        ...decorateDisplay(display),
        ...cv,
      });

      // 图默认用本机那张：有实例就补传，没实例先挂在槽位里
      await this.ensureImages();
    } catch (e) {
      this.setData({ loading: false });
      alertResult("加载失败", (e && e.message) || "");
    }
  },

  /**
   * 现取「猫谱宇宙」条目的 logo。
   *
   * 中心的图存在私有桶里，只给 10 分钟有效的临时链接；库里 apps[].logo 是
   * 上次每日同步写进去的，白天早就是死链了。不现取的话列表里只剩裂图。
   * 手动添加的条目走本机 COS 签名，不在这里动。
   */
  async refreshHubLogos(apps) {
    const ids = apps.filter((a) => !a.manual && a.appid).map((a) => a.appid);
    if (!ids.length) return apps;
    try {
      const res = await api.friendLinkOp({ op: "logos", ids });
      const map = (res && res.ok && res.logos) || {};
      if (!Object.keys(map).length) return apps;
      return apps.map((a) => (map[a.appid] ? Object.assign({}, a, { logoSrc: map[a.appid] }) : a));
    } catch (e) {
      // 中心暂时取不到就沿用库里那张，下面 image 的 binderror 会把裂图换成默认图
      return apps;
    }
  },

  // 徽标加载失败：换成默认图，别留个空白框。
  // 必须改 logoSrc——wxml 读的是 `logoSrc || logo`，改 logo 会被遮蔽，框一直是灰的。
  onLogoError(e) {
    const index = e.currentTarget.dataset.index;
    if (index === undefined || index === null) return;
    this.setData({ ["apps[" + index + "].logoSrc"]: DEFAULT_LOGO });
  },

  // 账号 + 中心实例状态：一次算好，避免 wxml 里写复杂表达式
  centerView(res) {
    const account = (res && res.account) || { logged: false };
    const center = (res && res.center) || null;
    const appid = (res && res.appid) || currentAppId();
    const list = (center && center.ok && center.apps) || [];
    // 只认本机自己的 appid。以前是 `|| list[0]`，换个 appid 跑过就会把上一个实例的
    // 状态、logo、二维码全带过来，看着像“资料串号”了。
    const own = list.filter((a) => a.appid === appid)[0] || null;

    const text = list
      .map((a) => `${a.name || a.appid}（${CENTER_STATUS_TEXT[a.status] || a.status}）`)
      .join("、");

    return {
      appid,
      account,
      center,
      centerApp: own,
      centerAppsText: text,
      centerStatusText: own ? CENTER_STATUS_TEXT[own.status] || own.status || "" : "",
      centerStatusClass: own ? CENTER_STATUS_CLASS[own.status] || "off" : "",
      centerNote: (own && own.adminNote) || "",
      centerHint: own ? centerHint(own) : "",
      centerSubmittedText: fmtTime(own && own.submittedAt),
      logoSrc: (own && own.logoUrl) || this.data.logoSrc || DEFAULT_LOGO,
      qrSrc: (own && own.qrUrl) || this.data.qrSrc || "",
    };
  },

  // ---------- 猫谱宇宙账号 ----------

  switchAccountMode(e) {
    const mode = e.currentTarget.dataset.mode === "login" ? "login" : "register";
    this.setData({ accountMode: mode, accountError: "" });
  },

  onAccountInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["accountForm." + field]: e.detail.value, accountError: "" });
  },

  async submitAccount() {
    const mode = this.data.accountMode;
    const username = String(this.data.accountForm.username || "").trim().toLowerCase();
    const password = String(this.data.accountForm.password || "");
    const password2 = String(this.data.accountForm.password2 || "");

    if (!username) return this.setData({ accountError: "请填用户名" });
    if (password.length < 8) return this.setData({ accountError: "密码至少 8 位" });
    if (mode === "register" && password !== password2) {
      return this.setData({ accountError: "两次输入的密码不一致" });
    }

    this.setData({ accountBusy: true, accountError: "" });
    try {
      const op = mode === "register" ? "register" : "login";
      const res = await api.friendLinkOp({ op, username, password });
      if (!res || res.ok === false) {
        this.setData({ accountError: (res && res.errMsg) || "操作失败" });
        return;
      }
      this.setData({
        accountForm: { username: "", password: "", password2: "" },
        account: { logged: true, username: res.username || username },
      });
      wx.showToast({ title: mode === "register" ? "注册成功" : "已登录", icon: "success" });
      await this.reload();
    } catch (e) {
      this.setData({ accountError: (e && e.message) || "操作失败" });
    } finally {
      this.setData({ accountBusy: false });
    }
  },

  async logoutAccount() {
    this.setData({ accountBusy: true });
    try {
      await api.friendLinkOp({ op: "logout" });
      // 退出后后两个 Tab 要重新上锁，顺手把人送回账号页，图也清掉
      this._pushed = { logo: false, qr: false };
      // 换账号登录时要重新带回资料，别沿用上一次的“已带入”标记
      this._filledAppid = "";
      this.setData({
        account: { logged: false },
        center: null,
        centerApp: null,
        centerAppsText: "",
        centerStatusText: "",
        centerStatusClass: "",
        centerNote: "",
        centerHint: "",
        centerSubmittedText: "",
        tab: "hub",
        logoSrc: DEFAULT_LOGO,
        qrSrc: "",
        pendingLogo: null,
        pendingQr: null,
      });
      wx.showToast({ title: "已退出", icon: "none", duration: 2400 });
    } catch (e) {
      alertResult("退出失败", "本地登录状态还在，可以再点一次试试。");
    } finally {
      this.setData({ accountBusy: false });
    }
  },

  // ---------- 提交资料 / 上传图片到中心 ----------

  async submitCenter() {
    if (!this.data.account.logged) {
      wx.showToast({ title: "先在上面登录账号", icon: "none", duration: 2400 });
      return;
    }
    const name = String(this.data.profile.name || "").trim();
    if (!name) {
      wx.showToast({ title: "先给小程序起个名字", icon: "none", duration: 2400 });
      return;
    }

    this.setData({ centerBusy: true });
    wx.showLoading({ title: "提交中..." });
    try {
      // 先存本地：即便这次提交失败，下次打开还在
      await this.save({ silent: true });
      const res = await api.friendLinkOp({ op: "submit", profile: this.data.profile });
      wx.hideLoading();
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "提交失败");

      // 实例记录已经创建/更新，挂着的两张图现在能传了
      if (this.data.pendingLogo || this.data.pendingQr) {
        wx.showLoading({ title: "上传图片..." });
        await this.flushPendingImages();
        wx.hideLoading();
      }

      await this.reload();
      const status = res.app && res.app.status;
      // 图是提交后补传的，万一被跳过（体积或网络），得让用户知道，不然他以为成了
      const imgLeft = !!(this.data.pendingLogo || this.data.pendingQr);
      if (imgLeft) {
        alertResult(
          "已提交，图片没传上去",
          "资料已经保存好了，但两张图没传成功。回到「实例资料」点一下图片重新选一张，再点一次提交就行。"
        );
      } else if (status === "pending") {
        alertResult(
          "已提交，等待审核",
          "审核通过后，你的猫谱会自动出现在其他猫谱的友链里。审核期间也可以回来改资料。"
        );
      } else {
        alertResult("资料已更新", "改动已同步到猫谱宇宙，其他猫谱会按新的资料展示。");
      }
    } catch (e) {
      wx.hideLoading();
      alertResult("提交失败", (e && e.message) || "");
    } finally {
      this.setData({ centerBusy: false });
    }
  },

  // 点图片槽位：选图 → 压到 100KB → 传中心（还没实例就先挂着，提交时一起传）
  async chooseImage(e) {
    if (!this.data.account.logged) {
      wx.showToast({ title: "先在上面登录账号", icon: "none", duration: 2400 });
      return;
    }
    const kind = e.currentTarget.dataset.kind === "qr" ? "qr" : "logo";
    let picked;
    try {
      picked = await wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sizeType: ["compressed"],
        sourceType: ["album", "camera"],
      });
    } catch (err) {
      return; // 用户取消
    }

    const filePath = picked.tempFiles[0].tempFilePath;
    this.setData({ logoUploading: true });
    wx.showLoading({ title: "处理中..." });
    try {
      const local = await compressToLocal(filePath, MAX_LOGO_BYTES);

      // 账号下还没有本实例的记录：中心 upload 会回「没有这个实例」，
      // 先挂在待传队列，等提交创建出记录后再传
      if (!this.data.centerApp) {
        wx.hideLoading();
        this.setData(
          kind === "qr"
            ? { qrSrc: local, pendingQr: { type: "file", path: local } }
            : { logoSrc: local, pendingLogo: { type: "file", path: local } }
        );
        wx.showToast({ title: "提交资料时一起上传", icon: "none", duration: 2400 });
        return;
      }

      wx.showLoading({ title: "上传中..." });
      const base64 = await imageWithinLimit(local, MAX_LOGO_BYTES);
      const res = await api.friendLinkOp({ op: "upload", kind, image: base64 });
      wx.hideLoading();
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "上传失败");
      this.setData(kind === "qr" ? { qrSrc: res.url || "" } : { logoSrc: res.url || "" });
      wx.showToast({ title: kind === "qr" ? "小程序码已更新" : "logo 已更新", icon: "success" });
      await this.reload();
    } catch (err) {
      wx.hideLoading();
      alertResult(kind === "qr" ? "小程序码没传上去" : "logo 没传上去", (err && (err.message || err.errMsg)) || "");
    } finally {
      this.setData({ logoUploading: false });
    }
  },

  // ---------- 图片：默认就用本机那张 ----------

  /**
   * 登录后自动把两张图补齐，用户不用点任何按钮：
   * - 已经有实例记录：缺哪张直接补传（中心要求 appid 有归属，否则 upload 报「没有这个实例」）
   * - 还没有记录：先在槽位里显示本机那张，挂进待传队列，提交创建出记录后再传
   */
  async ensureImages() {
    if (!this.data.account.logged || this.data.filling) return;

    const own = this.data.centerApp;
    const hasLogo = !!(own && own.logoUrl);
    const hasQr = !!(own && own.qrUrl);
    if (hasLogo && hasQr) return;

    this._pushed = this._pushed || { logo: false, qr: false };
    this.setData({ filling: true });
    try {
      const patch = {};
      if (!hasLogo && !this._pushed.logo && !this.data.pendingLogo && this.data.logoSrc === DEFAULT_LOGO) {
        patch.logoSrc = APP_LOGO_PATH;
        patch.pendingLogo = { type: "pack" };
      }
      if (!hasQr && !this._pushed.qr && !this.data.pendingQr && !this.data.qrSrc) {
        const url = String(mpcode_img || "").trim();
        if (url) {
          const signed = await signCosUrl(url);
          if (signed) {
            patch.qrSrc = signed;
            patch.pendingQr = { type: "config" };
          }
        }
      }
      if (Object.keys(patch).length) this.setData(patch);

      // 有记录才传；没记录先留着，等 submitCenter 创建实例后统一传
      if (own) await this.flushPendingImages();
    } catch (e) {
      // 自动补图失败不打扰用户：槽位里仍是本机图，也能点图手动换
    } finally {
      this.setData({ filling: false });
    }
  },

  // 把待传队列里的图逐张送上去；单张失败不影响另一张，也不重试
  async flushPendingImages() {
    this._pushed = this._pushed || { logo: false, qr: false };
    const tasks = [];
    if (this.data.pendingLogo) tasks.push(["logo", this.data.pendingLogo]);
    if (this.data.pendingQr) tasks.push(["qr", this.data.pendingQr]);

    for (const [kind, item] of tasks) {
      try {
        const base64 = await this.imageBase64(kind, item);
        if (!base64) continue;
        const res = await api.friendLinkOp({ op: "upload", kind, image: base64 });
        if (!res || res.ok === false) continue;
        this._pushed[kind] = true;
        this.setData(
          kind === "qr"
            ? { qrSrc: res.url || this.data.qrSrc, pendingQr: null }
            : { logoSrc: res.url || this.data.logoSrc, pendingLogo: null }
        );
      } catch (e) {
        // 忽略：图还在槽位里，用户可点图重选
      }
    }
  },

  // 待传图按来源取 base64：包内 logo / config 里的小程序码 / 用户选的本地文件
  async imageBase64(kind, item) {
    if (!item) return "";
    if (item.type === "pack") {
      const base64 = readPackBase64(APP_LOGO_PATH);
      const bytes = Math.floor((base64.length * 3) / 4);
      if (bytes > MAX_LOGO_BYTES) return ""; // 换了大图就交给用户手动选，别硬传
      return base64;
    }
    if (item.type === "config") {
      const url = String(mpcode_img || "").trim();
      if (!url) return "";
      if (/^https?:\/\//.test(url)) {
        const dl = await downloadFile(await signCosUrl(url));
        if (!dl || !dl.tempFilePath) return "";
        return await imageWithinLimit(dl.tempFilePath, MAX_LOGO_BYTES);
      }
      return await imageWithinLimit(url, MAX_LOGO_BYTES);
    }
    return await imageWithinLimit(item.path, MAX_LOGO_BYTES);
  },

  // ---------- 本机信息 ----------

  onProfileInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["profile." + field]: e.detail.value });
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
      // 不限时间窗：沉寂很久的实例也得能挑到，靠每条下面的「最近上报」自己判断
      const res = await api.friendLinkOp({ op: "list", all: 1, limit: 100 });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "加载失败");
      const exist = {};
      this.data.apps.forEach((a) => { exist[a.appid] = true; });
      this.setData({
        // 这批一定是中心来的：source 显式给 hub，否则「审核通过但还没上报过」的条目
        // 会被 isManual 判成手动，连活跃度标签都不显示
        hubApps: (res.apps || []).map((a) => Object.assign(decorate(Object.assign({ source: "hub" }, a)), {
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
      wx.showToast({ title: "已经在友链里了", icon: "none", duration: 2400 });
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
    this.setData({
      manualVisible: true,
      manual: { appid: "", name: "", logo: "", logoSrc: "", logoError: "" },
    });
  },

  closeManual() {
    this.setData({ manualVisible: false });
  },

  onManualInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["manual." + field]: e.detail.value });
  },

  // 手动添加的图标：选图 → 压到 300KB → 传本机 COS，库里只存地址
  async chooseManualLogo() {
    if (this.data.manualSaving || this.data.manualLogoSaving) return;
    let picked;
    try {
      picked = await wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sizeType: ["compressed"],
        sourceType: ["album", "camera"],
      });
    } catch (err) {
      return; // 用户取消
    }

    const filePath = picked.tempFiles[0].tempFilePath;
    this.setData({ manualLogoSaving: true, "manual.logoError": "" });
    try {
      const local = await compressToLocal(filePath, MAX_MANUAL_LOGO_BYTES);
      const ext = (/(\.[A-Za-z0-9]+)$/.exec(local) || [, ".jpg"])[1].toLowerCase();
      const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const up = await uploadFile({
        filePath: local,
        cloudPath: `/friendlink/logo/${stamp}${ext}`,
      });
      const url = (up && (up.fileUrl || up.fileId)) || "";
      if (!url) throw new Error("没拿到图片地址，稍后再试");
      this.setData({ "manual.logoSrc": local, "manual.logo": url });
    } catch (err) {
      this.setData({ "manual.logoError": (err && (err.message || err.errMsg)) || "上传失败" });
    } finally {
      this.setData({ manualLogoSaving: false });
    }
  },

  async confirmManual() {
    const appid = String(this.data.manual.appid || "").trim();
    const name = String(this.data.manual.name || "").trim();
    if (!APPID_RE.test(appid)) {
      wx.showToast({ title: "appid 格式不对", icon: "none", duration: 2400 });
      return;
    }
    if (!name) {
      wx.showToast({ title: "填一个名称", icon: "none", duration: 2400 });
      return;
    }
    if (this.data.apps.some((a) => a.appid === appid)) {
      wx.showToast({ title: "已经在友链里了", icon: "none", duration: 2400 });
      return;
    }

    this.setData({ manualSaving: true });
    const manualLogo = this.data.manual.logo || "";
    let entry = {
      appid, name, desc: "", logo: manualLogo, stats: {},
      lastReportAt: null, source: "manual", addedAt: new Date().toISOString(),
    };
    // 中心有这个 appid 就顺手补全简介和统计；图标以自己选的为准，没选才用中心的
    try {
      const res = await api.friendLinkOp({ op: "list", ids: appid });
      const hit = res && res.ok && res.apps && res.apps[0];
      if (hit) {
        entry = Object.assign(entry, {
          name: hit.name || name,
          desc: hit.desc || "",
          logo: manualLogo,
          // 中心的图是临时链接，只能放 logoUrl 供展示；进 logo 会被当成稳定地址存库
          logoUrl: hit.logoUrl || "",
          stats: hit.stats || {},
          lastReportAt: hit.lastReportAt || null,
          source: "hub",
        });
      }
    } catch (e) {
      // 忽略：手动添加不依赖中心可用性
    }

    // 刚传的图先用本地临时路径画，省一次签名与网络往返。
    // 只改 logoSrc（展示），库里的 logo 仍是云端稳定地址。
    const item = decorate(entry);
    if (this.data.manual.logoSrc) item.logoSrc = this.data.manual.logoSrc;
    this.setData({
      apps: this.data.apps.concat(item),
      manualVisible: false,
      manualSaving: false,
    });
    wx.showToast({ title: "已添加，记得保存", icon: "none", duration: 2400 });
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
    wx.showToast({ title: `已移除 ${removed ? removed.name : ""}`, icon: "none", duration: 2400 });
  },

  // ---------- 展示设置 ----------

  onSortChange(e) {
    const sortBy = e.currentTarget.dataset.value;
    this.setData({
      "display.sortBy": sortBy,
      sortOptions: SORT_OPTIONS.map((o) => Object.assign({}, o, { active: o.key === sortBy })),
    });
  },

  onMaxCountChange(e) {
    // 最小 1：0 不再代表隐藏，隐藏整块交给上面的开关
    this.setData({ "display.maxCount": Math.max(1, Number(e.detail.value) || 1) });
  },

  // 不限制个数与隐藏整块互斥：开一个就把另一个关掉
  toggleUnlimited() {
    const unlimited = !this.data.display.unlimited;
    const patch = { "display.unlimited": unlimited };
    if (unlimited) patch["display.hideAll"] = false;
    this.setData(patch);
  },

  toggleHideAll() {
    const hideAll = !this.data.display.hideAll;
    const patch = { "display.hideAll": hideAll };
    if (hideAll) patch["display.unlimited"] = false;
    // 从「隐藏」切回「显示」：库里可能是老语义留下的 0，补一个合法值，
    // 否则滑块会卡在 0，保存时又被打回 0
    else if (Number(this.data.display.maxCount) < 1) {
      patch["display.maxCount"] = DEFAULT_DISPLAY.maxCount;
    }
    this.setData(patch);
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
      // 「友链」「展示设置」两个 Tab 也能点保存，名称在第一个 Tab，提示里要说清去哪填
      wx.showToast({ title: "先在「猫谱宇宙」填小程序名称", icon: "none", duration: 2400 });
      throw new Error("名称为空");
    }

    if (!silent) this.setData({ saving: true });
    try {
      const res = await api.friendLinkOp({
        op: "save",
        apps: toStored(apps),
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
      wx.showToast({ title: tip, icon: "none", duration: 2400 });
      await this.reload();
    } catch (e) {
      wx.hideLoading();
      alertResult("上报失败", (e && e.message) || "");
      await this.reload();
    } finally {
      this.setData({ reporting: false });
    }
  },

  // 启用：云函数侧生成密钥并存库，前端只需把自己的 appid 交上去
  async enableHub() {
    const appid = currentAppId();
    if (!appid) {
      wx.showToast({ title: "读不到本机 appid，请用真机或开发者工具打开", icon: "none", duration: 2400 });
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
      wx.showToast({ title: tip, icon: "none", duration: 2400 });
      await this.reload();
    } catch (e) {
      wx.hideLoading();
      alertResult("启用失败", (e && e.message) || "");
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
      wx.showToast({ title: "已停用", icon: "none", duration: 2400 });
      await this.reload();
    } catch (e) {
      alertResult("停用失败", (e && e.message) || "");
    } finally {
      this.setData({ enabling: false });
    }
  },

  noop() {},
});
