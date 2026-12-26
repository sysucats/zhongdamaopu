# PR 描述草稿（可直接粘贴到 GitHub）

> 标题建议：`feat: 可选 MeowID 云端识猫（支付宝云版，承接 #170 并保留全部提交）`

## 背景

上游 master 已整体迁到支付宝云（`functionsCloud`），原 #170 基于 `functionsEMAS`，与现在的目录结构、配置方式、超时上限都不兼容，无法直接 rebase。本 PR 把同一套 MeowID 能力在新架构下重新落地，并补上迁移后才发现的两个超时问题。

仓库里 `miniprogram/utils/cloudApi.js` 仍在调用 `catFace` 云函数，但 `functionsCloud/` 下没有这个函数——识猫实现不在开源范围。本 PR 补的正是这个空缺。

## 做了什么

**1. 三档识猫模式**（`setting.pages.recognize.mode`）

| 值 | 行为 |
| --- | --- |
| `off`（默认） | 新增部署不配置也能正常跑，识猫入口隐藏、审核不触发同步 |
| `custom` | 走独立 `catFace` 函数（保留原有每日额度 + 广告加成） |
| `meowid` | 走 `unionOp` 的 `meowid` 路由，无每日额度限制 |

**2. 云端（`functionsCloud`）**

- `unionOp/meowid.js`：识别 / 保存配置 / 状态 / 同步 / 核实上传结果（`verifyUncertainByTasks`、`verifyUncertainByCats`）/ 放弃多猫待确认 / 档案异常管理（`bindingAudit`、`resetDeadBinding`、`bindPlatformCat`）路由，并导出 `syncApprovedPhoto` 给审核流程用、`_internals` 给自建定时函数复用
- `unionOp/meowidSync.js`：档案建档（含"先查后建"自愈）、照片上传注册、任务回查、断点续传、每猫图片上限
- `unionOp/meowidTiming.js`：时间预算常量（前后端唯一口径来源）
- `unionOp/meowidConfig.js`：配置层，环境变量优先 + `setting` 文档兜底，密钥不落库
- `catFace/index.js`：`custom` 档独立函数（MeowID 转发）
- `unionOp/index.js`：仅加 `require` + 路由表一行；`unionOp/managePhoto.js`：审核后内联同步

**3. 客户端**

- `utils/recognize.js`：三档判定 + 响应归一化，页面不再各自判断
- `utils/cloudApi.js`：`meowid()` / `catFace()` 三档分流、网关错误转成带 code 的 Error、识别超时按 180s 平台重算
- `utils/cloud/index.js`：`invoke` 支持单次超时（不改全局，并发不互踩）
- `pages/packageA/pages/recognize/*`：识别页按模式切换文案与展示（多猫提示、相似度说明、广告位仅 `custom`）
- `pages/manage/checkPhotos/*`：审核页「审核时同步 MeowID」开关 + 串行进度
- `pages/manage/pageSettings/{pageSettings.js,desc.js}`：识猫配置集中到管理页，避免两处配置打架
- `pages/debug/meowid/*`：识猫服务管理页（Level-99）

**4. 修了两个迁移后才发现的问题**

- **审核同步必然超时**：`invoke` 默认超时只有 5s，而内联同步要"建档 → 下载照片 → 上传"，单张 5~20s。EMAS 版对 `type=check` 单独放宽过，迁支付宝云重写 `cloudApi` 时丢了这层。现在云端单张预算 45s、客户端 60s。
- **整批同步预算错配**：EMAS 时代云端 45s / 客户端 55s；迁到 180s 平台后重算为云端 150s / 客户端 165s，并给租约留足 190s，避免批次自己掉锁。
- **清缓存后首次登录 500**：`unionOp/auth.js`（及 `catFace/auth.js`）的登录令牌加入时间戳 + 进程号 + 自增序号，`session` 插入 `_id` 撞键时换令牌重试最多 3 次，修复冷启动随机数重复导致的 `document is already exists`。

**5. 同步稳定性（2026-12-15，线上数据驱动）**

- **上传遇平台 502/5xx 不再记成「待核对」**：原先上传阶段任何失败都写 `uncertain` 并永久移出候选集，MeowID 网关抖一次就批量攒下一批永远同步不动的照片（线上实测 794 张待核对，其中 716 张来自 2026-10-23 的同类上传超时/连接重置）。现在 5xx 归为 `retry`、延后 10 分钟自动重试；超时/连接重置仍保留 `uncertain`（请求可能已送达，等任务回查或人工核对）。
- **连续 3 次平台异常熔断本批**：平台抖动期间不再继续往下传，避免一次批量制造一堆待核对。
- **刷新注册任务**：`TASK_PAGE` 200→100、单独 35s 超时（`TASKS_TIMEOUT_MS`）；这一页拉不下来时 `taskOffset` 归零，下次从最新任务重核（线上曾卡在 offset=1600 反复报超时）。
- **待核对照片「先查后传」**：MeowID 明确说明「超时不代表任务失败，重传前请先查任务列表」，且平台没有幂等去重。新增两个 `meowid` 动作代替盲目重排：`verifyUncertainByTasks` 带内容文件名的记录扫 `GET /tasks` 按 `cat_id + image_name` 精确匹配（平台 `/tasks` 的 `created_at` 是 UTC 无时区，按倒序翻页，翻到早于本批最早本地 `updatedAt` 2 分钟即判定收口不再往后翻），查到就回填 `taskId`/`imageId`/状态（不重传），查不到才置 `retry`；`verifyUncertainByCats` 对没有内容绑定文件名的老记录按猫对账：拉 `GET /cats/{id}/images`（注意它返回该猫全部历史图，含建档自动生成的 `enroll.jpg`，不等于本地回执集合），排除 `enroll.jpg` 与已有回执的 `image_id`，把剩余平台建图时间（北京时间无时区）与本地 `meowid_sync.updatedAt`（上传超时落库时刻）做时间窗口一对一配对（-30s/+15s，取差值最小），配上的回填 `taskId/imageId`，配不上的重排 `retry`。两个动作均为单次 **30 秒预算** + `setting` 持久游标（`meowidVerify-<hash>`）分段续跑，客户端循环到 `remaining=0` 为止；某一页平台请求超时只记软提示、不中断已完成的进度（超时文案统一为「请求超时了，请稍后重试」，不再误报「识别超时」）。管理页按钮按需显示：「核实上传结果（N）」仅在 `uncertain > 0` 时出现；核对后「待重试」不会自动立即上传，仍需点同步补传。核对过程显示页面内进度条，长流程可「停止并退出」；审核页批量审核同样改用页面内进度，去掉会跨页面挂着的全局 `wx.showLoading`。
- **多猫照片直接放弃**：平台对「一张图多只猫」的注册任务只会停在 `waiting_user` 等人工选候选或取消。任务回查遇到 `waiting_user` 时自动 `POST /tasks/{id}/cancel` 并本地记 `cancelled`，后续永久跳过：不计失败、不占每猫图片上限、不计入「剩余图片」；管理页计数新增「多猫已跳过 N 张」，进度条分母扣除已跳过张数（另留 `cancelWaitingUser` 动作供管理员批量清理存量 `waiting_user`）。
- **档案异常管理进管理页**：原先需手工带参数调用的平台对账 / 清死绑定 / 写回档案号，合入 `meowid` 路由的 `bindingAudit` / `resetDeadBinding` / `bindPlatformCat`（仅 99 级管理员），管理页按检测结果按需显示「查猫名单（N） / 清除死绑定（N） / 绑定不一致（N）」按钮与面板，平时不出现。

另带一处与识猫无关的小修（`cloudApi.js` 的 `gameOp()`）：`submit` 返回的 `best` 是单个成绩对象，原代码直接对其调 `signRankList`（内部 `.map`）会抛 `TypeError`，被各游戏页 try/catch 吞掉后「当前最佳」不刷新。现改为仅 `op === 'ranks'` 且 `best` 为数组时才重新签头像。如不希望混入本 PR，可单独拆出或回退这一行。

## 不包含

- 定时自动同步函数（`unionOp` 的 `meowid` 动作需要登录态，定时器调不了；要定时补传需自建独立函数直接调 `meowidSync.run`，见接入指南）
- 任何站点个性化定制（主题色、校区、COS、成就、表情包、医疗照片等）

## 配置

| 变量 | 必填 | 默认 |
| --- | --- | --- |
| `MEOWID_PROJECT_ID` | ✅ | `your_project_id`（占位符，填自己的项目编号） |
| `MEOWID_API_KEY` | ✅ | `your_meowid_api_key`（占位符，只放环境变量） |
| `MEOWID_BASE_URL` | | `https://platform.meowid.net` |
| `MEOWID_TOP_K` | | `5` |
| `MEOWID_THRESHOLD` | | 空（用平台默认） |
| `MEOWID_ENROLL_IMAGES_PER_CAT` | | `5` |

COS 复用现有 `OSS_*`。**环境变量改完必须重新部署函数**（部署期注入）。函数超时统一 180s。示例部署命令 `-e your_env`、控制台密钥项等均为 `your_xxx` 占位符，替换成自己的值；真实密钥不入库、不进仓库也不写进文档。

细节见 `contrib-meowid-recognition/guide/接入指南.md`。

## 验证

- [x] 未配置环境变量：识猫入口隐藏，其他功能正常
- [x] 仅配 `PROJECT_ID` / `API_KEY`：连接检查通过，建档与上传正常
- [x] 识别：单猫 / 多猫 / 无猫照片各一张
- [x] 审核页开同步 → 3 张照片进度走完，计数增长；关同步 → 只审核，随后手动全量同步可补传
- [x] 图片上限 5 → 第 6 张标为超额，调高后可补传
- [x] `mode` 改回 `off` → 入口与开关消失，审核不触发同步
- [x] 核实上传结果：制造若干 `uncertain`（带文件名 / 老记录两种）→ 点按钮后带文件名的在 `/tasks` 回填、老记录按时间窗口配对回填、均不重传；确认平台无记录的转 `retry`，再点同步补传成功；`remaining` 归零
- [x] 多猫照片：任务停在 `waiting_user` → 自动取消并记 `cancelled`，不计失败、不占上限；存量可用「放弃多猫待确认」清理
- [x] 档案异常管理：删掉平台某只猫档案后重新打开管理页 → 出现「查猫名单 / 清除死绑定」按钮，点击后列表与计数正确；正常时不显示按钮
- [x] 清缓存后首次登录不报 500（`auth.js` 撞键重试）

## 与 #170 的关系

#170 是 EMAS 架构下的版本，与当前 master 目录结构不兼容，无法直接 rebase。本 PR 在支付宝云架构下重新落地同一套能力，**另开本 PR、不覆盖 #170**，并按仓库维护者要求**保留原分支上的全部 21 个提交**（本分支从 `feat/meowid-recognition` 末尾 `480dc53` 接出并合并 master，历史一个没丢）：

- 提交历史里能看到 #170 的完整迭代过程，以及之后的「迁到支付宝云」重写、v2.3.4 合并与线上修复、文档整理提交（相对 master 共 25 个提交）
- 两个 PR 的 diff 差异即 `functionsEMAS` → `functionsCloud` 的架构差异，可作为迁移参考
- 本 PR 合并后 #170 可关闭（其指向的目录已被 master 删除，无法再直接合并）
