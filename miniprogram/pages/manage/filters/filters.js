import { checkAuth } from "../../../utils/user";
import { loadFilter } from "../../../utils/page";
import api from "../../../utils/cloudApi";
const app = getApp();
Page({

  /**
   * 页面的初始数据
   */
  data: {
    campusSaving: false,
    filters: [],
    campusCenters: {},
    campusCenterStrs: {},
    // 地图选点浮层（components/mapPicker），campus 是正在设置中心的校区
    picker: { show: false, campus: '', latitude: 23.1026, longitude: 113.2996, scale: 14, hasCenter: false },
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    if (await checkAuth(this, 2)) {
      await this.reloadFilter();
    }
  },

  // 加载数据库里的filters，应该只有一个
  async reloadFilter() {
    wx.showLoading({
      title: '加载中...',
    });
    var filterRes = await loadFilter({ nocache: true });
    var filters = [];
    var area_item = {
      key: 'area',
      cateKey: 'campus',
      name: '区域',
      category: [],
    };
    // 用个object当作字典，把area分下类
    var classifier = {};
    for (let i = 0, len = filterRes.campuses.length; i < len; ++i) {
      classifier[filterRes.campuses[i]] = {
        name: filterRes.campuses[i],
        items: [],    // 记录属于这个校区的area
        adding: false,
      };
    }
    for (let k = 0, len = filterRes.area.length; k < len; ++k) {
      classifier[filterRes.area[k].campus].items.push(filterRes.area[k]);
    }
    for (let i = 0, len = filterRes.campuses.length; i < len; ++i) {
      area_item.category.push(classifier[filterRes.campuses[i]]);
    }
    filters.push(area_item);

    var colour_item = {
      key: 'colour',
      name: '花色',
      category: [{
        name: '花色',
        items: filterRes.colour.map(name => {
          return { name: name };
        }),
        adding: false,
      }]
    }
    filters.push(colour_item);
    console.log("[reloadFilter] -", filters);
    // 加载校区中心坐标
    var centers = filterRes.campusCenters || {};
    var centerStrs = {};
    for (var i = 0; i < filterRes.campuses.length; i++) {
      var c = centers[filterRes.campuses[i]];
      if (c) {
        centerStrs[filterRes.campuses[i]] = c.latitude.toFixed(6) + ', ' + c.longitude.toFixed(6) + ' | ' + c.scale + '级';
      }
    }
    this.setData({
      filters: filters,
      campusCenters: centers,
      campusCenterStrs: centerStrs
    })
    wx.hideLoading();
  },

  // ==================== 校区中心坐标地图选点 ====================

  // 打开地图选点
  openMapPicker(e) {
    if (this.data.campusSaving) return;
    var campus = e.currentTarget.dataset.campus;
    var centers = this.data.campusCenters;
    var lat, lng, scale;
    if (centers && centers[campus]) {
      var c = centers[campus];
      lat = c.latitude; lng = c.longitude; scale = c.scale;
    } else {
      // 默认广州中山大学东校园中心
      lat = 23.1026; lng = 113.2996; scale = 14;
    }
    this.setData({
      picker: {
        show: true,
        campus: campus,
        latitude: lat,
        longitude: lng,
        scale: scale,
        hasCenter: !!(centers && centers[campus]),
      },
    });
  },

  // 确认选择坐标：保存这个校区的中心和缩放级别
  async onPickerConfirm(e) {
    var campus = this.data.picker.campus;
    var { latitude, longitude, scale } = e.detail;
    var campusCenters = this.data.campusCenters || {};
    campusCenters[campus] = { latitude, longitude, scale };
    var centerStrs = this.data.campusCenterStrs || {};
    centerStrs[campus] = latitude.toFixed(6) + ', ' + longitude.toFixed(6) + ' | ' + scale + '级';

    wx.showLoading({ title: '保存中...' });
    await api.curdOp({
      operation: "update",
      collection: "setting",
      item_id: "filter",
      data: { campusCenters: campusCenters }
    });
    this.setData({
      campusCenters: campusCenters,
      campusCenterStrs: centerStrs,
      'picker.show': false,
      'picker.hasCenter': true,
    });
    wx.hideLoading();
    wx.showToast({ title: '已保存', icon: 'success' });
  },

  // 取消选点
  onPickerCancel() {
    this.setData({ 'picker.show': false });
  },

  // 删除当前校区的中心坐标
  async deleteCampusCenter() {
    var campus = this.data.picker.campus;
    var campusCenters = this.data.campusCenters || {};
    var campusCenterStrs = this.data.campusCenterStrs || {};
    delete campusCenters[campus];
    delete campusCenterStrs[campus];

    wx.showLoading({ title: '删除中...' });
    await api.curdOp({
      operation: "update",
      collection: "setting",
      item_id: "filter",
      data: { campusCenters: campusCenters }
    });
    this.setData({
      campusCenters: campusCenters,
      campusCenterStrs: campusCenterStrs,
      'picker.show': false,
      'picker.hasCenter': false,
    });
    wx.hideLoading();
    wx.showToast({ title: '已删除坐标', icon: 'success' });
  },

  // ==================== 校区管理 ====================

  async loadCampus() {

  },

  // 增加option
  addOptionInput(e) {
    if (this.data.campusSaving) return;
    const filters_sub = e.currentTarget.dataset.filterssub;
    const index = e.currentTarget.dataset.cateindex;
    var filters = this.data.filters;
    var category = filters[filters_sub].category[index];
    category.adding = true;
    this.setData({ filters: filters });
  },

  // 收起新增选项的输入框：表单随 wx:if 一起销毁，输入也就清掉了，不写库
  cancelAddOption(e) {
    const filters_sub = e.currentTarget.dataset.filterssub;
    const index = e.currentTarget.dataset.cateindex;
    this.setData({ [`filters[${filters_sub}].category[${index}].adding`]: false });
  },

  async addOptionConfirm(e) {
    if (this.data.campusSaving) return;
    var filters = this.data.filters;

    const name = e.detail.value.name;
    const filters_sub = e.currentTarget.dataset.filterssub;
    const index = e.currentTarget.dataset.cateindex;
    var mainF = filters[filters_sub]
    var category = mainF.category[index];

    if (name == '') { // 名字不能为空
      return false;
    }
    for (let k = 0, length = category.items.length; k < length; ++k) {   // 检查类内有无重名
      if (name == category.items[k].name) {
        wx.showToast({
          title: '名字不能重复',
          icon: 'none'
        })
        return false;
      }
    }
    category.items.push({
      name: name,
      campus: category.name
    })
    category.adding = false;
    this.setData({ filters: filters });
    await this.uploadFilters();
  },

  // 移动、管理option
  async moveCampus(e) {
    if (this.data.campusSaving) return;
    const index = Number(e.currentTarget.dataset.index);
    const next = index + (e.currentTarget.dataset.direct === 'up' ? -1 : 1);
    const original = this.data.filters[0].category;
    const categories = [...original];
    if (next < 0 || next >= categories.length) return;
    [categories[index], categories[next]] = [categories[next], categories[index]];
    this.setData({ campusSaving: true, 'filters[0].category': categories });
    wx.showLoading({ title: '保存中...', mask: true });
    try {
      const result = await api.curdOp({ operation: 'update', collection: 'setting', item_id: 'filter', data: { campuses: categories.map(item => item.name) } });
      if (!result || result.ok === false || result.matchedCount === 0 || result.n === 0) throw new Error('保存失败');
      await this.reloadFilter();
    } catch (error) {
      this.setData({ 'filters[0].category': original });
      wx.showToast({ title: '校区排序保存失败', icon: 'none' });
    } finally {
      this.setData({ campusSaving: false });
      wx.hideLoading();
    }
  },

  async moveOption(e) {
    if (this.data.campusSaving) return;
    var filters = this.data.filters;

    const filters_sub = e.currentTarget.dataset.filterssub;
    const cateindex = e.currentTarget.dataset.cateindex;
    const index = e.currentTarget.dataset.innerindex;
    const direct = e.currentTarget.dataset.direct; // 'up' or 'down'

    const category = filters[filters_sub].category[cateindex];

    const len = category.items.length;
    const new_index = (direct === 'up') ? index - 1 : index + 1;
    if (new_index < 0 || new_index >= len) {
      return false;
    }
    console.log("[moveOption] -", direct);
    const temp = category.items[index];
    category.items[index] = category.items[new_index];
    category.items[new_index] = temp;
    this.setData({ filters: filters });
    await this.uploadFilters();
  },

  async deleteOption(e) {
    if (this.data.campusSaving) return;
    wx.showLoading({
      title: '检查中...',
      mask: true
    });
    var filters = this.data.filters;

    const filters_sub = e.currentTarget.dataset.filterssub;
    const cateindex = e.currentTarget.dataset.cateindex;
    const index = e.currentTarget.dataset.innerindex;

    const mainF = filters[filters_sub];
    const category = mainF.category[cateindex];
    const delete_value = category.items[index];

    // 检查一下数据库里这个地址有没有猫，如果有就不能删
    var qf = { [mainF.key]: category.items[index].name, deleted: { $ne: 1 } };
    if (mainF.cateKey) {
      qf[mainF.cateKey] = category.name;
    }
    var { result: catCountRes } = await app.cloud.db.collection('cat').count(qf)
    console.log("[deleteOption] -", catCountRes);
    if (catCountRes) {
      wx.showToast({
        title: '无法删除有猫猫的选项',
        icon: 'none',
      });
      return false;
    }
    // 执行删除
    category.items = category.items.filter(val => val != delete_value);
    this.setData({ filters: filters }, () => {
      wx.showToast({
        title: '删除成功',
      });
    });

    await this.uploadFilters();
  },

  // 把选项写回数据库；新增、删除、排序选项后都会调用它（页面没有单独的「确定上传」按钮，每一步都即时保存）
  async uploadFilters() {
    if (this.data.campusSaving) return;
    var filters = this.data.filters;
    // 开始上传
    wx.showLoading({
      title: '正在上传...',
    });
    console.log("[uploadFilters] -", filters);
    // 处理回数据库中的原始格式
    var area = [];
    var colour = [];
    for (const mainF of filters) {
      for (const category of mainF.category) {
        for (const item of category.items) {
          if (mainF.key == 'area') {
            area.push({
              name: item.name,
              campus: item.campus,
            });
          } else if (mainF.key == 'colour') {
            colour.push(item.name);
          }
        }
      }
    }
    await api.curdOp({
      operation: "update",
      collection: "setting",
      item_id: "filter",
      data: {
        area: area,
        colour: colour
      }
    });
    await this.reloadFilter();
  },

  async addCampus() {
    if (this.data.campusSaving) return;
    this.setData({
      addingCampus: true,
    })
  },
  // 收起新增校区的输入框，不写库
  cancelAddCampus() {
    this.setData({ addingCampus: false });
  },

  async addCampusConfirm(e) {
    if (this.data.campusSaving) return;
    const category = this.data.filters[0].category;
    const name = e.detail.value.name;

    if (name == '') { // 名字不能为空
      return false;
    }

    let uploadCampus = [];
    for (let k = 0; k < category.length; ++k) {
      // 检查类内有无重名
      const tmp = category[k].name;
      if (name == tmp) {
        wx.showToast({
          title: '名字不能重复',
          icon: 'none'
        })
        return false;
      }
      uploadCampus.push(tmp);
    }
    uploadCampus.push(name);

    // 直接上传
    await this.doUploadCampus(uploadCampus);

    this.setData({
      addingCampus: false,
    });
  },

  async deleteCampus(e) {
    if (this.data.campusSaving) return;
    const category = this.data.filters[0].category;
    const { cateindex } = e.currentTarget.dataset;
console.log("删除111", category);
console.log("删除", cateindex);
    let uploadCampus = [];
    for (let k = 0; k < category.length; ++k) {
      if (k == cateindex) {
        // 即将删除的，如果有存在区域，就不能删除
        if (category[k].items.length) {
          wx.showToast({
            title: '有区域无法删除',
            icon: 'error'
          })
          return false;
        }
        continue;
      }
      const tmp = category[k].name;
      uploadCampus.push(tmp);
    }

    // 上传
    console.log("删除", uploadCampus);
    await this.doUploadCampus(uploadCampus);
  },

  async doUploadCampus(data) {
    wx.showLoading({
      title: '更新中...',
    });

    // 清理 campusCenters：只保留仍然存在的校区
    var campusCenters = this.data.campusCenters || {};
    var cleanCenters = {};
    for (var k = 0; k < data.length; k++) {
      if (campusCenters[data[k]]) {
        cleanCenters[data[k]] = campusCenters[data[k]];
      }
    }

    await api.curdOp({
      operation: "update",
      collection: "setting",
      item_id: "filter",
      data: {
        campuses: data,
        campusCenters: cleanCenters,
      }
    });
    await this.reloadFilter();
  }
})
