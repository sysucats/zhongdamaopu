// 每日预生成猫谱侦探题目：每天 0 点后由独立触发器调用
// 已生成则 unionOp.detectiveOp(op=generate) 直接返回当天快照，不会覆盖答案
module.exports = async (ctx) => {
  const res = await ctx.cloud.function.invoke('unionOp', {
    unionAction: 'detectiveOp',
    op: 'generate',
  })
  const data = res && res.result !== undefined ? res.result : res
  return data || { ok: false, errMsg: 'detectiveOp 无返回' }
}
