import { text as text_cfg } from "../../../config";
import { update_log } from "../../../utils/releaseLog";
import { checkUpdate, markSeen, formatMoment } from "../../../utils/version";

const share_text = text_cfg.app_name + ' - ' + text_cfg.info.share_tip;

Page({
  /**
   * 页面的初始数据
   */
  data: {
    text_cfg: text_cfg,
    update_log: update_log,
    open_source_link: "https://sysucats.com",
    // 线上最新版本，拿不到就留空（整行不显示）
    online_version: "",
    online_time: "",
    // 这份代码对应的上游版本
    local_version: "",
    need_update: false,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    let res = null;
    try {
      res = await checkUpdate();
    } catch (e) {
      // 拿不到版本信息就只显示更新日志，不影响别的
    }
    if (!res) return;

    this.setData({
      local_version: res.local.version,
      online_version: (res.online && res.online.version) || "",
      online_time: formatMoment(res.onlineAt),
      need_update: res.hasUpdate,
    });
    // 提示已经摆在眼前了，关于页那个红点收掉；再发新版会重新点起来
    if (res.hasUpdate && res.online) markSeen(res.online.version);
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady: function () {

  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow: function () {

  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide: function () {

  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload: function () {

  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh: function () {

  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom: function () {

  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  copyOpenSourceLink: function () {
    wx.setClipboardData({
      data: this.data.open_source_link,
    });
  }
})