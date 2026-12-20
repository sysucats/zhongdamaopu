# 猫猫表情包（详情页展示 / 上传 / 先审后发）

给猫猫详情页加一个可选的「猫猫表情包」模块：展示已通过审核的猫猫表情包，登录用户可上传、分享或保存，管理员在管理后台审核。不配置也不影响现有部署；集合无需手工创建，首次上传写入时支付宝云会自动建 `sticker` 集合。

## 它做什么

| 位置 | 能力 |
| --- | --- |
| 详情页「猫猫表情包」卡片 | 展示已通过的表情包；首屏只加载 3 张（总数另查 `count`），点「展开全部 N 张」再拉已通过列表（单次最多 100 条，`dbOp` 默认上限）；待审图片单独显示在「审核中/待审」区 |
| 卡片右上角「上传」 | 选 1 张图（相册/拍照）→ 微信选图压缩 → 超过 5MB 再压一次 → 直传 COS `/sticker/{catId}/{uuid}.{ext}` → 入库 `sticker`（`verified:false` 待审） |
| 点击表情包 | 调起微信「发送给朋友 / 保存图片」面板（`wx.showShareImageMenu`）；不可用时退回全屏预览（长按可保存） |
| 管理员长按 | 快捷删除（确认后 `curdOp remove`），不用进审核页 |
| 我的 → 管理后台 → 表情包审核 | 待审核（预览 / 通过 / 驳回）+ 审核记录（分页 20 条，可删除） |

空卡片不会展示给普通用户；没有内容时只有管理员或可上传用户能看到空态提示。

## 审核流程与权限

1. 上传：`add sticker` 权限 0（任意已登录用户），`curdOp` 的 add 分支对 `sticker` 做字段白名单（只收 `cat_id`、`url`），校验 `url` 必须位于 `/sticker/{cat_id}/` 下且不与已有记录重复，强制 `verified:false`，`_openid`、`create_date` 由服务端写入，客户端无法直接上传「已通过」的图。
2. 待审可见性：前端只把 `verified:false` 且 `_openid` 等于本人的记录放进「我的表情包审核中」；管理员可见全部待审。
3. 审核：`stickerManage` 用 `checkAuth(this, 1)`（一级及以上管理员）；`update/remove sticker` 权限均为 1。
   - 通过：`update sticker` 写 `verified:true`、`check_time`、`manager_openid`；
   - 驳回 / 删除：`remove sticker` 先调用 `deleteCosFiles` 清理对应 COS 文件（只删 `/sticker/{cat_id}/` 下的地址，失败只记日志不影响删记录），再物理删记录。管理员在详情页长按删除同样走 `remove sticker`。
4. 上传开关复用「上传喵照」的 `checkCanUpload()`（`pageSettings`），没有新增独立权限位。

## 实现路径

### 新增文件（9 个，约 858 行）

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| `miniprogram/components/stickerBoard/stickerBoard.js` | 266 | 详情页表情包组件：加载/首屏 3 张 + 展开、上传（类型/大小校验 + 二次压缩）、点击分享、管理员长按删除 |
| `miniprogram/components/stickerBoard/stickerBoard.json` | 5 | 组件声明，`styleIsolation: apply-shared` |
| `miniprogram/components/stickerBoard/stickerBoard.wxml` | 49 | 卡片结构：标题、上传按钮、待审区、已通过宫格、展开按钮、空态 |
| `miniprogram/components/stickerBoard/stickerBoard.wxss` | 143 | 卡片样式（独立类名前缀 `sticker-`，变量对齐详情页其他卡片） |
| `miniprogram/pages/manage/stickerManage/stickerManage.js` | 196 | 审核页逻辑：待审核（全量拉取）、审核记录（分页）、预览、通过、驳回、删除 |
| `miniprogram/pages/manage/stickerManage/stickerManage.json` | 6 | 页面配置，引入 `no-auth`，标题「表情包审核」 |
| `miniprogram/pages/manage/stickerManage/stickerManage.wxml` | 55 | 审核页结构：待审核/审核记录两个 tab、卡片、操作按钮 |
| `miniprogram/pages/manage/stickerManage/stickerManage.wxss` | 107 | 审核页样式 |
| `miniprogram/pages/public/wxss/iconfont-sticker.wxss` | 31 | 表情包独立图标字体（见下节） |

### 修改已有文件（7 个，+31/-1 行）

| 文件 | 改动 |
| --- | --- |
| `miniprogram/app.json` | `pages/manage` 子包 pages 增加 `stickerManage/stickerManage` |
| `miniprogram/app.wxss` | 在 `@import "./pages/public/wxss/iconfont.wxss";` 后增加 `@import "./pages/public/wxss/iconfont-sticker.wxss";` |
| `miniprogram/pages/genealogy/detailCat/detailCat.json` | `usingComponents` 增加 `"stickerBoard": "/components/stickerBoard/stickerBoard"` |
| `miniprogram/pages/genealogy/detailCat/detailCat.wxml` | 在猫际关系模块之后、`<!-- info end -->` 之前放置 `<stickerBoard catId="{{cat._id}}" isManager="{{is_manager}}" />` |
| `miniprogram/pages/info/info.js` | 管理后台菜单加「表情包审核」（`icon-sticker-entry`、`numChkStickers`）；`onShow` 统计 `sticker` 待审数并 setData |
| `functionsCloud/unionOp/curdOp.js` | `permissionNeed`：`add.sticker=0`、`update.sticker=1`、`remove.sticker=1`；add 分支对 `sticker` 做字段白名单、校验 `/sticker/{cat_id}/` 归属与防重并强制 `verified:false`；remove 分支清理对应 COS 文件后再删记录 |
| `functionsCloud/unionOp/dbOp.js` | `ALLOWED_COLLECTIONS` 增加 `'sticker'`（前端只读查询经 `unionOp/dbOp`） |

`miniprogram/pages/info/info.wxml` 的宫格模板已经是 `class="iconfont {{item.icon}}"` + `nums[item.num]`，无需修改。

## 图标说明

图标放在独立文件 `miniprogram/pages/public/wxss/iconfont-sticker.wxss`，不合并进主 `iconfont.wxss`，避免以后合并上游时冲突。字体文件以 base64 TrueType 内嵌，无额外图片或 CDN 依赖。

| 图标 | 字体 family | 码点 | CSS 类 | 使用位置 |
| --- | --- | --- | --- | --- |
| 表情包订阅（宫格入口） | `iconfont-sticker` | `\e552` | `.icon-sticker-entry:before` | 我的 → 管理后台 → 「表情包审核」宫格（`info.js` 菜单项 `icon: "icon-sticker-entry"`，WXML `<view class="iconfont {{item.icon}}">`） |
| 猫头贴纸（卡片标题） | `iconfont-sticker2` | `\e635` | `.icon-sticker-title:before` | 详情页卡片标题（`stickerBoard.wxml` 的 `<view class="icon-sticker-title"></view>`） |

- 两个字形来自 iconfont.cn 下载包，各自只含单个字形，因此拆成两个 `@font-face` family。
- `.icon-sticker-entry:before` 用 `font-family: "iconfont-sticker" !important` 覆盖 `.iconfont` 继承的字体；`.icon-sticker-title` 在 `iconfont-sticker.wxss` 和 `stickerBoard.wxss` 都有声明（组件样式兜底），修改尺寸/颜色时两处一起改。
- 替换图标时只需替换对应 `@font-face` 和码点，不影响业务代码。

## 数据与存储

集合 `sticker` 字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `_id` | string | 记录 ID |
| `cat_id` | string | 所属猫猫 `_id` |
| `url` | string | COS 裸地址（私有桶，展示前用 `signCosUrl` 签名；库里不存临时地址） |
| `verified` | boolean | `false` 待审 / `true` 已通过；add 时由云函数强制写 `false` |
| `_openid` | string | 上传者 openid，云函数 add 时自动写 |
| `create_date` / `mdate` | Date | 上传时间 / 更新时间 |
| `check_time` | Date | 审核通过时间（仅通过时写） |
| `manager_openid` | string | 审核管理员 openid（仅通过时写） |

- 文件路径：`/sticker/{catId}/{uuid}.{ext}`（与猫照片、医疗照片前缀隔离）。
- 不经过 `timeTrigger` 照片处理管线（新集合不会被扫到），所以表情包**不加水印**。
- 驳回/删除时同步删除对应 COS 对象（复用 `deleteCosFiles`，与照片/医疗记录删除同一套清理逻辑；只删除 `/sticker/{cat_id}/` 下且 URL 归属校验通过的地址，避免伪造 URL 误删其他文件）。若 COS 清理失败只记日志，数据库记录仍会删除；极端情况下遗留文件可在 COS 配生命周期规则或手工清理。
- 组件里待审查询带 `limit: 50`（仅取最近 50 条）；审核页的待审核列表不分页、未显式传 limit，受 `dbOp` 默认单次 100 条上限约束（超出时只返回前 100 条）。审核记录按 20 条分页。

## 部署步骤

1. **无需手工建集合**：往不存在的集合写入时支付宝云会自动建集合（见 `maintenance/ARCHITECTURE.md`「集合清单」）；首次上传成功入库时 `sticker` 自动创建。首次上传前读取 `sticker` 若报错会被 `try/catch` 容错为空，同时管理员/可上传用户仍会看到空卡片和「上传」按钮，不会卡在无入口。集合建好后可选在控制台加索引提升查询速度（例如 `cat_id + verified + create_date`、`verified + create_date`），不加也不影响功能。
2. 重新部署 `unionOp` 云函数（包含 `curdOp.js`、`dbOp.js` 改动）。
3. 重新编译小程序 / 上传体验版。
4. 不需要新增环境变量、API Key 或定时触发器；也不需要执行数据迁移（本 PR 不含任何线上数据文件）。

## 验收步骤

1. 用管理员账号进任意猫详情页，应看到「猫猫表情包」卡片（空态 + 「上传」按钮）。
2. 普通账号：看不到空卡片；有已通过表情包时能看到卡片内容，但看不到「待审区」里别人的图。
3. 普通账号在有内容或可上传时点「上传」选一张图 → 提示「已提交，审核通过后展示」；卡片待审区出现「我的表情包审核中」。
4. 管理员进「我的 → 管理后台 → 表情包审核」：待审核 tab 看到该图、猫名、上传者、时间；点通过 → 图片进入详情页已通过列表。
5. 再传一张并驳回/删除 → 待审区消失，详情页不展示。
6. 审核记录 tab：分页加载，显示审核人、通过时间，可删除。
7. 点已通过表情包能调起发送给朋友/保存图片；管理员长按已通过表情包能删除。
8. 检查 `curdOp` 权限：非管理员直接调用 `update/remove sticker` 应返回 `not a manager`；客户端传 `verified:true` 入库仍为 `false`。

## 说明

- 仅支持 `jpg` / `jpeg` / `png` / `webp` 静态图，单张 ≤ 5MB；不支持 GIF。
- 本 PR 只包含表情包功能（新增 9 文件 + 修改 7 文件），不含主题色、MeowID 识猫或其他个性化改动，也不含真实用户数据/环境 ID。
