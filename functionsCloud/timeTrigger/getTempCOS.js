module.exports = async (ctx) => {
  return await ctx.cloud.function.invoke('unionOp', {
    unionAction: 'getTempCOS',
  });
};
