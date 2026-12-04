// 复制本文件为 appSecret.js（已在 .gitignore 里，不会被提交）
//
// alipay_cloud：控制台 → 环境管理 → 环境概览里的参数。
//               Web SDK 靠 AK/SK 签名，这几个值会打进小程序包，
//               不属于"服务端密钥"级别，泄露后靠云函数侧的权限校验兜底。

module.exports = {
  alipay_cloud: {
    // 网关地址，不填则用 https://{envId}.api-hz.cloudbasefunction.cn
    endpoint: "",
    // 小程序 appId
    appId: "wx5bd705b2bc91c73b",
    // 环境 ID
    envId: "",
    // 访问密钥 AK
    secretId: "",
    // 访问密钥 SK
    secretKey: "",
  },
};
