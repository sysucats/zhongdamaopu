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

// 展示设置的结构版本。2 起「不限制个数」「自动补充活跃友链」默认开，
// 库里存的值就是站长的选择；老记录没有这个字段，读的时候按新默认补，
// 免得沿用旧默认值的那两个 false 把新行为挡住
const DISPLAY_VERSION = 2;

const DEFAULT_DISPLAY = {
  maxCount: 8,
  sortBy: "manual",
  hideSilent: true,
  showSelf: false,
  // 默认不限制个数；「隐藏整块」只把整个区块藏起来，不改这个偏好，
  // 两个都关着才轮得到 maxCount 说话
  unlimited: true,
  hideAll: false,
  // 每日上报后，把中心里活跃、本机还没选的实例补到列表末尾（按 appid 去重）
  autoFill: true,
  // 用户手动删掉的 appid：补过一次又被删，说明不想要，别再补回来
  autoFillSkip: [],
  displayV: DISPLAY_VERSION,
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

// 标签配色：值是 tag.wxss 里 .status-* 的后缀，与上报状态共用一套
const CENTER_STATUS_CLASS = {
  pending: "pending",
  active: "approved",
  hidden: "cancelled",
  blocked: "rejected",
  rejected: "rejected",
};

// 状态下面那句话：把「接下来该干什么」说清楚，比只放一个标签有用
function centerHint(app) {
  switch (app && app.status) {
    case "pending":
      return "已提交到猫谱宇宙，等中心审核。通过后会自动出现在其他猫谱的友链里。";
    case "active":
      // 「已上线」由标题右侧的 Tag 表达，这里不再补一句解释
      return "";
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
  const r = raw || {};
  const d = Object.assign({}, DEFAULT_DISPLAY, r);
  // 老记录的 unlimited / autoFill 是旧默认值（都是 false），不是站长的选择：
  // 按新默认补成开，等这一版保存时带上 displayV，之后就照存的来
  if (Number(r.displayV) !== DISPLAY_VERSION) {
    d.unlimited = true;
    d.autoFill = true;
  }
  d.displayV = DISPLAY_VERSION;
  if (raw && raw.hideAll === undefined && Number(d.maxCount) === 0) d.hideAll = true;
  d.hideAll = !!d.hideAll;
  // hideAll 时库里存的是 maxCount=0（老版本客户端只认这个值表示隐藏），不要提升成 1；
  // 其余情况才要求最小 1
  if (!d.hideAll) d.maxCount = Math.max(1, Number(d.maxCount) || DEFAULT_DISPLAY.maxCount);
  // 隐藏整块只压显示，不清掉「不限制」：取消隐藏之后还是按不限制全显示
  d.unlimited = !!d.unlimited;
  d.autoFill = !!d.autoFill;
  // 拷贝一份：Object.assign 只做浅合并，直接用会跟 DEFAULT_DISPLAY 共用同一个数组
  d.autoFillSkip = Array.isArray(d.autoFillSkip) ? d.autoFillSkip.slice(0, 100) : [];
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
 *
 * statusText 给挑选列表用（带「活跃」前缀，配标签底色）；
 * updateText 给友链行用，只要「多久没动过」，越短越好，好跟来源标签挤一行。
 */
function hubState(app, manual) {
  if (manual) return { statusText: "", statusClass: "", updateText: "", silent: false };
  const days = daysSince(app.lastReportAt);
  if (days === null) {
    return { statusText: "还没上报过", statusClass: "cancelled", updateText: "还没上报过", silent: true };
  }
  if (days >= SILENT_DAYS) {
    const text = `已沉默 ${days} 天`;
    return { statusText: text, statusClass: "cancelled", updateText: text, silent: true };
  }
  if (days <= 0) {
    return { statusText: "活跃 · 今天有上报", statusClass: "approved", updateText: "今天更新", silent: false };
  }
  return {
    statusText: `活跃 · ${days} 天前上报`,
    statusClass: "approved",
    updateText: `${days} 天前更新`,
    silent: false,
  };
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

// 「保存」会提交的内容（同 save()），序列化后和上次保存 / 加载时的快照比，没变就不让点保存
function saveSnapshot(data) {
  return JSON.stringify({ apps: toStored(data.apps), profile: data.profile, display: data.display });
}

Page({
  data: {
    auth: false,
    loading: true,
    // 首屏：管理员校验 + 拉本机状态，弱网下要几秒，先占住屏幕
    booting: true,
    tipText: "正在鉴权...",
    // 顶部 Tab：hub 登录前只放账号，links / display 需要登录后解锁
    tab: "hub",
    configured: false,
    hasKey: false,
    disabledBy: "",
    fingerprint: "",
    keySource: "",
    keyBusy: false,
    // 私钥只在「生成密钥」后弹一次，关闭即清空；配置后页面永远只显示指纹
    keyShowVisible: false,
    keyShowValue: "",
    keyShowVersion: 0,
    keyInputVisible: false,
    keyInputValue: "",
    keyError: "",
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
    // 拖拽排序：dragIndex 为 -1 表示没在拖；dragOffset 是手指位移（px），
    // hoverIndex 是松手后会落到的位置，用来给目标行加底色
    dragIndex: -1,
    dragOffset: 0,
    hoverIndex: -1,
    display: Object.assign({}, DEFAULT_DISPLAY),

    sortOptions: SORT_OPTIONS,
    // 「最多显示」滑杆的刻度：每个值一个点太密，只标 1、5、10、15、20
    maxCountTicks: [1, 5, 10, 15, 20],

    saving: false,
    // 与快照比有没有改动；没改动时保存按钮置灰
    dirty: false,    reporting: false,
    logoUploading: false,

    // 猫谱宇宙账号
    account: { logged: false },
    accountMode: "login",
    accountForm: { username: "", password: "", password2: "", email: "", code: "", captchaCode: "" },
    accountBusy: false,
    accountError: "",
    // 图形验证码：图片由中心生成，答案只存在中心；填满 4 位就自动发信
    captchaId: "",
    captchaImage: "",
    captchaBusy: false,
    // 验证码：codeBusy 是正在发，codeWait 是重发倒计时（秒），codeSent 表示这一轮已经发过
    codeBusy: false,
    codeWait: 0,
    codeSent: false,
    center: null,
    centerApp: null,
    centerAppsText: "",
    // 中心实例的审核状态（跟「上报状态」是两件事，前者是人提交的审核，后者是机器上报的通道状态）
    centerStatusText: "",
    centerStatusClass: "",
    reportReady: false,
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
    try {
      if (!(await checkAuth(this, 99))) {
        this.setData({ loading: false });
        return;
      }
      await this.reload();
    } finally {
      this.finishBoot();
    }
  },

  finishBoot() {
    if (this.data.booting) this.setData({ booting: false });
  },

  // ---------- 顶部 Tab ----------

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (["hub", "links", "display"].indexOf(tab) < 0) return;
    if (tab === this.data.tab) return;
    // 拖到一半切走：把手势状态收干净，否则下次进来还挂着上一次的位移
    this._drag = null;
    this._dragRects = null;
    this.stopAutoScroll();
    this.setData({ tab, dragIndex: -1, dragOffset: 0, hoverIndex: -1 });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  onUnload() {
    this._drag = null;
    this._dragRects = null;
    this.stopAutoScroll();
    if (this._codeTimer) {
      clearInterval(this._codeTimer);
      this._codeTimer = null;
    }
    this.data.booting = false;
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
        // 登录时密钥已经自动备好（enabled=false），此时「已停用」会让人以为是手动关的
        const ownStatus = cv.centerApp && cv.centerApp.status;
        if (res.hasKey && ownStatus === "pending") {
          stateText = "等待审核";
          stateTagClass = "pending";
        } else if (res.hasKey && ownStatus === "rejected") {
          stateText = "待重新提交";
          stateTagClass = "pending";
        } else {
          stateText = res.hasKey || res.appid ? "已停用" : "未启用";
          stateTagClass = "cancelled";
        }
      } else if (state && state.status === "pending") {
        stateText = "等待审核";
        stateTagClass = "pending";
      } else if (state && state.status === "active") {
        stateText = "已上线";
        stateTagClass = "approved";
      } else if (state && state.status === "needProfile") {
        stateText = "缺名称";
        stateTagClass = "pending";
      } else if (state && state.status === "unconfigured") {
        stateText = "未启用";
        stateTagClass = "cancelled";
      } else if (state && (state.status === "rejected" || state.status === "error")) {
        stateText = "上报异常";
        stateTagClass = "rejected";
      }

      // 手动添加的图标存在本机私有桶，先换成带签名的临时地址再渲染
      const decorated = (res.apps || []).map(decorate);
      const fresh = await this.refreshHubLogos(decorated);
      const apps = await signAppLogos(fresh);

      this.setData({
        configured: !!res.configured,
        hasKey: !!res.hasKey,
        disabledBy: res.disabledBy || "",
        fingerprint: res.fingerprint || "",
        keySource: res.keySource || "",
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
      this.resetSnapshot();

      // 内容已经能看了就撤遮罩：后面的补图、自动启用还要再走几轮网络，
      // 让它们挡在首屏上没有意义
      this.finishBoot();

      // 图默认用本机那张：有实例就补传，没实例先挂在槽位里
      await this.ensureImages();
      await this.maybeAutoEnable();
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
    // 只有审核通过的实例才允许上报；其余状态直接让按钮变成「上报暂不可用」，
    // 不再单独写一段文字解释（状态本身由 Tag 和按钮表达）
    const reportReady = !!own && (own.status === "active" || own.status === "hidden");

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
      centerStatusClass: own ? CENTER_STATUS_CLASS[own.status] || "cancelled" : "",
      reportReady,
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
    if (mode === "register" && !this.data.captchaImage) this.loadCaptcha();
  },

  onAccountInput(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const prevEmail = String(this.data.accountForm.email || "").trim();
    this.setData({ ["accountForm." + field]: value, accountError: "" });
    // 邮箱改了，之前那封就白发了：码与图形验证码都是绑在那个邮箱上的，
    // 留着只会让人拿旧码提交、报「验证码不对」。清干净，逼着重新取图发信。
    if (field === "email" && this.data.codeSent && String(value || "").trim() !== prevEmail) {
      if (this._codeTimer) {
        clearInterval(this._codeTimer);
        this._codeTimer = null;
      }
      this.setData({ codeSent: false, codeWait: 0, "accountForm.code": "" });
      this.loadCaptcha();
      return;
    }
    // 图形验证码填满就自动发信，不用再点一次按钮
    if (field === "captchaCode" && String(value || "").replace(/\s/g, "").length === 4) {
      this.sendCode();
    }
  },

  /** 换一张图。答案在中心，这边只认 id，所以换图必须重新要一个 id */
  async loadCaptcha() {
    if (this.data.accountMode !== "register") return;
    this.setData({
      captchaBusy: true,
      captchaId: "",
      captchaImage: "",
      codeSent: false,
      codeWait: 0,
      "accountForm.captchaCode": "",
    });
    try {
      const res = await api.friendLinkOp({ op: "captcha" });
      if (!res || res.ok === false) {
        this.setData({ accountError: (res && res.errMsg) || "验证码图片没取到，点一下重试" });
        return;
      }
      this.setData({ captchaId: res.id, captchaImage: res.image });
    } catch (e) {
      this.setData({ accountError: (e && e.message) || "验证码图片没取到，点一下重试" });
    } finally {
      this.setData({ captchaBusy: false });
    }
  },

  refreshCaptcha() {
    if (this.data.captchaBusy) return;
    this.setData({ accountError: "" });
    this.loadCaptcha();
  },

  /** 发注册验证码：图形验证码过关才发，中心 60 秒冷却，这里跟着跑倒计时 */
  async sendCode() {
    if (this.data.codeBusy || this.data.codeWait > 0 || this.data.codeSent) return;
    const email = String(this.data.accountForm.email || "").trim();
    const captchaCode = String(this.data.accountForm.captchaCode || "").replace(/\s/g, "");
    if (!this.data.captchaId) return this.setData({ accountError: "点一下图片，重新取一张验证码" });
    if (captchaCode.length !== 4) return this.setData({ accountError: "先填图片里的 4 位字符" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return this.setData({ accountError: "请填正确的邮箱" });
    }

    this.setData({ codeBusy: true, accountError: "" });
    try {
      const res = await api.friendLinkOp({
        op: "sendcode",
        email,
        captchaId: this.data.captchaId,
        captchaCode,
      });
      if (!res || res.ok === false) {
        const msg = (res && res.errMsg) || "验证码没发出去";
        // 图作废了就换一张，留着一张已经用过的图只会一直报错
        if ((res && res.code) === "CAPTCHA_DEAD" || /换一张|用过|过期/.test(msg)) {
          this.setData({ accountError: msg });
          await this.loadCaptcha();
          return;
        }
        this.setData({ accountError: msg, "accountForm.captchaCode": "" });
        return;
      }
      this.setData({ codeSent: true });
      wx.showToast({ title: "验证码已发送", icon: "none" });
      this.startCodeWait(Number(res.retryAfter) || 60);
    } catch (e) {
      this.setData({ accountError: (e && e.message) || "验证码没发出去" });
    } finally {
      this.setData({ codeBusy: false });
    }
  },

  resendCode() {
    if (this.data.codeWait > 0) return;
    this.setData({ codeSent: false });
    this.loadCaptcha();
  },

  startCodeWait(seconds) {
    if (this._codeTimer) clearInterval(this._codeTimer);
    this.setData({ codeWait: seconds });
    this._codeTimer = setInterval(() => {
      const left = Number(this.data.codeWait) - 1;
      if (left <= 0) {
        clearInterval(this._codeTimer);
        this._codeTimer = null;
        this.setData({ codeWait: 0 });
        return;
      }
      this.setData({ codeWait: left });
    }, 1000);
  },

  async submitAccount() {
    const mode = this.data.accountMode;
    const username = String(this.data.accountForm.username || "").trim().toLowerCase();
    const password = String(this.data.accountForm.password || "");
    const password2 = String(this.data.accountForm.password2 || "");
    const email = String(this.data.accountForm.email || "").trim();
    const code = String(this.data.accountForm.code || "").trim();

    if (!username) return this.setData({ accountError: "请填用户名" });
    if (password.length < 8) return this.setData({ accountError: "密码至少 8 位" });
    if (mode === "register") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return this.setData({ accountError: "请填正确的邮箱" });
      if (!this.data.codeSent) return this.setData({ accountError: "先填图形验证码，验证码会自动发到邮箱" });
      if (!/^\d{6}$/.test(code)) return this.setData({ accountError: "请填 6 位验证码" });
      if (password !== password2) {
        return this.setData({ accountError: "两次输入的密码不一致" });
      }
    }

    this.setData({ accountBusy: true, accountError: "" });
    try {
      const op = mode === "register" ? "register" : "login";
      // 带上本机 appid：云函数登录成功后会自动备好密钥并落库，
      // 用户不用再点一次「启用上报」才能提交资料
      const payload = { op, username, password, appid: currentAppId() };
      if (mode === "register") {
        payload.email = email;
        payload.code = code;
      }
      const res = await api.friendLinkOp(payload);
      if (!res || res.ok === false) {
        this.setData({ accountError: (res && res.errMsg) || "操作失败" });
        return;
      }
      if (this._codeTimer) {
        clearInterval(this._codeTimer);
        this._codeTimer = null;
      }
      this.setData({
        accountForm: { username: "", password: "", password2: "", email: "", code: "", captchaCode: "" },
        codeWait: 0,
        codeSent: false,
        captchaId: "",
        captchaImage: "",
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
      // 换账号后审核状态可能不同，自动启用要重新判一次
      this._autoEnabled = false;
      this.setData({
        account: { logged: false },
        center: null,
        centerApp: null,
        centerAppsText: "",
        centerStatusText: "",
        centerStatusClass: "",
        reportReady: false,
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
      await this.save({ silent: true, requireName: true });
      const res = await api.friendLinkOp({ op: "submit", profile: this.data.profile, appid: currentAppId() });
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
      const res = await api.friendLinkOp({ op: "upload", kind, image: base64, appid: currentAppId() });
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

  /**
   * 审核通过后自动打开上报，用户全程不用点「启用」。
   *
   * 登录时云函数只备好了 appid 和密钥（enabled=false，见 ensureHubConfig），
   * 必须等中心把带 ownerId 的记录审过才能首报——否则首报会建出一条无主记录，
   * 账号再提交资料就被 409 挡死。这里就是那个「审过之后」的时机。
   */
  async maybeAutoEnable() {
    const own = this.data.centerApp;
    if (!this.data.account.logged || this._autoEnabled) return;
    if (!own || (own.status !== "active" && own.status !== "hidden")) return;
    if (this.data.configured || !this.data.hasKey) return;
    // 用户自己点过「停用」就别再自动开回来
    if (this.data.disabledBy === "user") return;

    this._autoEnabled = true;
    try {
      const res = await api.friendLinkOp({ op: "enable", appid: currentAppId() });
      if (!res || res.ok === false) {
        this._autoEnabled = false;
        return;
      }
      // 首报把本机公钥绑到这条已审核的记录上（中心对 active 且无公钥的放行）
      await api.friendLinkOp({ op: "report" });
      await this.reload();
    } catch (e) {
      // 自动流程失败不打扰用户：页面上「启用上报」按钮还在，可以手动点
      this._autoEnabled = false;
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
        const res = await api.friendLinkOp({ op: "upload", kind, image: base64, appid: currentAppId() });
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
    this.syncDirty();
  },

  // ---------- 友链列表 ----------

  openHub() {
    // 列表本身不登录也能编辑，但「从中心挑」要账号名下的实例
    if (!this.data.account.logged) {
      wx.showToast({ title: "登录猫谱宇宙后才能从中心挑选", icon: "none", duration: 2400 });
      return;
    }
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
      // 手动加回来的就从跳过名单里摘掉，别再拦着自动补充
      "display.autoFillSkip": (this.data.display.autoFillSkip || []).filter((id) => id !== appid),
    });
    this.syncDirty();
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
    this.syncDirty();
    wx.showToast({ title: "已添加，记得保存", icon: "none", duration: 2400 });
  },

  // ---------- 拖拽排序 ----------
  // 只有左侧手柄能拖：整行可拖会和页面滚动抢手势，手指一竖着滑列表就滚走了。
  // 行高不统一（有的带统计、有的带状态标签），所以按下时把每行位置量一次，
  // 松手时按手指落在哪一行决定落点，不按固定行高推算。

  onDragStart(e) {
    const index = Number(e.currentTarget.dataset.index);
    const touch = e.touches && e.touches[0];
    if (!touch || index < 0 || index >= this.data.apps.length) return;

    this._drag = {
      from: index,
      startY: touch.clientY,
      lastY: touch.clientY,
      startScrollTop: this._scrollTop || 0,
      scrollDelta: 0,
      scrollStep: 0,
    };
    // 拖动期间页面不跟着手指滚（手柄上 catchtouchmove），量到的位置只在
    // 自动滚动时才需要按位移修正，见 paintDrag
    wx.createSelectorQuery()
      .selectAll(".hub-link-row")
      .boundingClientRect((rects) => {
        if (this._drag) this._dragRects = rects || [];
      })
      .selectViewport()
      .scrollOffset((res) => {
        // 进页面后可能已经滚过一段，起点要以真实 scrollTop 为准，
        // 否则自动滚动的第一次跳转会直接回到顶部
        if (!this._drag || !res) return;
        this._scrollTop = res.scrollTop;
        this._drag.startScrollTop = res.scrollTop;
      })
      .exec();

    this.setData({ dragIndex: index, dragOffset: 0, hoverIndex: index });
  },

  onDragMove(e) {
    const drag = this._drag;
    const touch = e.touches && e.touches[0];
    if (!drag || !touch) return;
    drag.lastY = touch.clientY;
    this.autoScrollTo(touch.clientY);
    // touchmove 每秒几十次，全部 setData 会掉帧；一帧一次就够跟手了。
    // 落点用的是 drag.lastY，节流不影响松手结果。
    const now = Date.now();
    if (now - (drag.lastPaint || 0) < 16) return;
    drag.lastPaint = now;
    this.paintDrag(drag);
  },

  onDragEnd() {
    const drag = this._drag;
    if (!drag) return;
    // 先算落点再清状态：landingIndex 读的是 this._dragRects
    const to = this.landingIndex(drag.lastY + (drag.scrollDelta || 0), drag.from);
    this._drag = null;
    this._dragRects = null;
    this.stopAutoScroll();

    const apps = this.data.apps.slice();
    if (to !== drag.from && to >= 0 && to < apps.length) {
      const [item] = apps.splice(drag.from, 1);
      apps.splice(to, 0, item);
    }
    this.setData({ apps, dragIndex: -1, dragOffset: 0, hoverIndex: -1 });
    this.syncDirty();
  },

  // 浮起的那行跟着手指走。页面自动滚动后元素本身会随页面往上移，
  // 所以位移要补上 scrollDelta，否则手指一动行就飘走
  paintDrag(drag) {
    const delta = drag.scrollDelta || 0;
    this.setData({
      dragOffset: drag.lastY - drag.startY + delta,
      hoverIndex: this.landingIndex(drag.lastY + delta, drag.from),
    });
  },

  // 手指进到上下边缘区就匀速滚，越靠边越快；离开边缘立刻停
  autoScrollTo(y) {
    const win = this._win || (this._win = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()));
    const edge = 120;
    const height = win.windowHeight;
    let step = 0;
    if (y < edge) step = -Math.ceil((edge - y) / 6);
    else if (y > height - edge) step = Math.ceil((y - (height - edge)) / 6);

    const drag = this._drag;
    if (!drag) return;
    drag.scrollStep = step;
    if (!step) return this.stopAutoScroll();
    if (this._autoScrollTimer) return;

    this._autoScrollTimer = setInterval(() => {
      const d = this._drag;
      if (!d || !d.scrollStep) return this.stopAutoScroll();
      // 先乐观推进再滚，onPageScroll 回来会校正成真实值；
      // 只靠事件推进的话，滚到顶/底时事件不再触发，循环会卡住
      const target = Math.max(0, (this._scrollTop || 0) + d.scrollStep);
      this._scrollTop = target;
      wx.pageScrollTo({ scrollTop: target, duration: 0 });
    }, 16);
  },

  stopAutoScroll() {
    if (this._autoScrollTimer) {
      clearInterval(this._autoScrollTimer);
      this._autoScrollTimer = null;
    }
    if (this._drag) this._drag.scrollStep = 0;
  },

  // 页面滚动时同步位移：自动滚动期间手指不动，落点得跟着滚才对
  onPageScroll(e) {
    this._scrollTop = e.scrollTop;
    const drag = this._drag;
    if (!drag) return;
    drag.scrollDelta = e.scrollTop - drag.startScrollTop;
    this.paintDrag(drag);
  },

  // 手指落在第几行。量不到节点时保持原位，不至于把顺序弄乱。
  // 行与行之间有一像素分割线，落在缝里算上面那行
  landingIndex(y, fallback) {
    const rects = this._dragRects;
    if (!rects || !rects.length) return fallback;
    for (let i = 0; i < rects.length; i++) {
      if (y < rects[i].top + rects[i].height) return i;
    }
    return rects.length - 1;
  },

  removeApp(e) {
    const index = Number(e.currentTarget.dataset.index);
    const apps = this.data.apps.slice();
    const removed = apps.splice(index, 1)[0];
    const patch = { apps };
    // 删掉的 appid 记进跳过名单，否则每日自动补充会原样加回来
    if (removed && removed.appid) {
      const skip = (this.data.display.autoFillSkip || []).filter((id) => id !== removed.appid);
      skip.push(removed.appid);
      patch["display.autoFillSkip"] = skip.slice(-100);
    }
    this.setData(patch);
    this.syncDirty();
    wx.showToast({ title: `已移除 ${removed ? removed.name : ""}`, icon: "none", duration: 2400 });
  },

  // ---------- 展示设置 ----------

  onSortChange(e) {
    const sortBy = e.currentTarget.dataset.value;
    this.setData({
      "display.sortBy": sortBy,
      sortOptions: SORT_OPTIONS.map((o) => Object.assign({}, o, { active: o.key === sortBy })),
    });
    this.syncDirty();
  },

  onMaxCountChange(e) {
    // 最小 1：0 不再代表隐藏，隐藏整块交给上面的开关
    this.setData({ "display.maxCount": Math.max(1, Number(e.detail.value) || 1) });
    this.syncDirty();
  },

  // 开「不限制」就顺手取消隐藏：想看全部，先得让它显示
  toggleUnlimited() {
    const unlimited = !this.data.display.unlimited;
    const patch = { "display.unlimited": unlimited };
    if (unlimited) patch["display.hideAll"] = false;
    this.setData(patch);
    this.syncDirty();
  },

  // 隐藏整块不动「不限制」的设定，取消隐藏后回到原来的显示条数
  toggleHideAll() {
    const hideAll = !this.data.display.hideAll;
    const patch = { "display.hideAll": hideAll };
    // 从「隐藏」切回「显示」：库里可能是老语义留下的 0，补一个合法值，
    // 否则滑块会卡在 0，保存时又被打回 0
    if (!hideAll && Number(this.data.display.maxCount) < 1) {
      patch["display.maxCount"] = DEFAULT_DISPLAY.maxCount;
    }
    this.setData(patch);
    this.syncDirty();
  },

  toggleSilent() {
    this.setData({ "display.hideSilent": !this.data.display.hideSilent });
    this.syncDirty();
  },

  toggleSelf() {
    this.setData({ "display.showSelf": !this.data.display.showSelf });
    this.syncDirty();
  },

  toggleAutoFill() {
    this.setData({ "display.autoFill": !this.data.display.autoFill });
    this.syncDirty();
  },

  // ---------- 保存 / 上报 ----------

  // 落库：服务端只认 apps / profile / display，并做长度与来源清洗。
  // 名称只有上报时才必须——「我的友链」「展示设置」两个 Tab 不登录也能改，
  // 新部署还没填名称时不该被这里挡住。
  resetSnapshot(snapshot) {
    this._snapshot = snapshot || saveSnapshot(this.data);
    this.syncDirty();
  },

  // 拖动排序、开关、chip、滑杆、增删友链、改资料之后都调一次
  syncDirty() {
    const dirty = saveSnapshot(this.data) !== this._snapshot;
    if (dirty !== this.data.dirty) this.setData({ dirty });
  },

  async save({ silent = false, requireName = false } = {}) {
    const { apps, profile, display } = this.data;
    const name = String(profile.name || "").trim();
    if (requireName && !name) {
      wx.showToast({ title: "先在「猫谱宇宙」填小程序名称", icon: "none", duration: 2400 });
      throw new Error("名称为空");
    }

    if (!silent) this.setData({ saving: true });
    const sent = saveSnapshot(this.data);
    try {
      const res = await api.friendLinkOp({
        op: "save",
        apps: toStored(apps),
        profile,
        display,
      });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "保存失败");
      // 快照取提交时的内容：保存途中又改了的话，按钮仍然可点
      this.resetSnapshot(sent);
      // 关于页据此在下次 onShow 时重载友链
      getApp().globalData.eventBus.$emit('friendLinksUpdated');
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
      // save 只在成功时提示；失败必须自己弹出来，否则点「保存」像没反应
      alertResult("保存失败", (e && e.message) || "");
    }
  },

  async reportNow() {
    this.setData({ reporting: true });
    wx.showLoading({ title: "上报中..." });
    try {
      await this.save({ silent: true, requireName: true });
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

    /**
     * 没审核通过就不许开。
     * 一旦 enabled=true，定时任务下一轮就会首报；此时中心那条记录还没有 ownerId，
     * 首报会把它变成「上报自动创建」，账号再提交资料就被 409 挡死。
     * 审核通过后 maybeAutoEnable 会自动打开，这个按钮只是手动兜底。
     */
    const own = this.data.centerApp;
    if (!own || (own.status !== "active" && own.status !== "hidden")) {
      wx.showToast({
        title: own ? "还在审核中，通过后会自动开启" : "先提交资料，审核通过后自动开启",
        icon: "none",
        duration: 2600,
      });
      return;
    }

    this.setData({ enabling: true });
    wx.showLoading({ title: "启用中..." });
    try {
      const res = await api.friendLinkOp({ op: "enable", appid });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "启用失败");
      // 启用后立刻上报一次，省得等定时任务
      await this.save({ silent: true, requireName: true });
      const rep = await api.friendLinkOp({ op: "report" });
      const tip = rep && rep.ok
        ? (rep.status === "pending" ? "已启用，等待中心审核" : "已启用并上报")
        : ((rep && rep.errMsg) || "已启用，稍后自动上报");
      wx.hideLoading();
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

  // ---------- 上传密钥 ----------

  /**
   * 生成 / 重置密钥。密钥由中心 keygen 产出，私钥只在这一次弹窗里出现。
   * 重置会让旧密钥立刻失效：配置新密钥之前上报会一直 409，所以必须先确认。
   */
  async genKey() {
    const own = this.data.centerApp;
    if (!own || (own.status !== "active" && own.status !== "hidden")) {
      wx.showToast({ title: "审核通过后才能生成密钥", icon: "none", duration: 2400 });
      return;
    }

    const hasKey = this.data.hasKey;
    const confirm = await new Promise((resolve) => {
      wx.showModal({
        title: hasKey ? "重置上传密钥" : "生成上传密钥",
        content: hasKey
          ? `当前第 ${own.keyVersion || this.data.keyShowVersion || "?"} 版会立刻失效，上报会停到你配置好新密钥为止。新私钥只显示这一次。确定重置？`
          : "私钥只显示这一次，关闭后无法再查看。",
        confirmText: hasKey ? "重置" : "生成",
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!confirm) return;

    this.setData({ keyBusy: true });
    wx.showLoading({ title: hasKey ? "重置中..." : "生成中..." });
    try {
      const res = await api.friendLinkOp({ op: "keygen", appid: currentAppId() });
      wx.hideLoading();
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || (hasKey ? "重置失败" : "生成失败"));
      this.setData({
        keyShowVisible: true,
        keyShowValue: res.privateKey || "",
        keyShowVersion: res.keyVersion || 0,
      });
      await this.reload();
    } catch (e) {
      wx.hideLoading();
      alertResult(hasKey ? "重置失败" : "生成失败", (e && e.message) || "");
    } finally {
      this.setData({ keyBusy: false });
    }
  },

  copyKey() {
    if (!this.data.keyShowValue) return;
    wx.setClipboardData({
      data: this.data.keyShowValue,
      success: () => wx.showToast({ title: "已复制", icon: "success" }),
      fail: () => wx.showToast({ title: "复制失败，长按选中", icon: "none", duration: 2400 }),
    });
  },

  closeKeyShow() {
    // 关掉就把私钥从页面数据里抹掉，避免残留在内存和调试面板
    this.setData({ keyShowVisible: false, keyShowValue: "" });
  },

  openKeyInput() {
    this.setData({ keyInputVisible: true, keyInputValue: "", keyError: "" });
  },

  closeKeyInput() {
    this.setData({ keyInputVisible: false, keyInputValue: "", keyError: "" });
  },

  onKeyInput(e) {
    this.setData({ keyInputValue: e.detail.value, keyError: "" });
  },

  /**
   * 保存手动粘贴的私钥。云函数校验 ed25519 格式并与中心那版比对指纹，
   * 落库后接口不再回传私钥，页面只显示指纹。
   */
  async submitKey() {
    const privateKey = String(this.data.keyInputValue || "").trim();
    if (!privateKey) return this.setData({ keyError: "先粘贴私钥" });

    this.setData({ keyBusy: true, keyError: "" });
    try {
      const res = await api.friendLinkOp({ op: "setkey", privateKey, appid: currentAppId() });
      if (!res || res.ok === false) {
        this.setData({ keyError: (res && res.errMsg) || "配置失败" });
        return;
      }
      // 先清空输入框再提示：私钥不在页面上多留一秒
      this.setData({ keyInputVisible: false, keyInputValue: "" });
      wx.showToast({ title: "密钥已配置", icon: "success" });
      // reload 里会自动判一次要不要开启上报，这里不重复调
      await this.reload();
    } catch (e) {
      this.setData({ keyError: (e && e.message) || "配置失败" });
    } finally {
      this.setData({ keyBusy: false });
    }
  },
});
