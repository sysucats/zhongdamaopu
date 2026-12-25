# 猫谱侦探 · 交付说明

依据 `codex_code/taskpack/猫谱侦探开发任务书.md` 实现，基线 `ba23d4c`。所有测试为本地 Node 环境模拟（内存数据库 / vm 加载真实页面与组件代码），**未**在支付宝云、微信开发者工具或真机上执行。

## 1. 改动清单

### 新增

| 文件 | 作用 |
|---|---|
| `functionsCloud/unionOp/detectiveCore.js` | 纯逻辑：字段归一化、出题（全校同一池、岗位层级降级 + `dayKey` 种子）、逐字段反馈、候选排除、时区日界与时刻格式、排行榜与个人统计 |
| `functionsCloud/unionOp/detectiveOp.js` | 云函数子动作 `detectiveOp`：`today` / `guess` / `ranks` / `stats` / `reset` / `search`；每日快照分块生成、资料变更暂停、条件写入 + requestId 幂等；比较维度含领养 |
| `miniprogram/pages/game/detective/detective.js/.json/.wxml/.wxss` | 猫谱侦探页面（`pages/game` 分包）：推理笔记表（唯一线索反馈）、随机候选（6/批，每次换一批重抽）、页内搜索框（结果替换候选区，已排除灰显可点提示）、非全部候选短提示「并非所有选项」、底部「查看详情 / 猜这只猫」、结算页、今日榜浮层、开发版「重答」；无玩法说明；视觉样式套用 `gameKit` 按钮与 `rankBlock` 榜单 |
| `miniprogram/pages/public/images/game/detective-share.png` | 固定无剧透分享封面（500×400，`codex_code/make_detective_share_cover.cjs` 生成） |
| `miniprogram/pages/public/images/info/btn/detective.svg` | 猫乐园入口图标 |
| `codex_code/helpers/*.cjs`、`codex_code/test_*.cjs` | 本地验收测试（见第 4 节） |

### 修改

| 文件 | 改动 |
|---|---|
| `functionsCloud/unionOp/index.js` | 注册 `detectiveOp`，加入 `PUBLIC_ACTIONS`（`guess` / `reset` / `rebuild` 在 handler 内强制 `ctx.openid`），`FUNCTION_VERSION = 'v1.52'` |
| `miniprogram/components/searchCat/searchCat.js` | 早前新增的可选属性 `allowedIds` 仍未回滚（猫谱侦探页已改用页内搜索框 + 云函数 `search`，不再挂载该组件；其它 4 处调用未传 `allowedIds`，行为不变） |
| `miniprogram/utils/cloudApi.js` | 新增 `detectiveOp(options)`：附带 `openid` 与 `unionAction`，榜单 `list` 头像经 `signRankList` 现签 |
| `miniprogram/pages/game/detective/*`（见新增） | 页面逻辑与样式 |
| `miniprogram/app.json` | `pages/game` 分包 pages 追加 `detective/detective` |
| `miniprogram/config.js` | `text.game.desc_detective = "每日一题推理找猫"` |
| `miniprogram/pages/joy/joy.js` / `joy.wxml` | `GAMES` 追加侦探入口与今日状态文案（未开始 / 已猜 n 次 / n 步破案 / 已揭晓）；`refreshBestScores` 并行读取 `gameOp(myBest)` 与 `detectiveOp(today)`；原四款游戏成绩与综合总榜口径不变 |
| `miniprogram/pages/manage/shareCovers/sharePages.generated.js` | `npm run share:scan` 重新生成（63 个页面，含 `pages/game/detective/detective`） |

未改动 `gameOp` / `game_record` / 小游戏页面。工作区中 `maintenance/ARCHITECTURE.md`、`custom-tab-bar/*` 等其它未提交改动为任务开始前既有改动，未触碰。

## 2. 云端接口与数据

`unionOp` → `unionAction: 'detectiveOp'`，`op` 取值：

- `today`：未登录可调。读取/生成当日题目，返回当前玩家状态（不含 `answerId`、答案照片；结束后才返回 `answer`）。猜错反馈只有 `history` 逐行属性对比（表格数据），`hints` 固定为空数组。
- `guess`：必须登录（`ctx.openid`），入参 `dayKey`、`catId`、`requestId`、`expectedVersion`。按 `ctx.openid` + 服务器时间写入；所有拒绝分支（`DAY_CHANGED` / `INVALID_GUESS` / `VERSION_CONFLICT` / `ENDED` / `PAUSED` / `INSUFFICIENT` / `BAD_REQUEST` / `NEED_LOGIN`）均不扣次。
- `ranks`：前 50 成功榜、我的名次（`ranked` / `out_of_top50` / `failed` / `playing` / `none`）、参与/成功人数、破案率、平均步数（零分母为 `null`，前端显示“暂无数据”）、登录者个人累计与连续天数；不下发 `openid`，头像交前端现签。
- `stats`：参与 / 个人统计的精简版。
- `reset`：重答（开发期测试用）。必须登录，只删除本人当天的 `detective_run_${dayKey}_${openid}` 后返回初始状态；不动题目快照、不影响其他玩家。页面只在 `envVersion !== 'release'`（开发 / 体验 / 预览版）显示「重答」悬浮按钮，正式版无入口。
- `rebuild`：重建今日题（开发期改出题规则后用）。必须登录，删除当天的 `detective_daily_${dayKey}`、全部分块 `_c*` 及当天所有 `detective_run_*`，随后按当前代码重新生成当天题目并返回初始状态；不动其它日期的记录。
- `search`：未登录可调，入参 `keyword`。只在当日候选快照里按正名 / 昵称（不区分大小写、包含匹配）搜索，返回 `{ dayKey, keyword, total, list[{id,name,campus,area,avatarPath,eliminated}] }`；`eliminated` 表示该猫已被当前玩家排除（灰显依据），最多返回 30 条。
- 比较维度：`campus` 校区、`area` 区域、`colour` 花色、`gender` 性别、`adopt` 领养（`cat.adopt` 0 未领养 / 1 已领养 / 2 寻找领养中；已领养的猫原本就不入池，因此实际取值为「未领养 / 寻找领养中」）。归一化后按现有层级降级规则自动取舍，某个维度在候选中只有一个取值时不启用（单校区校自动不出现校区列；猫普遍缺校区资料时退回不带校区的层级）。候选与答案都带 `campus`。

只新增 **1 个**集合 `detective`（只在云函数内访问，`dbOp` 白名单不含它），题目与进度靠 `_id` 前缀和 `kind` 区分，不按学校分维度（一个小程序就是一个学校）：

| `_id` | `kind` | 内容 |
|---|---|---|
| `detective_daily_${dayKey}` | `daily` | 题目元数据：`fields`、`campus`、`answerId`、`candidateCount`、`chunkCount`、`ready`、`insufficient`、`paused`/`pausedReason` |
| `detective_daily_${dayKey}_c${i}` | `chunk` | 候选快照分块，每块 ≤40 条（含名字、校区、比较字段、头像/照片引用、characteristics/habit/tutorial） |
| `detective_run_${dayKey}_${openid}` | `run` | 玩家当日进度：`version`、`guesses[{catId,requestId,at,feedback,eliminated}]`、`status`、`steps`、`solvedAt`、`nickname`、`avatarUrl` |

行业务规则：题目按 `dayKey` 种子生成，当天所有玩家/校区共用；时区固定 `Asia/Shanghai`（不读环境变量）；`solvedAt` 只取服务器时间，排名 `steps` 升序 → `solvedAt` 毫秒升序 → `_id` 升序；同档案组合 >3 只的猫不作为答案（候选仍可出现）；校区作为比较维度进入侦探笔记表格，候选卡片下方显示「校区 · 区域」；任一当日候选被撤回/领养/失踪/去喵星/删除时，当日题目永久置 `paused`，不另发第二题。

## 3. 上线前配置

### 3.1 云函数

1. 没有新增依赖（提示裁剪模块与 `jpeg-js` 已移除，`package.json` / lock 均已同步）。
2. 部署：`npm run deploy`（会同步种子并部署 `unionOp` / `timeTrigger`；仅部署不改动业务数据）。部署后控制台试运行 `{ "deploy_test": true }` 应返回 `v1.52`（已部署并核验返回 `v1.52`）。
3. 不需要新增任何环境变量：日界时区固定 `Asia/Shanghai`，一个小程序对应一个学校，不再按学校分维度。
4. 函数超时/内存：每日首次出题需读取全校猫 + 照片聚合，大校建议内存 ≥512MB、超时 ≥20s。

### 3.2 集合与权限

只需新增 1 个集合 `detective`（若首次访问时未建，写入会自动建集合）。

- 权限：设为**仅云函数可读写**（小程序端不直读；`functionsCloud/unionOp/dbOp.js` 的 `ALLOWED_COLLECTIONS` 白名单不含 `detective`，业务代码也无 `app.cloud.db` 访问）。
- 建议索引（控制台创建；云函数不强依赖，但数据量上来后查询/排序需要）：

| 集合 | 索引 | 用途 |
|---|---|---|
| `detective` | `_id` 唯一（默认，题目/分块/每日每人进度都靠固定 `_id` 保证唯一） | 主键读取 |
| `detective` | `{ kind: 1, dayKey: 1, steps: 1, solvedAt: 1, _id: 1 }` | 当日榜单（`kind: 'run'` + `dayKey`） |
| `detective` | `{ kind: 1, openid: 1, dayKey: 1 }` | 个人累计与连续天数 |

> 集合权限/索引需在控制台手工配置，本次未执行任何云端操作。

### 3.3 小程序端

- `pages/game` 为既有分包，新增页面不增加主包代码；`detective` 页面已受 `FuncTypes.joy` 访问守卫（`accessReady`）保护。
- `npm run share:scan` 已执行，`sharePages.generated.js` 已包含新页面。
- 图标检查 `npm run icons:check` 通过（未改 iconfont，复用既有图标）。
- 分享使用 `shareTo` + 固定 `SHARE_IMAGE`；`app.js` 的 `applyShareCovers` 仅在后台为该路由配置了自定义封面时才覆盖。

## 4. 测试记录

运行方式（Node ≥18 即可）：

```bash
node codex_code/test_detective_core.cjs      # 14/14
node codex_code/test_detective_op.cjs        # 22/22
node codex_code/test_searchcat.cjs           # 11/11
node codex_code/test_detective_page.cjs      # 14/14
node codex_code/test_joy_detective.cjs       # 5/5
```

另：`node wb_code/check-page-gate.mjs` 通过（23 个守卫页）、`npm run icons:check` 通过、`npm run share:scan` 通过（63 页）。

### 验收项对照

| 任务书验收项 | 结果 | 依据 / 说明 |
|---|---|---|
| 同校跨校区账号答案一致 | 通过（模拟） | 不同账号同校同 `dayKey` 返回同一 `daily`、同一候选与字段；题目按学校生成，不读玩家校区 |
| 不同学校隔离 | 不再适用 | 一个小程序就是一个学校，题目/进度/榜单不按学校分维度；多校各自部署独立小程序与云环境即天然隔离（原跨校用例已随该决定移除） |
| 23:59:59.999 仍当日、00:00 切新日 | 通过（纯逻辑） | `test_detective_core` 时区日界用例（含跨时区） |
| 23:59→00:00 旧请求不扣新局 | 通过（模拟） | `DAY_CHANGED` 对昨天/明天/任意旧键均不建记录、不扣次；前端提示并重载新题 |
| 断网重试不重复扣次 | 通过（模拟+页面逻辑） | 失败保留 `pending`、不本地扣次；同猫同版本重试复用 `requestId`；服务端同 `requestId` 返回 `duplicate:true` |
| 双击 / 并发 / 换设备 | 通过（模拟） | 同版本并发仅 1 次成功另 1 次 `VERSION_CONFLICT`；同 `requestId` 并发 1 次生效；换设备重进恢复进度与版本 |
| 1 步成功 | 通过 | 立即 `solved`、返回答案、`solvedAt` 为服务器时间、榜第 1 |
| 第 6 步成功 | 通过 | 5 次猜错后第 6 步命中判成功（先判命中再判失败），`attemptsUsed=6` |
| 6 步失败 | 通过 | 第 6 步未中 `failed`，展示答案，`solvedAt=null`，参与者 +1、不上榜、平均步数暂无 |
| 属性全同 ID 不同 | 通过 | 反馈全绿仍未破案，`guessNote` 下发“档案一样，再看看照片”（页面 toast），剩余候选只移除已猜，同档案答案组 ≤3 只 |
| 每轮自动排除正确 | 通过 | 每步剩余候选与 `core.remainingCandidates` 重算一致，`eliminated` 计数正确，答案始终在未结束候选内 |
| 线索只走笔记表、不下发照片类提示 | 通过（调整后） | 按 Yz 调整：取消逐步提示与裁剪图，猜错反馈只有 `history` 逐行属性对比；`hints` 恒为空数组，播放态无 `answer`/`answerId`/答案原图路径（`test_detective_op`、`test_detective_page` 用例） |
| 非全部候选提示 / 搜索后两个按钮 | 通过（页面逻辑） | WXML 候选区标题「选一只猫」右侧紧邻小字「并非所有选项」；搜索或点选后底部为「查看详情」（`detailCat?cat_id=`）+「猜这只猫」 |
| 校区维度与候选地址 | 通过（模拟） | 多校区时 `fields[0]='campus'`、`fieldDefs` 首列为「校区」，笔记表出现校区列（✓/× 按实际比较），候选卡片带 `campus` 并展示 `place`「校区 · 区域」，搜索与答案同样带校区；单校区自动不启用校区列 |
| 缺字段 / 同名 / 题库不足 | 通过 | 字段缺失降级到资料完整子集与较少维度；同名不同 ID 仅按 ID 命中；候选 <2 或无区分度返回 `insufficient`，不扣次 |
| 图片加载失败 | 通过（模拟） | 页面头像 `binderror` 显示首字占位；签名失败保留空位；答案照片加载失败显示占位文案 |
| 候选超单页 | 通过 | 出题池 1005 只跨 1000 分页取完、快照 26 块写入并完整读回；`searchCat` 范围 650 只分 2 页取完；页面每批 6 只 |
| `searchCat` 正名/昵称可搜 | 通过 | 传入 `allowedIds` 时仍按 name/nickname 正则交集查询 |
| `searchCat` 空集合不全库 | 通过 | `allowedIds: []` 不查库、不显示 loading、返回空 |
| `searchCat` 已排除/范围外搜不到 | 通过 | `$and` 交集；同名但不在范围的猫不返回 |
| `searchCat` 回归（猫际关系/新闻选猫/旧行为） | 通过 | 未传/`undefined`/`null` 时查询结构、单次 find、`deleted` 条件、`_disabled`/`_isSelf`、`select`/`close` 事件与原文一致；仓库内其它 4 处调用均未传 `allowedIds` |
| `searchCat` 范围变化/过期响应/选中校验/失败恢复 | 通过 | observer 清空并复位 loading；旧请求结果按 seq 丢弃；选中前校验范围、已添加、自己；异常 toast 后可重试 |
| 排行榜甲乙丙 / 同毫秒 / 失败不上榜 / 第 51 名 / 空榜 | 通过 | 步数 → `solvedAt` → `_id`；第 50 名仍在榜，第 51 名 `out_of_top50` 且名次 51；失败/进行中不上榜；空榜 `solveRate/avgSteps=null` |
| 重复进入不增加参与数 | 通过 | 只调用 `today` 不创建玩家进度记录，参与人数 0 |
| 个人累计/连续天数 | 通过 | 今日未结束保留截至昨天；今日失败归零；今日破案计入今天；断档归零 |
| 原小游戏成绩与总榜无变化 | 通过 | 原有四款 `statValue` 仍按最高分；总榜仍只走 `gameOp({op:'ranks',mode:'total'})`；侦探不写 `game_record` |
| 分享标题/固定封面/路径/无剧透 | 通过（页面逻辑） | 成功“猫谱侦探｜我用 N 步破案，你能更少吗？”；失败“今天这题难住我了，你来试试？”；`imageUrl` 固定无剧透 PNG；路径经 `shareTo` 指向游戏入口；结果对象不含猫名/答案/进度/标识 |
| 微信原生分享按钮 | 静态检查 | WXML `<button open-type="share">`，页面实现 `onShareAppMessage` / `onShareTimeline` |
| 分包与小屏布局 | **未验证** | 本机未安装微信开发者工具，无法检查分包构建、320/375 宽度下的实际排版与安全区；样式全部用 rpx 三列栅格 + 底部安全区，无 >400rpx 固定宽 |
| 真机分享：另一账号不继承进度、点击进入对应猫档案 | **未验证** | 逻辑上路径只带固定入口，接收者按自己的 `openid` 读今日状态；档案跳转 URL 单测通过 `/pages/genealogy/detailCat/detailCat?cat_id=…`，但未真机点击 |
| 真实云端（支付宝云函数/集合权限/并发/索引） | **未验证（模拟）** | 云函数已部署但验收只在内存数据库模拟；未在生产库做真实并发压测，控制台权限与索引需人工确认 |
| 重答（开发期测试） | 通过（模拟） | `reset` 只删本人当天 `run`，题目快照与他人记录不变；重置后回到初始状态可重新猜并上榜；页面仅非正式版显示「重答」按钮 |
| 页内搜索与随机换一批、领养维度 | 通过（模拟+线上 `search` 实调） | `search` 在当日快照内按正名/昵称匹配（线上实测返回真实候选并带 `eliminated`）；页面搜索替换候选区、已排除灰显、点击提示且不选中、清空回随机候选；换一批每次随机重抽且不与上一屏相同；`adopt` 归一化并在有区分度时进入 `fieldDefs` |

### 本轮修复的问题（均由上述测试暴露）

1. `detectiveOp.opGuess` 更新路径返回的是写入前的旧 `run`，导致第 2 次起响应停留在上一版进度 → 写后重新读取再组装状态（已修复，影响幂等/提示/6 步用例）。
2. 文案“档案一样，再看看照片”此前只在任务书里，代码未实现 → 服务端 `buildState` 增加 `guessNote`，页面 toast 优先使用并在笔记区展示。
3. `joy.js` 重构 `refreshBestScores` 时把 `bestText(modes, game.modes)` 参数写反，导致原四款游戏成绩恒显示“还没玩过” → 已修正并加回归断言。
4. 单校区学校仍下发校区提示 → `selectDaily` 仅在多校区时返回 `campus`。
5. `searchCat` 范围分页页大小 100 偏小、observer 未收起 loading、无范围时查询被包成 `$and` → 页大小 500（上限 20 页 = 1 万 ID）、observer 补 `hideLoading`、无范围恢复原查询结构。
6. `cropCenter` 对极小图（短边 <43px）裁剪框会超出原图 → 裁剪边长钳制到短边。
7. 初版为侦探单独开了 4 个集合、2 个环境变量，偏重 → 收敛为 1 个集合 `detective`（`kind` + `_id` 前缀区分题目/分块/进度），移除 `DETECTIVE_TZ` / `DETECTIVE_SCHOOL_ID`，时区固定 `Asia/Shanghai`、不再按学校分维度。
8. 视觉改为套用其他四款游戏的模板（`gameKit` 按钮/状态页、`rankBlock` 榜单行、白卡片 + token 配色），去掉黑描边奶油底设计图风格。
9. 按 Yz 反馈简化界面与线索：去掉逐步提示/裁剪图/汇总 chips/为什么被排除/委托卡等冗余，只保留一张逐次猜测的笔记表；候选区提示“并非全部候选”；不再把校区当线索；点选或搜索选中后底部两个按钮「查看详情」「猜这只猫」；云端 `buildState` 不再生成提示，删除 `detectiveMedia.js` 与 `jpeg-js` 依赖。
10. 搜索选中的猫若不在当前批次，自动翻到它所在的那批，保证高亮可见。
11. 开发期需要反复测试同日题目 → 新增 `reset`（重答）op：删除本人当天记录并返回初始状态；页面在非正式版显示悬浮「重答」按钮（开发者工具 / 真机预览 / 体验版），正式版不显示；重答后旧 `requestId` 不再幂等命中，可重新猜并正常上榜。
12. 按 Yz 反馈调整玩法呈现：删除整个玩法说明浮层与页头 `?` 入口；候选区提示压成「并非所有选项」；换一批改为每次从剩余候选真正随机抽一批（不与上一屏相同）；搜索不再弹 `searchCat` 弹层，改为页内输入框，输入后候选区直接变搜索结果（服务端 `search` 在当日快照内匹配正名/昵称，所以不会再搜不到），已排除的猫灰显、点击提示「这只猫不符合要求」不选中，清空或空输入回到随机候选；比较维度新增「领养」。为兼容这一天已生成的旧题目快照，未做自动迁移（见第 5 节）。
13. `selectDaily` 原先按 `campus` 分组、只取命中校区那一组当候选，导致看起来只有某个校区的猫 → 改为全校所有校区的猫同一个池子出题，`campus` 恒为 `''`；候选分块读取改为并行。另外把「并非所有选项」从换一批按钮左侧移到「选一只猫」标题旁边。
14. 开发期改出题规则后当天快照不会自动重建 → 新增 `rebuild` op 与非正式版悬浮按钮「重建今日题」：删掉当天 daily、全部分块与当天全部 `run` 后按当前池子重新出题；「重答」只清本人进度，两者并列在右下角调试浮层里。
15. 按 Yz 要求把校区重新作为线索：`FIELD_DEFS` 首位加 `campus`（「校区」），`buildPool` 写入 `fields.campus`，`selectDaily` 层级优先带校区（无区分度自动禁用，猫缺校区资料时退回不带校区的层级）；笔记表多一列校区，候选卡片下方显示「校区 · 区域」（`place`），搜索结果与揭晓答案均带校区。为容纳 5 列，笔记表名称列收窄到 120rpx、mark 尺寸略缩。
16. 按 Yz 要求结算页展示推理过程并支持隐藏谜底：结算页在答案卡下展示猜题过程线索表（`clueRows`）；「隐藏谜底 / 显示谜底」切换后答案照片、猫名、属性、档案入口都隐藏（名字显示 `**`、照片位显示「已隐藏谜底」），线索表猫名变 `**`、只保留每个维度的 ✓/× 不显示具体值；隐藏状态下 `previewAnswerPhoto` / `viewAnswerProfile` 直接返回不响应。隐藏状态在当日软同步时保留，重置/重建/换日恢复显示。

## 5. 未验证事项与风险

- **未在真实云端运行**：支付宝云条件更新（`updateOne` 的 `n` 语义）、重复键错误文本（`isDuplicateError` 依赖 `duplicate/E11000/已存在/exists/conflict`）、`aggregate` 在支付宝云适配层的实际行为、索引是否生效，均只在内存数据库模拟。首次上线建议在测试环境走一遍 `today → guess → ranks`。
- **微信开发者工具**：分包构建、WXML/WXSS 编译、组件属性 `allowedIds` 的 observer 触发时机、真机分享卡片封面、点击档案跳转，均未验证。
- **跨零点实测**：仅通过 `dayKeyOf` 与旧 `dayKey` 拒绝逻辑验证；未在真实 00:00 前后做端到端验证。
- **页面重复进入时的状态刷新**：`onShow` 软同步逻辑已单测；真机上 `onShow` 与 `onLoad` 触发顺序未实测。
- **管理端**：收藏/分享封面后台若给该路由配了自定义封面会覆盖固定封面（沿用 `applyShareCovers` 既有行为）；未新增管理配置项。
- **题目快照不回溯**：每日题在当天第一次访问时生成并落 `detective` 集合。若当天快照在旧版本（无 `adopt` / `campus` 维度、或按校区拆分）生成，则当天题目仍是旧范围/旧维度；开发版可直接点右下角「重建今日题」（`rebuild`）按当前规则重出，或等次日自动生效。2026-12-25 的线上快照即属旧规则，需点一次「重建今日题」才会出现校区与领养列。
- **搜索 / 输入框体验**：页内 `input` 的防抖（250ms）、真机键盘弹起、中文输入法组合期间 `bindinput` 行为，单测用桩验证，未在微信开发者工具/真机确认。
- **重答入口的环境判定**：页面用 `wx.getAccountInfoSync().miniProgram.envVersion !== 'release'` 决定是否显示「重答」按钮，单测用桩验证；未在开发者工具/真机确认实际 `envVersion` 取值。服务端 `reset` 只按 `ctx.openid` 删本人当天记录，不校验调用来源；正式上线前如需彻底关闭，可在 `detectiveOp.js` 派发处去掉 `reset` 分支。
- `maintenance/scripts/typecheck.mjs` 依赖已部署的 `testRunner` 云函数，本地执行报 `Function Is Not Found`，未完成该项检查；该脚本只扫描 `dbOp` 白名单集合，不含本次新增的 `detective` 集合。

## 6. 辅助文件

- `codex_code/_backup/`：改动前原文件备份（`app.json`、`joy.js`、`searchCat.js` 等）。
- `codex_code/taskpack/`：任务书与三张效果图。
- `codex_code/helpers/`：内存数据库与断言 harness。
- `codex_code/make_detective_share_cover.cjs`：生成固定分享封面。
- 本地 `functionsCloud/unionOp/node_modules/` 为本地联调所装，已被 `.gitignore` 忽略（当前云函数不再依赖 `jpeg-js`）。
