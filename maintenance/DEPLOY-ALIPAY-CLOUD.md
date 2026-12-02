# 支付宝云部署指南

> 适用：从本仓库部署一份猫谱。文中提到的路径都相对**仓库根目录**。
> 文中出现的版本号只是写作时的值，会随代码升级而过期。核对时以 `functionsCloud/*/index.js`
> 里的 `FUNCTION_VERSION` 为准，不要拿本文的数字当验收标准。

云能力跑在**支付宝云（小程序云）**，照片存腾讯云 COS。按下面的顺序走一遍即可。

---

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

### 代码地图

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
│   └── dbOp.js             # 前端只读代理
└── timeTrigger/            # 定时任务（照片处理、榜单、COS 缓存）
```

---

## 2. 前置条件

- 微信小程序 AppID + AppSecret（小程序后台可见）
- 支付宝云环境一个，能拿到 **环境 ID、网关地址、AK、SK**
- Node.js 18+、微信开发者工具
- 腾讯云 COS 存储桶（可选，不配则照片上传相关功能不可用）

---

## 3. 支付宝云环境准备

1. 开通「支付宝小程序云」，创建一个环境。
2. 在 **环境管理 → 环境概览** 记下四个值：

   | 名称 | 形如 |
   |---|---|
   | 环境 ID | `env-xxxxxxxxxxxx` |
   | 网关地址 | `https://env-xxxxxxxxxxxx.api-hz.cloudbasefunction.cn` |
   | AK | 一串字母数字 |
   | SK | 一串字母数字 |

3. 在 **函数服务** 里先建两个函数：`unionOp`、`timeTrigger`（代码在第 7 节上传）。

> AK/SK 会被打进小程序包，它不是服务端密钥级别的保密。真正的防线在云函数侧
> （只读代理、token 鉴权、服务端动作封禁）。建议定期轮换 AK/SK，轮换时只改一个文件。

---

## 4. 小程序端配置

### 4.1 密钥文件

```bash
cp miniprogram/appSecret.demo.js miniprogram/appSecret.js
```

填入自己的值：

```js
module.exports = {
  alipay_cloud: {
    envId: "env-xxxxxxxxxxxx",
    endpoint: "https://env-xxxxxxxxxxxx.api-hz.cloudbasefunction.cn",
    secretId: "你的 AK",
    secretKey: "你的 SK",
    appId: "你的微信小程序 AppID",
  },
}
```

`miniprogram/appSecret.js` 已在 `.gitignore` 里（`.gitignore` 第 18 行），不要用
`git add -f` 强行提交。

### 4.2 config.js

| 字段 | 改为 |
|---|---|
| `app_id` | 你的微信小程序 AppID |
| `map_center` | 你所在区域的默认中心点 |

`map_center` 建议一并改成本地坐标，这是地图页的默认中心点。

---

## 5. 安装依赖并构建 npm

```bash
cd miniprogram
npm install
```

**构建 npm 二选一：**

| 方式 | 操作 | 适用 |
|---|---|---|
| 命令行（推荐） | 仓库根目录 `npm install` → `npm run build:npm` | 可脚本化、CI |
| 开发者工具 | 工具 → 构建 npm | 纯图形界面操作 |

命令行方式走的是 `miniprogram-ci` 的 `packNpmManually`（已写在根目录 `package.json` 的
devDependencies 里），不需要上传密钥，只做本地构建，效果等价于开发者工具的「构建 npm」。
注意它是**两个目录各装一次依赖**：根目录装 `miniprogram-ci`，`miniprogram/` 装小程序自身的依赖。

`miniprogram_npm/` 和 `node_modules/` 都不入库，换台机器要重新构建；
漏掉这一步会报 `module '.../@alipay/faas-web-sdk.js' is not defined`。

---

## 6. 微信后台域名白名单

小程序后台 → 开发 → 开发设置 → 服务器域名，把网关地址加到三处：

| 类型 | 值 |
|---|---|
| request 合法域名 | `https://env-xxxxxxxxxxxx.api-hz.cloudbasefunction.cn` |
| uploadFile 合法域名 | 同上 |
| downloadFile 合法域名 | 同上 |

漏配任意一处都会在真机上报 `url not in domain list`，开发者工具里勾了「不校验合法域名」
则看不出来——**发布前务必在真机验证一次**。

---

## 7. 数据库准备

### 7.1 集合

**集合不需要手工创建**：往一个不存在的集合写入时，支付宝云会自动建集合（实测通过）。
所以部署完云函数、配好环境变量就能跑起来，不用先去控制台点二十几个集合。

下表是会用到的集合，供排查数据去向时对照：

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
`medical`、`vaccine` 等一律拒绝——这是刻意设计的，改白名单请先看 `functionsCloud/unionOp/dbOp.js`
顶部的安全约束。

### 7.2 索引

索引**不会**随数据一起迁移，也不会自动生成（SDK 里没有建索引的 API），只能在
控制台集合详情 → 索引里手工建。漏建不会报错，只会在数据量上来后明显变慢。

**全库只有 `photo` 有索引**，其余集合只有默认的 `_id`，所以这项工作量只有三条：

| 索引名 | 字段（顺序不能换） | 下拉里选 | 对应查询 |
|---|---|---|---|
| `photo_mdate` | `mdate: 1` | long | 时间流排序（`sort: {mdate: -1}`） |
| `photo_cat_verified_mdate` | `cat_id: 1, verified: -1, mdate: 1` | varchar / bool / long | 猫详情与关注流：`{cat_id, verified: true}` + 按 `mdate` 倒序 |
| `photo_verified_checktime` | `verified: 1, check_time: -1` | bool / long | 审核列表 |

三条都是**不唯一、不稀疏**（表单默认选中「唯一」，必须手动改）。

表单第三列「类型」的下拉只有 `varchar` / `int` / `bool` / `long` / `float` / `double` /
`array` 七个，**没有 `date`**。日期字段选 `long`：Date 在 BSON 里就是 64 位整数毫秒
时间戳，而且这一列只是控制台的字段声明，真正的索引定义只有「字段名 + 升降序」。

复合索引的字段顺序按上表逐行录入，顺序颠倒这条索引就白建。
索引名称代码里没有任何引用，可以随便起。

---

## 8. 部署云函数

两个函数的代码分别在 `functionsCloud/unionOp` 和 `functionsCloud/timeTrigger`。
依赖 `@alipay/faas-server-sdk` 已经写进各自的 `package.json`。

### 8.1 环境变量（两个函数都要配）

密钥不进数据库，全部走环境变量。控制台路径：云函数详情 → 环境变量（可配全局或单个函数）。

| 变量 | 必需 | 说明 |
|---|---|---|
| `MP_APPID` | 是 | 微信小程序 AppID |
| `MP_SECRET` | 是 | 微信小程序 AppSecret，用于 `jscode2session` 与订阅消息 |
| `OSS_ENDPOINT` | 是 | COS 地域域名，如 `cos.ap-guangzhou.myqcloud.com` |
| `OSS_BUCKET` | 是 | 存储桶名，如 `maopu-1251740905` |
| `OSS_SECRET_ID` | 是 | 腾讯云子账号 SecretId |
| `OSS_SECRET_KEY` | 是 | 腾讯云子账号 SecretKey |
| `OSS_PORT` | 否 | COS 端口，默认 443 |

少配一项，对应能力会直接抛「缺少环境变量 XXX」，不会静默降级。
推荐配成**全局环境变量**（环境维度，两个函数共用一份），省得重复填。
CPT 命令行没有环境变量相关参数，只能在控制台配。

> 平台自己的 AK/SK 不用配：`@alipay/faas-server-sdk` 运行时从平台取凭证，`init()` 无参即可。

### 8.2 unionOp

| 配置 | 建议值 |
|---|---|
| 运行时 | NODE JS 18 |
| 内存 | 1 GB（控制台档位是 500 MB / 1 GB / 2 GB，选 1 GB 更稳） |
| 超时 | 60 s |
| 依赖 | 云端安装依赖，或本地 `npm install` 后连 `node_modules` 一起打包上传 |

上传后在控制台「试运行」填：

```json
{ "deploy_test": true }
```

返回一串以 `v` 开头的版本号（即 `functionsCloud/unionOp/index.js` 里的 `FUNCTION_VERSION`）
就说明代码生效；报错或空值说明没传上去。升级代码时 `FUNCTION_VERSION`、
`miniprogram/pages/debug/deployTip/deployConfig.js` 里的期望值要一起改。

### 8.3 timeTrigger

| 配置 | 值 | 原因 |
|---|---|---|
| 运行时 | NODE JS 18 | |
| 内存 | **1 GB** | jimp + 双字体 + COS SDK 同时加载，500 MB 会 OOM |
| 超时 | **60 s** | 平台上限就是 60 s，创建时默认即为此值，无需改 |
| 定时触发器 | 见第 9 节 | `0 */5 8-23 * * ?`，与批量上限、60 s 超时配套 |

`photoProcess` 的内部时间预算（`TOTAL_BUDGET_MS`）是 **45 s**，故意比超时低 15 s。
贴着 60 s 写的话，最后一张照片会正好撞上平台硬超时被砍断，而且被砍断时 retry 计数不累加，
下一轮还会重试同一张——看起来像卡住。

试运行 `{ "deploy_test": true }` 应返回 `functionsCloud/timeTrigger/index.js` 里的
`FUNCTION_VERSION`，不是报错就说明部署成功。

`timeTrigger` 目录里有 `fonts/`（约 9 MB 字体），上传时别漏。

### 8.4 用 CPT 命令行部署（可选）

支付宝云官方 CLI（CloudPiloT，可执行文件 `cpt`）支持部署函数，适合想脚本化或不想开控制台的人。
它要求的是**支付宝小程序 AppID + CPT 密钥**（控制台生成，专供 CLI），**不是 AK/SK**。

```bash
# 1. 登录（凭据存在 ~/.cpt/credential.yaml，不进仓库）
./cpt login -a <支付宝小程序AppID> -k <CPT密钥>

# 2. 环境名，注意是"名称"不是环境 ID
./cpt cloudbase env list

# 3. 首次创建（会交互式询问运行环境、内存、网络访问）
./cpt cloudbase fn deploy unionOp --create
./cpt cloudbase fn deploy timeTrigger --create

# 4. 之后改代码只更新，不再交互
./cpt cloudbase fn deploy unionOp
./cpt cloudbase fn deploy timeTrigger

# 5. 远端调用，验证版本号
./cpt cloudbase fn invoke unionOp -e <环境名> -p deploy_test=true
```

几个实测踩到的点：

- `-e` 参数要填**环境名称**（如 `maopu`），填环境 ID 会报「环境不存在」。
- `--create` 是**交互式**的，会让你选运行环境 / 内存 / 网络访问方式 / 函数描述。
  非 TTY 环境（CI、管道）会直接报「获取输入信息失败：Incorrect function.」，
  所以首次创建最好在带终端的机器或控制台做一次，后续更新就可以纯命令行了。
- 创建时**没有「超时」这一项**。实测两个函数创建后默认就是 **60 s**（平台上限）：
  跑一个 50 s 的空转能正常返回，65 s 的在 60.2 s 被网关硬杀并报 `Function Run Timeout Error`。
  所以这一项**不用去控制台动**。

**CLI 的能力边界**（查的是 `cpt` 二进制里全部 7 个 faas 接口，不是猜的）：

| 能不能用 CLI 做 | 事项 |
|---|---|
| 能 | 创建 / 更新代码 / 调用 / 列函数 / 删除 / 下载代码 |
| 不能 | 改函数配置（内存、超时、环境变量） |
| 不能 | 定时触发器 |
| 不能 | 数据库的任何操作（建集合、建索引、导数据）—— `cpt migrate` 是给云托管用的，只有只读的库查询 |

后三项都只能在控制台点。
- `cloudbaserc.json`（放仓库根目录，含个人环境名，别提交）用来告诉 CLI 函数目录：

  ```json
  {
    "version": "1.0",
    "env": "<环境名称>",
    "functionRoot": "./functionsCloud",
    "functions": [
      { "name": "unionOp", "path": "./unionOp", "main": "index.main", "timeout": 60 },
      { "name": "timeTrigger", "path": "./timeTrigger", "main": "index.main", "timeout": 60 }
    ]
  }
  ```

---

## 9. 定时触发器

只需要给 `timeTrigger` 配**一条**触发器，`unionOp` 不需要。

| 项 | 值 |
|---|---|
| 目标函数 | `timeTrigger` |
| 触发周期 | `0 */5 8-23 * * ?` |
| 参数 | `{}`（留空） |
| 时区 | 北京时间（UTC+8） |

**只能用控制台配。** CPT 命令行没有触发器相关命令，`cloudbaserc.json` 也不支持声明触发器。
表达式是 6 段 Quartz 风格（秒 分 时 日 月 周），不是 Unix cron 的 5 段，也不是 ant 的 7 段。
上面这条的含义是：每天 8:00 到 23:55，每 5 分钟触发一次，首轮 8:00:00，末轮 23:55，共 192 轮。

平台按 UTC+8 解释这个表达式，不需要换算。验证方法：看 `setting` 集合里 `_id: rankDailyGate`
的 `lastRunAt`，它是 `...T00:00:xxZ`（UTC 零点）就说明首轮落在北京时间 8:00。

这条触发器的三个影响，配之前要清楚：

1. **0:00–8:00 不处理照片。** `photoProcess` 不跑，这段时间审核通过的照片要等 8:00 那一轮
   才开始压缩。夜里没人审核的话这一步没有实际损失。
2. **榜单在 8:00 更新，不是 0 点。** 榜单不是按「0 点触发」判断的，而是「当天第一次触发时执行」：
   函数在 `setting` 用 `_id: rankDailyGate` 记 `lastRunDate`，值不等于今天才算一遍。所以首轮
   8:00 就是当天的算榜时刻，不会漏算。想立刻重算，试运行传 `{ "force_rank": true }`。
3. **COS 临时凭证缓存会断档。** 触发器每轮顺带调一次 `getTempCOS` 续期缓存（1 小时 TTL），
   0–8 点不跑缓存会过期。但前端上传前会自己调 `getTempCOS`（公开 action），过期只是多一次
   STS 请求，不影响上传。

想让夜间也处理照片，把周期改成 `0 */5 * * * ?` 即可。空跑成本可以忽略：`countPhoto` 有
`photo_count_at` 水位，没有新照片时只查一轮就返回；`photoProcess` 查「已审核且未压缩」，
命中 0 条时几乎不耗时。

---

## 10. 上线前验证

| 检查项 | 方法 | 预期 |
|---|---|---|
| 云函数已生效 | 试运行 `{"deploy_test": true}` | 返回各自的 `FUNCTION_VERSION`，不是报错 |
| 密钥与网关 | 开发者工具里跑首页 | 控制台无 401/403，首页有数据 |
| 登录态 | 首次进入小程序 | `session` 集合出现新文档，`expire_at` 约 7 天后 |
| 数据库读 | 首页、详情页、榜单页 | 正常出数据；云函数日志里有 `dbOp` 记录 |
| 数据库写 | 发一条留言 / 点一次赞 | `comment` / `inter` 有新文档，且 `openid` 是你的 |
| 照片链路 | 上传一张照片并经审核 | COS 有文件；等 ≤5 分钟（8:00–23:55 之外要等到 8:00），`photo_compressed` 被回填 |
| 域名白名单 | **真机**打开小程序 | 无 `url not in domain list` |
| 自检页 | 小程序内打开 `pages/debug/deployTip` | 各项通过 |

自检页会校验函数版本号，是最快的整体体检入口。

---

## 11. 已知限制

| 限制 | 说明 | 影响 |
|---|---|---|
| 前端无数据库直连 | Web SDK 只支持 `callFunction` 和文件存储 | 新增前端查询要经 `dbOp` 白名单，或加 action |
| `dbOp` 只读 | 刻意不提供写操作 | 前端新增写需求必须走后端 action，不能直连 |
| 一批最多 20 个查询 | `db.js` 合批上限 | 一屏超过 20 个查询会拆成多批 |
| 单次查询最多 1000 条 | 适配层 `MAX_LIMIT` | 超过要分页 |
| 默认超时 5 秒 | `utils/cloud/index.js` 的 `DEFAULT_TIMEOUT` | 长任务（如识猫推理）要用 `app.cloud.transport.setTimeout(30000)` 临时调大 |
| `update` 无 upsert | 支付宝云 `update` 不支持 upsert | 适配层在 `findOneAndUpdate` 里手工兜底；其它 upsert 场景要自己先查后写 |
| 更新操作符有限 | `$set/$inc/$unshift/$addToSet/$pull/$unset` 等已映射 | 遇到未映射的操作符适配层会直接抛错（不静默丢更新），需先补映射 |
| 识猫函数不在本仓库 | 依赖独立的图像识别函数 | 不部署则识猫页不可用 |

---

## 12. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面一直空白/报错，控制台提示进入 Demo 模式 | `appSecret.js` 缺失或 `alipay_cloud` 为空 | 按第 4 节补齐，四个必填项为 `envId`/`secretId`/`secretKey`（`endpoint` 可省） |
| `url not in domain list` | 域名白名单没配全 | request / uploadFile / downloadFile 三处都要加 |
| `module '.../@alipay/faas-web-sdk.js' is not defined` | 没构建 npm | 开发者工具 → 工具 → 构建 npm |
| 调用报「函数不存在或者没有生效的版本」 | 函数没部署，或代码没生效 | 检查函数名、部署状态，试运行 `deploy_test` |
| 请求报鉴权失败 / 401 / 403 | AK/SK 错误、AK/SK 被轮换、或 `appId` 不被接受 | 核对 AK/SK；`appId` 填微信小程序 AppID，若仍失败可尝试去掉该字段 |
| 所有需要登录的接口都返回 `needLogin` | 环境变量没配，或 AppSecret 不对 | 补齐 `MP_APPID`/`MP_SECRET`（见 8.1），看云函数日志里 `jscode2session` 的 `errcode` |
| 首页首屏偶发空白 | 首屏查询早于登录完成 | 设计如此（`dbOp` 放行匿名只读），若持续空白查 `dbOp` 日志 |
| 照片一直不出现 | 定时触发器没配，或 `photoProcess` 报错 | 看 `timeTrigger` 日志的 `processed`/`ok` 字段，内存不足会 OOM |
| 写入报「集合不存在 / collection not found」 | 极少见，集合是写入时自动建的 | 检查云函数是否用了正确的环境；手动在控制台建一次也可绕过 |
| 榜单不更新 | 当天已算过 | 试运行 `{"force_rank": true}` 强制刷新 |
| `cpt` 报「获取输入信息失败：Incorrect function.」 | `fn deploy --create` 是交互式命令，当前环境没有终端 | 在带终端的机器上创建一次，或直接在控制台建函数 |
| `cpt` 报「xxx 环境不存在」 | `-e` 传了环境 ID | 改传**环境名称**，用 `cpt cloudbase env list` 查 |
