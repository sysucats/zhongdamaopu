export const DEFAULT_SHARE_COVER = 'default';
export const MAX_SHARE_COVER_BYTES = 512 * 1024;

let covers = {};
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

export function loadShareCovers({ fresh = false } = {}) {
  if (request && !fresh) return request;
  if (!fresh && loadedAt && Date.now() - loadedAt < 60 * 1000) {
    return Promise.resolve(covers);
  }

  const reading = callShareCover({ op: 'get' }).then(result => {
    if (request === reading) {
      covers = result.covers;
      loadedAt = Date.now();
    }
    return covers;
  }).finally(() => {
    if (request === reading) request = undefined;
  });
  request = reading;
  return reading;
}

export async function saveShareCover(route, image) {
  const { url } = await callShareCover({ op: image ? 'upload' : 'reset', route, image }, UPLOAD_TIMEOUT);
  request = undefined;
  covers = { ...covers };
  if (url) covers[route] = url;
  else delete covers[route];
  return covers;
}

export function getShareCover(route, fallback) {
  return covers[route] ||
    (fallback && !fallback.startsWith('/') ? fallback : '') ||
    covers[DEFAULT_SHARE_COVER] || fallback;
}

export function applyShareCovers(options) {
  const events = ['onShareAppMessage', 'onShareTimeline'].filter(key => typeof options[key] === 'function');
  if (!events.length) return;

  const originalOnShow = options.onShow;
  options.onShow = function (...args) {
    loadShareCovers().catch(() => {});
    return originalOnShow?.apply(this, args);
  };

  for (const event of events) {
    const original = options[event];
    options[event] = function (...args) {
      const share = original.apply(this, args);
      const imageUrl = getShareCover(this.route, share?.imageUrl);
      return imageUrl ? { ...share, imageUrl } : share;
    };
  }
}
