import { pageIds } from './sharePages.generated';

export const DEFAULT_SHARE_COVER = 'default';
export const MAX_SHARE_COVER_BYTES = 512 * 1024;

// 封面按页面编号存（编号见 sharePages.generated.js），页面挪目录后编号不变。
let covers = {};
let state = { covers, names: {}, legacy: [] };
let loadedAt;
let request;

// 上传要写 COS 再回头校验，默认 5s 超时不够
const UPLOAD_TIMEOUT = 20000;

async function callShareCover(options, timeout) {
  const transport = timeout ? getApp().cloud.transport : null;
  const oldTimeout = transport?.timeoutOption;
  if (transport) transport.setTimeout(timeout);
  try {
    const { result } = await getApp().cloud.function.invoke('unionOp', {
      ...options,
      unionAction: 'shareCover',
    });
    if (!result || !result.ok) throw new Error(result?.errMsg || '分享封面服务不可用');
    return result;
  } finally {
    if (transport) transport.setTimeout(oldTimeout);
  }
}

// 返回 { covers: 编号 → 图片地址, names: 编号 → 上传时的页面名称, legacy: 尚未迁移的旧路径 }
export function loadShareCovers({ fresh = false } = {}) {
  if (request && !fresh) return request;
  if (!fresh && loadedAt && Date.now() - loadedAt < 60 * 1000) {
    return Promise.resolve(state);
  }

  const reading = callShareCover({ op: 'get' }).then(result => {
    if (request === reading) {
      state = { covers: result.covers || {}, names: result.names || {}, legacy: result.legacy || [] };
      covers = state.covers;
      loadedAt = Date.now();
    }
    return state;
  }).finally(() => {
    if (request === reading) request = undefined;
  });
  request = reading;
  return reading;
}

// 以下几个只给超级管理员的封面管理页用，改完都要重新 loadShareCovers({ fresh: true })。
export function saveShareCover(id, name, image) {
  return callShareCover({ op: image ? 'upload' : 'reset', id, name, image }, UPLOAD_TIMEOUT);
}

export function moveShareCover(id, to, name) {
  return callShareCover({ op: 'move', id, to, name });
}

// 早期按页面路径存的封面换成编号；pages 是「路径 → { id, name }」。
export function migrateShareCovers(pages) {
  return callShareCover({ op: 'migrate', pages });
}

// covers[route] 是云端还没迁移成编号时的旧格式，管理员打开一次封面管理页后就不会再有。
export function getShareCover(route, fallback) {
  return covers[pageIds[route]] || covers[route] ||
    (fallback && !fallback.startsWith('/') ? fallback : '') ||
    covers[DEFAULT_SHARE_COVER] || fallback;
}

// 好友分享的 path 带着页面参数，朋友圈回调不认 path，要转成 query。
function queryFromPath(path) {
  const index = typeof path === 'string' ? path.indexOf('?') : -1;
  return index < 0 ? '' : path.slice(index + 1);
}

// 所有页面在注册时统一补上好友分享和朋友圈分享，不要求页面自己写回调；
// 页面写了就沿用它的结果，只补上封面和朋友圈需要的 query。
export function applyShareCovers(options) {
  const appMessage = typeof options.onShareAppMessage === 'function' ? options.onShareAppMessage : null;
  const timeline = typeof options.onShareTimeline === 'function' ? options.onShareTimeline : null;

  options.onShareAppMessage = function (...args) {
    const share = appMessage?.apply(this, args) || {};
    const imageUrl = getShareCover(this.route, share.imageUrl);
    return imageUrl ? { ...share, imageUrl } : share;
  };

  options.onShareTimeline = function (...args) {
    // 没单独写朋友圈回调的页面，沿用好友分享的标题和页面参数。
    const shared = timeline?.apply(this, args) ??
      (appMessage ? appMessage.call(this, { from: 'menu' }) : null);
    const share = shared || {};
    const query = share.query || queryFromPath(share.path);
    const imageUrl = getShareCover(this.route, share.imageUrl);
    return {
      ...(share.title ? { title: share.title } : {}),
      ...(query ? { query } : {}),
      ...(imageUrl ? { imageUrl } : {}),
    };
  };

  const originalOnShow = options.onShow;
  options.onShow = function (...args) {
    loadShareCovers().catch(() => {});
    return originalOnShow?.apply(this, args);
  };
}
