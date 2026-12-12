## 新增「猫乐园」小游戏模块

给猫谱增加一套校园猫咪主题的小游戏大厅，含四款游戏和统一成绩榜。所有文案走 `config.text.game.*`，任何学校改配置即可使用自己的品牌和措辞。

### 功能

- **猫乐园大厅** `pages/game/index`：四款游戏入口、本机最佳分、成绩榜入口；首页浮标 + 关于页卡片两个入口，管理员可在「页面配置 → 猫乐园」关闭
- **猜猜我是谁**：限时赛（每题 10 秒，速度计分）/ 闯关（答错结束）双模式；遇到去喵星或失踪的猫咪，揭晓答案后显示一段纪念文字（文案在 `utils/guess.js`，按状态随机）
- **猫咪拼图**：3×3 / 4×4 / 5×5，无空格拖拽/点选两块交换；精选照片池 + 本机「不适合」排除名单；结算可跳猫档案
- **记忆翻牌**：6 / 8 / 12 对，配对翻牌
- **合成咪**：2048 玩法，Lv.5 / 8 / 10 三档目标，方块用真实猫照 + 左下角等级角标
- **统一成绩榜**：11 个模式（sprint/challenge、puzzle3/4/5、memory6/8/12、merge5/8/10）在同一个 `game_rank` 集合按 `mode` 严格隔离；每人每模式一条，含单次最高/总分两榜，同分时步数少者、场次少者优先

### 复用与不复用说明（对照 PR_REVIEW_CHECKLIST 第 1/3/5 节）

**已复用的现成能力**
- 颜色、间距、圆角、字号、阴影全部引用 `app.wxss` 的 `--color-*` / `--space-*` / `--radius-*` / `--font-size-*` / `--shadow-*`，页面 WXSS 无硬编码 hex
- 榜单弹层复用 `popup` + `popupHeader` 组件（原计划自建 `rank-mask`/`rank-panel`，改为组件三段式结构）
- 结算页和拼图大图预览复用 `mask` 组件（自带触摸穿透保护与层级管理）
- 图片签名走 `utils/common.js` 的 `signCosUrl`，题库查询走 `dbOp` 只读代理
- 分享走 `utils/utils.js` 的 `shareTo`；乱序走同文件的 `shuffle`
- 入口开关沿用 `setting` 的 `getGlobalSettings`，与现有功能开关机制一致

**没有新建组件**：四款游戏均为独立页面，游戏棋盘/计时/计分属于页面级逻辑，不涉及可跨页复用的 UI 单元。榜单列表行、选项按钮、结果卡片都是页面内普通视图，与 `components/` 下现有组件（catChip / catSheet / badgeRank / photoRank 等）职责不同——前者是业务组件（猫选择、徽章、照片榜），后者是游戏专属布局，强行复用会引入与游戏无关的行为。

**未改公共样式**：本次改动只在游戏页 WXSS 与 `genealogy.wxss` 末尾增加一个浮标 selector，没有修改 `app.wxss`、`pages/public/wxss/` 或任何现有组件的样式，因此不是全局问题，不碰公共文件。

### 数据与设计说明（第 6/7 节）

- **为何新建 `game_rank` 集合**：现有 `badge_rank` 存徽章获得次数、`photo_rank` 存照片热度、`achievement` 存成就定义，都无法表达「每人每模式的最高分/总分/场次/最佳步数」这一维度；该数据也无法由现有集合计算得出，故新建。字段 `bestScore/totalScore/plays/bestRounds/bestCorrect/nickname/avatarUrl/mdate` 均为原始数据，无冗余可计算字段。
- 老数据兼容：新集合首次查询时自动创建；`gameOp` 返回结构只增不改；未登录可读榜、写成绩校验 `ctx.openid`，前端传入的昵称头像不采信，统一从 `user` 集合读。
- 云函数改动只在 `unionOp` 增加一个 action 及公开读白名单，未新建云函数，无循环内逐条 await。

### 验证

- JS 全量 200 个文件、JSON 96 个文件语法检查通过
- 五款游戏页 WXML 标签闭合校验通过
- 品牌硬编码扫描：`pages/game/` 与 `utils/guess.js` 无「光华/喵友/笃行/中大」残留
- 限制：本机无上游 AppID 对应的上传私钥，未跑 `miniprogram-ci preview`；合入后请在开发者工具里编译并真机确认五个分包页面
