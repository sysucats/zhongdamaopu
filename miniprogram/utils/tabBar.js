// 底栏可见 Tab 的统一计算：自定义 tabBar 的展示与页面级守卫共用这一份，
// 免得「tab 已经隐藏了，页面还能从分享/路径直达」两边判定不一致。
import tabDef from "../custom-tab-bar/tab";
import { getGlobalSettings, normalizeTabOrder } from "./page";
import { checkFuncEnable, FuncTypes } from "./user";

const ALL_TABS = Object.keys(tabDef);

// 返回当前用户可见的 tab key 数组；没有底栏配置（Demo/离线）返回 null，调用方按全部 tab 处理。
// settings 可传入已经读到的 tabBarCtrl，避免重复读配置。
async function getVisibleTabOrder(settings) {
  if (settings === undefined) {
    settings = await getGlobalSettings("tabBarCtrl");
  }
  if (!settings) return null;
  const fullTab = normalizeTabOrder(settings.fullTab).split(",").filter(Boolean);
  const ctrlTab = new Set(normalizeTabOrder(settings.ctrlTab).split(",").filter(Boolean));
  const [canFullTab, canJoy] = await Promise.all([
    checkFuncEnable(FuncTypes.fullTab),
    checkFuncEnable(FuncTypes.joy),
  ]);
  // 不能看完整底栏时走受限底栏（fullTab 去掉 ctrlTab）；猫乐园单独判一次，
  // 审核模式下全部隐藏，不依赖 ctrlTab 有没有配 joy。
  let order = canFullTab ? fullTab : fullTab.filter(k => !ctrlTab.has(k));
  if (!canJoy) order = order.filter(k => k !== "joy");
  // 关于页是关掉审核模式的唯一入口，页面设置里不允许隐藏；这里再兜底一次，
  // 防止历史或手工改坏的配置把底栏清空、连管理员都进不去。
  if (!order.includes("info")) order.push("info");
  return order;
}

// 某个 tab 当前是否该展示；无配置时按全部可见
async function isTabVisible(key) {
  const order = await getVisibleTabOrder();
  return order ? order.includes(key) : ALL_TABS.includes(key);
}

export { getVisibleTabOrder, isTabVisible, ALL_TABS };
