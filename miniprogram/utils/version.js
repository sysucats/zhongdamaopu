// 版本检查：线上最新版本 vs 这份代码对应的上游版本
//
// 为什么不用 config.js 的 app_version 比：那是维护者随手能改的字符串，
// 改坏一次（写成 v99）就永远提示更新，或者永远不提示。
// 这里两边都不用人工填的值：
//   本机 —— buildInfo.js 的 releasedAt，上游发版时由脚本写下的绝对时刻；
//   线上 —— 中心从 GitHub/Gitee release 取的发布时间。
// 维护者改校区配置、改页面文案都不影响它。
//
// 两个条件同时成立才算「有新版本」：
//   1. 版本号不同。同一版本一律不提示——本机记的是文件写入时刻，线上取的是
//      平台建 release 的时刻，两者天然差几分钟，光比时间会把自己误报成有新版。
//   2. 线上时间比本机晚 10 分钟以上。发版动作（写文件 → commit → 打 tag →
//      建 release）本身就有先后，这点偏差不算新版。

import api from "./cloudApi";
import { build_info } from "./buildInfo";

const CACHE_KEY = "app-version-online";
const SEEN_KEY = "app-version-seen";
// 6 小时问一次就够：发版是按天算的事，没必要每次进关于页都走一趟云函数
const CACHE_MS = 6 * 3600 * 1000;
const BEIJING_OFFSET = 8 * 3600 * 1000;
const TOLERANCE_MS = 10 * 60 * 1000;

function toMs(value) {
  if (typeof value === "number") return value > 0 ? value : 0;
  if (!value) return 0;
  const ms = Date.parse(String(value));
  return isNaN(ms) ? 0 : ms;
}

// v2.1.4 / 2.1.4 视作同一个
function normVersion(value) {
  return String(value || "").trim().replace(/^v/i, "");
}

/**
 * 本机：这份代码基于上游的哪个版本。
 * @returns {{version:string, at:number}}
 */
export function localRelease() {
  const info = build_info || {};
  return {
    version: String(info.upstream || ""),
    at: toMs(info.releasedAt),
  };
}

function readCache() {
  try {
    const c = wx.getStorageSync(CACHE_KEY);
    if (c && c.at && c.version) return c;
  } catch (e) {
    // 读不到就当没有
  }
  return null;
}

function writeCache(value) {
  try {
    wx.setStorageSync(CACHE_KEY, {
      at: Date.now(),
      version: value.version,
      publishedAt: value.publishedAt,
    });
  } catch (e) {
    // 存不下就算了，下次再问
  }
}

/**
 * 线上最新版本。
 * 中心或云函数抖一下时沿用上一份缓存（哪怕过期）：一条都没有才返回 null，
 * 这时页面什么都不显示，比显示一个错版本好。
 */
export async function fetchOnline(force) {
  const cached = readCache();
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached;

  try {
    const res = await api.friendLinkOp({ op: "version" });
    if (res && res.ok && res.version) {
      const value = { version: res.version, publishedAt: res.publishedAt || "" };
      writeCache(value);
      return Object.assign({ at: Date.now() }, value);
    }
  } catch (e) {
    // 落到下面用缓存
  }
  return cached;
}

/**
 * 要不要提示更新。
 * @returns {Promise<{hasUpdate:boolean, online:object|null,
 *   local:{version:string,at:number}, onlineAt:number}>}
 */
export async function checkUpdate(options) {
  const online = await fetchOnline(options && options.force);
  const local = localRelease();
  const onlineAt = toMs(online && online.publishedAt);
  const theirs = normVersion(online && online.version);

  const hasUpdate = !!(
    local.at &&
    onlineAt &&
    theirs &&
    theirs !== normVersion(local.version) &&
    onlineAt - local.at > TOLERANCE_MS
  );

  return { hasUpdate, online: online || null, local, onlineAt };
}

/**
 * 毫秒时刻 → 北京时间的「2026/12/8 18:16」。
 * 不用 Intl 指定时区：iOS 的 JSCore 对 IANA 时区名支持不可靠，手算 UTC+8 最稳。
 */
export function formatMoment(value) {
  const ms = toMs(value);
  if (!ms) return "";
  const d = new Date(ms + BEIJING_OFFSET);
  const pad = (n) => (n < 10 ? "0" + n : "" + n);
  return (
    `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  );
}

// 这个线上版本已经给用户看过了（进了开发团队页），关于页的红点可以收
export function seenVersion() {
  try {
    return String(wx.getStorageSync(SEEN_KEY) || "");
  } catch (e) {
    return "";
  }
}

export function markSeen(version) {
  if (!version) return;
  try {
    wx.setStorageSync(SEEN_KEY, String(version));
  } catch (e) {
    // 忽略
  }
}
