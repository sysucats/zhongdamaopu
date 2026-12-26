const { randomBytes, randomUUID } = require('crypto');
const { getOss } = require('./config.js');
const isManager = require('./isManager.js');

const DOC_ID = 'share_covers';
const PREFIX = 'share-covers/';
const MAX_BYTES = 512 * 1024;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
// 封面按页面编号存：covers.<编号> = { key, name }。编号由扫描脚本生成（8 位十六进制），
// 页面挪目录时编号不变；name 记上传时的页面名称，页面没了以后管理页靠它认出是哪张。
const ID = /^(?:default|[0-9a-f]{8})$/;
const KEY = /^share-covers\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:png|jpg)$/;
const DEFAULT_ID = 'default';

function publicUrl({ endpoint, bucket }, key) {
  return `https://${bucket}.${endpoint}/${key}`;
}

// 全站默认封面没有路径可变，一直直接存对象键字符串：SDK 更新时会把对象拆成子字段，
// 原值是字符串时不能就地换成对象。
// 其余页面早期按路径存，值也是对象键字符串；管理页打开时会整体迁移成编号格式。
const keyOf = value => (typeof value === 'string' ? value : value?.key);
const isLegacy = ([route, value]) => route !== DEFAULT_ID && typeof value === 'string';

function pageName(name, fallback) {
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : fallback;
}

// 只在刚才读到的值仍在时才写，避免两位管理员同时改时拿错要删的旧图。
function unchanged(field, value) {
  if (!value) return { [field]: { $exists: false } };
  return typeof value === 'string' ? { [field]: value } : { [`${field}.key`]: value.key };
}

async function writeCover(collection, id, value) {
  const query = { _id: DOC_ID };
  const field = `covers.${id}`;
  const { result } = await collection.findOne(query);
  const previous = result?.covers?.[id];
  if (!value && !previous) return;

  if (!result) {
    try {
      await collection.insertOne({ ...query, covers: { [id]: value } });
      return;
    } catch (error) {
      // 若另一位管理员已创建文档，只允许补写仍为空的页面。
      if (!(await collection.findOne(query)).result) throw error;
    }
  }

  const update = value ? { $set: { [field]: value } } : { $unset: { [field]: '' } };
  const { matchedCount } = await collection.updateOne({ ...query, ...unchanged(field, previous) }, update);
  if (!matchedCount) throw new Error('封面已被修改，请刷新后重试');
  return keyOf(previous);
}

async function deleteIfUnused(collection, cos, bucket, key) {
  if (!key || !KEY.test(key)) return;
  try {
    // 页面可能共用同一张图；写库超时也可能已经提交，删除前重新确认。
    const { result } = await collection.findOne({ _id: DOC_ID });
    if (Object.values(result?.covers || {}).map(keyOf).includes(key)) return;
    await cos.deleteObject({ ...bucket, Key: key });
  } catch (error) {
    console.error('[shareCover] 清理失败', key, error.message);
  }
}

// 旧格式整体换成编号：页面还在的按管理页传来的「路径 → 编号」对应，页面已经没了的发一个新编号，
// 在管理页「失效的封面」里由管理员重新关联或删除。
async function migrate(collection, pages) {
  const query = { _id: DOC_ID };
  const { result } = await collection.findOne(query);
  const covers = result?.covers || {};
  const legacy = Object.entries(covers).filter(isLegacy);
  if (!legacy.length) return [];

  const filter = { ...query };
  const set = {};
  const unset = {};
  const dropped = [];
  for (const [route, key] of legacy) {
    filter[`covers.${route}`] = key;
    unset[`covers.${route}`] = '';
    const target = pages?.[route];
    let id = target && ID.test(target.id) && target.id !== DEFAULT_ID ? target.id : null;
    if (!KEY.test(key) || (id && covers[id])) {
      // 坏数据，或这个页面已经按新格式设过封面：旧的这张作废
      dropped.push(key);
      continue;
    }
    while (!id || set[`covers.${id}`] || covers[id]) id = randomBytes(4).toString('hex');
    set[`covers.${id}`] = { key, name: pageName(target?.name, route) };
  }
  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  // 另一位管理员同时迁移完了也没关系，matchedCount 为 0 就当已经迁移过
  await collection.updateOne(filter, update);
  return dropped;
}

// 把一张封面挪到另一个页面（失效的封面重新关联）。目标页原来的封面被替换。
async function move(collection, from, to, name) {
  const query = { _id: DOC_ID };
  const { result } = await collection.findOne(query);
  const source = result?.covers?.[from];
  const target = result?.covers?.[to];
  if (!source?.key) throw new Error('封面已被修改，请刷新后重试');
  const { matchedCount } = await collection.updateOne(
    { ...query, ...unchanged(`covers.${from}`, source), ...unchanged(`covers.${to}`, target) },
    { $set: { [`covers.${to}`]: { key: source.key, name } }, $unset: { [`covers.${from}`]: '' } }
  );
  if (!matchedCount) throw new Error('封面已被修改，请刷新后重试');
  return { key: source.key, replaced: target?.key };
}

async function handle(ctx) {
  const { op, id, to, name, pages, image } = ctx.args;
  const collection = ctx.cloud.db.collection('setting');
  if (op === 'get') {
    const { result } = await collection.findOne({ _id: DOC_ID });
    const entries = Object.entries(result?.covers || {});
    const covers = {};
    const names = {};
    // legacy 非空时管理页会发起迁移。迁移前旧格式照原样按路径返回，已上线的旧版本还能取到；
    // 迁移后旧条目就没了，这段兼容自然失效，不用回头删。
    const legacy = entries.filter(isLegacy).map(([route]) => route);
    if (entries.length) {
      const oss = getOss();
      for (const [page, value] of entries) {
        if (typeof value === 'string') {
          if (KEY.test(value)) covers[page] = publicUrl(oss, value);
        } else if (ID.test(page) && KEY.test(value?.key)) {
          covers[page] = publicUrl(oss, value.key);
          if (value.name) names[page] = value.name;
        }
      }
    }
    return { ok: true, covers, names, legacy };
  }

  if (!ctx.openid || !await isManager({ ...ctx, args: { openid: ctx.openid, req: 99 } })) {
    return { ok: false, errMsg: '仅超级管理员可以修改分享封面' };
  }
  if (!['reset', 'upload', 'move', 'migrate'].includes(op)) return { ok: false, errMsg: '操作无效' };
  if (op !== 'migrate' && (typeof id !== 'string' || !ID.test(id))) {
    return { ok: false, errMsg: '页面编号无效' };
  }
  if (op === 'move' && (typeof to !== 'string' || !ID.test(to) || to === id || id === DEFAULT_ID || to === DEFAULT_ID)) {
    return { ok: false, errMsg: '目标页面无效' };
  }

  let body, png;
  if (op === 'upload') {
    if (typeof image !== 'string' || image.length > Math.ceil(MAX_BYTES / 3) * 4) {
      return { ok: false, errMsg: '请选择 512 KB 以内的图片' };
    }
    body = Buffer.from(image, 'base64');
    if (body.length > MAX_BYTES) return { ok: false, errMsg: '请选择 512 KB 以内的图片' };
    png = body.subarray(0, 8).equals(PNG_SIGNATURE);
    const jpg = body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    if (!png && !jpg) return { ok: false, errMsg: '请选择 PNG 或 JPG 图片' };
  }

  const oss = getOss();
  const COS = require('cos-nodejs-sdk-v5');
  const cos = new COS({ SecretId: oss.secretId, SecretKey: oss.secretKey });
  const bucket = { Bucket: oss.bucket, Region: oss.region };
  if (op === 'migrate') {
    const dropped = await migrate(collection, pages && typeof pages === 'object' ? pages : {});
    for (const key of dropped) await deleteIfUnused(collection, cos, bucket, key);
    return { ok: true };
  }
  if (op === 'reset') {
    const previous = await writeCover(collection, id);
    await deleteIfUnused(collection, cos, bucket, previous);
    return { ok: true };
  }
  if (op === 'move') {
    const { key, replaced } = await move(collection, id, to, pageName(name, to));
    await deleteIfUnused(collection, cos, bucket, replaced);
    return { ok: true, url: publicUrl(oss, key) };
  }

  const key = `${PREFIX}${randomUUID()}.${png ? 'png' : 'jpg'}`;
  const url = publicUrl(oss, key);
  // 保存前失败则回收新图，保存成功后才回收旧图。
  let unused = key;
  try {
    await cos.putObject({
      ...bucket,
      Key: key,
      Body: body,
      ContentType: png ? 'image/png' : 'image/jpeg',
      ACL: 'public-read',
    });
    // 分享卡片由微信直接拉图，必须确认匿名可读；超时或网络错误同样按不可读处理。
    const readable = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
      .then(response => response.ok, () => false);
    if (!readable) return { ok: false, errMsg: '封面上传后无法公开访问，请检查存储桶权限' };
    unused = await writeCover(collection, id, id === DEFAULT_ID ? key : { key, name: pageName(name, id) });
    return { ok: true, url };
  } finally {
    await deleteIfUnused(collection, cos, bucket, unused);
  }
}

// 并发修改等异常转成提示返回，管理页能直接显示原因。
module.exports = async (ctx) => {
  try {
    return await handle(ctx);
  } catch (error) {
    console.error('[shareCover]', error);
    return { ok: false, errMsg: error?.message || '操作失败，请重试' };
  }
};

module.exports.DOC_ID = DOC_ID;
module.exports.PREFIX = PREFIX;
