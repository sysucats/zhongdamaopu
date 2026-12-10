// 猜猜我是谁：题库工具
// 只读 cat / photo 两个集合，走云函数 dbOp 代理；图片签名沿用 signCosUrl。
import { shuffle } from "./utils";
import { signCosUrl } from "./common";

const CAT_LIMIT = 200;
const PHOTO_CHUNK = 40;
const PHOTO_LIMIT = 1000;

// 拼图专用：本地排除名单，避免同一台设备反复抽到构图不好的照片
const PUZZLE_BAD_KEY = 'catPuzzleExcludedPhotos';

let poolCache = null;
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
  const { result: cats } = await app.cloud.db.collection('cat').find(
    { deleted: { $ne: 1 } },
    { projection: { _id: 1, name: 1, nickname: 1, to_star: 1, missing: 1 }, limit: CAT_LIMIT }
  );

  // 同名猫只留一只，否则选项里会出现两个一样的名字
  const byName = new Map();
  (cats || []).forEach(cat => {
    const name = catName(cat);
    if (name && !byName.has(name)) byName.set(name, cat);
  });
  return Array.from(byName.values());
}

// 分批查已审核照片。bestOnly=true 时只取精选封面照（拼图用），
// 否则按 best 优先、时间次之，给猜题兜底。
async function loadPhotos(named, bestOnly) {
  const app = getApp();
  const photoMap = new Map();

  for (let i = 0; i < named.length; i += PHOTO_CHUNK) {
    const ids = named.slice(i, i + PHOTO_CHUNK).map(cat => cat._id);
    const query = { cat_id: { $in: ids }, verified: true };
    if (bestOnly) query.best = true;
    const { result: photos } = await app.cloud.db.collection('photo').find(query, {
      projection: { cat_id: 1, photo_compressed: 1, photo_id: 1, best: 1, mdate: 1 },
      sort: bestOnly ? { mdate: -1 } : { best: -1, mdate: -1 },
      limit: PHOTO_LIMIT,
    });
    (photos || []).forEach(photo => {
      if (photoMap.has(photo.cat_id)) return;
      const path = photo.photo_compressed || photo.photo_id;
      if (path) photoMap.set(photo.cat_id, path);
    });
  }
  return photoMap;
}

async function loadPool() {
  const named = await loadNamedCats();
  if (!named.length) return [];
  const photoMap = await loadPhotos(named, false);
  return named.reduce((pool, cat) => {
    const path = photoMap.get(cat._id);
    if (path) pool.push({
      catId: cat._id,
      name: catName(cat),
      photoPath: path,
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
  const photoMap = await loadPhotos(named, true);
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

async function getPool(force) {
  if (!force && poolCache && poolCache.length >= 4) return poolCache;
  poolCache = await loadPool();
  return poolCache;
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

// 揭晓答案后，对已去喵星 / 失踪的猫说一句温柔的话。每次随机换一句。
const STAR_NOTES = [
  '它先一步去了喵星。谢谢你还能认出它——被好好记得的猫，从来不曾真正离开。',
  '它离开校园了。愿那边的阳光很暖，小鱼干管够，还有晒不完的纸箱。',
  '它去喵星了。你认出它的这一刻，它就像又回来了一小会儿。',
];
const MISSING_NOTES = [
  '它已经很久没出现了。如果你在校园的角落遇见它，请告诉猫友社区一声——也许它正等着有人接它回家。',
  '它大概是去远方探险了吧。愿你下次路过操场时，还能看见那双熟悉的眼睛。',
  '我们还在等它回家。如果看到它，麻烦在猫友社区留个消息，让这份惦记有个着落。',
];

function memoryNote(item) {
  if (!item) return null;
  const star = !!item.toStar;
  const lines = star ? STAR_NOTES : (item.missing ? MISSING_NOTES : null);
  if (!lines) return null;
  return {
    kind: star ? 'star' : 'missing',
    title: star ? '它已去往喵星 · 我们记得它' : '它还没回家 · 如果你见过它',
    text: lines[Math.floor(Math.random() * lines.length)],
    footer: star ? '愿它在喵星安好' : '期待它平安归来',
  };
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
