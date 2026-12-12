import { getCatItemMulti } from "../../utils/cat";
import { signCosUrl } from "../../utils/common";
import config from "../../config";

const app = getApp();

// 8 行，按 4 行一个循环做三档行高：hero / tall / wide / tall
const ROWS = 8;
// 每行取多少张（复制一份后节点数翻倍）
// PER_ROW 直接决定常驻 <image> 节点数：8 行 × (PER_ROW×2) 张。
// 从 12 降到 8，墙的节点数从 192 降到 128（-33%），低端机掉帧明显缓解；
// 因为拼了一份副本做无缝循环，PER_ROW 只影响“循环前展示多少张不同照片”，
// 不影响铺满屏幕，观感几乎不变。
const PER_ROW = 8;
// 首屏最多拉多少张照片用于铺墙
const FETCH_LIMIT = 60;

// 行高与格宽三档：hero 行最高，wide 次之，tall 最矮。
// 三档拉开才有节奏，四行等高会像四根带子。格宽由 wxss 的 .cell--* 决定。
const LEVELS = [
  { level: 'hero', grow: 200 },
  { level: 'tall', grow: 108 },
  { level: 'wide', grow: 150 },
  { level: 'tall', grow: 108 },
];
// 每行漂流时长各不相同：同一速度会像一整块在平移，不像各自漂流
const DURS = [58, 42, 52, 46, 62, 40, 56, 44];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

// 把猫档案压成浮层要展示的几行字；状态胶囊由 wxml 里的 catStatus.wxs 统一产出
function buildBrief(cat, cat_id) {
  if (!cat) {
    return { cat: null, cat_id: cat_id || '', name: '', where: '', colour: '', gender: '', score: '0.0', photos: 0 };
  }
  return {
    cat,
    cat_id: cat_id || cat._id || '',
    name: cat.name || '',
    where: cat.area ? cat.campus + ' ' + cat.area : (cat.campus || ''),
    colour: cat.colour || '',
    gender: cat.gender || '',
    score: (cat.rating && cat.rating.avgScoreDisp) || '0.0',
    photos: cat.photo_count_total || 0,
  };
}

Page({
  jsData: {
    pool: [],
    briefMap: {},
  },
  data: {
    loading: true,
    rows: [],
    total: 0,
    text_cfg: config.text,
    adopt_desc: config.cat_status_adopt,
    viewer: { show: false, url: '', brief: null },
  },
  onLoad: function () {
    this.load();
  },
  onShareAppMessage: function () {
    const first = (this.jsData.pool[0] || {});
    return {
      title: this.data.total ? config.text.app_name + ' · 猫图 ' + this.data.total + ' 张' : config.text.app_name + ' · 猫图',
      path: '/pages/gallery/gallery',
      ...(first.thumb ? { imageUrl: first.thumb } : {})
    };
  },
  onShareTimeline: function () {
    const shared = this.onShareAppMessage();
    return {
      title: shared.title,
      query: '',
      ...(shared.imageUrl ? { imageUrl: shared.imageUrl } : {})
    };
  },

  load: async function () {
    this.setData({ loading: true });

    let photos = [];
    try {
      const { result } = await app.cloud.db.collection('photo').find(
        { verified: true },
        { sort: { mdate: -1 }, limit: FETCH_LIMIT }
      );
      photos = result || [];
    } catch (e) {
      console.warn('[gallery] 照片加载失败', e);
    }

    if (!photos.length) {
      this.setData({ loading: false, rows: [], total: 0 });
      return;
    }

    // 照片本身不带 cat 对象，按 cat_id 批量取一次猫档案（按 $in 分批 + 缓存）
    const catIds = [];
    for (const p of photos) {
      if (p.cat_id && catIds.indexOf(p.cat_id) < 0) catIds.push(p.cat_id);
    }
    const catMap = {};
    try {
      const cats = (await getCatItemMulti(catIds)) || [];
      catIds.forEach((id, i) => { if (cats[i]) catMap[id] = cats[i]; });
    } catch (e) {
      console.warn('[gallery] 猫档案加载失败', e);
    }

    let total = photos.length;
    try {
      const { result } = await app.cloud.db.collection('photo').count({ verified: true });
      if (typeof result === 'number') total = result;
    } catch (e) {
      // 计数失败不影响出图
    }

    // COS 公开读，signCosUrl 直接透传
    const pool = [];
    const briefMap = {};
    for (const p of photos) {
      const thumb = await signCosUrl(p.photo_compressed || p.photo_id);
      if (!thumb) continue;
      const cat = catMap[p.cat_id] || null;
      if (cat && !briefMap[p.cat_id]) {
        briefMap[p.cat_id] = buildBrief(cat, p.cat_id);
      }
      pool.push({
        thumb,
        full: (await signCosUrl(p.photo_id)) || thumb,
        cat_id: p.cat_id || '',
      });
    }

    // 一张图都签不出来时按空态处理，别让 HUD 显示「N 张」而墙上什么都没有
    if (!pool.length) {
      this.setData({ loading: false, rows: [], total: 0 });
      return;
    }

    // 顺序即 pool 的下标，行内只带下标，点开时按下标回取大图
    this.jsData.pool = shuffle(pool);
    this.jsData.briefMap = briefMap;
    this.buildRows(this.jsData.pool);
    this.setData({ loading: false, total });
  },

  // 铺成 8 行：每行取 PER_ROW 张再复制一份，靠 translateX(-50%) 无缝循环。
  // 大图地址留在 jsData，wxml 只拿 pool 下标，省掉几十条长 URL 的 setData 体积。
  buildRows: function (pool) {
    if (!pool || !pool.length) {
      this.setData({ rows: [] });
      return;
    }
    const rows = [];
    for (let r = 0; r < ROWS; r++) {
      const L = LEVELS[r % LEVELS.length];
      const base = [];
      for (let i = 0; i < PER_ROW; i++) {
        const idx = (r * PER_ROW + i) % pool.length;
        base.push({ thumb: pool[idx].thumb, i: idx });
      }
      // 副本：x + x，动画走 -50% 正好回到起点，看不出接缝
      const items = base
        .map((x, i) => ({ thumb: x.thumb, i: x.i, key: 'a' + r + '-' + i }))
        .concat(base.map((x, i) => ({ thumb: x.thumb, i: x.i, key: 'b' + r + '-' + i })));
      rows.push({
        id: r,
        level: L.level,
        grow: L.grow,
        duration: DURS[r % DURS.length],
        // wxml 取负后作为 animation-delay，让每一行开局就在不同位置
        delay: Math.round(((r * 7.3) % DURS[r % DURS.length]) * 10) / 10,
        items,
      });
    }
    this.setData({ rows });
  },

  // 换一批：重新洗牌铺墙，每次看到的墙都不一样
  reshuffle: function () {
    const pool = this.jsData.pool || [];
    if (pool.length < 2) {
      wx.showToast({ title: '照片还不够，等等再来', icon: 'none' });
      return;
    }
    this.jsData.pool = shuffle(pool);
    this.buildRows(this.jsData.pool);
  },

  preview: function (e) {
    const item = (this.jsData.pool || [])[Number(e.currentTarget.dataset.i)];
    if (!item || !item.full) return;
    const brief = (this.jsData.briefMap || {})[item.cat_id] || buildBrief(null, item.cat_id);
    this.setData({ viewer: { show: true, url: item.full, brief } });
  },

  closeViewer: function () {
    this.setData({ viewer: { show: false, url: '', brief: null } });
  },

  toCatDetail: function () {
    const cat_id = this.data.viewer.brief && this.data.viewer.brief.cat_id;
    if (!cat_id) return;
    this.closeViewer();
    wx.navigateTo({ url: '/pages/genealogy/detailCat/detailCat?cat_id=' + cat_id });
  },

  noop: function () { },
});
