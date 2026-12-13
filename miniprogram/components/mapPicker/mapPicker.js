// 地图选点浮层：拖动地图，让准星对准目标位置后确认。
// 只管选点本身：打开 / 关闭由页面的 show 控制，确认后的保存、页面滚动锁定也留给页面。
//
// 用法：
//   <map-picker show="{{picker.show}}" latitude="{{picker.lat}}" longitude="{{picker.lng}}" scale="17"
//     title="选择拍摄位置" hint="拖动地图，将准星对准拍摄位置"
//     bind:confirm="onPickerConfirm" bind:cancel="onPickerCancel" />
// 事件：
//   confirm  { latitude, longitude, scale }  点「确定」时的地图中心
//   cancel   点「取消」
//   change   { latitude, longitude, scale }  每次拖动 / 缩放结束
//   extra    点 extraText 那个按钮（如「删除坐标」）
// 组件不会自己关闭，页面收到 confirm / cancel 后把 show 置回 false。
const MIN_SCALE = 3;
const MAX_SCALE = 20;
const MAP_ID = "mapPickerMap";

Component({
  properties: {
    show: { type: Boolean, value: false },
    // 打开时的中心和缩放级别；只在 show 变成 true 那一刻读取，打开后再改不影响地图
    latitude: { type: Number, value: 0 },
    longitude: { type: Number, value: 0 },
    scale: { type: Number, value: 16 },
    title: { type: String, value: "选择位置" },
    hint: { type: String, value: "拖动地图，将准星对准目标位置" },
    confirmText: { type: String, value: "确定位置" },
    cancelText: { type: String, value: "取消" },
    // 底栏显示当前中心坐标和缩放级别（管理端设校区中心时有用）
    showCoords: { type: Boolean, value: false },
    // 非空时在取消和确定之间多一个红色按钮，点了触发 extra
    extraText: { type: String, value: "" },
  },

  data: {
    // 绑定给 map 的值只在打开和点缩放按钮时写：
    // 改动 map 任一绑定属性都会让地图跳回绑定的经纬度，拖动就被弹回去
    boundLat: 0,
    boundLng: 0,
    boundScale: 16,
    coordText: "",
    confirming: false,
  },

  observers: {
    show(v) {
      if (v && !this._opened) this.open();
      else if (!v && this._opened) this.close();
    },
  },

  lifetimes: {
    detached() {
      this._session = (this._session || 0) + 1;
    },
  },

  methods: {
    open() {
      const { latitude, longitude, scale } = this.data;
      const s = this.clampScale(scale);
      this._opened = true;
      // session 每次开关都换一个，关掉后迟到的 getCenterLocation 回调直接丢弃
      this._session = (this._session || 0) + 1;
      this._center = { latitude, longitude };
      this._scale = s;
      this.setData({
        boundLat: latitude,
        boundLng: longitude,
        boundScale: s,
        confirming: false,
        coordText: this.formatCoords(latitude, longitude, s),
      });
    },

    close() {
      this._opened = false;
      this._session = (this._session || 0) + 1;
      if (this.data.confirming) this.setData({ confirming: false });
    },

    clampScale(s) {
      const n = Number(s);
      if (!isFinite(n)) return 16;
      return Math.max(MIN_SCALE, Math.min(MAX_SCALE, n));
    },

    formatCoords(lat, lng, scale) {
      if (!isFinite(lat) || !isFinite(lng)) return "";
      return lat.toFixed(6) + ", " + lng.toFixed(6) + " | " + Math.round(scale) + "级";
    },

    mapContext() {
      return wx.createMapContext(MAP_ID, this);
    },

    getCenter() {
      return new Promise((resolve, reject) => {
        this.mapContext().getCenterLocation({ success: resolve, fail: reject });
      });
    },

    // 手势结束后只在实例上记中心，不回写绑定属性（见 data 注释）
    async onRegionChange(e) {
      if (e.type !== "end" || e.causedBy === "update") return;
      const session = this._session;
      const detail = e.detail || {};
      let center = detail.centerLocation;
      if (!center) {
        // 部分基础库 regionchange 不带 centerLocation，退回主动读一次
        try {
          center = await this.getCenter();
        } catch (err) {
          return;
        }
        if (session !== this._session) return;
      }
      this._center = { latitude: center.latitude, longitude: center.longitude };
      if (detail.scale !== undefined) this._scale = detail.scale;
      const payload = { latitude: center.latitude, longitude: center.longitude, scale: this._scale };
      if (this.data.showCoords) {
        this.setData({ coordText: this.formatCoords(payload.latitude, payload.longitude, payload.scale) });
      }
      this.triggerEvent("change", payload);
    },

    // 缩放时把当前中心一起写回，地图不会跳回打开时的位置；读不到中心就不动
    async zoom(delta) {
      const session = this._session;
      let center;
      try {
        center = await this.getCenter();
      } catch (err) {
        return;
      }
      if (!this._opened || session !== this._session) return;
      const target = this.clampScale(Math.round(this._scale || this.data.boundScale) + delta);
      this._scale = target;
      this._center = { latitude: center.latitude, longitude: center.longitude };
      // 手势缩放不回写绑定值，目标级别可能恰好等于绑定值；值不变 setData 不会通知地图，微调一点让它生效
      const bound = Math.abs(target - this.data.boundScale) < 0.0005 ? target + 0.001 : target;
      this.setData({
        boundLat: center.latitude,
        boundLng: center.longitude,
        boundScale: bound,
        coordText: this.formatCoords(center.latitude, center.longitude, target),
      });
      this.triggerEvent("change", { latitude: center.latitude, longitude: center.longitude, scale: target });
    },

    zoomIn() {
      this.zoom(1);
    },

    zoomOut() {
      this.zoom(-1);
    },

    async onConfirm() {
      if (!this._opened || this.data.confirming) return;
      const session = this._session;
      this.setData({ confirming: true });
      try {
        const center = await this.getCenter();
        if (session !== this._session) return;
        this.triggerEvent("confirm", {
          latitude: center.latitude,
          longitude: center.longitude,
          scale: Math.round(this._scale || this.data.boundScale),
        });
      } catch (err) {
        console.warn("[mapPicker] - 读取地图中心失败:", err);
        if (session === this._session) wx.showToast({ title: "无法读取地图位置，请重试", icon: "none" });
      } finally {
        if (session === this._session) this.setData({ confirming: false });
      }
    },

    onCancel() {
      this.triggerEvent("cancel");
    },

    onExtra() {
      this.triggerEvent("extra");
    },
  },
});
