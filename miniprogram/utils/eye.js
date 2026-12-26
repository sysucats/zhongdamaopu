import { signCosUrl } from './common';
import { shuffle } from './utils';

const signed = new Map();
const PAGE = 500;

function validPath(row) {
  const a = row && row.photo_compressed;
  const b = row && row.photo_id;
  const path = a && a !== 'deleted' ? a : (b && b !== 'deleted' ? b : '');
  return typeof path === 'string' ? path : '';
}

async function loadEyePool() {
  const app = getApp();
  if (!app || !app.cloud) throw new Error('云服务尚未初始化');
  const cats = [];
  for (let skip = 0; skip < 5000; skip += PAGE) {
    const res = await app.cloud.db.collection('cat').find(
      { deleted: { $ne: 1 } },
      { projection: { _id: 1, colour: 1, color: 1, campus: 1 }, limit: PAGE, skip }
    );
    const rows = (res && res.result) || [];
    cats.push(...rows);
    if (rows.length < PAGE) break;
  }
  const byId = new Map(cats.map(c => [String(c._id), c]));
  const photosByCat = new Map();
  for (let skip = 0; skip < 10000; skip += PAGE) {
    const res = await app.cloud.db.collection('photo').find(
      { verified: true },
      { projection: { _id: 1, cat_id: 1, photo_compressed: 1, photo_id: 1 }, limit: PAGE, skip }
    );
    const rows = (res && res.result) || [];
    rows.forEach(row => {
      const catId = String(row.cat_id || '');
      if (!byId.has(catId)) return;
      const path = validPath(row);
      if (!path) return;
      const key = `${catId}|${path}`;
      const list = photosByCat.get(catId) || [];
      if (!list.some(p => p.key === key)) list.push({ key, path });
      photosByCat.set(catId, list);
    });
    if (rows.length < PAGE) break;
  }
  return cats.map(cat => {
    const id = String(cat._id);
    const photos = photosByCat.get(id) || [];
    return {
      catId: id,
      colour: String(cat.colour || cat.color || '').trim(),
      campus: cat.campus || '',
      photos,
    };
  }).filter(item => item.photos.length >= 2);
}

let cache = null;
let loading = null;
async function getEyePool(force) {
  if (!force && cache) return cache;
  if (!force && loading) return loading;
  loading = loadEyePool().then(v => { cache = v; loading = null; return v; }).catch(e => { loading = null; throw e; });
  return loading;
}

function choose(list) { return list[Math.floor(Math.random() * list.length)]; }
function photoFor(cat, used) {
  const pool = (cat.photos || []).filter(p => !used || !used.has(p.key));
  return choose(pool.length ? pool : cat.photos);
}

function makeEyeQuestion(pool, colourMode, recent) {
  if (!Array.isArray(pool) || pool.length < 4) return null;
  // 优先同花色：该花色至少 4 只猫才凑得齐 1 只目标 + 3 个干扰项；没有这样的花色就整体随机
  const colourEligible = colourMode
    ? pool.filter(c => c.colour && pool.filter(x => x.colour === c.colour).length >= 4)
    : [];
  const sameColour = colourEligible.length > 0;
  const eligible = sameColour ? colourEligible : pool;
  const recentSet = new Set(recent || []);
  const available = eligible.filter(c => !recentSet.has(c.catId));
  const answer = choose(available.length ? available : eligible);
  const group = (sameColour ? pool.filter(c => c.colour === answer.colour) : pool)
    .filter(c => c.catId !== answer.catId);
  if (group.length < 3) return null;
  const used = new Set();
  const observe = photoFor(answer, used); used.add(observe.key);
  const correct = photoFor(answer, used); used.add(correct.key);
  const distractors = shuffle(group).slice(0, 3).map(cat => { const photo = photoFor(cat, used); used.add(photo.key); return { cat, photo }; });
  const options = shuffle([{ cat: answer, photo: correct, correct: true }, ...distractors]).map((item, index) => ({
    key: String.fromCharCode(65 + index), catId: item.cat.catId, path: item.photo.path, correct: !!item.correct,
  }));
  return { answerId: answer.catId, observePath: observe.path, options };
}

async function signEyePhoto(path, force) {
  if (!path) return '';
  if (!force && signed.has(path)) return signed.get(path);
  const url = await signCosUrl(path);
  signed.set(path, url);
  return url;
}
function resetEyeSignCache() { signed.clear(); }
export { getEyePool, makeEyeQuestion, signEyePhoto, resetEyeSignCache };

