const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');
const sync = require('./meowidSync');
// 支付宝云迁移 2026-12-07：密钥改走环境变量 + setting 动态文档（对齐上游 config.js）
const meowidConfig = require('./meowidConfig');
// 身份统一走 _helper（新版入口已用 token 解析出 ctx.openid）
const { getCallerOpenid } = require('./_helper.js');

const { REQUEST_TIMEOUT_MS, SEARCH_TIMEOUT_MS, READ_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS, BATCH_TIMEOUT_MS,
  RESPONSE_RESERVE_MS, TASKS_TIMEOUT_MS } = require('./meowidTiming');
const TIMESTAMP_TOLERANCE_SEC = 900;
// 审核页内联同步（单张）的时间预算：审核员在页面上等结果，不能按整批 150s 算。
// 单张 = 建/更新猫档案 + 下载照片 + 上传注册图，45s 已很宽裕；超时就返回 retry，
// 交给识猫服务页的「全量同步」补传。
// 口径成对：云端 45s < 客户端 60s（cloudApi.APPROVAL_SYNC_TIMEOUT_MS）。
// 60s 是刻意留的余量：审核页是人在等结果，且 wx.request 默认超时就是 60s，别往整批的 150s 靠。
const APPROVAL_BUDGET_MS = 45000;

module.exports = async ctx => {
  const startedAt = Date.now();
  const args = Object.assign({}, ctx.args || {});
  const action = args.action || 'search';
  try {
    const openid = await getCallerOpenid(ctx);
    if (!openid) return { ok: false, code: 'unauthenticated', msg: '请先微信登录后再使用识猫服务' };
    // 预算从进入 handler 开始算：身份校验、读配置都在预算内，不能等它们跑完再起 150 秒的预算表
    const config = await loadConfig(ctx, startedAt);
    if (action === 'search') return await search(ctx, config, args);
    if (!(await isManager(ctx, openid))) return { ok: false, code: 'forbidden', msg: '仅管理员可操作' };
    if (action === 'saveConfig') return await saveConfig(ctx, args);
    if (action === 'verifyUncertainByTasks') return await verifyUncertainByTasks(ctx, config, args);
    if (action === 'verifyUncertainByCats') return await verifyUncertainByCats(ctx, config, args);
    if (action === 'cancelWaitingUser') return await cancelWaitingUser(ctx, config, args);
    if (action === 'status' || action === 'syncStatus') {
      if (action === 'status' && config.projectId && config.apiKey && await enabled(ctx)) {
        await sync.run(ctx, config, { request: meowRequest, download: downloadPhoto }, { tasksOnly: true });
      }
      const progress = await sync.status(ctx, config);
      const out = { ok: true, config: { ready: !!(config.projectId && config.apiKey),
        projectIdSet: !!config.projectId, apiKeySet: !!config.apiKey, baseUrl: config.baseUrl,
        topK: config.topK, enrollImagesPerCat: config.enrollImagesPerCat }, sync: progress };
      if (args.ping && config.projectId && config.apiKey) {
        // 精细化连接检查：连通性 + GET /cats 返回结构探测（确认能否按 local_id 安全去重建档）
        try {
          const probe = await probeCatsSchema(config);
          out.meowid = Object.assign({ reachable: true, catsReadable: true },
            probe.ok ? { probe: probe }
              : { probe: probe, hint: '接口可读但返回格式异常，请把下面的结构信息发给开发者。' });
        } catch (error) {
          const detail = describeMeowError(error);
          out.meowid = Object.assign({ reachable: false, probe: null, hint: probeHint(detail) }, detail);
        }
      }
      return out;
    }
    if (action === 'syncAll' || action === 'syncNext') return await runSync(ctx, config);
    return { ok: false, code: 'unsupported_action', msg: '不支持此操作' };
  } catch (error) {
    const detail = describeMeowError(error);
    console.error('[meowid]', action, detail.code, detail.status, detail.requestId);
    return { ok: false, code: detail.code, msg: detail.msg, requestId: detail.requestId };
  }
};

async function enabled(ctx) {
  const { result: pages } = await ctx.cloud.db.collection('setting').findOne({ _id: 'pages' });
  return !!(pages && pages.recognize && pages.recognize.mode === 'meowid');
}

// ===== 待核对照片「先查后传」（2026-12-15）=====
// 平台文档明确要求：请求超时不代表任务失败，重传前先查任务列表，避免重复工作和扣费；
// 平台没有幂等去重（no Idempotency-Key deduplication），所以这里不盲目重排，先向平台核对：
//   ① 有内容绑定文件名（meowid-<hash>-<sha16>）的：扫 GET /tasks 全量，按 cat_id + image_name 精确匹配，
//      查到说明当时确实受理了 → 回填 taskId/imageId/状态（不重传）；查不到才置 retry 重传。
//   ② 2026-10-23 那批老记录（上传名统一 "photo"，无法按名匹配）：按猫对账——GET /cats/{cat}/images
//      返回的每个 image_id 都必须能在本地回执里找到，才说明这只猫在平台上没有"未知图片"，才放行重排。
const TASK_STATUSES = ['queued', 'running', 'completed', 'waiting_user', 'failed', 'cancelled'];

// 单次调用只扫几页任务（2026-12-20）：管理员在开发者工具里点一次按钮，如果整趟扫 50 页，
// 网关 invokeFunction 会先返回 502 Bad Gateway（不是我们代码报错）。改成带 offset 的分段核对：
// 每段只回填"这一段里查到的"照片；只有扫到最后一页（complete）才把查无此图的照片重排，
// 避免某张图恰好落在还没扫到的页里而被误判成平台没有。
async function verifyUncertainByTasks(ctx, config, args) {
  const db = ctx.cloud.db;
  if (!config.projectId) return { ok: false, msg: 'MeowID 项目尚未配置' };
  // 单次调用自己收紧到 45 秒：整批 150 秒的预算是给同步留的，管理页这次核对不能占满网关时间
  config.deadline = Date.now() + 45000;
  const base = '/v1/projects/' + encodeURIComponent(config.projectId);
  const PAGE = 100;
  const MAX_PAGES = 4;
  let offset = Math.max(0, parseInt(args.offset, 10) || 0);
  const index = new Map();
  let complete = false;
  let scanned = 0;
  let pageTimeout = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    if (config.deadline - Date.now() < 10000) break; // 给后面的照片更新留时间
    let res;
    try {
      res = await meowRequest(config, 'GET', base + '/tasks?limit=' + PAGE + '&offset=' + offset,
        { timeout: TASKS_TIMEOUT_MS });
    } catch (err) {
      // 平台任务列表某一页超时：请求超时不代表失败（平台文档），不整批抛错。
      // 保留已扫到的 offset 与 index，让前端把这段查到的回填掉；未扫到的照片继续留 uncertain，
      // 下次从本页 offset 续跑，绝不因为一页慢就把整轮核对判成失败。
      console.warn('[meowid] 核对平台任务分页超时', offset, err.status || '', err.code || '', err.message || '');
      pageTimeout = true;
      break;
    }
    const list = Array.isArray(res.body) ? res.body : (res.body && res.body.items) || [];
    for (const task of list) {
      if (task && task.id && task.cat_id && task.image_name) {
        index.set(String(task.cat_id) + '|' + String(task.image_name), task);
      }
    }
    offset += list.length;
    scanned += list.length;
    if (list.length < PAGE) { complete = true; break; }
  }
  const query = {
    verified: true, 'meowid_sync.projectId': config.projectId, 'meowid_sync.status': 'uncertain',
    'meowid_sync.uploadFilename': { $exists: true, $nin: [null, ''] },
    $and: [
      { $or: [{ 'meowid_sync.taskId': { $exists: false } }, { 'meowid_sync.taskId': { $in: [null, ''] } }] },
      { $or: [{ 'meowid_sync.imageId': { $exists: false } }, { 'meowid_sync.imageId': { $in: [null, ''] } }] },
    ],
  };
  let backfilled = 0;
  let requeued = 0;
  const { result: photos } = await db.collection('photo').find(query, { limit: 200 });
  for (const photo of photos || []) {
    const state = photo.meowid_sync || {};
    const task = index.get(String(state.remoteCatId || '') + '|' + String(state.uploadFilename));
    let next;
    if (task) {
      // 平台已有这张图：直接回填凭据，等任务刷新把状态核完，绝不重传
      next = Object.assign({}, state, {
        status: TASK_STATUSES.includes(task.status) ? task.status : 'queued',
        taskId: task.id, imageId: task.image_id || state.imageId || null,
        error: '', owner: '', leaseUntil: 0, updatedAt: new Date(),
      });
      backfilled++;
    } else if (complete) {
      next = Object.assign({}, state, {
        status: 'retry', nextAttemptAt: 0, error: '平台任务列表查无此图，已重新排队',
        owner: '', leaseUntil: 0, updatedAt: new Date(),
      });
      requeued++;
    } else continue; // 还有后续页没扫，不能断定平台没有这张图
    await db.collection('photo').updateOne({ _id: photo._id, 'meowid_sync.projectId': config.projectId,
      'meowid_sync.status': 'uncertain' }, { $set: { meowid_sync: next } });
  }
  return { ok: true, offset, scanned, complete, backfilled, requeued, pageTimeout };
}

async function verifyUncertainByCats(ctx, config, args) {
  const db = ctx.cloud.db;
  if (!config.projectId) return { ok: false, msg: 'MeowID 项目尚未配置' };
  // 同样收紧单次调用预算：管理页这些动作必须远小于网关 invokeFunction 的超时，否则客户端只看到 502
  config.deadline = Date.now() + 45000;
  const base = '/v1/projects/' + encodeURIComponent(config.projectId);
  const BATCH = 8;
  const cursor = String(args.cursor || '');
  // 没有内容绑定文件名、也没有回执的待核对照片（2026-10-23 那批）
  const query = { verified: true, 'meowid_sync.projectId': config.projectId, 'meowid_sync.status': 'uncertain',
    'meowid_sync.remoteCatId': { $exists: true, $nin: [null, ''] } };
  const { result: photos } = await db.collection('photo').find(query,
    { limit: 1000, projection: { _id: 1, cat_id: 1, 'meowid_sync': 1 } });
  const groups = new Map(); // remoteCatId -> 照片数组
  for (const photo of photos || []) {
    const state = photo.meowid_sync || {};
    if (state.taskId || state.imageId || state.uploadFilename) continue;
    const key = String(state.remoteCatId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(photo);
  }
  const cats = [...groups.keys()].sort().filter(key => key > cursor).slice(0, BATCH);
  if (!cats.length) return { ok: true, cursor, done: true, checked: 0, requeued: 0, held: 0 };
  let checked = 0;
  let requeued = 0;
  let held = 0;
  let last = cursor;
  for (const remoteCatId of cats) {
    last = remoteCatId;
    const list = groups.get(remoteCatId) || [];
    checked++;
    if (config.deadline - Date.now() < 10000) { held += list.length; continue; }
    let remoteIds;
    try {
      const res = await meowRequest(config, 'GET', base + '/cats/' + encodeURIComponent(remoteCatId) + '/images',
        { timeout: READ_TIMEOUT_MS });
      const body = res.body;
      const arr = Array.isArray(body) ? body : (body && (body.items || body.images)) || [];
      remoteIds = arr.map(item => item && (item.id || item.image_id)).filter(Boolean).map(String);
    } catch (error) {
      console.error('[meowid] 核对远端图片失败', remoteCatId, error.status || '', error.code || '');
      held += list.length;
      continue;
    }
    // 本地回执（任何带 taskId 或 imageId 的照片都算账号下已登记的图片）
    const receipts = { verified: true, 'meowid_sync.projectId': config.projectId,
      $or: [{ 'meowid_sync.remoteCatId': remoteCatId }, { cat_id: list[0].cat_id }],
      $and: [{ $or: [
        { 'meowid_sync.imageId': { $exists: true, $nin: [null, ''] } },
        { 'meowid_sync.taskId': { $exists: true, $nin: [null, ''] } },
      ] }] };
    const { result: known } = await db.collection('photo').find(receipts,
      { limit: 1000, projection: { 'meowid_sync.imageId': 1 } });
    const knownIds = new Set();
    for (const item of known || []) {
      const id = item.meowid_sync && item.meowid_sync.imageId;
      if (id) knownIds.add(String(id));
    }
    // 远端每张图都必须能对上本地回执，否则说明平台上有我们没登记的图（可能就是这批"待核对"传上去的）
    const unknown = remoteIds.filter(id => !knownIds.has(id));
    if (unknown.length) { held += list.length; continue; }
    for (const photo of list) {
      const next = Object.assign({}, photo.meowid_sync, {
        status: 'retry', nextAttemptAt: 0, error: '平台核对无未知图片，已重新排队',
        owner: '', leaseUntil: 0, updatedAt: new Date(),
      });
      await db.collection('photo').updateOne({ _id: photo._id, 'meowid_sync.projectId': config.projectId,
        'meowid_sync.status': 'uncertain' }, { $set: { meowid_sync: next } });
      requeued++;
    }
  }
  const { result: left } = await db.collection('photo').find(query,
    { limit: 1000, projection: { _id: 1, 'meowid_sync': 1 } });
  const remaining = (left || []).filter(photo => {
    const s = photo.meowid_sync || {};
    return !s.taskId && !s.imageId && !s.uploadFilename;
  }).length;
  return { ok: true, cursor: last, done: !remaining, checked, requeued, held, remaining };
}

// 放弃平台侧「多猫待人工确认」的任务（2026-12-15）
// 平台文档：enrollment 图片里有多只猫会进 waiting_user，需人工到控制台选 candidate_index 或 cancel。
// 我们不做人工挑选，直接 POST /tasks/{task_id}/cancel 撤销待确认，本地记 cancelled 不再重试。
async function cancelWaitingUser(ctx, config, args) {
  const db = ctx.cloud.db;
  if (!config.projectId) return { ok: false, msg: 'MeowID 项目尚未配置' };
  config.deadline = Date.now() + 45000;
  const base = '/v1/projects/' + encodeURIComponent(config.projectId);
  const limit = Math.max(1, Math.min(parseInt(args.limit, 10) || 20, 20));
  const query = { verified: true, 'meowid_sync.projectId': config.projectId,
    'meowid_sync.status': 'waiting_user' };
  const { result: photos } = await db.collection('photo').find(query, { limit });
  let cancelled = 0;
  let skipped = 0;
  let failed = 0;
  const reasons = [];
  const abandon = async (photo, state, reason) => {
    const next = Object.assign({}, state, { status: 'cancelled', error: reason, updatedAt: new Date() });
    await db.collection('photo').updateOne({ _id: photo._id, 'meowid_sync.projectId': config.projectId,
      'meowid_sync.status': 'waiting_user' }, { $set: { meowid_sync: next } });
    cancelled++;
  };
  for (const photo of photos || []) {
    if (config.deadline - Date.now() < 5000) break;
    const state = photo.meowid_sync || {};
    if (!state.taskId) { skipped++; continue; }
    try {
      await meowRequest(config, 'POST', base + '/tasks/' + encodeURIComponent(state.taskId) + '/cancel', {});
      await abandon(photo, state, '多猫照片：平台待人工确认，已放弃注册');
    } catch (err) {
      // 409=状态已变、404=任务已不存在：平台侧都不再是待确认，本地直接标放弃，别永远卡着
      if (err.status === 409 || err.status === 404) {
        await abandon(photo, state, '多猫照片：平台任务已结束（' + err.status + '），按放弃处理');
        continue;
      }
      // 网络/502/超时：只跳过这一张，继续处理后面的，不能一错就废掉整批
      failed++;
      if (reasons.length < 3) reasons.push(describeMeowError(err).msg || '平台取消失败');
    }
  }
  const remaining = (await db.collection('photo').count(query)).result || 0;
  return { ok: true, cancelled, skipped, failed, remaining, msg: reasons.join('；') || undefined };
}

async function runSync(ctx, config) {
  if (!(await enabled(ctx))) return { ok: false, code: 'recognition_disabled', msg: '请先保存 MeowID 识猫模式' };
  if (!config.projectId || !config.apiKey) return { ok: false, code: 'not_configured', msg: '请先配置项目和接口密钥' };
  const syncMode = ctx.args.syncMode === undefined ? 'all' : ctx.args.syncMode;
  if (!['all', 'limited'].includes(syncMode)) return { ok: false, code: 'invalid_sync_mode', msg: '同步方式无效' };
  // 管理页手动同步单次压到 45s：开发者工具的 invokeFunction 网关在 150s 那批上直接 502；
  // 客户端本来就是循环调用 syncNext，缩短单批只会多几次往返，不会丢照片。
  config.deadline = Math.min(config.deadline, Date.now() + 45000);
  return sync.run(ctx, config, { request: meowRequest, download: downloadPhoto },
    { limited: syncMode === 'limited', photoCost: 6000 });
}

async function search(ctx, config, args) {
  if (!(await enabled(ctx))) return { ok: false, code: 'recognition_disabled', msg: '当前未启用 MeowID 识猫' };
  if (!config.projectId || !config.apiKey) return { ok: false, code: 'not_configured', msg: '请先配置项目和接口密钥' };
  if (typeof args.photoBase64 !== 'string' || !args.photoBase64.length || args.photoBase64.length > 24 * 1024 * 1024) {
    return { ok: false, code: 'invalid_image', msg: '图片数据无效' };
  }
  const secret = await loadSecretKey(ctx);
  if (secret && secret !== 'changeToYourKey') {
    const expected = crypto.createHash('sha256').update(args.photoBase64 + String(args.timestamp) + secret).digest('hex');
    if (!Number.isFinite(Number(args.timestamp)) || Math.abs(Date.now() / 1000 - Number(args.timestamp)) > TIMESTAMP_TOLERANCE_SEC ||
        typeof args.signature !== 'string' || !/^[a-f0-9]{64}$/.test(args.signature) ||
        !crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(args.signature, 'hex'))) {
      return { ok: false, code: 'bad_signature', msg: '请求已过期或签名无效，请重试' };
    }
  }
  const parsed = parseSearchResult(await meowSearch(config, Buffer.from(args.photoBase64, 'base64')));
  const node = pickMatchNode(parsed, args.catIdx);
  const mapped = await mapMatchesToCats(ctx, collectCatIds(parsed));
  const result = buildResults(node, mapped);
  return { ok: true, data: { catCount: parsed.catCount, catBoxes: parsed.catBoxes,
    recognizeResults: result.results, unknown: node.unknown, route: parsed.route, catIdx: node.index } };
}

async function loadConfig(ctx, startedAt) {
  const cfg = await meowidConfig.load(ctx);
  return { baseUrl: cfg.baseUrl,
    projectId: cfg.projectId, apiKey: cfg.apiKey,
    topK: cfg.topK,
    enrollImagesPerCat: cfg.enrollImagesPerCat,
    threshold: cfg.thresholdRaw !== '' && !isNaN(Number(cfg.thresholdRaw)) ? Number(cfg.thresholdRaw) : null,
    deadline: (Number(startedAt) || Date.now()) + BATCH_TIMEOUT_MS };
}

async function saveConfig(ctx, args) {
  const saved = await meowidConfig.save(ctx, args.data);
  if (!saved.ok) return saved;
  // 有字段被环境变量锁定时给管理员明确提示，避免「保存了但没生效」的困惑
  if (saved.locked && saved.locked.length) {
    return { ok: true, locked: saved.locked,
      msg: '已保存；' + saved.locked.join('、') + ' 由环境变量锁定，未写入数据库' };
  }
  return saved;
}

function projectPath(config) {
  return '/v1/projects/' + encodeURIComponent(config.projectId);
}

async function meowRequest(config, method, path, options = {}) {
  const remaining = config.deadline - Date.now() - RESPONSE_RESERVE_MS;
  if (remaining <= 0) {
    // 明确区分"没发出去"和"发出去但没回音"：前者可以安全重试，后者不能自动重传
    const error = new Error('本次同步时间已用尽，下次继续');
    error.code = 'deadline_exhausted';
    error.retryable = true;
    throw error;
  }
  const headers = { Authorization: 'Bearer ' + config.apiKey, Accept: 'application/json' };
  let body;
  if (options.image) {
    const boundary = 'meowid-' + crypto.randomBytes(12).toString('hex');
    const image = options.image;
    const mime = image[0] === 0x89 && image[1] === 0x50 ? 'image/png'
      : image.subarray(0, 4).toString() === 'RIFF' ? 'image/webp' : 'image/jpeg';
    const filename = options.filename && /^[a-zA-Z0-9._-]+$/.test(options.filename) ? options.filename : 'photo';
    body = Buffer.concat([Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="image"; filename="' + filename + '"\r\nContent-Type: ' + mime + '\r\n\r\n'), image, Buffer.from('\r\n--' + boundary + '--\r\n')]);
    headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary;
  } else if (options.json !== undefined) {
    body = Buffer.from(JSON.stringify(options.json));
    headers['Content-Type'] = 'application/json';
  }
  headers['Content-Length'] = body ? body.length : 0;
  // 单个请求的时间上限必须独立收紧：否则一次卡住的上传就能吃掉整批预算，
  // 云端拖到平台超时上限被杀掉，客户端那边只能看到超时。
  const cap = options.timeout || (method === 'GET' ? READ_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  const response = await httpsSend(new URL(config.baseUrl + path), method, headers, body, Math.min(cap, remaining));
  if (response.status < 200 || response.status >= 300) {
    const error = new Error('MeowID HTTP ' + response.status);
    Object.assign(error, { status: response.status, body: response.body, requestId: response.headers['x-request-id'] });
    throw error;
  }
  return { body: response.body.length ? JSON.parse(response.body.toString('utf8')) : null, status: response.status, headers: response.headers };
}

function httpsSend(url, method, headers, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (url.protocol !== 'https:') return reject(new Error('请求地址必须使用 HTTPS'));
    let request;
    let response;
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
        if (response) response.destroy();
        if (request) request.destroy();
      } else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('请求超时')), timeoutMs);
    try {
      request = https.request({ hostname: url.hostname, port: url.port || 443, path: url.pathname + url.search, method, headers }, incoming => {
        if (settled) { incoming.destroy(); return; }
        response = incoming;
        const chunks = [];
        let size = 0;
        incoming.on('data', chunk => {
          if (settled) return;
          size += chunk.length;
          if (size > 64 * 1024 * 1024) return finish(new Error('响应数据过大'));
          chunks.push(chunk);
        });
        incoming.on('end', () => finish(null, { status: incoming.statusCode, headers: incoming.headers, body: Buffer.concat(chunks) }));
        incoming.on('error', error => finish(error));
        incoming.on('aborted', () => finish(new Error('响应连接中断')));
        incoming.on('close', () => { if (!settled) finish(new Error('响应未完整接收')); });
      });
      request.on('error', error => finish(error));
      if (body) request.write(body);
      request.end();
    } catch (error) { finish(error); }
  });
}

async function downloadPhoto(ctx, config, photo) {
  let url = photo.photo_compressed || (photo.photo_id !== 'deleted' && photo.photo_id);
  if (!url) throw new Error('照片没有可下载地址');
  const signed = cosSignIfNeeded(url, await loadCosConfig(ctx), 600);
  let headers = signed.headers;
  url = new URL(signed.url);
  const deadline = Math.min(config.deadline - RESPONSE_RESERVE_MS, Date.now() + DOWNLOAD_TIMEOUT_MS);
  for (let hop = 0; hop < 4; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('下载图片超时');
    const response = await httpsSend(url, 'GET', headers, null, remaining);
    if (response.status >= 300 && response.status < 400 && response.headers.location && hop < 3) {
      const next = new URL(response.headers.location, url);
      if (next.origin !== url.origin) headers = {};
      url = next;
      continue;
    }
    if (response.status !== 200 || !response.body.length) throw new Error('下载图片失败 HTTP ' + response.status);
    return response.body;
  }
}

module.exports.syncApprovedPhoto = async (ctx, photoId) => {
  try {
    if (!(await enabled(ctx))) return { ok: true, skipped: true };
    const config = await loadConfig(ctx, Date.now());
    if (!config.projectId || !config.apiKey) return { ok: false, msg: 'MeowID 尚未配置' };
    // 单张同步的预算单独收紧（详见文件头 APPROVAL_BUDGET_MS 说明）
    config.deadline = Date.now() + APPROVAL_BUDGET_MS;
    const result = await sync.run(ctx, config, { request: meowRequest, download: downloadPhoto }, { photoId });
    const { result: photo } = await ctx.cloud.db.collection('photo').findOne({ _id: photoId });
    const current = photo && photo.meowid_sync;
    if (current && current.projectId === config.projectId && ['queued', 'running', 'completed', 'waiting_user'].includes(current.status)) {
      return { ok: true, status: current.status };
    }
    const sameProject = current && current.projectId === config.projectId;
    if (sameProject && current.owner && current.leaseUntil > Date.now() &&
        ['downloading', 'submitting'].includes(current.status)) {
      return { ok: true, pending: true, status: current.status, msg: '照片正在同步，稍后可刷新状态查看结果' };
    }
    return { ok: false, status: result.busy ? 'busy' : sameProject ? current.status : 'pending',
      requestId: sameProject ? current.requestId || '' : '',
      msg: result.busy ? '同步批次正在执行，稍后可继续同步'
        : (sameProject && current.error) || result.error ||
          (sameProject && current.status === 'cancelled' ? '登记任务已放弃，请先核对平台结果，不会自动重复上传' : '本次未提交，请使用全量同步补传') };
  } catch (error) {
    console.error('[meowid review sync]', error.status || '', error.code || '');
    return { ok: false, msg: '同步失败，可通过全量同步补传' };
  }
};


// 身份获取已改为顶部引入的 _helper.getCallerOpenid（ctx.openid，新版 token 解析）




function parseSearchResult(meow) {
  const body = meow || {};
  const candidates = (body.candidates || []).map((c, i) => ({
    index: typeof c.index === 'number' ? c.index : i,
    score: pickNumber(c, ['score', 'det_score', 'detection_score']),
    route: c.route || '',
    faceDetected: !!c.face_detected,
    unknown: c.unknown !== undefined ? !!c.unknown : !(c.matches || []).length,
    matches: normalizeMatches(c.matches),
    box: pickBox(c),
  }));

  const boxes = [];
  for (const c of candidates) {
    if (c.box) {

      boxes.push(Object.assign({}, c.box, { index: c.index }));
    }
  }

  return {
    catCount: parseInt(body.cat_count) > 0 ? parseInt(body.cat_count) : (candidates.length || 0),
    route: body.route || '',
    faceDetected: !!body.face_detected,
    unknown: !!body.unknown,
    matches: normalizeMatches(body.matches),
    candidates,
    catBoxes: boxes,
  };
}


function pickMatchNode(parsed, catIdx) {
  if (catIdx !== undefined && catIdx !== null && parsed.candidates[catIdx]) {
    const c = parsed.candidates[catIdx];
    return { index: c.index, unknown: c.unknown, matches: c.matches, route: c.route, faceDetected: c.faceDetected };
  }
  if (parsed.matches.length > 0 || parsed.candidates.length === 0) {
    return { index: 0, unknown: parsed.unknown, matches: parsed.matches, route: parsed.route, faceDetected: parsed.faceDetected };
  }
  const c = parsed.candidates[0];
  return { index: c.index, unknown: c.unknown, matches: c.matches, route: c.route, faceDetected: c.faceDetected };
}

function normalizeMatches(list) {
  return (list || []).map((m) => ({

    meowId: m.cat_id || m.catId || m.individual_id || m.identity_id || m.id || '',
    name: m.cat_name || m.name || '',
    score: pickNumber(m, ['score', 'similarity', 'confidence', 'sim']),
    support: pickNumber(m, ['support']),
  })).filter((m) => m.meowId);
}

function pickNumber(obj, keys) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null && !isNaN(Number(obj[k]))) {
      return Number(obj[k]);
    }
  }
  return 0;
}

function pickBox(c) {
  const b = c && (c.bbox || c.box || c.rect || c.region || c.det_box);
  let box = null;
  if (Array.isArray(b) && b.length === 4) {
    box = { xmin: Number(b[0]), ymin: Number(b[1]), xmax: Number(b[2]), ymax: Number(b[3]) };
  } else if (b && b.xmin !== undefined) {
    box = { xmin: Number(b.xmin), ymin: Number(b.ymin), xmax: Number(b.xmax), ymax: Number(b.ymax) };
  } else if (c && c.xmin !== undefined) {
    box = { xmin: Number(c.xmin), ymin: Number(c.ymin), xmax: Number(c.xmax), ymax: Number(c.ymax) };
  }
  if (!box || [box.xmin, box.ymin, box.xmax, box.ymax].some((v) => isNaN(v))) {
    return null;
  }

  const normalized = box.xmax <= 1.0001 && box.ymax <= 1.0001 && box.xmax > 0 && box.ymax > 0;
  box.normalized = normalized;
  return box;
}

function buildResults(node, catIds, unmatchedNames) {
  const results = [];
  const unmatched = [];
  const seen = new Set();
  for (const m of node.matches) {
    const catID = catIds[m.meowId];
    if (catID) {
      if (!seen.has(catID)) {
        seen.add(catID);
        results.push({ catID: catID, score: m.score });
      }
    } else if (m.name || m.meowId) {
      unmatched.push({ name: m.name || m.meowId, score: m.score });
    }
  }
  results.sort((a, b) => b.score - a.score);
  if (unmatchedNames) {
    for (const name of unmatchedNames) {
      if (name && !unmatched.some((u) => u.name === name)) {
        unmatched.push({ name: name, score: 0 });
      }
    }
  }
  return { results, unmatched: unmatched.slice(0, 5) };
}

function collectCatIds(parsed) {
  const ids = new Set();
  for (const m of parsed.matches) {
    ids.add(m.meowId);
  }
  for (const c of parsed.candidates) {
    for (const m of c.matches) {
      ids.add(m.meowId);
    }
  }
  return Array.from(ids);
}

async function mapMatchesToCats(ctx, idList) {
  const map = {};
  if (!idList || idList.length === 0) {
    return map;
  }
  for (let i = 0; i < idList.length; i += 100) {
    const chunk = idList.slice(i, i + 100);
    const { result } = await ctx.cloud.db.collection('cat').find(
      { meowid_id: { $in: chunk }, deleted: { $ne: 1 } },
      { limit: 100, projection: { _id: 1, meowid_id: 1 } }
    );
    for (const cat of (result || [])) {
      if (cat.meowid_id) {
        map[cat.meowid_id] = cat._id;
      }
    }
  }
  return map;
}




async function loadSecretKey(ctx) {
  try {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: 'recognize' });
    if (result && result.secretKey) {
      return String(result.secretKey);
    }
  } catch (e) { /* 忽略，继续尝试下一种 */ }
  try {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: 'pages' });
    const key = result && result.recognize && result.recognize.secretKey;
    return key ? String(key) : '';
  } catch (e) {
    return '';
  }
}

function loadCosConfig(ctx) {
  // 支付宝云迁移：COS 凭证走环境变量（对齐上游 config.js getOss），不再读 app_secret
  return meowidConfig.cosConfig();
}


const ADMIN_LEVEL = 99;

async function isManager(ctx, openid) {
  if (!openid) {
    return false;
  }
  const { result } = await ctx.cloud.db.collection('user').findOne({ openid: openid });
  return !!(result && result.manager && result.manager >= ADMIN_LEVEL);
}


async function meowSearch(config, imageBuffer) {
  let path = '/v1/projects/' + encodeURIComponent(config.projectId) + '/search?top_k=' + config.topK;
  if (config.threshold !== null && !isNaN(config.threshold)) {
    path += '&threshold=' + config.threshold;
  }


  const response = await meowRequest(config, 'POST', path, { image: imageBuffer, timeout: SEARCH_TIMEOUT_MS, retry: 0 });


  const body = response.body;
  if (!body || typeof body !== 'object' || !Number.isInteger(body.cat_count) || body.cat_count < 0) {
    const error = new Error('MeowID 识别响应缺少有效的 cat_count，请联系管理员检查服务');
    error.code = 'invalid_response';
    throw error;
  }
  return body;
}


function describeMeowError(e) {
  const status = e && e.status ? e.status : 0;
  const requestId = (e && e.requestId) || '';
  if (e && e.code === 'invalid_response') {
    return { status: status, code: e.code, msg: e.message, requestId: requestId };
  }
  let detail = '';
  try {
    const parsed = JSON.parse((e.body || Buffer.from('')).toString('utf8'));
    const d = parsed && parsed.detail;
    detail = typeof d === 'string' ? d : (Array.isArray(d) ? JSON.stringify(d) : (d && d.code) || '');
  } catch (err) { /* 非 JSON，忽略 */ }
  if (e && e.message === '请求超时') {
    // 这个函数被识猫所有动作共用（识别/核对/放弃/同步），不能写死"识别"——否则核对超时也报"识别超时"
    return { status: status, code: 'timeout', msg: '请求超时了，请稍后重试', requestId: requestId };
  }
  const map = {
    401: 'MeowID 密钥无效或已过期，请到控制台重新生成 API Key',
    403: 'API Key 权限不足或与项目不匹配（建档同步需要 cats:write、cats:read、tasks:read）',
    404: '项目 / 个体 / 图片不存在，请核对 MEOWID_PROJECT_ID',
    409: '任务当前状态不允许该操作',
    413: '图片超过 MeowID 的大小限制（默认 15MiB）',
    415: '图片格式不支持，仅支持 JPEG / PNG / WebP',
    422: '请求参数校验失败，请检查配置',
    429: '调用太频繁了，请稍后再试',
    502: '喵ID 服务端暂时不可用（网关错误），请稍后再试',
    503: 'MeowID 推理服务暂时不可用，请稍后再试',
    504: '喵ID 服务端暂时不可用（网关超时），请稍后再试',
  };
  let msg = map[status];
  if (!msg) {
    msg = status === 0
      ? ('连不上 MeowID（' + ((e && e.message) || '网络错误') + '）')
      : ('MeowID 返回 HTTP ' + status + (detail ? ('：' + detail) : ''));
  }
  if (requestId) {
    msg += '（请求编号 ' + requestId + '）';
  }
  return {
    status: status,
    code: 'meowid_' + (status || 'network'),
    msg: msg,
    requestId: requestId,
    detail: detail,
  };
}


// 个性化 2026-11-28：建档案死锁解锁的前提探测——平台 GET /cats 是否回显 metadata.local_id。
// 只有确认回显后才能实现"先查后建"（避免重复建档，平台无幂等键）。只读、不改任何状态。
async function probeCatsSchema(config) {
  const response = await meowRequest(config, 'GET', projectPath(config) + '/cats?limit=2', { timeout: READ_TIMEOUT_MS });
  const body = response.body;
  const list = Array.isArray(body) ? body
    : (body && Array.isArray(body.items)) ? body.items
    : (body && Array.isArray(body.data)) ? body.data : null;
  if (!list) {
    return { ok: false, code: 'unexpected_shape',
      msg: 'GET /cats 返回结构不是个体数组，无法分析字段',
      topLevelKeys: body && typeof body === 'object' ? Object.keys(body).slice(0, 20) : [] };
  }
  const first = list[0] || null;
  const meta = (first && first.metadata && typeof first.metadata === 'object') ? first.metadata : null;
  const hasLocalId = !!(meta && Object.prototype.hasOwnProperty.call(meta, 'local_id'));
  return {
    ok: true,
    shape: Array.isArray(body) ? 'array' : 'object',
    count: list.length,
    catFields: first ? Object.keys(first).slice(0, 30) : [],
    metadataFields: meta ? Object.keys(meta).slice(0, 30) : [],
    hasLocalId: hasLocalId,
    sampleLocalId: meta && meta.local_id !== undefined ? String(meta.local_id).slice(0, 40) : '',
  };
}

// 按错误状态给可操作的处置提示，避免只显示一串 HTTP 码
function probeHint(detail) {
  const map = {
    401: '接口密钥无效或已过期，请到 MeowID 控制台重新生成 API Key 后回填保存。',
    403: '接口密钥权限不足，建档同步需要 cats:read / cats:write / tasks:read 权限。',
    404: '项目编号不存在或接口地址不对，请核对项目编号与接口地址。',
    429: '调用太频繁被限流，请稍后再点检查连接。',
    502: 'MeowID 服务端网关异常，请稍后重试（不是本地配置问题）。',
    503: 'MeowID 服务暂时不可用，请稍后重试。',
    504: 'MeowID 网关超时，请稍后重试。',
    timeout: '网络超时，当前网络不通或平台响应慢，请检查网络后重试。',
  };
  return map[detail.status] || map[detail.code] || '请查看云函数日志定位具体原因。';
}


function cosSignIfNeeded(url, cos, expiresSec) {


  if (typeof url === 'string' && /[?&]q-signature=/.test(url)) {
    return { url: url, headers: {} };
  }
  const parsed = parseCosUrl(url);
  if (!parsed || !cos.secretId || !cos.secretKey) {

    return { url: url, headers: {} };
  }






  const cleanUrl = String(url).split('?')[0].split('#')[0];

  const now = Math.floor(Date.now() / 1000) - 1;
  const keyTime = now + ';' + (now + (expiresSec || 600));
  const authorization = buildCosAuthorization({
    secretKey: cos.secretKey,
    secretId: cos.secretId,
    host: parsed.host,


    pathname: parsed.signPath,
    keyTime: keyTime,
  });
  return { url: cleanUrl, headers: { Authorization: authorization } };
}

function buildCosAuthorization(opts) {
  const signKey = hmacSha1Hex(opts.secretKey, opts.keyTime);
  const httpHeaders = 'host=' + camSafeUrlEncode(opts.host).toLowerCase();
  const httpString = 'get\n' + opts.pathname + '\n\n' + httpHeaders + '\n';
  const stringToSign = 'sha1\n' + opts.keyTime + '\n' + sha1hex(httpString) + '\n';
  const signature = hmacSha1Hex(signKey, stringToSign);
  return [
    'q-sign-algorithm=sha1',
    'q-ak=' + opts.secretId,
    'q-sign-time=' + opts.keyTime,
    'q-key-time=' + opts.keyTime,
    'q-header-list=host',
    'q-url-param-list=',
    'q-signature=' + signature,
  ].join('&');
}

function parseCosUrl(url) {
  if (!url || typeof url !== 'string' || url.indexOf('myqcloud.com') < 0) {
    return null;
  }
  try {
    const u = new URL(url);
    const m = u.hostname.match(/^([^.]+)\.cos\.([^.]+)\.myqcloud\.com$/);
    if (!m) {
      return null;
    }
    return {
      host: u.hostname,
      bucket: m[1],
      region: m[2],
      pathname: u.pathname,               // 编码后的路径，用于实际请求
      signPath: decodeURIComponent(u.pathname), // 解码后的路径，用于签名
      key: decodeURIComponent(u.pathname.slice(1)),
    };
  } catch (e) {
    return null;
  }
}

function camSafeUrlEncode(str) {
  return encodeURIComponent(str)
    .replace(/!/g, '%21').replace(/'/g, '%27')
    .replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\*/g, '%2A');
}

function sha1hex(str) {
  return crypto.createHash('sha1').update(str).digest('hex');
}

function hmacSha1Hex(key, str) {
  return crypto.createHmac('sha1', key).update(str).digest('hex');
}

// 导出内部能力，供外部函数（自建的定时同步等）复用（仅导出引用，不改变任何现有行为）
module.exports._internals = { loadConfig, meowRequest, downloadPhoto, enabled };
