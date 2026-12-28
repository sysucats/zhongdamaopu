// 页面级访问守卫：整页依赖某个功能开关的路由统一在这里登记，
// 由 app.js 的 Page() 包装挂到每个页面的 onLoad / onShow 上，页面代码里不用写任何判断。
// 新页面只要在 PAGE_RULES 加一行，不要在各个页面重复写「没权限就跳首页」。
import { FuncTypes, checkFuncEnable, isFuncClosed } from "./user";
import { getCurrentPath } from "./page";
import { getVisibleTabOrder, isTabVisible } from "./tabBar";
import tabDef from "../custom-tab-bar/tab";
import PAGE_TITLES from "./pageTitles";

const HOME = "/pages/genealogy/genealogy";

// 规则值三种写法：
//   FuncTypes.xxx           功能对当前用户不可用就跳首页（与 checkCanXxx 同一判定，含受限人群）
//   closedOnly(FuncTypes.x) 只在功能对所有人关闭（审核模式 / 完全禁用）时跳首页；
//                           日常受限人群仍可进入看受限提示，例如投喂页的「暂时无法投喂」
//   tabPage("key")          Tab 页：该 Tab 当前不展示（fullTab/ctrlTab/审核模式把 Tab 隐藏）时跳走
function closedOnly(func) {
  return { func, closedOnly: true };
}

function tabPage(key) {
  return { tab: key };
}

// 底栏页面全部由 custom-tab-bar/tab.js 自动登记，新增 Tab 不用再到下面手写：
// 底栏里没显示的页面，分享卡片 / 预览码 / 路径直达一律进不去。
const TAB_RULES = {};
for (const key in tabDef) {
  TAB_RULES[tabDef[key].pagePath] = tabPage(key);
}

const PAGE_RULES = {
  // 非 Tab 页：猫乐园管理端的公告编辑页（createNews / modifyNews）不跟 joy 开关走，不列入
  "pages/joy/newsList/newsList": FuncTypes.joy,
  "pages/joy/detailNews/detailNews": FuncTypes.joy,
  "pages/joy/sciDetail/sciDetail": FuncTypes.joy,
  "pages/game/*": FuncTypes.joy,

  // 整页只属于该功能：功能不可用就回首页
  "pages/info/myAchievement/myAchievement": FuncTypes.achievement,
  "pages/adoption/applyAdoption/applyAdoption": FuncTypes.adopt,
  "pages/info/myAdoption/myAdoption": FuncTypes.adopt,

  // 审核期整页隐藏；日常受限人群仍可进来看受限态
  "pages/genealogy/addPhoto/addPhoto": closedOnly(FuncTypes.uploadPhoto),
  "pages/genealogy/commentBoard/commentBoard": closedOnly(FuncTypes.comment),
  "pages/genealogy/feedbackDetail/feedbackDetail": closedOnly(FuncTypes.feedback),
  "pages/info/feedback/feedback": closedOnly(FuncTypes.feedback),
  "pages/info/feedback/myFeedback/myFeedback": closedOnly(FuncTypes.feedback),
  "pages/info/reward/reward": closedOnly(FuncTypes.reward),
  "pages/genealogy/detailCat/ratingDetail/ratingDetail": closedOnly(FuncTypes.rating),
};

// 精确命中优先，其次前缀通配（如 pages/game/*）
function matchRule(route) {
  if (!route) return null;
  if (TAB_RULES[route]) return TAB_RULES[route];
  if (PAGE_RULES[route]) return PAGE_RULES[route];
  for (const pattern in PAGE_RULES) {
    if (pattern.endsWith("/*") && route.startsWith(pattern.slice(0, -1))) {
      return PAGE_RULES[pattern];
    }
  }
  return null;
}

function isAllowed(rule) {
  if (typeof rule === "string") return checkFuncEnable(rule);
  if (rule.tab) return isTabVisible(rule.tab);
  return isFuncClosed(rule.func).then(closed => !closed);
}

// onLoad 与 onShow 紧挨着触发，共用同一次判定；下次 onShow 重新判定，
// 这样管理员在页面设置里改了开关，回到页面立刻生效。
function ensureChecked(page, rule) {
  if (!page.__accessPending) {
    const pending = isAllowed(rule)
      .catch(err => {
        // 读配置失败不拦人，避免弱网时整页进不去
        console.warn("[pageAccess] 权限检查失败，放行:", err);
        return true;
      })
      .finally(() => {
        if (page.__accessPending === pending) page.__accessPending = null;
      });
    page.__accessPending = pending;
  }
  return page.__accessPending;
}

// 被拦下的页面统一落到当前第一个可见的 Tab：首页 Tab 若被隐藏也还有地方可去，
// 不会跳回一个又被拦截的页面形成循环。可见 Tab 里不含当前路由，因为当前页已被判为不可见。
async function fallbackUrl() {
  try {
    const order = await getVisibleTabOrder();
    for (const key of order || []) {
      const item = tabDef[key];
      if (item && item.pagePath) return "/" + item.pagePath;
    }
  } catch (err) {
    console.warn("[pageAccess] 读取底栏配置失败:", err);
  }
  return HOME;
}

async function blockPage(page) {
  if (page.__redirecting) return;
  page.__redirecting = true;
  const done = () => setTimeout(() => { page.__redirecting = false; }, 0);
  const url = await fallbackUrl();
  wx.switchTab({
    url,
    success: done,
    fail: () => wx.reLaunch({ url, complete: done }),
  });
}

// 守卫判定完成前页面不渲染任何内容：applyPageAccess 给每个页面注入 accessReady=false，
// 页面根节点用 wx:if="{{accessReady}}" 门控，放行后才由 runGuarded 置为 true。
const READY_KEY = "accessReady";

// 被拦下的页面内容空白，原生导航栏标题还挂着功能名（如「我的领养」）也会暴露隐藏功能，
// 所以判定前先把标题清空，放行后再按 pageTitles 恢复。守卫页面的 json 不再写标题。
const DEFAULT_TITLE = "笃行猫谱";
// 用空格而不是空串：部分平台把空串当未设置，回退成默认标题
const BLANK_TITLE = " ";

function setNavTitle(title) {
  wx.setNavigationBarTitle({ title, fail: () => {} });
}

function hideNavTitle(page) {
  if (page.__navTitleHidden) return;
  page.__navTitleHidden = true;
  setNavTitle(BLANK_TITLE);
}

function restoreNavTitle(page, route) {
  if (!page.__navTitleHidden) return;
  page.__navTitleHidden = false;
  setNavTitle(PAGE_TITLES[route] || DEFAULT_TITLE);
}

async function runGuarded(page, rule, route, run) {
  // Tab 页是自定义导航栏，标题由页面自己按 accessReady 渲染，不用动原生标题
  const nativeTitle = !rule.tab;
  if (nativeTitle && !page.data[READY_KEY]) hideNavTitle(page);
  const allowed = await ensureChecked(page, rule);
  if (!allowed) {
    if (page.data[READY_KEY]) page.setData({ [READY_KEY]: false });
    if (nativeTitle) hideNavTitle(page);
    return blockPage(page);
  }
  if (!page.data[READY_KEY]) page.setData({ [READY_KEY]: true });
  if (nativeTitle) restoreNavTitle(page, route);
  return run();
}

export function applyPageAccess(options) {
  options.data = { [READY_KEY]: false, ...(options.data || {}) };
  for (const lifecycle of ["onLoad", "onShow"]) {
    const original = options[lifecycle];
    options[lifecycle] = function (...args) {
      const route = this.route || getCurrentPath();
      const rule = matchRule(route);
      if (!rule) {
        return original ? original.apply(this, args) : undefined;
      }
      return runGuarded(this, rule, route, () => original && original.apply(this, args));
    };
  }
}
