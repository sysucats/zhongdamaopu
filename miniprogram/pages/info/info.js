// miniprogram/pages/info/info.js
import { isManagerAsync } from "../../utils/user";
import { text as text_cfg, mpcode_img } from "../../config";
import { showTab } from "../../utils/page";
import { getNewBadgeCount } from "../../utils/achievement";

const share_text = text_cfg.app_name + ' - ' + text_cfg.info.share_tip;

const logo_img = "/pages/public/images/app_logo.png";

import { signCosUrl } from "../../utils/common";

const app = getApp();

// 友链展示策略的默认值，与 manage/friendLinks 页保持一致
const FRIEND_DISPLAY_DEFAULT = {
  maxCount: 8,
  columns: 4,
  sortBy: "manual",
  fields: ["cats"],
  hideSilent: true,
  showSelf: false,
};
// 超过这个时间没上报的算「沉默」，可被 hideSilent 过滤掉
const FRIEND_SILENT_MS = 14 * 24 * 3600 * 1000;

function friendTime(value) {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return isNaN(t) ? 0 : t;
}

// 按展示策略过滤/排序/截断，再拼一行统计文案
function buildFriendApps(friendLink, selfAppid) {
  const display = Object.assign({}, FRIEND_DISPLAY_DEFAULT, (friendLink && friendLink.display) || {});
  const fields = Array.isArray(display.fields) ? display.fields : [];
  const now = Date.now();
  let apps = (friendLink && Array.isArray(friendLink.apps) ? friendLink.apps : []).slice();

  apps = apps.filter((item) => {
    if (!item || !item.appid) return false;
    if (!display.showSelf && selfAppid && item.appid === selfAppid) return false;
    if (display.hideSilent && item.source !== "manual" && item.lastReportAt) {
      if (now - friendTime(item.lastReportAt) > FRIEND_SILENT_MS) return false;
    }
    return true;
  });

  const byManual = (a, b) => 0;
  const sorters = {
    manual: byManual,
    cats: (a, b) => ((b.stats && b.stats.cats) || 0) - ((a.stats && a.stats.cats) || 0),
    lastReportAt: (a, b) => friendTime(b.lastReportAt) - friendTime(a.lastReportAt),
    name: (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh"),
  };
  apps.sort(sorters[display.sortBy] || byManual);

  const maxCount = Number(display.maxCount) >= 0 ? Number(display.maxCount) : 8;
  if (maxCount === 0) return { apps: [], columns: display.columns || 4 };
  apps = apps.slice(0, maxCount);

  apps = apps.map((item) => {
    const stats = item.stats || {};
    const parts = [];
    if (fields.indexOf("cats") >= 0 && stats.cats) parts.push(stats.cats + " 只猫");
    if (fields.indexOf("photos") >= 0 && stats.photos) parts.push(stats.photos + " 张照片");
    if (fields.indexOf("notes") >= 0 && stats.notes) parts.push(stats.notes + " 张便利贴");
    return Object.assign({}, item, {
      logo: item.logo || "/pages/public/images/system/zdmp.png",
      statsText: parts.join(" · "),
      showDesc: fields.indexOf("desc") >= 0 && !!item.desc,
    });
  });

  return { apps, columns: [2, 3, 4].indexOf(display.columns) >= 0 ? display.columns : 4 };
}

function selfAppid() {
  try {
    return (wx.getAccountInfoSync().miniProgram || {}).appId || "";
  } catch (e) {
    return "";
  }
}

Page({
  data: {
    logo_img,
    friendApps: [],
    friendCols: 4,
    friendLinkImgLoaded: false,
    text_cfg: text_cfg,

    // 卡片，不需要设计绘制卡片图，只需用放图标即可
    cards: [
      {
        icon: "/pages/public/images/info/btn/user.svg",
        label: "个人主页",
        path: "/pages/info/userInfo/userInfo",
      }, {
        icon: "/pages/public/images/info/btn/dashboard.svg",
        label: "数据看板",
        path: "/pages/info/dashboard/dashboard"
      }, {
        icon: "/pages/public/images/info/btn/badge.svg",
        label: "徽章口袋",
        path: "/pages/packageA/pages/info/badge/badge",
      }, {
        icon: "/pages/public/images/info/btn/achievement.svg",
        label: "我的成就",
        path: "/pages/info/myAchievement/myAchievement",
        dot: "numNewBadges",
      }, {
        icon: "/pages/public/images/info/btn/team.svg",
        label: "开发团队",
        path: "/pages/info/devTeam/devTeam",
      }, {
        icon: "/pages/public/images/info/btn/reward.svg",
        label: "投喂罐头",
        path: "/pages/info/reward/reward",
      }
    ],

    nums: {},  // 菜单栏的各个数量
    // 菜单栏是否显示的条件
    showCond: {
      tools: true,
      dev: false,
      manager: false,
    },
    // 菜单列表
    menuList: [
      {
        title: "开发者工具（手机端不显示）",
        show: "dev",
        items: [
          {
            name: "部署指引",
            path: "/pages/debug/deployTip/deployTip",
            icon: "icon-bulb"
          }
        ],
      }, {
        title: "管理审核",
        type: "管理后台",
        show: "manager",
        items: [
          {
            name: "照片审核",
            path: "/pages/manage/checkPhotos/checkPhotos",
            num: "numChkPhotos",
            icon: "icon-photo-search"
          },
          {
            name: "定位体检",
            path: "/pages/manage/photoLocation/photoLocation",
            icon: "icon-map-pin"
          },
          {
            name: "领养审核",
            path: "/pages/manage/checkAdoption/checkAdoption",
            num: "numChkAdoptions",
            icon: "icon-user-share"
          },
          {
            name: "便利贴审核",
            path: "/pages/manage/checkComment/checkComment",
            num: "numChkComments",
            icon: "icon-checklist"
          },
          {
            name: "反馈处理",
            path: "/pages/manage/checkFeedbacks/checkFeedbacks",
            num: "numFeedbacks",
            icon: "icon-mail"
          },
          {
            name: "人员管理",
            path: "/pages/manage/managers/managers",
            num: "numMapAccessApps",
            icon: "icon-user-check"
          },
        ]
      }, {
        title: "小程序配置",
        type: "管理后台",
        show: "manager",
        items: [
          {
            name: "操作手册",
            path: "guide",
            icon: "icon-description",
            dot: "true"
          },
          {
            name: "猫抓板公告",
            path: "/pages/news/createNews/createNews",
            icon: "icon-license"
          },
          {
            name: "校区/区域/花色",
            path: "/pages/manage/filters/filters",
            icon: "icon-current-location"
          },
          {
            name: "猫猫管理",
            path: "/pages/manage/catManage/catManage",
            icon: "icon-sitemap"
          },
          {
            name: "徽章管理",
            path: "/pages/manage/badgeDef/badgeDef",
            icon: "icon-diamond"
          },
          {
            name: "页面配置",
            path: "/pages/manage/pageSettings/pageSettings",
            icon: "icon-adjust-horizontal"
          },
          {
            name: "友链管理",
            path: "/pages/manage/friendLinks/friendLinks",
            icon: "icon-relation"
          },
          {
            name: "投喂记录",
            path: "/pages/manage/rewards/rewards",
            icon: "icon-redpacket"
          },
          {
            name: "照片处理",
            path: "/pages/manage/imProcess/imProcess",
            num: "numImProcess",
            icon: "icon-file-zip"
          }
        ]
      }

    ],

  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    // 开发模式
    const sysInfo = wx.getSystemInfoSync();
    this.setData({
      "showCond.dev": sysInfo.platform === "devtools"
    });

    const { result: friendLinkRes } = await app.cloud.db.collection('setting').findOne({ _id: 'friendLink' });

    const { apps, columns } = buildFriendApps(friendLinkRes, selfAppid());
    for (let i = 0; i < apps.length; i++) {
      apps[i].logo = await signCosUrl(apps[i].logo);
    }
    this.setData({
      friendApps: apps,
      friendCols: columns,
    });

    // 设置为特邀用户
    const { query } = wx.getLaunchOptionsSync();
    console.log("query", query);
    if (query.inviteRole) {
      this.doInviteRole(options);
    }
  },

  // 用 onShow 不用 onLoad，为了在返回这个页面时也能重新加载
  onShow: async function () {
    // 切换自定义tab
    showTab(this);

    // 获取version
    this.setData({
      version: getApp().globalData.version
    });

    // 新点亮的成就：「我的成就」入口加红点，不阻塞后面的统计
    getNewBadgeCount()
      .then(count => this.setData({ "nums.numNewBadges": count }))
      .catch(error => console.warn('读取新成就失败', error));

    // 获取普通用户也能看的数据
    // 所有猫猫数量
    const allCatQf = { deleted: { $ne: 1 } };
    // 所有照片数量
    const allPhotoQf = { verified: true };
    // 所有便利贴数量
    const allCommentQf = { deleted: { $ne: true }, needVerify: { $ne: true } };
    // 所有领养
    const adoptQf = { adopt: 1, deleted: { $ne: 1 } };
    // 所有绝育量
    const sterilizedQf = { sterilized: true, deleted: { $ne: 1 } };
    // 去除已领养、失踪、去喵星的猫猫
    const currentCatsQf = {
      adopt: { $ne: 1 },
      to_star: { $ne: true },
      missing: { $ne: true },
      deleted: { $ne: 1 }
    };

    const { result: numAllCats } = await app.cloud.db.collection('cat').count(allCatQf);
    const { result: numAllPhotos } = await app.cloud.db.collection('photo').count(allPhotoQf);
    const { result: numAllComments } = await app.cloud.db.collection('comment').count(allCommentQf);
    const { result: numSterilized } = await app.cloud.db.collection('cat').count(sterilizedQf);
    const { result: numAdoptQf } = await app.cloud.db.collection('cat').count(adoptQf);
    const { result: numCurrentCats } = await app.cloud.db.collection('cat').count(currentCatsQf);

    // 计算绝育率
    const adoptRate = (numAdoptQf / numAllCats * 100).toFixed(1);
    const sterilizationRate = (numSterilized / numAllCats * 100).toFixed(1);

    this.setData({
      numAllCats: numAllCats,
      numAllPhotos: numAllPhotos,
      numAllComments: numAllComments,
      sterilizationRate: sterilizationRate + '%',
      adoptRate: adoptRate + '%',
      currentCatsCount: numCurrentCats,
    });

    if (!await isManagerAsync()) {
      return;
    }
    // 待处理照片
    const imProcessQf = { photo_compressed: { $in: [undefined, ''] }, verified: true };
    const { result: numChkPhotos } = await app.cloud.db.collection('photo').count({ verified: false });
    const { result: numChkComments } = await app.cloud.db.collection('comment').count({ needVerify: true });
    const { result: numFeedbacks } = await app.cloud.db.collection('feedback').count({ dealed: false });
    const { result: numImProcess } = await app.cloud.db.collection('photo').count(imProcessQf);
    const { result: numMapAccessApps } = await app.cloud.db.collection('user').count({ 'mapAccess.status': 'pending' });
    // 待审核领养申请（集合可能尚未创建，容错处理）
    let numChkAdoptions = 0;
    try {
      const { result } = await app.cloud.db.collection('adoption').count({ status: 'pending' });
      numChkAdoptions = result;
    } catch (err) {
      console.log('[onShow] - adoption集合尚未创建');
    }
    this.setData({
      "nums.numChkPhotos": numChkPhotos,
      "nums.numChkComments": numChkComments,
      "nums.numFeedbacks": numFeedbacks,
      "nums.numImProcess": numImProcess,
      "nums.numMapAccessApps": numMapAccessApps,
      "nums.numChkAdoptions": numChkAdoptions,
      "showCond.manager": true,
    });
  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  onShareTimeline: function () {
    return {
      title: share_text,
    }
  },

  clickbtn(e) {
    const to = e.currentTarget.dataset.to;
    if (!to) {
      return false;
    }
    const actionMap = {
      clearCache: () => this.clearCache(),
      guide: () => this.guide(e),
      // 可扩展
    };
    const action = actionMap[to];
    if (action) {
      return action();
    }
    wx.navigateTo({
      url: to,
    });
  },

  clickFriendLink(e) {
    const appid = e.currentTarget.dataset.appid;
    wx.navigateToMiniProgram({
      appId: appid
    })
  },

  async showMpCode(e) {
    wx.previewImage({
      urls: [await signCosUrl(mpcode_img)],
      fail: function (e) {
        console.error(e)
      }
    })
  },

  async showLogo(e) {
    wx.previewImage({
      urls: [await signCosUrl(logo_img)],
      fail: function (e) {
        console.error(e)
      }
    })
  },

  // 打开管理员手册tx文档
  guide(e) {
    wx.showModal({
      title: '操作文档请查看github仓库文档链接',
      content: '见仓库 maintenance/DEPLOY-ALIPAY-CLOUD.md',
      showCancel: true,
    })
    // wx.openEmbeddedMiniProgram({
    //   appId: 'wxd45c635d754dbf59',
    //   path: 'pages/detail/detail?url=https%3A%2F%2Fdocs.qq.com%2Fdoc%2FDSEl0aENOSEx5cmtE',// 此处链接需删除tx文档所复制路径中的.html
    //   envVersion: 'release',
    //   success(res) {
    //     // 打开成功
    //   },
    //   fail: function (e) {
    //     console.log(e)
    //   }
    // })
  },
})