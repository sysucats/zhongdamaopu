// 放置与cat对象有关的函数
import { randomInt } from "./utils";
import { signCosUrl } from "./common";
import { getCacheItem, setCacheItem, getCacheDate, setCacheDate, cacheTime } from "./cache";
const app = getApp();

// 获取猫猫的封面图（支持单猫与多猫）
async function getAvatar(ids, options) {
  const isMulti = Array.isArray(ids);
  const cat_ids = isMulti ? ids : [ids];

  if (cat_ids.length === 0) {
    return isMulti ? [] : undefined;
  }

  // 统一返回格式为 Map
  const resultMap = new Map();
  const missing = [];

  // 查缓存
  for (const id of cat_ids) {
    const cacheKey = `cat-avatar-${id}`;
    const cacheItem = getCacheItem(cacheKey);
    if (cacheItem) {
      resultMap.set(id, cacheItem);
    } else {
      missing.push(id);
    }
  }

  if (missing.length > 0) {
    // 先获取精选照片
    const bestMap = await getBestPhoto(missing);
    let latestMap = new Map();

    // 如需兜底，再仅对缺少精选的猫获取最新照片
    if (!options?.bestOnly) {
      const needLatest = missing.filter(id => !bestMap.has(id));
      if (needLatest.length > 0) {
        latestMap = await getLatestPhoto(needLatest);
      }
    }

    // 合并与签名
    for (const id of missing) {
      const photo = bestMap.get(id) || latestMap.get(id);
      if (photo) {
        const signed = await signPhotoUrls(photo);
        resultMap.set(id, signed);
        setCacheItem(`cat-avatar-${id}`, signed, cacheTime.catAvatar);
      } else {
        resultMap.set(id, undefined);
      }
    }
  }
  
  // 按输入格式返回
  if (isMulti) {
    return ids.map(id => resultMap.get(id));
  } else {
    return resultMap.get(ids);
  }
}

// 头像只用到这几个字段，其余字段不必查回来（photographer 和 _openid 用来署名）
const AVATAR_PHOTO_PROJECTION = { _id: 1, cat_id: 1, photo_id: 1, photo_compressed: 1, photographer: 1, _openid: 1 };
// 一只猫最多从这么多张精选里随机挑
const BEST_PHOTO_POOL = 100;

// 逐只猫各查一次，再按猫汇总成 Map（没查到的猫不放进 Map）。
// 不能把多只猫用 $in 合成一个查询：不写 limit 时只回 100 条，
// 照片多的猫会把名额占满，排在后面的猫一张都拿不到。
// 同一轮发出的查询会被 utils/cloud/db.js 合并成一次云函数调用，不会多打网络。
async function photoPerCat(ids, pick) {
  const cat_ids = Array.isArray(ids) ? ids : [ids];
  const photoMap = new Map();
  // 单只猫查失败只影响它自己（拿不到不写缓存，下次再查），不连累同批其他猫
  const photos = await Promise.all(cat_ids.map(cat_id => pick(cat_id).catch(err => {
    console.warn('[getAvatar] 读取照片失败', cat_id, err);
    return null;
  })));
  cat_ids.forEach((cat_id, i) => {
    if (photos[i]) {
      photoMap.set(cat_id, photos[i]);
    }
  });
  return Array.isArray(ids) ? photoMap : (photoMap.get(ids) || null);
}

// 辅助函数：获取精选照片（支持多猫），每只猫从自己的精选里随机挑一张
async function getBestPhoto(ids) {
  return photoPerCat(ids, async (cat_id) => {
    const { result: photos } = await app.cloud.db.collection('photo').find(
      { cat_id, verified: true, best: true },
      { projection: AVATAR_PHOTO_PROJECTION, limit: BEST_PHOTO_POOL }
    );
    if (!Array.isArray(photos) || photos.length === 0) {
      return null;
    }
    // randomInt 不含上界，传 length 才能选到最后一张
    return photos[randomInt(0, photos.length)];
  });
}

// 辅助函数：获取最新照片（支持多猫），每只猫取 mdate 最新的一张
async function getLatestPhoto(ids) {
  return photoPerCat(ids, async (cat_id) => {
    const { result: photos } = await app.cloud.db.collection('photo').find(
      { cat_id, verified: true },
      { projection: AVATAR_PHOTO_PROJECTION, sort: { mdate: -1 }, limit: 1 }
    );
    return (Array.isArray(photos) && photos[0]) || null;
  });
}

// 仅签名头像必要字段
async function signPhotoUrls(photo) {
  if (!photo) return photo;
  try {
    const signedPhoto = { ...photo };
    const urlToSign = signedPhoto.photo_compressed || signedPhoto.photo_id;
    if (urlToSign) {
      const signedUrl = await signCosUrl(urlToSign);
      if (signedPhoto.photo_compressed) {
        signedPhoto.photo_compressed = signedUrl;
      } else {
        signedPhoto.photo_id = signedUrl;
      }
    }
    
    return signedPhoto;
  } catch (error) {
    console.error("签名照片URL失败:", error);
    return photo; // 返回原始照片
  }
}

// 消除“有新相片”提示
function getVisitedDate(cat_id) {
  const key = "visit-cat-" + cat_id;
  return getCacheDate(key);
}
function setVisitedDate(cat_id) {
  const key = "visit-cat-" + cat_id;
  setCacheDate(key);
  return;
}

// 获取猫猫信息
async function getCatItem(cat_id, options) {
  if (!cat_id) {
    return undefined;
  }
  var cacheKey = `cat-item-${cat_id}`;
  var cacheItem = getCacheItem(cacheKey, options);
  if (cacheItem) {
    return cacheItem;
  }

  const { result } = await app.cloud.db.collection('cat').findOne({ _id: cat_id, deleted: { $ne: 1 } });
  cacheItem = result
  setCacheItem(cacheKey, cacheItem, cacheTime.catItem);
  return cacheItem;
}

// 获取多个猫猫信息
async function getCatItemMulti(cat_ids, options) {
  if (!cat_ids) {
    return undefined;
  }
  var res = {};
  var not_found = [];
  for (var cat_id of cat_ids) {
    var cacheKey = `cat-item-${cat_id}`;
    var cacheItem = getCacheItem(cacheKey, options);
    if (cacheItem) {
      res[cat_id] = cacheItem;
      continue;
    }
    not_found.push(cat_id);
  }

  // 请求没有的
  if (not_found.length > 0) {
    let db_query = [];
    for (let i = 0; i < not_found.length; i += 100) {
      const { result: db_res } = await app.cloud.db.collection('cat').find({ _id: { $in: not_found }, deleted: { $ne: 1 } }, { skip: i });
      db_query.push(db_res)
    }

    let db_res = [];
    for (const res of (await Promise.all(db_query))) {
      db_res = db_res.concat(res);
    }
    console.log("db_res", db_res);
    for (var c of db_res) {
      var cacheKey = `cat-item-${c._id}`;
      setCacheItem(cacheKey, c, cacheTime.catItem);
      res[c._id] = c;
    }
  }
  return cat_ids.map(x => res[x]);
}

// 公告等处展示一只猫用的精简信息：名字、头像（精选照片）、首字（没有头像时显示）
function toCatBrief(cat, avatar) {
  if (!cat || !cat._id) {
    return null;
  }
  const name = cat.name || "";
  return {
    _id: cat._id,
    name,
    avatar: avatar ? (avatar.photo_compressed || avatar.photo_id || "") : "",
    initial: name ? String(name).slice(0, 1) : "",
  };
}

// 一条公告最多关联几只猫
const MAX_NEWS_CATS = 9;

// 公告等记录关联的猫：新数据存 cat_ids 数组，老数据只有单个 cat_id。
// 新版本写库时 cat_id 总等于 cat_ids[0]；两者对不上说明被老版本小程序改过（它只改 cat_id），以 cat_id 为准
function catIdsOf(item) {
  if (!item) {
    return [];
  }
  if (Array.isArray(item.cat_ids) && item.cat_ids.length && item.cat_ids[0] === item.cat_id) {
    return item.cat_ids.filter(Boolean);
  }
  return item.cat_id ? [item.cat_id] : [];
}

// 批量取猫的精简信息，返回 { [cat_id]: brief }，猫已删除的不在结果里。
// 关联猫只是附加信息，读取失败时返回空对象，调用方照常显示
async function getCatBrief(ids) {
  const unique = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))];
  if (!unique.length) {
    return {};
  }
  try {
    const [cats, avatars] = await Promise.all([getCatItemMulti(unique), getAvatar(unique)]);
    const map = {};
    unique.forEach((id, i) => {
      const brief = toCatBrief(cats && cats[i], avatars && avatars[i]);
      if (brief) {
        map[id] = brief;
      }
    });
    return map;
  } catch (err) {
    console.warn("[getCatBrief] 读取猫猫信息失败", err);
    return {};
  }
}

export {
  getAvatar,
  getVisitedDate,
  setVisitedDate,
  getCatItem,
  getCatItemMulti,
  getCatBrief,
  toCatBrief,
  catIdsOf,
  MAX_NEWS_CATS,
  signPhotoUrls
}
