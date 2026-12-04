# 支付宝云部署指南

云能力跑在**支付宝云（小程序云）**，照片存腾讯云 COS。

这份文档原来是一篇十几节的长教程，现在拆成了三处：

| 内容 | 在哪 |
|---|---|
| 一步步怎么部署（16 步，每步写清「谁做 / 操作 / 完成标准 / 卡住了」） | [部署 skill](https://github.com/sysucats/mp-deploy-skill) 的 `steps/`，镜像站 [gitee.com/sysucats/mp-deploy-skill](https://gitee.com/sysucats/mp-deploy-skill) |
| 改成本校的猫谱、发布上线、配消息模板、版本更新、COS 存储、预览上传 | 同一个 skill 的 `flows/` |
| 架构分层、代码地图、集合清单、已知限制 | [ARCHITECTURE.md](./ARCHITECTURE.md) |

## 怎么开始

**方式一：让智能体带着做（推荐）**

1. 装好 [WorkBuddy](https://www.workbuddy.cn/)，在 skill 仓库的 Releases 里下载 `mp-deploy-skill.zip` 安装。
2. 对智能体说一句「**开始部署猫谱**」。
3. 它会给一份值清单让你照着填，然后一步步带你走，每条任务都有勾选状态。

**方式二：自己照着文档点**

skill 仓库里的 markdown 就是完整教程，直接在 GitHub / Gitee 网页上读，或者 clone 下来看。命令都在里面，不需要装智能体。

**方式三：纯图文版（面向非开发者）**

https://docs.qq.com/doc/DSHhkTXdrTU5ZVVZD

## 固定值

不管走哪条路，这几项都不要自创，照填：

| 项 | 值 |
|---|---|
| 支付宝云环境名 | `maopu`（`cloudbaserc.json` 与 `appSecret.js` 两边必须一致） |
| 腾讯云 COS 桶名前缀 | `maopu`（建桶时自动补上 APPID 后缀） |
| 云函数 Node 运行时 | `18.18.2`。平台只提供 `NODE JS 18`，`cloudbaserc.json` 的 `runtime` 字段会被忽略，**升不了**（详见 [ARCHITECTURE.md](./ARCHITECTURE.md) 第 4 节） |
| 函数版本号 | 以 `functionsCloud/*/index.js` 的 `FUNCTION_VERSION` 为准，不要拿文档里的数字当验收标准 |

## 遇到问题

- 部署报错：先看 skill 的 `references/troubleshooting.md`
- 改代码时的问题：见 [ARCHITECTURE.md](./ARCHITECTURE.md) 第 5 节
- 交流群：956808218
