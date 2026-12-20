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
- **上传注册图**：审核通过的照片自动上传，也可在管理页手动跑「按上限 / 全量」同步，支持断点续传；首次接入建议先「按上限同步」建档并上传基础注册图，再按需全量补全。
- **不重复上传**：有任务号/图片号的记录无论状态如何都不会重发；上传结果不明（`uncertain`）的单张保留，等“核实上传结果”回查平台任务。
- **核实上传结果**：管理页按钮「核实上传结果（N）」。先按文件名扫 `GET /tasks`（按 `created_at` 倒序，翻到早于本批最早上传时间 2 分钟即提前收口）回填任务号/图片号；对没有任务名的老记录，按猫拉 `GET /cats/{id}/images`，用平台建图时间与本地上传落库时间做时间窗口配对（-30s/+15s，一对一取差值最小），排除 `enroll.jpg` 与已有回执的图。配上或查到的回填、配不上的重新排队补传；单次 30 秒预算，用 `setting` 游标分段续跑，点到 `remaining=0` 为止。
- **多猫照片**：平台对多猫任务只停在 `waiting_user`。任务回查遇到后自动取消并本地记 `cancelled`（比照“同步 MeowID”开关的 `skipWaiting`），不占每猫图片上限、不计失败；存量待确认可在管理页点「放弃多猫待确认（N）」清理。
- **档案异常管理**：管理页按需显示「查猫名单（N） / 清除死绑定（N） / 绑定不一致（N）」（平时不出现）。分别对应平台对账查未建档/未绑定猫名单、清理平台已删档案的本地死绑定、把平台已有档案写回本猫绑定（仅 99 级管理员，操作前的注意事项见接入指南）。
- **管理页**：「识猫服务」（Level-99 自带鉴权）看连接、存参数、看进度、跑同步、核实上传结果、处理档案异常。

## 代码在哪

| 位置 | 内容 |
| --- | --- |
| `functionsCloud/unionOp/meowid.js` | 路由入口：识别 / 保存配置 / 状态 / 同步 / 核实 / 档案异常管理 |
| `functionsCloud/unionOp/meowidSync.js` | 同步引擎：建档、上传、任务回查、断点、每猫图片上限 |
| `functionsCloud/unionOp/meowidTiming.js` | 时间预算常量（前后端超时口径唯一来源） |
| `functionsCloud/unionOp/meowidConfig.js` | 配置层（环境变量优先，`setting` 兜底） |
| `functionsCloud/catFace/` | `custom` 档独立函数（`auth.js` 等公共件与 unionOp 保持逐字节一致） |
| `functionsCloud/unionOp/auth.js` | 登录令牌加入时间戳+进程号+自增序号，`session` 撞 `_id` 时换令牌重试（修“清缓存后首次登录 500”） |
| `miniprogram/utils/recognize.js` | 三档判定 + 响应归一化 |
| `miniprogram/utils/cloudApi.js`、`cloud/index.js` | `meowid()` / `catFace()` 分流、单次 invoke 超时 |
| `miniprogram/pages/manage/checkPhotos/*` | 审核页「同步 MeowID」开关与串行进度 |
| `miniprogram/pages/debug/meowid/` | 「识猫服务」管理页 |

## 部署

更新完整 `functionsCloud/unionOp/` 并重新部署（超时设 180s），控制台填 `MEOWID_PROJECT_ID` / `MEOWID_API_KEY` 后**重新部署一次**让环境变量生效（环境变量是部署期注入），再重新编译小程序。需要 `custom` 档时另外部署 `catFace`。管理页在「我的 → 管理 → 识猫服务」，保存平台参数后把 `setting.pages.recognize.mode` 设为 `meowid`（或 `custom`）。

> 文档里 `your_xxx`（如 `your_env` / `your_project_id` / `your_meowid_api_key`）都是占位符，替换成自己的真实值；真实密钥只放控制台环境变量或管理页，不要写进代码、文档或提交记录。

环境变量清单、图片上限规则、状态机、核实逻辑与超时口径见：

- [接入指南](guide/接入指南.md)（步骤最全，照它做即可）
- [接口速查](guide/MeowID-API-速查.md)
- [改动清单](CHANGES.md)（相对上游哪些文件新增/修改，提 PR 用）
- [PR 描述](PR-DESCRIPTION.md)
