// components/badgeRank/badgeRank.ts
import {
  loadBadgeDefMap,
  sortBadgeDef
} from "../../utils/badge";
import {
  getCatItemMulti,
  getAvatar
} from "../../utils/cat";
import {
  formatDate
} from "../../utils/utils";
import * as config from "../../config";
import { signCosUrl } from "../../utils/common";
const app = getApp();
Component({
  /**
   * 组件的属性列表
   */
  properties: {

  },

  /**
   * 组件的初始数据
   */
  data: {
    dispOrder: [],
    dispContent: {},
    updateTime: null,
    loading: false,
    avatarMap: {},
    filters: [{
      name: "季度榜",
      days: 90,
    }, {
      name: "半年榜",
      days: 180,
    }, {
      name: "全年榜",
      days: 365
    }],
    activeFilter: 0,  // 激活的下标
  },

  /**
   * 组件的方法列表
   */
  methods: {
    async reloadData() {
      this.setData({
        loading: true
      })
      // 获取榜单和标签定义
      let [rankRes, badgeDefMap] = await Promise.all([
        app.cloud.db.collection('badge_rank').findOne({}, { sort: { mdate: -1 } }),
        loadBadgeDefMap(),
      ]);
      rankRes = rankRes.result;
      if (!rankRes) {
        this.setData({
          dispOrder: [],
          dispContent: {},
          hasContent: false,
          updateTime: null,
          loading: false,
        });
        return;
      }
      let updateTime = formatDate(new Date(rankRes.mdate), "yyyy-MM-dd hh:mm");
      // 找到激活的filter
      const {filters, activeFilter} = this.data;
      let activeRankKey = filters[activeFilter].days;
      rankRes = rankRes.rankV2[activeRankKey];
      // console.log(rankRes);

      // 获取标签定义，按等级进行排序，作为展示顺
      const sortedBadgeDef = await sortBadgeDef(Object.values(badgeDefMap));
      let dispOrder = ['count', 'score'].concat(sortedBadgeDef.map(x => x._id));
      this.setData({
        dispOrder: dispOrder,
        updateTime: updateTime,
      });
      console.log(dispOrder);

      // 获取猫猫信息
      let catInfoMap = {};
      for (const rankKey in rankRes) {
        for (const catId in rankRes[rankKey]) {
          catInfoMap[catId] = null;
        }
      }
      const catInfo = await getCatItemMulti(Object.keys(catInfoMap));
      for (const ci of catInfo) {
        catInfoMap[ci._id] = ci;
      }

      // 补充每个榜单的内容，并排序
      let dispContent = {};
      for (const rankKey in rankRes) {
        // 徽章定义可能已被删除，但历史 badge 记录还在，rankV2 里仍会出现这个 key。
        // 前端拿不到它的图标和名称（badgeDefMap[key] 为 undefined），跳过整个分组
        if (rankKey !== 'count' && rankKey !== 'score' && !badgeDefMap[rankKey]) continue;
        dispContent[rankKey] = {
          info: await this._getRankInfo(rankKey, badgeDefMap),
          items: [],
        };
        for (const catId in rankRes[rankKey]) {
          // 猫可能已被删除，但挂在它身上的 badge 记录不会级联删，榜单里仍会统计到；
          // 这里必须跳过，否则 catInfoMap[catId] 是 null，取 ._id 直接抛 TypeError，
          // 整个 reloadData 中断，页面停在 loading 状态（表现为「榜单没算出来」）
          const catInfoItem = catInfoMap[catId];
          if (!catInfoItem) continue;
          let item = {
            _id: catInfoItem._id,
            name: catInfoItem.name,
            campus: catInfoItem.campus,
            habit: catInfoItem.habit,
            area: catInfoItem.area,
            count: rankRes[rankKey][catId],
          };
          dispContent[rankKey].items.push(item);
        }
        dispContent[rankKey].items.sort((a, b) => b.count - a.count);
        // 计算排序
        for (let i = 0; i < dispContent[rankKey].items.length; i++) {
          let element = dispContent[rankKey].items[i];
          if (i == 0 || element.count != dispContent[rankKey].items[i - 1].count) {
            element.order = i + 1;
          } else {
            element.order = dispContent[rankKey].items[i - 1].order;
          }
        }
      }
      // console.log(dispContent);
      this.setData({
        hasContent: true,
        dispContent: dispContent,
        loading: false
      });

      // 再加载头像
      await this.loadAvatarMap(catInfo);
    },

    async loadAvatarMap(catInfo) {
      const ids = catInfo.map(ci => ci._id);
      if (ids.length === 0) return;

      // 批量获取头像，组装一次性 setData 的数据，减少多次 setData 调用
      const avatars = await getAvatar(ids);
      const dataPatch = {};
      ids.forEach((id, idx) => {
        const avatar = avatars[idx];
        if (avatar && (avatar.photo_compressed || avatar.photo_id)) {
          dataPatch[`avatarMap.${id}`] = avatar.photo_compressed || avatar.photo_id;
        }
      });

      if (Object.keys(dataPatch).length > 0) {
        this.setData(dataPatch);
      }
    },

    async _getRankInfo(key, badgeDefMap) {
      if (key === 'count') {
        return {
          img: await signCosUrl(config.badge_rank_count_img),
          name: "徽章总数榜",
          rankDesc: "拥有徽章个数最多的猫猫",
          level: "A",
        };
      }
      if (key === 'score') {
        return {
          img: await signCosUrl(config.badge_rank_score_img),
          name: "徽章价值榜",
          rankDesc: "徽章总价值最大的猫猫",
          level: "A",
        };
      }

      return {
        img: badgeDefMap[key].img,
        name: `${badgeDefMap[key].name}榜`,
        desc: badgeDefMap[key].desc,
        level: badgeDefMap[key].level,
        rankDesc: badgeDefMap[key].rankDesc,
      };
    },

    changeShowAll(e) {
      const {
        key,
        on
      } = e.currentTarget.dataset;
      this.setData({
        [`dispContent.${key}.showAll`]: on,
      })
    },

    tapCatCard(e) {
      const catId = e.currentTarget.dataset.catId;
      wx.navigateTo({
        url: '/pages/genealogy/detailCat/detailCat?cat_id=' + catId,
      });
    },
    
    
  // 点击时间筛选
  fClickTime(e) {
    var {index} = e.currentTarget.dataset;
    if (this.data.loading || index === this.data.activeFilter) {
      return;
    }

    this.setData({
      activeFilter: index,
    });

    this.reloadData();
  },
  }
})
