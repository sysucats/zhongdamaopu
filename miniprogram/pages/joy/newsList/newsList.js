// miniprogram/pages/joy/newsList/newsList.js —— 公告列表
import { sleep, formatShortDate } from "../../../utils/utils";
import { text as text_cfg } from "../../../config";
import { signCosUrl } from "../../../utils/common";
import { getCatBrief, catIdsOf } from "../../../utils/cat";

const app = getApp();
const share_text = text_cfg.app_name + ' - ' + text_cfg.science.share_tip;

Page({
  data: {
    text_cfg: text_cfg,
    newsList: [],
    newsList_show: [],
    updateRequest: false,
    showClassTag: true,
    buttons: [{
      id: -1,
      name: '全部',
      checked: true,
      logo: '/pages/joy/newsList/images/all.png'
    }, {
      id: 0,
      name: '领养',
      checked: false,
      logo: '/pages/joy/newsList/images/adopt.png'
    }, {
      id: 1,
      name: '救助',
      checked: false,
      logo: '/pages/joy/newsList/images/help.png'
    }, {
      id: 2,
      name: '活动',
      checked: false,
      logo: '/pages/joy/newsList/images/activity.png'
    }, {
      id: 3,
      name: '其他',
      checked: false,
      logo: '/pages/joy/newsList/images/other.png'
    }],
  },

  onLoad: async function () {
    var { result } = await app.cloud.db.collection('news').find({}, { sort: { date: -1 } });

    // 签名 coverPath 字段
    for (let i = 0; i < result.length; i++) {
      if (result[i].coverPath) {
        result[i].coverPath = await signCosUrl(result[i].coverPath);
      }
    }

    for (const item of result) {
      item.sdate = formatShortDate(item.date);
    }
    await this.attachCatInfo(result);

    this.setData({
      newsList: result,
      newsList_show: result,
    })
  },

  onShow: function () {
    // 新建或编辑公告后回来，重新拉取列表
    if (this._newsDirty) {
      this._newsDirty = false;
      this.getData();
    }
  },

  onShareAppMessage: function () {
    return {
      title: share_text,
      path: '/pages/joy/newsList/newsList'
    }
  },

  onShareTimeline: function () {
    return {
      title: share_text,
    }
  },

  onPullDownRefresh: function () {
    this.onRefresh();
  },

  // 下拉刷新
  onRefresh() {
    this.getData();
    this.setData({
      updateRequest: true,
    })
  },

  // 重新载入数据库
  async getData() {
    var { result } = await app.cloud.db.collection('news').find({}, { sort: { date: -1 } });

    // 签名 coverPath 字段
    for (let i = 0; i < result.length; i++) {
      if (result[i].coverPath) {
        result[i].coverPath = await signCosUrl(result[i].coverPath);
      }
    }

    for (const item of result) {
      item.sdate = formatShortDate(item.date);
    }
    await this.attachCatInfo(result);

    this.setData({
      newsList: result,
    });
    await this.filterNews();

    wx.stopPullDownRefresh();

    await sleep(1000);

    this.setData({
      updateRequest: false,
    });
  },

  clickNews(e) {
    const news_id = e.currentTarget.dataset.news_id;
    const detail_url = '/pages/joy/detailNews/detailNews';
    wx.navigateTo({
      url: detail_url + '?news_id=' + news_id,
    });
  },

  // 关联猫猫：批量补全名字和头像；读取失败时 getCatBrief 返回空，公告列表照常显示
  async attachCatInfo(list) {
    if (!Array.isArray(list) || !list.length) {
      return list;
    }
    const briefs = await getCatBrief([].concat(...list.map(catIdsOf)));
    for (const item of list) {
      if (item) {
        item.cats = catIdsOf(item).map(id => briefs[id]).filter(Boolean);
      }
    }
    return list;
  },

  filterNews() {
    var button_chosen = "全部";
    for (let i = 0; i < this.data.buttons.length; i++) {
      if (this.data.buttons[i].checked) {
        button_chosen = this.data.buttons[i].name;
      }
    }

    // 选了具体分类时卡片上不再重复显示分类
    this.setData({ showClassTag: button_chosen == "全部" });

    if (button_chosen == "全部") {
      this.setData({
        newsList_show: this.data.newsList,
      })
    } else {
      var newsList = this.data.newsList;
      var newsList_show = [];
      for (let i = 0; i < newsList.length; i++) {
        if (newsList[i].class == button_chosen) {
          newsList_show.push(newsList[i]);
        }
      }
      this.setData({
        newsList_show: newsList_show,
      })
    }
  },

  radioButtonTap: function (e) {
    let id = e.currentTarget.dataset.id;
    for (let i = 0; i < this.data.buttons.length; i++) {
      if (this.data.buttons[i].id == id) {
        this.data.buttons[i].checked = true;
      } else {
        this.data.buttons[i].checked = false;
      }
    }
    this.setData({
      buttons: this.data.buttons
    });
    this.filterNews();
  },
})
