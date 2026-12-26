Component({
  properties: {
    title: { type: String, value: '成绩榜' },
    scope: { type: String, value: '' },
    type: { type: String, value: '' },
    loading: { type: Boolean, value: false },
    error: { type: Boolean, value: false },
    list: { type: Array, value: [] },
    mine: { type: Object, value: null },
    emptyText: { type: String, value: '还没有人上榜，来拿第一' },
  },
});
