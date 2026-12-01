// 复制本文件为 appSecret.js（已在 .gitignore 里，不会被提交）
//
// space_secret：EMAS Serverless 概览、空间接入信息上的 Secret。
//               只有 cloud_provider 回退成 "emas" 时才需要。
// alipay_cloud：支付宝云控制台 → 环境管理 → 环境概览里的参数。
//               web 端 SDK 要靠 AK/SK 签名，所以这几个值会打进小程序包里，
//               注意它不是"服务端密钥"级别的保密，泄露后主要靠云函数侧的权限校验兜底。

module.exports = {
  space_secret: "ABCDABCDABCDABCD==",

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
