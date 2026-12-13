// 猜猜我是谁：题库工具
// 只读 cat / photo 两个集合，走云函数 dbOp 代理；图片签名沿用 signCosUrl。
import { shuffle } from "./utils";
import { signCosUrl } from "./common";

// 题库要把全部猫拉回来：单次 find 有上限，所以分页取。
// 早先写死 200 只，全库 1028 只时只有前 200 只进题库，
// 深圳校区这类排在后面的整块进不来（200 只只剩 6 只）。
const CAT_PAGE = 1000;
const CAT_MAX = 5000;
const PHOTO_PAGE = 1000;
const PHOTO_MAX = 5000;

// 拼图专用：本地排除名单，避免同一台设备反复抽到构图不好的照片
const PUZZLE_BAD_KEY = 'catPuzzleExcludedPhotos';

let poolCache = null;
let poolLoading = null;
let puzzlePoolCache = null;
const signedCache = new Map();

// 猫猫档案里 nickname 可能是数组、逗号串或空；出题统一用 name，缺失时才退回昵称
function catName(cat) {
  if (!cat) return '';
  const name = typeof cat.name === 'string' ? cat.name.trim() : '';
  if (name) return name;
  const nick = cat.nickname;
  if (typeof nick === 'string') return nick.split(/[、,，]/)[0].trim();
  if (Array.isArray(nick) && nick.length) return String(nick[0]).trim();
  return '';
}

async function loadNamedCats() {
  const app = getApp();
  if (!app || !app.cloud) throw new Error('云服务尚未初始化');

  // 去喵星的猫也留在题库里：它们偶尔出现时，会在揭晓答案后附一段纪念的话。
  // 拼图池会在 loadPuzzlePool 里单独过滤掉它们。
  const cats = [];
  for (let skip = 0; skip < CAT_MAX; skip += CAT_PAGE) {
    const { result } = await app.cloud.db.collection('cat').find(
      { deleted: { $ne: 1 } },
      {
        projection: { _id: 1, name: 1, nickname: 1, to_star: 1, missing: 1, campus: 1 },
        limit: CAT_PAGE,
        skip,
      }
    );
    const page = result || [];
    cats.push(...page);
    if (page.length < CAT_PAGE) break;
  }

  // 同名猫只留一只，否则选项里会出现两个一样的名字
  const byName = new Map();
  cats.forEach(cat => {
    const name = catName(cat);
    if (name && !byName.has(name)) byName.set(name, cat);
  });
  return Array.from(byName.values());
}

// 每只猫取一张能用的照片。用一次聚合在服务端按 cat_id 归并（精选优先、时间次之），
// 比按 40 只猫一批 $in 查询省掉十几二十次网络往返。
async function loadPhotos(bestOnly) {
  const app = getApp();
  const photoMap = new Map();
  const match = bestOnly ? { verified: true, best: true } : { verified: true };
  const head = [
    { $match: match },
    // 选出「最好的一张」：精选优先，其次最新。photo 的 _id 是定长十六进制串，
    // 字符序就是写入序，所以按 _id 倒序等于按时间倒序，且能落进索引。
    { $sort: { best: -1, _id: -1 } },
    {
      $group: {
        _id: '$cat_id',
        compressed: { $first: '$photo_compressed' },
        photoId: { $first: '$photo_id' },
      },
    },
  ];

  for (let skip = 0; skip < PHOTO_MAX; skip += PHOTO_PAGE) {
    const { result } = await app.cloud.db.collection('photo').aggregate(
      head.concat([{ $skip: skip }, { $limit: PHOTO_PAGE }])
    );
    const rows = result || [];
    rows.forEach(row => {
      // 删掉的照片在这里是字符串 deleted，不能当路径用
      const compressed = row.compressed === 'deleted' ? '' : (row.compressed || '');
      const photoId = row.photoId === 'deleted' ? '' : (row.photoId || '');
      const path = compressed || photoId;
      if (path) photoMap.set(row._id, path);
    });
    if (rows.length < PHOTO_PAGE) break;
  }
  return photoMap;
}

async function loadPool() {
  const named = await loadNamedCats();
  if (!named.length) return [];
  const photoMap = await loadPhotos(false);
  return named.reduce((pool, cat) => {
    const path = photoMap.get(cat._id);
    if (path) pool.push({
      catId: cat._id,
      name: catName(cat),
      photoPath: path,
      campus: cat.campus || '',
      toStar: !!cat.to_star,
      missing: !!cat.missing,
    });
    return pool;
  }, []);
}

function getExcludedPuzzlePhotos() {
  try {
    const value = wx.getStorageSync(PUZZLE_BAD_KEY);
    return Array.isArray(value) ? value : [];
  } catch (e) {
    return [];
  }
}

// 拼图题库：只用 best 精选封面照，构图更稳；本机标为“不适合”的照片直接跳过。
async function loadPuzzlePool() {
  const named = await loadNamedCats();
  if (!named.length) return [];
  const photoMap = await loadPhotos(true);
  const excluded = getExcludedPuzzlePhotos();
  return named.reduce((pool, cat) => {
    const path = photoMap.get(cat._id);
    // 拼图只用在册猫的照片，纪念性质的题目不进拼图
    if (path && !cat.to_star && excluded.indexOf(path) < 0) {
      pool.push({ catId: cat._id, name: catName(cat), photoPath: path });
    }
    return pool;
  }, []);
}

// 开始页会预热题库，用户可能同时点开始：并发的请求共用同一次加载
async function getPool(force) {
  if (!force && poolCache && poolCache.length >= 4) return poolCache;
  if (!force && poolLoading) return poolLoading;
  poolLoading = loadPool()
    .then(list => { poolCache = list; poolLoading = null; return list; })
    .catch(err => { poolLoading = null; throw err; });
  return poolLoading;
}

async function getPuzzlePool(force) {
  if (!force && puzzlePoolCache && puzzlePoolCache.length >= 4) return puzzlePoolCache;
  puzzlePoolCache = await loadPuzzlePool();
  return puzzlePoolCache;
}

// 把当前照片加入本机排除名单，下次起不再抽到；返回是否真的新增
function excludePuzzlePhoto(path) {
  if (!path) return false;
  try {
    const list = getExcludedPuzzlePhotos();
    if (list.indexOf(path) >= 0) return false;
    list.push(path);
    wx.setStorageSync(PUZZLE_BAD_KEY, list);
    puzzlePoolCache = null;
    return true;
  } catch (e) {
    console.warn('[guess] 保存拼图排除照片失败', e);
    return false;
  }
}

// 一题 = 1 张照片 + 4 个名字。recentNames 用来尽量避开刚出过的猫。
function makeQuestion(pool, recentNames) {
  if (!Array.isArray(pool) || pool.length < 4) return null;
  const recent = recentNames || [];
  let candidates = pool.filter(item => recent.indexOf(item.name) === -1);
  if (candidates.length < 1) candidates = pool;

  const answer = candidates[Math.floor(Math.random() * candidates.length)];
  const others = shuffle(pool.filter(item => item.name !== answer.name)).slice(0, 3);
  if (others.length < 3) return null;

  const options = shuffle([answer].concat(others)).map((item, index) => ({
    key: String.fromCharCode(65 + index),
    name: item.name,
    catId: item.catId,
    correct: item.name === answer.name,
  }));

  return { answer, options, photoPath: answer.photoPath };
}

// 揭晓答案后，在照片上浮一句短标签，不去挤答题区。
function memoryNote(item) {
  if (!item) return null;
  if (item.toStar) return { kind: 'star', label: '已经去喵星了，记住它' };
  if (item.missing) return { kind: 'missing', label: '它还没回家，如果你见过它' };
  return null;
}

// 签名是本地 SDK 计算，没有网络往返；按原始路径缓存，重开一局时按 force 重签
async function signPhoto(path, force) {
  if (!path) return '';
  if (!force && signedCache.has(path)) return signedCache.get(path);
  const url = await signCosUrl(path);
  signedCache.set(path, url);
  return url;
}

function resetSignCache() {
  signedCache.clear();
}

export { catName, getPool, getPuzzlePool, excludePuzzlePhoto, makeQuestion, memoryNote, signPhoto, resetSignCache };
