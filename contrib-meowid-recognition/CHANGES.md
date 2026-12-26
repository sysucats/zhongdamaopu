# MeowID 识猫（支付宝云版）改动清单

> 基线：上游 `sysucats/zhongdamaopu` master（v2.3.4，已迁支付宝云；2026-12-20 已从 v2.3.0 对齐到 v2.3.4）
> 对应旧 PR：#170（EMAS 架构，已与 master 结构不兼容，本清单是"重新落地"版）
> 分支：`feat/meowid-recognition-alipay`，从 #170 末尾 `480dc53` 接出并合并 master（已对齐 v2.3.4）；**#170 的 21 个原提交全部保留**，迁移 / 修复 / 文档整理提交依次追加在其后（分支相对 master 共 25 个提交）
> 本清单**不含**：定时自动同步函数、全部站点个性化（主题色 / 校区坐标 / COS 桶 / appid）

## 一、方案概要

上游 master 只保留了小程序端的识猫入口，`utils/cloudApi.js` 调用 `catFace` 云函数，但**仓库里没有这个函数**（识猫实现不在开源范围）。本方案补上两件事：

1. **三档识猫模式**：`off`（关闭）/ `custom`（独立函数 catFace）/ `meowid`（走 unionOp 路由）。默认 `off`，不配置就不影响现有部署。
2. **MeowID 接入实现**：猫咪档案建档、审核照片上传注册、任务状态回查、断点续传，以及一个管理员用的「识猫服务」页。

不新增定时器、不改动原有照片处理链路；识猫失败的同步可以随时在管理页手动续传。

## 二、新增文件（11 组）

### 云端 · unionOp 内的识猫三件套（+1 配置层）

| 文件 | 作用 |
|---|---|
| `functionsCloud/unionOp/meowid.js` | 路由入口。`action=search` 识别；`saveConfig` 存配置；`status` 统计与刷新任务；`syncAll/syncNext` 手动同步；`verifyUncertainByTasks` / `verifyUncertainByCats` 待核对照片「先查后传」核对：单次 30s 预算 + `setting` 持久游标分段续跑；带内容文件名记录扫 `GET /tasks`（按 `created_at` 倒序，翻到早于本批最早 `updatedAt` 2 分钟即判 `complete`），老记录按猫核对用「平台建图 `created_at`（北京时间）× 本地 `updatedAt`（上传超时落库时刻）」时间窗口配对（-30s/+15s，一对一取差值最小），排除 `enroll.jpg` 注册样本与已有回执图片——配上的回填 `taskId/imageId` 不重传，配不上的重排补传；`cancelWaitingUser` 放弃多猫待确认（单张失败不中断整批、409/404 直接按放弃处理）；`bindingAudit` / `resetDeadBinding` / `bindPlatformCat` 档案异常管理（平台对账、清除死绑定、写回平台已有档案，99 级管理员）；导出 `syncApprovedPhoto` 供审核内联同步、`_internals` 供自建定时函数复用 |
| `functionsCloud/unionOp/meowidSync.js` | 同步引擎。猫档案建档/更新（含"先查后建"自愈）、照片下载→上传注册、任务状态回查、每猫图片上限、断点与防重传；上传遇 5xx 转 retry（10 分钟）、连续 3 次平台异常熔断本批、任务分页 100 条/页、管理页手动同步单批压到 45s（`photoCost=6000`，避免开发者工具 invokeFunction 网关 502）、任务回查遇 `waiting_user`（多猫）自动调平台 cancel 并本地记 `cancelled` 永久跳过（2026-12-15） |
| `functionsCloud/unionOp/meowidTiming.js` | 时间预算常量（批次 150s / 单次请求 25s / 下载 20s / 任务刷新 35s / 租约 190s），是前后端超时口径的唯一来源 |
| `functionsCloud/unionOp/meowidConfig.js` | 配置层。环境变量优先 + `setting` 文档兜底，含"哪些字段被环境变量锁定"的返回，避免密钥落库 |

### 云端 · catFace 独立函数（`custom` 档用）

| 文件 | 作用 |
|---|---|
| `functionsCloud/catFace/index.js` | 独立云函数，MeowID 转发 + 每日免费额度 + 广告加次数 |
| `functionsCloud/catFace/meowidConfig.js` | 与 unionOp 同一份配置层 |
| `functionsCloud/catFace/{_adapter,_helper,auth,config,dateQuery}.js` | 独立函数必须自带的公共件（从 unionOp 复制，保证口径一致；`auth.js` 与 `unionOp/auth.js` 逐字节一致，含撞键重试修复） |
| `functionsCloud/catFace/{package.json,Readme.md}` | 依赖与说明（依赖 `@alipay/faas-server-sdk` + `decode-uri-component@0.2.2`） |

> 说明：`custom` 档是给"不想用 unionOp、想单独部署识猫"的学校留的口子。上游 master 没有 catFace，这个函数补的正是空缺。

### 小程序端

| 文件 | 作用 |
|---|---|
| `miniprogram/utils/recognize.js` | 三档判定（`getRecognizeMode`）+ 响应归一化（`normalizeRecognizeResponse`）。所有页面都从这里取模式，不再各自判断 |
| `miniprogram/pages/debug/meowid/meowid.{js,json,wxml,wxss}` | 「识猫服务」管理页（Level-99 自带鉴权）。连接检查、配置保存、同步状态（含待核对/失败/按上限暂缓/待平台处理/多猫已跳过计数与上次同步提示）、全量/按上限同步、「核实上传结果」（`uncertain > 0` 才显示；按任务文件名回填 + 按猫时间窗口配对，30s 分段游标续跑）、「放弃多猫待确认」（`waiting > 0` 才显示）共用数据同步卡片内的进度条和提示区，超时/异常提示也统一到同一处、支持停止并退出，同步开关；检测到档案异常时按需显示「查猫名单（N）/ 清除死绑定（N）/ 绑定不一致（N）」按钮与面板（平时不出现） |

### 文档

| 文件 | 作用 |
|---|---|
| `contrib-meowid-recognition/README.md` | 功能与行为说明 |
| `contrib-meowid-recognition/guide/接入指南.md` | 部署、环境变量、图片上限、状态机、超时口径 |
| `contrib-meowid-recognition/guide/MeowID-API-速查.md` | 平台接口速查（识别 / 建档 / 上传 / 任务） |

## 三、修改文件（17 个，均为增量，下表按文件组列为 15 行）

| 文件 | 改动点 | 移植注意 |
|---|---|---|
| `functionsCloud/unionOp/index.js` | ①顶部 `require('./meowid.js')` ②路由表加 `meowid: meowidHandler` | **只加这两处**，`FUNCTION_VERSION` 保留上游值 |
| `functionsCloud/unionOp/managePhoto.js` | `opType==='check'` 分支末尾：审核后用 `syncApprovedPhoto` 内联同步，返回值带 `meowid` 结果与提示文案 | 需 `!== false` 才同步（默认开），关闭走开关 |
| `cloudbaserc.example.json` | `unionOp` 的 `timeout` 60 → **180**，新增 `catFace` 条目（1024MB / 180s）；`env` 改为占位符 `your_env` | 不用 `custom` 档就把 `catFace` 整块删掉；部署前改成自己的环境名 |
| `miniprogram/utils/cloud/index.js` | `invoke(name, data, timeoutMs)` 增加可选单次超时，不改全局 transport | 通用改进，独立于识猫也成立 |
| `miniprogram/utils/cloudApi.js` | 新增 `MEOWID_TIMEOUT_MS` / `CATFACE_TIMEOUT_MS` / `APPROVAL_SYNC_TIMEOUT_MS`、`toInvokeError`、`invokeRecognition`、`meowid()`；`catFace()` 改三档分流；`managePhoto` 对 `type==='check'` 放宽超时。另带一处与识猫无关的小修：`gameOp()` 对 `submit` 返回对象调 `signRankList` 会抛 `TypeError`，改为仅 `op==='ranks'` 且 `best` 是数组时才重新签头像 | 该文件另有成就/表情包 API，**移植时只取识猫相关**；gameOp 这处如不希望混入本 PR，可单独拆出或回退 |
| `miniprogram/pages/packageA/pages/recognize/recognize.js` | 识别改走 `api.catFace()` 三档；新增 `recognizeMode`、`recognitionMessage`、`unknownCat` 等状态 | 与上游差异 128 增 / 66 删，全部是识猫 |
| `miniprogram/pages/packageA/pages/recognize/recognize.wxml` | 识别提示块、多猫提示、"相似度参考"文案、广告位仅 `custom` 显示 | 全部是识猫 |
| `miniprogram/pages/packageA/pages/recognize/recognize.wxss` | `#recognizeStatus` 补 675rpx 宽度与提示文字样式（上游无此块，不补就是裸文字） | 全部是识猫 |
| `miniprogram/pages/manage/checkPhotos/checkPhotos.js` | 「同步 MeowID」开关（记住上次选择、仅 meowid 模式下显示）、串行执行与 `x/y` 进度、逐张失败隔离（单张失败不中断整批）、失败原因聚合弹窗 | **移植时只取识猫**；开关关闭或非 meowid 模式时退回并行执行 |
| `miniprogram/pages/manage/checkPhotos/checkPhotos.wxml` / `.wxss` | 底部操作栏加「同步MeowID」开关（`showSyncToggle` 控制显隐） | 全是识猫 |
| `miniprogram/pages/manage/pageSettings/pageSettings.js` + `desc.js` | 识猫配置组从「页面设置」摘出，集中到识猫服务页；保存页面设置时保留识猫原值，避免被覆盖 | **两处必须成对改**，只改一处会导致设置项消失但保存时被清空 |
| `miniprogram/app.json` | 注册 `pages/debug/meowid/meowid` | 只这一行 |
| `miniprogram/pages/info/info.js` | 「识猫服务」管理入口（Level-99） | 该文件另有表情包入口，**移植时只取识猫** |
| `functionsCloud/unionOp/auth.js` | 登录令牌加入时间戳 + 进程号 + 自增序号，`session` 插入 `_id` 撞键时换令牌重试最多 3 次（云函数快照冷启动首个随机数与历史重复，导致清缓存后首次登录报 `document is already exists`）。`catFace/auth.js` 已同步为同一份 | 独立于识猫也成立 |
| `maintenance/initDatabase/setting.json` | `setting.pages.recognize` 默认值加 `mode: "off"` | 默认关闭，不影响未配置的部署；该文件是 JSON Lines，一行一个文档 |

## 四、明确排除的改动（不要带进 PR）

- 定时自动同步函数：本 PR 不含。`meowid` 动作和其它动作一样要登录态，定时器直接调 `unionOp` 会被拒；要定时补传需自建独立函数直接调 `meowidSync.run`（做法见 `guide/接入指南.md`）
- `functionsEMAS/**`（旧架构代码，已被上游删除）
- 成就系统（`components/achievement*`、`unionOp/achievement*`、`achievement-assets/`）
- 表情包（`sticker` 集合、`curdOp` 权限、`stickerBoard`、`stickerManage`、`info.js` 里的表情包入口）
- 医疗照片（`medicalOp`、`medicalEditor`、`/medical/{catId}/` 目录）
- 公告多猫关联、首页排序持久化、今日不再提示
- 站点个性化（`config.js` 主题色/appid/COS、`app.json` 配色、图片资源替换）
- 样式修复（`.tag` 基类、`.form-button.medium`、`.overlay-chip`、`review.wxss`、新照片呼吸动画）——属于另一个 PR
- 数据迁移工具（`data-migration/`、`maintenance/migrate/`）

## 五、部署与配置

见 [`guide/接入指南.md`](guide/接入指南.md)。要点：

1. 部署 `unionOp`（含三件套）与 `timeTrigger`，`custom` 档再部署 `catFace`；超时统一 **180s**。
2. 环境变量填 `MEOWID_PROJECT_ID` / `MEOWID_API_KEY`（必填）、`MEOWID_BASE_URL` / `MEOWID_TOP_K` / `MEOWID_THRESHOLD` / `MEOWID_ENROLL_IMAGES_PER_CAT`（选填）。示例中的 `your_env` / `your_project_id` / `your_meowid_api_key` / `your_sign_key` 均为占位符，替换成自己的真实值；真实密钥不要写进代码或文档。
3. **环境变量是部署期注入**：改完必须在控制台重新部署该函数，否则运行时仍报"缺少环境变量"。
4. `setting.pages.recognize.mode` 从 `off` 改成 `meowid` 后生效，管理入口在「我的 → 管理 → 识猫服务」。

## 六、提 PR 时的自测清单

- [ ] 全新部署（不配环境变量）→ 识猫页提示未配置，其他功能不受影响
- [ ] 只配 `PROJECT_ID` / `API_KEY` → 连接检查通过，可建档与上传照片
- [ ] 识别：单猫照片、多猫照片、无猫照片各一张，结果与平台后台一致
- [ ] 审核页勾选「审核时同步 MeowID」→ 审核 3 张，进度走完，识猫服务页计数增长
- [ ] 关闭开关审核 → 只审核不同步，随后手动全量同步可补传
- [ ] 图片上限 5 → 第 6 张照片标记为超额，调高上限后可补传
- [ ] `mode` 改回 `off` → 识猫入口与同步开关消失，审核不再触发同步
