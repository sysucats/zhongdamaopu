// 历史遗留：EMAS 时期通过给 db.collection 的原型打补丁，在 find/findOne 返回时
// 自动对 COS 图片地址做签名。
//
// 迁移到支付宝云后，db 已经是 utils/cloud/db.js 里的只读代理对象，
// 没有可打补丁的原型链（强行 patch 会改到 Object.prototype 上，非常危险），
// 而业务代码本来就是自己调 signCosUrl 的，所以这里只保留空实现。
//
// 保留导出是为了不让历史分支/引用炸掉，新代码不要再调用。

function injectEmas() {
  console.warn('[emas] injectEmas 已废弃：支付宝云下 db 走只读代理，图片签名请显式调用 signCosUrl');
}

module.exports = {
  injectEmas,
};
