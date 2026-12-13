# MeowID 识别与图片同步

给猫谱加一层**可选的**云端识猫：用 MeowID 建立猫咪档案、把审核通过的照片上传注册，识别时返回相似猫咪。默认关闭，不配置就不影响现有部署。

三种模式（存 `setting.pages.recognize.mode`）：

| 值 | 行为 |
| --- | --- |
| `off`（默认） | 识猫入口隐藏，审核不触发同步 |
| `custom` | 走独立 `catFace` 云函数（保留原有每日额度 + 广告加成） |
| `meowid` | 走 `unionOp` 的 `meowid` 路由，无每日额度限制 |

## 它做什么

- **识别**：拍张照片，返回候选猫咪与相似度；多猫照片提示“当前展示第一只”，检测到猫但无法确认身份时只给参考、不自动认定。
- **建档**：第一次同步时按 `metadata.local_id` 建立平台档案，之后档案变了自动 PATCH；卡在中途的档案有“先查后建”自愈。
- **上传注册图**：审核通过的照片自动上传，也可在管理页手动跑「全量 / 按上限」同步，支持断点续传。
- **不重复上传**：有任务号/图片号的记录无论状态如何都不会重发；上传结果不明的保留待核对。
- **管理页**：「识猫服务」（Level-99 自带鉴权）看连接、存参数、看进度、跑同步。

## 代码在哪

| 位置 | 内容 |
| --- | --- |
| `functionsCloud/unionOp/meowid.js` | 路由入口：识别 / 保存配置 / 状态 / 同步 |
| `functionsCloud/unionOp/meowidSync.js` | 同步引擎：建档、上传、任务回查、断点 |
| `functionsCloud/unionOp/meowidTiming.js` | 时间预算常量 |
| `functionsCloud/unionOp/meowidConfig.js` | 配置层（环境变量优先，`setting` 兜底） |
| `functionsCloud/catFace/` | `custom` 档独立函数 |
| `miniprogram/utils/recognize.js` | 三档判定 + 响应归一化 |
| `miniprogram/pages/debug/meowid/` | 「识猫服务」管理页 |

## 部署

更新完整 `functionsCloud/unionOp/` 并重新部署（超时设 180s），控制台填 `MEOWID_PROJECT_ID` / `MEOWID_API_KEY` 后**重新部署一次**让环境变量生效，再重新编译小程序。

环境变量清单、图片上限规则、状态机与超时口径见：

- [接入指南](guide/接入指南.md)
- [接口速查](guide/MeowID-API-速查.md)
- [改动清单](CHANGES.md)（相对上游哪些文件新增/修改，提 PR 用）
