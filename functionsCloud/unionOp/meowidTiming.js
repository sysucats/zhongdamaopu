// 一次 invoke 的时间预算。
//
// 约束链（支付宝云迁移 2026-12-07 重设）：
//   云端总预算(BATCH) < 客户端 invoke 超时(MEOWID_TIMEOUT_MS) < 平台硬上限(180s)
//
// 背景：旧版(EMAS)平台硬上限 60s，所以云端 45s / 客户端 55s 都卡得很紧，
//       "最后一批"经常客户端先超时、云端还在写。
// 支付宝云官方文档确认：云函数同步超时最大 180s（3 分钟），定时任务单次 3 小时。
//       小程序端不走 callFunction，而是 Web SDK + wx.request（cloud/index.js 把 timeout 显式传给 wx.request），
//       客户端这一侧的 165s 是本项目自己设的上限。
// 因此整套预算按 180s 天花板重算，让单批能同步更多内容、减少来回次数。
// 前后端口径必须成对：改这里就要改 cloudApi.js 的 MEOWID_TIMEOUT_MS。
module.exports = Object.freeze({
  // 从进入 handler 起算的总预算，留 30s 给客户端网络往返 + 收尾（比 EMAS 时代宽裕）
  BATCH_TIMEOUT_MS: 150000,
  // 返回前必须留下的时间：状态统计、写同步记录、上报错误
  RESPONSE_RESERVE_MS: 8000,
  // 单个工作单元的预估耗时，用于判断"还有没有时间再做一个"
  CAT_COST_MS: 3000,
  PHOTO_COST_MS: 9000,
  TASK_COST_MS: 150,
  // 单次上游请求上限：不能再让一个卡住的请求吃掉整批预算
  REQUEST_TIMEOUT_MS: 25000,
  // 识猫推理单次要等模型跑完，保留原有节奏（仍受总预算约束）
  SEARCH_TIMEOUT_MS: 60000,
  READ_TIMEOUT_MS: 20000,
  // 刷新注册任务：任务多时分页 offset 上千，平台响应会超过 20s（一直报“刷新 MeowID 注册任务：请求超时”）
  TASKS_TIMEOUT_MS: 35000,
  DOWNLOAD_TIMEOUT_MS: 20000,
  // 必须明显大于 BATCH_TIMEOUT_MS，保证正在跑的批次不会自己掉锁
  LEASE_TIMEOUT_MS: 190000,
});
