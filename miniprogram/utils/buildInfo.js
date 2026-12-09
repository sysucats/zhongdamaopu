// 这份代码对应的上游版本，由 wb_code/release.mjs 生成，勿手改。
//
// 各部署实例靠它判断自己比上游落后多少（见 utils/version.js）：
// 维护者改 config.js、改页面都不影响它，哪天同步了新的上游代码，它会跟着一起换掉。
//
// releasedAt 是这份版本的发布时刻，上海时区、精确到秒。
// 格式保持「T 分隔 + +08:00 偏移」：这是标准 ISO 8601，iOS 上 Date.parse 认得；
// 换成空格分隔或 2026/12/8 这种写法，部分机型会解析失败。

export const build_info = {
  upstream: "v2.2.0",
  releasedAt: "2026-12-09T18:37:44+08:00",
};
