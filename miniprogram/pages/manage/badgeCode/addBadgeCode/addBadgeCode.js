import { checkAuth } from "../../../../utils/user";
import { levelOrderMap } from "../../../../utils/badge";
import { markSaved, syncUnsaved } from "../../../../utils/popup";
import api from "../../../../utils/cloudApi";
import { generateUUID } from "../../../../utils/utils";

Page({

  /**
   * 页面的初始数据
   */
  data: {
    input: {},
    allBadgeLevels: Object.keys(levelOrderMap),
    dirty: false,
    saving: false,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad(event) {
    console.log(event);
    markSaved(this, this.data.input);
    await checkAuth(this, 3);
  },

  _filterString(str) {
    const allowedChars = this.data.allBadgeLevels;
    const filteredChars = [];
  
    for (let i = 0; i < str.length; i++) {
      const char = str[i];
      if (allowedChars.includes(char)) {
        if (!filteredChars.includes(char)) {
          filteredChars.push(char);
        }
      }
    }
  
    return filteredChars.join("");
  },

  onChangeText(e) {
    const {field, dtype} = e.currentTarget.dataset;
    let value = e.detail.value;

    // 对徽章等级字段进行过滤
    if (field === 'levels') {
      value = this._filterString(value);
    }

    // 数字限制
    if (['badgeCount', 'genCount', 'validDays'].includes(field)) {
      value = value.replace(/[^\d\-+]/g, '');
    }

    if (dtype === "number") {
      value = value.length ? parseInt(value): "";
    }

    this.setData({
      [`input.${field}`]: value 
    });
    syncUnsaved(this, this.data.input);
    return value;
  },

  async clickSubmit() {
    console.log(this.data.input);
    // 有效性检查放到后端来检查
    if (this.data.saving) return;
    this.setData({ saving: true });
    const input = { ...this.data.input };
    let res;
    try {
      res = await api.genBadgeCode(input);
    } catch (error) {
      res = { ok: false, message: '网络异常，请先到兑换码管理确认是否已生成' };
    } finally {
      this.setData({ saving: false });
    }

    if (res.ok) {
      markSaved(this, input);
      syncUnsaved(this, this.data.input);
      wx.showModal({
        title: '生成成功',
        content: '请返回兑换码管理，获取具体兑换码',
        showCancel: false,
      })
    } else {
      wx.showModal({
        title: '失败了',
        content: res.message,
        showCancel: false,
      })
    }
  }
})
