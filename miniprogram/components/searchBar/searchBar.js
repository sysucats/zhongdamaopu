// 公共搜索框：搜索图标 + 输入框 + 清除按钮 + 尾部插槽（如拍照识别）
// variant: glass 磨砂玻璃（浮在内容上）/ surface 白底描边（灰底页面上）/ fill 灰底（白色容器里）
Component({
  properties: {
    value: {
      type: String,
      value: '',
      observer(value) {
        if (value !== this.data.inputValue) this.setData({ inputValue: value || '' });
      },
    },
    placeholder: { type: String, value: '搜索' },
    focus: { type: Boolean, value: false },
    maxlength: { type: Number, value: 20 },
    // 键盘确认键：搜索后可能新建的场景用 done
    confirmType: { type: String, value: 'search' },
    variant: { type: String, value: 'surface' },
    // 只留一枚放大镜（首页顶栏常态）：输入框不渲染，点一下由页面展开再唤键盘
    iconOnly: { type: Boolean, value: false },
    // iconOnly 时放大镜右侧要不要露名字。尾部插槽为空（首页没开拍照识别）时装成
    // 「图标 + 名字」的一枚胶囊，跟旁边几个入口同一个排法
    label: { type: String, value: '' },
  },

  data: {
    inputValue: '',
    refocus: false, // 点叉号清空后把焦点还给输入框
  },

  methods: {
    // iconOnly 时整个框只有一枚放大镜，点它是「要开始搜了」，交给页面展开再唤键盘
    onRootTap() {
      if (this.data.iconOnly) this.triggerEvent('tapicon');
    },

    onInput(e) {
      const value = e.detail.value;
      this.setData({ inputValue: value });
      this.triggerEvent('input', { value });
    },

    onFocus() {
      this._focused = true;
      this.triggerEvent('focus');
    },

    onBlur() {
      this._focused = false;
      this._blurAt = Date.now();
      if (this.data.refocus) this.setData({ refocus: false });
      this.triggerEvent('blur');
    },

    onConfirm(e) {
      this.triggerEvent('confirm', { value: e.detail.value });
    },

    // 清空后先抛 input 再抛 clear，页面在 clear 里决定是否重新搜索
    // 正在输入时点叉号：输入框会先失焦，这里把焦点还回去，清空后可以接着输入
    onClear() {
      const wasFocused = this._focused || Date.now() - (this._blurAt || 0) < 300;
      this.setData({ inputValue: '', refocus: wasFocused });
      this.triggerEvent('input', { value: '' });
      this.triggerEvent('clear');
    },
  },
});
