// 关联猫的小标签。cats 为 utils/cat.js 的 getCatBrief / toCatBrief 结果数组（只有一只时也可传 cat）。
// 一只：头像 + 名字 + 向右箭头，点了进猫咪主页。
// 多只：头像叠放（最多 3 个）+「某某等 N 只」+ 向下箭头，点了从底部弹出列表再选。
// removable 为真时末尾带 ×（表单用），点 × 触发 remove。
// link 为假时只展示，点击交给外层（如首页弹窗要先关自己、表单里点了是换猫）。
const MAX_STACK = 3;

Component({
  properties: {
    cats: { type: Array, value: [] },
    cat: { type: Object, value: null },
    link: { type: Boolean, value: true },
    arrow: { type: Boolean, value: true },
    // 表单里的已选项：末尾带 ×，点 × 触发 remove 事件（detail.id）
    removable: { type: Boolean, value: false },
    // md：弹窗、详情页；lg：表单里的已选项
    size: { type: String, value: "md" },
    // chip：可点的胶囊（默认）；inline：纯展示，无底色无箭头、头像与文字等高，
    // 用在列表的元信息行里（整张卡片才是点击目标）。多只时文字只写「N 只」以省宽度。
    variant: { type: String, value: "chip" },
  },

  data: {
    list: [],
    stack: [],
    label: "",
    showSheet: false,
  },

  observers: {
    "cats, cat, variant": function (cats, cat, variant) {
      const list = (Array.isArray(cats) && cats.length ? cats : (cat ? [cat] : [])).filter(c => c && c.name);
      const multiLabel = variant === "inline" ? `${list.length} 只` : `${list[0] && list[0].name}等 ${list.length} 只`;
      const label = list.length > 1 ? multiLabel : (list[0] ? list[0].name : "");
      this.setData({ list, stack: list.slice(0, MAX_STACK), label });
    },
  },

  methods: {
    open() {
      const list = this.data.list;
      if (list.length > 1) {
        this.setData({ showSheet: true });
        return;
      }
      if (list[0]) {
        wx.navigateTo({
          url: `/pages/genealogy/detailCat/detailCat?cat_id=${list[0]._id}`,
        });
      }
    },

    remove() {
      const cat = this.data.list[0];
      if (cat) this.triggerEvent("remove", { id: cat._id });
    },

    closeSheet() {
      this.setData({ showSheet: false });
    },
  },
});
