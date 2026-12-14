const { randomUUID } = require('crypto');
const { getOss } = require('./config.js');
const isManager = require('./isManager.js');

const DOC_ID = 'share_covers';
const PREFIX = 'share-covers/';
const MAX_BYTES = 512 * 1024;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const ROUTE = /^(?:default|pages(?:\/[A-Za-z0-9_-]+){2,8})$/;

function publicUrl({ endpoint, bucket }, key) {
  return `https://${bucket}.${endpoint}/${key}`;
}

async function writeCover(collection, route, key) {
  const query = { _id: DOC_ID };
  const field = `covers.${route}`;
  const { result } = await collection.findOne(query);
  const previous = result?.covers?.[route];
  if (!key && !previous) return;

  if (!result) {
    try {
      await collection.insertOne({ ...query, covers: { [route]: key } });
      return;
    } catch (error) {
      // 若另一位管理员已创建文档，只允许补写仍为空的页面。
      if (!(await collection.findOne(query)).result) throw error;
    }
  }

  // 仅替换刚才读到的版本，避免并发覆盖后拿错待删除的对象。
  const update = key ? { $set: { [field]: key } } : { $unset: { [field]: '' } };
  const { matchedCount } = await collection.updateOne(
    { ...query, [field]: previous ?? { $exists: false } }, update
  );
  if (!matchedCount) throw new Error('封面已被修改，请刷新后重试');
  return previous;
}

async function deleteIfUnused(collection, cos, bucket, key) {
  if (!key || !/^share-covers\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:png|jpg)$/.test(key)) return;
  try {
    // 页面可能共用同一张图；写库超时也可能已经提交，删除前重新确认。
    const { result } = await collection.findOne({ _id: DOC_ID });
    if (Object.values(result?.covers || {}).includes(key)) return;
    await cos.deleteObject({ ...bucket, Key: key });
  } catch (error) {
    console.error('[shareCover] 清理失败', key, error.message);
  }
}

module.exports = async (ctx) => {
  const { op, route, image } = ctx.args;
  const collection = ctx.cloud.db.collection('setting');
  if (op === 'get') {
    const { result } = await collection.findOne({ _id: DOC_ID });
    const entries = Object.entries(result?.covers || {});
    if (!entries.length) return { ok: true, covers: {} };

    const oss = getOss();
    const covers = Object.fromEntries(entries
      .filter(([, key]) => /^share-covers\/[a-f0-9-]+\.(?:png|jpg)$/.test(key))
      .map(([page, key]) => [page, publicUrl(oss, key)]));
    return { ok: true, covers };
  }

  if (!ctx.openid || !await isManager({ ...ctx, args: { openid: ctx.openid, req: 99 } })) {
    return { ok: false, errMsg: '仅超级管理员可以修改分享封面' };
  }
  if (typeof route !== 'string' || !ROUTE.test(route)) {
    return { ok: false, errMsg: '页面路径无效' };
  }
  if (op !== 'reset' && op !== 'upload') return { ok: false, errMsg: '操作无效' };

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
  if (op === 'reset') {
    const previous = await writeCover(collection, route);
    await deleteIfUnused(collection, cos, bucket, previous);
    return { ok: true };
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
    unused = await writeCover(collection, route, key);
    return { ok: true, url };
  } finally {
    await deleteIfUnused(collection, cos, bucket, unused);
  }
};

module.exports.DOC_ID = DOC_ID;
module.exports.PREFIX = PREFIX;
