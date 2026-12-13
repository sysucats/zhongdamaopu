import {
  text as text_cfg,
  science_imgs
} from "../../../config";
import api from "../../../utils/cloudApi";
import { signCosUrl } from "../../../utils/common";
const cates = ['猫咪救助', '撸猫指南', '猫咪领养', '猫咪喂养', '猫咪健康'];
const share_text = text_cfg.app_name + ' - ' + text_cfg.science.share_tip;

Page({
  /**
   * 页面的初始数据
   */
  data: {
    cate_current: 0,
    cate_active: cates[0],
    list: [],
    count: 0,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    this.jsData = { qnas: [] };

    const cate_current = Number(options.cate) || 0;
    this.setData({
      cate_current: cate_current,
      cate_active: cates[cate_current] || cates[0]
    });

    let images = await Promise.all(science_imgs.map(val => signCosUrl(val)));
    this.setData({
      images: images
    })

    await this.getSci();
  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  async getSci() {
    wx.showLoading({
      title: '加载中...'
    })

    const res = await api.getAllSci({});
    wx.hideLoading();

    this.jsData.qnas = Array.isArray(res) ? res : [];
    this.buildList();
  },

  // 只把当前分类的问答铺到界面上，切分类时整体换一批
  buildList() {
    const cate = this.data.cate_active;
    const list = this.jsData.qnas
      .filter(item => item.cate === cate)
      .map((item, i) => ({
        key: item._id || `q${i}`,
        question: item.question,
        answer: item.answer,
        open: false,
      }));
    this.setData({ list, count: list.length });
  },

  changeCate(e) {
    // 这个cate是0~n范围内的
    const cate = e.detail.current;
    this.setData({
      cate_current: cate,
      cate_active: cates[cate] || cates[0]
    });
    this.buildList();
  },

  toggleQna(e) {
    const index = e.currentTarget.dataset.index;
    const open = this.data.list[index].open;
    this.setData({
      [`list[${index}].open`]: !open
    })
  }
})
