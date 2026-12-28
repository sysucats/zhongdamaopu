# 架构与开发须知

> 部署步骤不在这里，见 [支付宝云部署指南](./DEPLOY-ALIPAY-CLOUD.md)。
> 本文只讲三件事：系统怎么分层、代码在哪、哪些地方不能顺手改。

## 1. 架构

| 层 | 实现 | 说明 |
|---|---|---|
| 小程序端 | `@alipay/faas-web-sdk`，`runtime: 'WEICHAT_MINI'` | 微信小程序只能用 Web SDK（AK/SK 签名）访问支付宝云 |
| 前端 → 数据库 | 云函数 `unionOp` 的 `dbOp` 动作 | **Web SDK 没有数据库能力**，前端所有 db 查询走云函数中转 |
| 前端 → 业务 | 云函数 `unionOp` 的各个 action | 30+ 个业务 action |
| 云函数底层 | `@alipay/faas-server-sdk` | 由 `functionsCloud/*/_adapter.js` 包装成统一的 `ctx.cloud` |
| 用户身份 | 自建登录态 | `wx.login` → `jscode2session` → 自签 token 存 `session` 集合（7 天） |
| 照片存储 | 腾讯云 COS | 云函数签发 STS 临时凭证给前端 |

三个必须知道的事实：

1. **前端不能直连数据库**。Web SDK 只提供 `callFunction` 和文件存储，
   前端 145 处 `db.collection(...).find()` 由 `miniprogram/utils/cloud/db.js`
   合并成一批发给云函数 `dbOp`。
2. **`dbOp` 是只读代理**，有集合白名单、条数上限（单次 100，最多 1000，一批最多 20 个查询），
   并禁用 `$out/$merge/$where/$function` 等阶段。它不是通用数据库通道。
3. **身份是自己签发的**，不是平台给的。所以第一次进小程序会多一次 `wx.login` + 换 token 的
   往返，之后走本地缓存。

## 2. 代码地图

```
miniprogram/
├── appSecret.js            # 环境参数（.gitignore，需自己创建）
├── appSecret.demo.js       # 上面那个文件的模板
├── config.js               # 业务配置 + 引用 appSecret
└── utils/cloud/
    ├── index.js            # 造出 app.cloud（function / db / file / user）
    ├── auth.js             # 登录态：wx.login → token → storage 缓存
    └── db.js               # db 只读代理，合批后调云函数 dbOp

functionsCloud/
├── unionOp/                # 业务函数（含 login、dbOp、38 个业务 handler）
│   ├── index.js            # exports.main 入口 + 鉴权闸门
│   ├── _adapter.js         # 平台 SDK → ctx.cloud 适配层
│   ├── config.js           # 读环境变量（MP_* / OSS_*）
│   ├── cache.js            # 跨实例缓存（access_token、COS 临时凭证）
│   ├── auth.js             # 登录态签发与解析
│   ├── dbOp.js             # 前端只读代理
│   ├── dateQuery.js        # 日期范围条件的正确写法（date 字段必须用 {$date}）
│   ├── initData.js         # 部署时灌初始数据（幂等，集合非空即跳过）
│   └── seedData.js         # 由 deploy.mjs 生成，勿手改
├── migrate/               # 数据导入专用函数（迁移期间临时部署，导完删除）
│   ├── index.js           # 批量写入 / 清空 / 统计，靠 secret.js 开关
│   └── secret.js          # 由 maintenance/migrate/run.mjs 生成，.gitignore 忽略
└── timeTrigger/            # 定时任务（照片处理、榜单、COS 缓存）
    ├── photoProcess.js     # 照片压缩 + 水印 + 上传回写
    ├── dateQuery.js        # 同上（两个函数各自打包，各存一份）
    ├── imageOps.js         # 纯 JS 解码/缩放/合成/编码（jpeg-js + pngjs，不用 jimp）
    └── wmRender.js         # 水印文字渲染（opentype.js 展平轮廓 + 扫描线填充）

maintenance/scripts/
├── deploy.mjs              # npm run deploy：部署 unionOp / timeTrigger + 灌初始数据
├── login.mjs               # npm run login：把 APPID/私钥交给 cpt
├── buildNpm.mjs            # npm run build:npm：命令行构建 npm
├── scanSharePages.mjs      # npm run share:scan：扫描主包和分包，生成分享封面清单
├── typecheck.mjs           # 字段类型体检：查 date 与 string 混写（退出码 1 = 有问题）
├── icons.mjs               # npm run icons：按代码里用到的图标生成 iconfont.wxss
├── preview.mjs             # npm run preview：出预览二维码
└── upload.mjs              # npm run upload：传开发版（等价开发者工具「上传」）

maintenance/migrate/        # 数据导入：dump → ndjson → 云端（用法见该目录 README）
maintenance/test-cloud/     # 云函数测试（npm run test:cloud，用法见该目录 README）
```

### 分享封面

所有页面在 `app.js` 注册时由 `applyShareCovers` 统一补上 `onShareAppMessage` 和 `onShareTimeline`：新增页面只要在 `app.json` 注册就能分享给好友和朋友圈，不用写分享回调。需要自定义标题或参数时照常在 `Page({...})` 里写这两个回调，`app.js` 会沿用页面返回值、套上封面，并把好友分享 `path` 里的参数转成朋友圈的 `query`。

页面清单 `miniprogram/utils/sharePages.generated.js` 按 `app.json` 里的全部页面生成，由 `npm run share:scan` 输出；开发者工具编译时不会自动跑，靠下面几道保证不过期：
- **提交钩子（主力）**：`npm install` 时 `prepare` 脚本把 git 钩子目录指到 `.githooks/`（已自己配过 `core.hooksPath` 的不改，需要的话手动把扫描接进自己的钩子）。提交里动到 `app.json`、页面 js/json、底栏配置或扫描脚本时，`pre-commit` 自动重新扫描，清单有变化就加进同一次提交。扫描失败只提示、不拦提交；
- `npm run preview` / `npm run upload` 会先扫描；本地调试想实时看到新页面，开着 `npm run share:watch`；
- 兜底：页面有增删而清单没更新时，分享封面页顶部会提示重新扫描。

页面编号：云端按编号存封面（`setting` 集合 `share_covers` 文档的 `covers.<编号>`），不按路径存。编号由扫描随机生成、写在清单的 `pageIds` 里，之后不再变。页面挪目录时，扫描先看 git 认出的重命名、再按文件名唯一匹配，让新路径沿用旧编号，已设的封面不用重传。都没认出来时，扫描会提示，那张封面出现在分享封面页的「失效的封面」里，可以关联到别的页面或删除。

归组规则：按目录挂到对应底栏分组，其余归「其他」；父页是上级目录里的同名页或 index 页。packageA 这类分包内部又套一层 `pages/` 的，按去掉分包前缀后的路径归组（`pages/packageA/pages/info/badge` 挂在「关于」下）。页面名称优先取 `navigationBarTitleText`，只有需要备用名称或特殊图源说明时才编辑扫描脚本里的 `details`。

### 页面访问守卫

功能整体关闭（审核模式，或 `accessCtrl.disabledFunc` 里完全禁用）或对当前用户不可用时，整页隐藏，避免用户从分享卡片/路径直达不该出现的页面。统一由 `miniprogram/utils/pageAccess.js` 的路由表 + `app.js` 里 `Page()` 包装统一挂到 `onLoad` / `onShow`，**页面代码里不写判断**。

底栏 Tab 页不需要手写规则：`custom-tab-bar/tab.js` 里的每个 Tab 会自动登记为 `tabPage(key)`，判定与自定义 tabBar 共用 `utils/tabBar.js` 的 `getVisibleTabOrder`（综合 `fullTab` / `ctrlTab` / 审核模式 / `joy` 开关）。**底栏没显示的 Tab，页面一定进不去**，包括猫谱首页和关于页；新增 Tab 只改 `tab.js` 即可。关于页在页面设置里禁止隐藏，`getVisibleTabOrder` 也会兜底把它留在可见列表里，避免管理员关不掉审核模式。被拦下的页面跳到当前第一个可见 Tab（首页可见时就是首页），不会跳回被隐藏的页面形成循环。

非 Tab 页面按需在 `PAGE_RULES` 加一行即可：

```js
"pages/joy/newsList/newsList": FuncTypes.joy,                 // 功能对当前用户不可用就跳走
"pages/info/reward/reward": closedOnly(FuncTypes.reward),     // 仅审核模式/完全禁用时跳走
```

- 规则值是 `FuncTypes.x`：与 `checkCanXxx` 同一判定（含受限人群），整页只属于该功能时用。
- 规则值是 `closedOnly(FuncTypes.x)`：只在功能整体关闭时跳走；日常受限人群仍可进页面看受限提示（如投喂页的「暂时无法投喂」），局部按钮由页面自己的 `checkCanXxx` 控制。
- 底栏 Tab 规则由 `custom-tab-bar/tab.js` 自动生成，不要手写进 `PAGE_RULES`。
- 路由支持 `pages/game/*` 这种前缀通配；精确匹配优先。管理端页面（如 `pages/joy/createNews/createNews`）不跟功能开关走，不要列入。
- 权限判定统一走 `utils/user.js` 的 `checkFuncEnable` / `isFuncClosed`，不要在页面里再写 `if (!await checkCanXxx()) wx.switchTab(...)`。
- 判定前页面不渲染任何默认内容：`applyPageAccess` 给页面注入 `accessReady=false`，放行后才置 `true`；守卫页面的 WXML 根节点统一用 `wx:if="{{accessReady}}"` 门控（多根节点页面用 `<block wx:if="{{accessReady}}">` 包住），新增守卫页面别漏。非 Tab 守卫页的 json 不再写 `navigationBarTitleText`，标题统一放在 `utils/pageTitles.js`：判定前先清空原生标题，放行后才按表设置（未列出的页面用全局标题「笃行猫谱」），被拦下时不会留下「空页 + 功能名」的截图；分享封面扫描也读这张表补页面名。新增守卫页面把标题加进 `pageTitles.js`，json 里不要写静态标题。`applyAdoption` 另有页面自己的 `ready`（等猫咪状态与历史申请查完再渲染表单）。自定义底栏初始 `list: []`，可见 Tab 判定完成后才渲染，审核模式下不会先露出全部底栏。
- 改动后跑 `node wb_code/check-page-gate.mjs`，校验守卫路由与门控是否对得上。

### 审核模式 / 自动版本匹配 / 受限白名单

三个配置都在 `setting/pages` 的 `accessCtrl` 里，判定集中在 `miniprogram/utils/user.js`：

- `ctrlVersion`：手填的受限版本号（`*` 表示全部版本），匹配 `config.app_version`。
- `autoVersion`（自动版本匹配）：打开后不看 `ctrlVersion`，由 `wx.getAccountInfoSync().miniProgram.envVersion` 判断当前是否非正式版；审核 / 体验 / 开发 / 预览都按审核模式收紧，开发者工具和读不到运行环境的旧基础库按正式版放行。两个开关互斥，页面设置里打开它时收起版本号表单。
- `whiteList`（受限白名单）：逗号分隔的用户 **openid**（不用会变的 user 文档 `_id`）。命中的用户不受内容管理限制（审核模式与受限人群限制都不生效），`disabledFunc` 完全禁用仍然生效。

### 图标

图标来自 [Tabler Icons](https://tabler.io/icons)（版本见根目录 `package.json`）。`pages/public/wxss/iconfont.wxss` 由脚本生成，只含代码里用到的图标，**不要手改**。

**新增或更换一个图标**

1. 先在根目录 `npm install`（只需一次）。
2. 找到图标的官方名，两种方式任选：
   - **本地目录页**：运行 `npm run icons`，用浏览器打开生成的 `maintenance/icons/index.html`（不入库）。顶部搜索框按英文名或关键词搜（如 `close`、`fire`、`heart`），「已用」只看项目里用到的，「实心」只看实心款；点一下图标即复制类名，如 `icon-x`。
   - **让 AI 编程助手找**：直接描述用途，如「给『清除定位』找个 Tabler 图标」。可以让它在 `node_modules/@tabler/icons/icons.json` 里按 `tags` 查，再用 `npm run icons` 校验名字。
3. 写进代码：
   ```html
   <text class="iconfont icon-message-dots"></text>
   <text class="iconfont {{liked ? 'icon-heart-filled' : 'icon-heart'}}"></text>
   ```
   - 元素必须带 `iconfont` 类，脚本只扫带这个类的 `class`。
   - 实心款在名字后加 `-filled`；不是每个图标都有实心款，目录页「实心」里能看到的才有。
   - JS 里给图标名要写完整字符串 `'icon-xxx'`，不要写 `'icon-' + name` 这样的拼接，否则脚本扫不到，图标会显示为空白。
   - 要别的方向就换对应方向的图标（如 `chevron-down`、`dots-vertical`、`arrows-sort`），不要用 `transform: rotate()` 凑。
4. 运行 `npm run icons`，把重新生成的 `iconfont.wxss` 和代码一起提交。不再用到的图标会自动去掉，不需要单独删。

**出错时**

- `✗ 未知图标 icon-xxx（文件:行号）。相近：…`：名字在当前 Tabler 版本里不存在，照提示换成相近名。
- `✗ iconfont.wxss 已过期`（`npm run icons:check` 报出）：改了图标引用但没重新生成，运行 `npm run icons` 后再提交。
- 页面上图标显示为空白：检查元素是否带了 `iconfont` 类、JS 里的名字是否是拼接出来的。

## 3. 集合清单

**集合不需要手工创建**：往一个不存在的集合写入时，支付宝云会自动建集合（实测通过）。
初始数据也不用手工导，`npm run deploy` 会顺手灌进 `science`（11 条科普问答）和
`setting`（5 条后台配置）。

| 集合 | 用途 |
|---|---|
| `session` | 登录态 token（**必需**，由云函数写入） |
| `cache` | 短期缓存（access_token、COS 临时凭证，**必需**，由云函数写入） |
| `cat` | 猫猫档案 |
| `photo` / `photo_rank` | 照片 / 拍照榜 |
| `user` / `rating` / `comment` / `inter` | 用户、评分、留言、互动 |
| `badge` / `badge_def` / `badge_rank` / `badge_code` | 徽章体系 |
| `achievement` / `achievement_def` / `achievement_material` | 成就体系 |
| `adoption` / `medical` / `vaccine` | 领养、医疗、疫苗 |
| `news` / `science` / `feedback` / `reward` | 公告、科普、反馈、赞赏 |
| `setting` | 业务配置（关联规则、疫苗类型、榜单闸门等） |

前端只读代理（`dbOp`）另有白名单，只放行其中 16 个集合，`session`、`cache`、
`medical`、`vaccine` 等一律拒绝——这是刻意设计的，改白名单请先看
`functionsCloud/unionOp/dbOp.js` 顶部的安全约束。

`app_secret` 是 EMAS 时代把密钥存在库里的遗留集合，迁移到支付宝云后改为读环境变量，
代码里已无引用，导入时直接跳过并清空（见 `maintenance/migrate/schema.mjs`）。

全库只有 `photo` 集合有索引（三条），建法见部署 skill 的第 14 步：索引不会自动生成，
SDK 里也没有建索引的 API，漏建不报错，只是数据量上来后明显变慢。

## 4. 已知限制

| 限制 | 说明 | 影响 |
|---|---|---|
| 前端无数据库直连 | Web SDK 只支持 `callFunction` 和文件存储 | 新增前端查询要经 `dbOp` 白名单，或加 action |
| `dbOp` 只读 | 刻意不提供写操作 | 前端新增写需求必须走后端 action，不能直连 |
| 一批最多 20 个查询 | `db.js` 合批上限 | 一屏超过 20 个查询会拆成多批 |
| 单次查询最多 1000 条 | 适配层 `MAX_LIMIT` | 超过要分页 |
| 默认超时 5 秒 | `utils/cloud/index.js` 的 `DEFAULT_TIMEOUT` | 长任务（如识猫推理）要用 `app.cloud.transport.setTimeout(30000)` 临时调大 |
| `update` 无 upsert | 支付宝云 `update` 本身不支持 upsert | `updateOne` / `findOneAndUpdate` 传 `{upsert:true}` 时由适配层先查后插（`updateMany` 仍不支持 upsert） |
| 更新操作符有限 | `$set/$setOnInsert/$inc/$unshift/$addToSet/$pull/$unset` 等已映射 | 遇到未映射的操作符适配层会直接抛错（不静默丢更新），需先补映射 |
| 识猫函数不在本仓库 | 依赖独立的图像识别函数 | 不部署则识猫页不可用 |
| 版本号会过期 | `functionsCloud/*/index.js` 的 `FUNCTION_VERSION` 才是准的 | 不要拿文档里的数字当验收标准 |
| 运行时锁死 Node **18.18.2** | 支付宝云只提供 `NODE JS 18`；`cloudbaserc.json` 的 `runtime` 字段会被忽略（改成 `Nodejs20` 部署显示成功，实际仍是 18.18.2） | Node 18 已于 2025-04 EOL，不再有安全补丁；依赖不能选 `engines` 要求 ≥19 的版本（本地 Node 22 装得上，云端运行会炸） |

## 5. 开发时容易踩的坑

| 现象 | 原因 | 处理 |
|---|---|---|
| 所有需要登录的接口都返回 `needLogin` | 环境变量没配，或 AppSecret 不对 | 补齐 `MP_APPID`/`MP_SECRET`，看云函数日志里 `jscode2session` 的 `errcode` |
| 请求报鉴权失败 / 401 / 403 | AK/SK 错误、被轮换，或 `appId` 不被接受 | 核对 AK/SK；`appId` 填微信小程序 AppID，若仍失败可尝试去掉该字段 |
| 首页首屏偶发空白 | 首屏查询早于登录完成 | 设计如此（`dbOp` 放行匿名只读），若持续空白查 `dbOp` 日志 |
| 写入报「集合不存在 / collection not found」 | 极少见，集合是写入时自动建的 | 检查云函数是否连了正确的环境；手动在控制台建一次也可绕过 |
| 改了 `dbOp` 白名单结果没生效 | 函数没重新部署 | `npm run deploy`，再用自检页确认版本号变了 |
| 上传照片报 `ERR_REQUIRE_ESM`（`decode-uri-component/index.js` 是 ES Module） | `unionOp/package.json` 的 `overrides` 把它钉到了 0.4+（ESM only），而 `minio@8 → query-string@7` 是 CommonJS，只能吃 0.2.x | 覆盖版本改成 `0.2.2`（仍是修复了 ReDoS 的版本），重新 `npm run deploy` |
| 本地 `npm install` 报 `EBADENGINE` | 各函数 `package.json` 声明了 `"engines": { "node": ">=18 <19" }`，本地是 22 | 刻意的：提醒你已经离开目标运行时。部署时依赖在云端装，不受影响 |
| 改了 `package.json` 但版本没变 | 云端按 `package-lock.json` 装依赖，lock 没跟着更新就会装回旧版本 | 改完在该函数目录跑 `npm install --package-lock-only`，**lock 必须提交**（unionOp / timeTrigger 两份都要） |
| 按日期范围查出来永远是 0 条（榜单空白、关注流没内容、统计页本月新增为 0） | 库里日期字段是 `date` 类型，但查询值直接传 `new Date()` 或 ISO 字符串时，服务端按 `string` 比较，类型不匹配 → **静默返回 0 条，不报错** | 范围条件必须写成 MongoDB Extended JSON：`{ $gte: { $date: d.toISOString() } }`。用 `dateQuery.js`（云函数侧）或 `miniprogram/utils/dateQuery.js`（前端侧）的 `gt/gte/lt/lte`，不要手写 |
| 「本月」数据每月 1 号前 8 小时对不上、事件日期显示早一天 | 云端容器 **TZ = UTC**，`new Date(y, m, 1)` / `getMonth()` / `getDate()` 取到的都是 UTC 分量 | 需要北京时间的地方先 `+8h` 再取 UTC 分量，或 `new Date(Date.UTC(...) - 8h)`。参考 `getPhotoRank.js` 的 `firstDay`、`timeTrigger/index.js` 的 `beijingToday()` |
| 同一字段既存 `date` 又存 `string`：排序错乱、范围查询只命中一部分 | 写入代码把 `new Date().toISOString()` 的**结果**直接塞进库（历史遗留：`updateCat` 的 create_time/update_time/adopt_time、`medicalOp` 的 sterilized_time 曾这么写） | 写库的日期一律用 `new Date()` 对象；`toISOString()` 只用于日志和查询条件（`{$date: ...}`）。改完跑 `node maintenance/scripts/typecheck.mjs`，退出码非 0 就是还有混类型 |

部署过程中的报错（环境变量、域名、消息模板、审核被拒等）见部署 skill 的排查手册。
