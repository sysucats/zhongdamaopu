// 一只猫的小标签：头像 + 名字 + 箭头。cat 用 utils/cat.js 的 getCatBrief / toCatBrief 生成。
// link 为真时点它进猫咪主页；为假时只展示，点击交给外层处理（如表单里整行点了换猫）。
Component({
  properties: {
    cat: { type: Object, value: null },
    link: { type: Boolean, value: true },
    arrow: { type: Boolean, value: true },
    // md：列表、弹窗、详情页；lg：表单里的已选项
    size: { type: String, value: "md" },
  },

  methods: {
    open() {
      const cat = this.data.cat;
      if (!cat || !cat._id) return;
      this.triggerEvent("open", { cat_id: cat._id });
      wx.navigateTo({
        url: `/pages/genealogy/detailCat/detailCat?cat_id=${cat._id}`,
      });
    },
  },
});
