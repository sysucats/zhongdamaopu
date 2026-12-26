// components/searchCat/searchCat.js
import { getAvatar } from "../../utils/cat";
import { regReplace } from "../../utils/utils";
import config from "../../config";
const app = getApp();

Component({
  /**
   * 组件的属性列表
   */
  properties: {
    show: {
      type: Boolean,
      value: false,
    },
    disabledIds: {
      type: Array,
      value: [],
    },
    selfId: {
      type: String,
      value: ''
    },
    // 可选范围（猫 ID 列表）。不传 / null 保持原行为；[] 明确返回空；传入时与名字条件取交集，
    // 用于猫谱侦探只允许从当前剩余候选里选。
    allowedIds: {
      type: Array,
      value: null,
      observer() {
        const jsData = this.data.jsData;
        if (jsData) {
          if (jsData.loading) wx.hideLoading();
          jsData.seq = (jsData.seq || 0) + 1;
          jsData.loading = false;
        }
        if (this.data.searchCats && this.data.searchCats.length) {
          this.setData({ searchCats: [] });
        }
      }
    }
  },

  /**
   * 组件的初始数据
   */
  data: {
    focusSearch: false,
    filters_input: '',
    searchCats: [],

    text_cfg: config.text,

    // 与页面无关的数据
    jsData: {
      loading: false,
      seq: 0,
    },
  },


  /**
   * 组件的方法列表
   */
  methods: {
    // 搜索猫猫
    fSearchInput(e) {
      var value = e.detail.value;
      this.setData({
        filters_input: value
      })
    },

    async doSearchCat() {
      if (!this.data.filters_input || this.data.jsData.loading) {
        return false;
      }
      const allowed = this.properties.allowedIds;
      const hasAllowed = Array.isArray(allowed);
      const seq = (this.data.jsData.seq = (this.data.jsData.seq || 0) + 1);
      // 空范围直接返回空，绝不放开全库
      if (hasAllowed && allowed.length === 0) {
        this.setData({ searchCats: [] });
        return false;
      }
      wx.showLoading({
        title: '搜索中...',
      })
      this.data.jsData.loading = true;
      try {
        var filters = [];
        const filters_input = regReplace(this.data.filters_input);
        if (filters_input.length) {
          var search_str = [];
          for (const n of filters_input.trim().split(' ')) {
            search_str.push(`(.*${n}.*)`);
          }
          filters.push({
            $or: [ // 使用 $or
              { name: { $regex: search_str.join("|") } },
              { nickname: { $regex: search_str.join("|") } }
            ]
          });
        }

        // 范围先于分页：范围条件和名字条件在同一个查询里取交集
        let query;
        if (hasAllowed) {
          const and = filters.slice();
          and.push({ _id: { $in: allowed.slice() } });
          query = { $and: and, deleted: { $ne: 1 } };
        } else {
          // 原有行为：保持原来的查询结构
          query = { ...(filters[0] || {}), deleted: { $ne: 1 } };
        }

        let cats = [];
        if (!hasAllowed) {
          // 原有行为：不带范围时保持单次查询
          const res = await app.cloud.db.collection('cat').find(query);
          cats = res.result || [];
        } else {
          // 范围内分页取完，保证末页也能搜到；后端单次上限 1000
          const PAGE = 500;
          const MAX_PAGES = 20;
          for (let p = 0; p < MAX_PAGES; p++) {
            const { result: page } = await app.cloud.db.collection('cat').find(query, {
              skip: p * PAGE,
              limit: PAGE,
            });
            if (seq !== this.data.jsData.seq) return false;
            const rows = page || [];
            cats.push(...rows);
            if (rows.length < PAGE || cats.length >= allowed.length) break;
          }
        }
        if (seq !== this.data.jsData.seq) return false;

        // 批量获取头像
        const ids = cats.map(cat => cat._id);
        const avatars = await getAvatar(ids);
        if (seq !== this.data.jsData.seq) return false;
        for (let i = 0; i < cats.length; i++) {
          cats[i].avatar = avatars[i];
          // 标记禁选（已添加）与自己
          cats[i]._disabled = Array.isArray(this.properties.disabledIds) && this.properties.disabledIds.includes(cats[i]._id);
          cats[i]._isSelf = !!this.properties.selfId && (cats[i]._id === this.properties.selfId);
        }
        this.setData({
          searchCats: cats,
        });
      } catch (err) {
        if (seq !== this.data.jsData.seq) return false;
        console.warn('[searchCat] 搜索失败', err);
        this.setData({ searchCats: [] });
        wx.showToast({ title: '搜索失败，请重试', icon: 'none' });
      } finally {
        if (seq === this.data.jsData.seq) {
          wx.hideLoading();
          this.data.jsData.loading = false;
        }
      }
    },
    // 选择猫猫
    async searchSelectCat(e) {
      var idx = e.currentTarget.dataset.index;
      var cat = this.data.searchCats[idx];
      if (!cat) return;
      // 传入范围时，选中前再校验一次 ID
      if (Array.isArray(this.properties.allowedIds) && !this.properties.allowedIds.includes(cat._id)) {
        return;
      }
      if (cat && cat._disabled) {
        // 已存在关系，不可选择
        return;
      }
      if (cat && cat._isSelf) {
        wx.showToast({ title: '不能选择自己', icon: 'none' });
        return;
      }
      this.triggerEvent("select", cat);
    },

    // 隐藏
    hide() {
      const jsData = this.data.jsData || (this.data.jsData = {});
      if (jsData.loading) wx.hideLoading();
      jsData.seq = (jsData.seq || 0) + 1;
      jsData.loading = false;
      this.setData({
        show: false,
        searchCats: [],
        filters_input: ''
      })
      // 通知父页面同步关闭状态，避免“再次打开无效”
      this.triggerEvent("close");
    }
  }
})
