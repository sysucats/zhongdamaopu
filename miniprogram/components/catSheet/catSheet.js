// 多只关联猫的底部列表：每行头像 + 名字，点哪只进哪只的主页。cats 为 getCatBrief 的结果数组
Component({
  properties: {
    show: { type: Boolean, value: false },
    cats: { type: Array, value: [] },
    title: { type: String, value: "关联的猫猫" },
  },

  methods: {
    noop() {},

    // close 事件的 detail.picked：true 表示选了一只猫要进主页，false 表示没选就关掉了
    close() {
      this.triggerEvent("close", { picked: false });
    },

    open(e) {
      const cat_id = e.currentTarget.dataset.id;
      this.triggerEvent("close", { picked: !!cat_id });
      if (!cat_id) return;
      wx.navigateTo({
        url: `/pages/genealogy/detailCat/detailCat?cat_id=${cat_id}`,
      });
    },
  },
});
