# 支付宝云部署指南

> 适用：从本仓库全新部署一份猫谱，或把已有的 EMAS 版迁移到支付宝云。
> 本文对应代码版本：`unionOp` v1.12 / `timeTrigger` v1.8 / 小程序 v1.20.6。

猫谱的云能力已经从阿里云 **EMAS Serverless** 迁移到 **支付宝云（小程序云）**。
两个平台的能力差异不小，直接照 EMAS 的经验配置会踩坑，下面按顺序走一遍即可。

---

## 1. 架构与迁移要点

| 层 | 实现 | 说明 |
|---|---|---|
| 小程序端 | `@alipay/faas-web-sdk`，`runtime: 'WEICHAT_MINI'` | 微信小程序只能用 Web SDK（AK/SK 签名）访问支付宝云 |
| 前端 → 数据库 | 云函数 `unionOp` 的 `dbOp` 动作 | **Web SDK 没有数据库能力**，前端所有 db 查询走云函数中转 |
| 前端 → 业务 | 云函数 `unionOp` 的各个 action | 与原 EMAS 版一致，共 30+ 个 action |
| 云函数底层 | `@alipay/faas-server-sdk` | 由 `functionsCloud/*/_adapter.js` 包装成 EMAS 的 `ctx.mpserverless` |
| 用户身份 | 自建登录态 | `wx.login` → `jscode2session` → 自签 token 存 `session` 集合（7 天） |
| 照片存储 | 腾讯云 COS（未迁移） | 云函数签发 STS 临时凭证给前端 |

三个必须知道的事实：

1. **前端不能直连数据库**。EMAS 时代前端有 145 处 `db.collection(...).find()` 直调；
   支付宝云 Web SDK 只提供 `callFunction` 和文件存储。这些查询现在统一由
   `miniprogram/utils/cloud/db.js` 合并成一批，发给云函数 `dbOp`。
2. **`dbOp` 是只读代理**，有集合白名单、条数上限（单次 100，最多 1000，一批最多 20 个查询），
   并禁用 `$out/$merge/$where/$function` 等阶段。它不是通用数据库通道。
3. **身份是自己签发的**，不是平台给的。所以第一次进小程序会多一次 `wx.login` + 换 token 的
   往返，之后走本地缓存。

### 代码地图

```
miniprogram/
├── appSecret.js            # 密钥文件（.gitignore，需自己创建）
├── appSecret.demo.js       # 上面那个文件的模板
├── config.js               # cloud_provider 开关、支付宝云参数引用
└── utils/cloud/
    ├── index.js            # 造出与 EMAS 语义一致的 mpServerless 对象
    ├── auth.js             # 登录态：wx.login → token → storage 缓存
    └── db.js               # db 只读代理，合批后调云函数 dbOp

functionsCloud/
├── unionOp/                # 业务函数（含 login、dbOp、38 个业务 handler）
│   ├── index.js            # exports.main 入口 + 鉴权闸门
│   ├── _adapter.js         # 支付宝云 SDK → EMAS ctx 适配层
│   ├── auth.js             # 登录态签发与解析
│   └── dbOp.js             # 前端只读代理
└── timeTrigger/            # 定时任务（照片处理、榜单、COS 缓存）

functionsEMAS/              # 迁移前的旧后端，保留用于回滚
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
  // 仅当 cloud_provider 回退成 "emas" 时才需要
  space_secret: "",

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
| `cloud_provider` | 保持 `"alipay"` |
| `space_id` / `space_endpoint` | 不用改，只有回滚到 EMAS 时才生效 |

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
所以部署完云函数、配好 `app_secret` 就能跑起来，不用先去控制台点二十几个集合。

下表是会用到的集合，供排查数据去向时对照：

| 集合 | 用途 |
|---|---|
| `app_secret` | 微信 AppID/AppSecret、COS 密钥（**必需**） |
| `session` | 登录态 token（**必需**，由云函数写入） |
| `cat` | 猫猫档案 |
| `photo` / `photo_rank` | 照片 / 拍照榜 |
| `user` / `rating` / `comment` / `inter` | 用户、评分、留言、互动 |
| `badge` / `badge_def` / `badge_rank` / `badge_code` | 徽章体系 |
| `achievement` / `achievement_def` / `achievement_material` | 成就体系 |
| `adoption` / `medical` / `vaccine` | 领养、医疗、疫苗 |
| `news` / `science` / `feedback` / `reward` | 公告、科普、反馈、赞赏 |
| `setting` | 业务配置（关联规则、疫苗类型、榜单闸门等） |

前端只读代理（`dbOp`）另有白名单，只放行其中 16 个集合，`app_secret`、`session`、
`medical`、`vaccine` 等一律拒绝——这是刻意设计的，改白名单请先看 `functionsCloud/unionOp/dbOp.js`
顶部的安全约束。

### 7.2 app_secret 文档

`app_secret` 集合只放**一条**文档，字段如下：

| 字段 | 必需 | 说明 |
|---|---|---|
| `MP_APPID` | 是 | 微信小程序 AppID |
| `MP_SECRET` | 是 | 微信小程序 AppSecret，用于 `jscode2session` |
| `OSS_ENDPOINT` | 否 | COS 地域域名，如 `cos.ap-guangzhou.myqcloud.com` |
| `OSS_BUCKET` | 否 | 存储桶名，如 `maopu-1251740905` |
| `OSS_SECRET_ID` | 否 | 腾讯云子账号 SecretId |
| `OSS_SECRET_KEY` | 否 | 腾讯云子账号 SecretKey |

不配 OSS 四项，小程序可以跑，但照片上传/展示会失败。`cache` 字段由云函数自己维护
（COS 临时凭证缓存 1 小时），不要手写。

### 7.3 索引

索引**不会**随数据一起迁移，也不会自动生成（SDK 里没有建索引的 API），只能在
控制台集合详情 → 索引里手工建。漏建不会报错，只会在数据量上来后明显变慢。

从 EMAS 的导出包里核对过：**全库只有 `photo` 有索引**，其余 20 个集合只有默认的 `_id`。
所以这项工作量只有三条。迁移后原样重建：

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

### 8.1 unionOp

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

返回 **`v1.12`** 说明代码生效。这个版本号是和前端对账用的，改代码请同步改
`functionsCloud/unionOp/index.js` 的 `FUNCTION_VERSION` 与
`miniprogram/pages/debug/deployTip/deployConfig.js`。

> 云函数里不需要配 AK/SK：`@alipay/faas-server-sdk` 运行时从平台环境变量取凭证，
> `init()` 无参即可。

### 8.2 timeTrigger

| 配置 | 值 | 原因 |
|---|---|---|
| 运行时 | NODE JS 18 | |
| 内存 | **1 GB** | jimp + 双字体 + COS SDK 同时加载，500 MB 会 OOM |
| 超时 | **60 s** | 平台上限就是 60 s，创建时默认即为此值，无需改 |
| 定时触发器 | 每 5 分钟 | 与批量上限、60 s 超时配套 |

`photoProcess` 的内部时间预算（`TOTAL_BUDGET_MS`）是 **45 s**，故意比超时低 15 s。
贴着 60 s 写的话，最后一张照片会正好撞上平台硬超时被砍断，而且被砍断时 retry 计数不累加，
下一轮还会重试同一张——看起来像卡住。

试运行 `{ "deploy_test": true }` 应返回 **`v1.9`**。

`timeTrigger` 目录里有 `fonts/`（约 9 MB 字体），上传时别漏。

### 8.3 用 CPT 命令行部署（可选）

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

- **只能用控制台配。** CPT 命令行没有触发器相关命令，`cloudbaserc.json` 也不支持声明触发器。
- 频率：**每 5 分钟**一次，参数留空 `{}`。
- **表达式别照抄 EMAS 的 7 段 ant 写法**（`0 */5 * * * * *`）。两个平台的 cron 方言不同，
  请在控制台触发器页面按其提示填写，以保存时的校验结果为准。
- 榜单（徽章榜、拍照月榜）不是每次触发都算：函数在 `setting` 集合用 `_id: rankDailyGate`
  记录上次运行日期，每天 0 点（北京时间）后第一次触发才执行。想手动刷榜，试运行传
  `{ "force_rank": true }`。

---

## 10. 上线前验证

| 检查项 | 方法 | 预期 |
|---|---|---|
| 云函数已生效 | 试运行 `{"deploy_test": true}` | 返回版本号 `v1.12` / `v1.9` |
| 密钥与网关 | 开发者工具里跑首页 | 控制台无 401/403，首页有数据 |
| 登录态 | 首次进入小程序 | `session` 集合出现新文档，`expire_at` 约 7 天后 |
| 数据库读 | 首页、详情页、榜单页 | 正常出数据；云函数日志里有 `dbOp` 记录 |
| 数据库写 | 发一条留言 / 点一次赞 | `comment` / `inter` 有新文档，且 `openid` 是你的 |
| 照片链路 | 上传一张照片 | COS 有文件；等 ≤5 分钟，`photo_compressed` 字段被回填 |
| 域名白名单 | **真机**打开小程序 | 无 `url not in domain list` |
| 自检页 | 小程序内打开 `pages/debug/deployTip` | 各项通过 |

自检页会校验函数版本号，是最快的整体体检入口。

---

## 11. 从 EMAS 迁移数据

**全新部署不需要这一节。** 只有把老 EMAS 环境的存量数据搬过来时才要读。

坑主要不在"怎么搬"，而在"类型对不对"——搬过去能读出文档，不代表关联查询还能用。

### 11.1 五步流程

1. **停写**：发维护公告，这段时间让小程序只读，否则导出之后的新写入会丢。
2. **导出**：EMAS 控制台的数据导出给的是 **mongodump 格式**（一个 tar.gz，解压后每个集合一对
   `<集合>.bson.gz` + `<集合>.metadata.json.gz`）。`metadata` 里有索引定义，留着对照。
3. **本地转换**：BSON 不能直接进支付宝云控制台，要先转成 NDJSON（一行一条 JSON）。
   转换时必须处理两类类型，见 11.2。
4. **分批写入**：控制台的数据导入只吃 JSON/CSV 且对体积有限制，几十万条基本传不上去。
   写一个一次性云函数按批 `insertMany`，本地脚本用 Web SDK 的 `callFunction` 往里灌。
5. **核对**：逐集合 `count` 与导出条数比对，再抽查关联（某只猫的照片、留言能不能正常显示）。

### 11.2 转换时两个必须处理的类型（实际踩过）

**ObjectId → 字符串。** 老数据里 `_id` 是 ObjectId 与自定义字符串混用的，外键（`cat_id`、
`user_id`、`photo_id` 等）也存成了 ObjectId。全部转成 24 位十六进制字符串，
理由是新代码写入的是字符串，不统一就会出现"同一只猫两种 `cat_id`"：
`where({cat_id: 'xxx'})` 查不到老数据，且不报错。

**Date 要保持日期类型。** 转成 JSON 时很容易变成 `"2024-03-11T10:31:34.837Z"` 这样的字符串，
写回去就成了字符串。按时间排序、按时间范围查询会全部失效。做法是转换时打标记
（如 `{"$date":"..."}`），写入前在云函数里 `new Date()` 还原。

其余类型（数组、嵌套对象、布尔、null、数字）直接透传即可。

### 11.3 一次性导入函数（自包含最小版）

放在任意能部署上去的目录，导完删掉。**必须带一个口令**，否则等于开了个谁都能写的接口：

```js
// index.js —— 临时函数，导完就删
const SECRET = '换成一串随机字符'

function revive(v) {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(revive)
  if (Object.keys(v).length === 1 && v.$date) return new Date(v.$date)
  const out = {}
  for (const k of Object.keys(v)) out[k] = revive(v[k])
  return out
}

exports.main = async (event) => {
  if (!event || event.secret !== SECRET) return { ok: false, errMsg: 'forbidden' }
  const db = require('@alipay/faas-server-sdk').init().database()
  if (event.op === 'count') {
    return { ok: true, total: await db.collection(event.collection).count() }
  }
  const res = await db.collection(event.collection).add({ data: event.docs.map(revive) })
  return { ok: true, inserted: (res && res._ids && res._ids.length) || event.docs.length }
}
```

本地灌数据（Node 18+，AK/SK 见第 3 节）：

```js
// 每批 1000~1500 条、1.5MB 以内；网关实测能吃 8MB，但小批重试更省心
for (const batch of batches) {
  await cloud.callFunction({ name: 'dataImport', data: { secret: SECRET, collection, docs: batch } })
}
```

实测参考：约 20 万条、78MB（解压后），单线程 1500 条/批，三分钟出头灌完。

### 11.4 几条实测结论

- **集合会自动创建**，导入时不用先建。
- **重复 `_id` 会被静默跳过**，不报错也不覆盖。所以导入是可重跑的，但"插入条数"不能当
  成功依据，**只能信 `count`**。
- 刚灌完数据立刻 `count` **偶发返回 0**（写入压力大时明显），等一会儿再查就正常。
  核对数量这一步建议在写入全部结束后单独跑一遍，别把它放进导入循环里。
- 索引不会跟着数据走，控制台手工建（见 7.3）。
- `app_secret` 可以整条导入，但 `cache` 字段建议清空让它重新取。
- `session` 不要导，旧 token 支付宝云本来就不认，用户重新登录即可。
- `badge_code` 这类空集合导了等于没导，忽略即可。

---

## 12. 回滚到 EMAS

旧后端完整保留在 `functionsEMAS/`，回滚只需要三步：

1. `miniprogram/config.js` 里 `cloud_provider` 改回 `"emas"`；
2. `miniprogram/appSecret.js` 补上 `space_secret`；
3. 重新构建 npm，发布。

前端会走 `app.js` 里的 `initEmas()`。注意 EMAS 环境的数据是迁移前的快照，
迁移后新写入的数据不在里面，回滚等于丢掉迁移期间的数据——**回滚前先确认能接受这个代价**。

---

## 13. 已知限制

| 限制 | 说明 | 影响 |
|---|---|---|
| 前端无数据库直连 | Web SDK 只支持 `callFunction` 和文件存储 | 新增前端查询要经 `dbOp` 白名单，或加 action |
| `dbOp` 只读 | 刻意不提供写操作 | 前端新增写需求必须走后端 action，不能直连 |
| 一批最多 20 个查询 | `db.js` 合批上限 | 一屏超过 20 个查询会拆成多批 |
| 单次查询最多 1000 条 | 适配层 `MAX_LIMIT` | 与 EMAS 默认 100 条行为对齐 |
| 默认超时 5 秒 | 与 EMAS SDK 一致 | 长任务（如识猫推理）要用 `mpServerless.transport.setTimeout(30000)` 临时调大 |
| `update` 无 upsert | 支付宝云 `update` 不支持 upsert | 适配层在 `findOneAndUpdate` 里手工兜底；其它 upsert 场景要自己先查后写 |
| 更新操作符有限 | `$set/$inc/$unshift/$addToSet/$pull/$unset` 等已映射 | 遇到未映射的操作符适配层会直接抛错（不静默丢更新），需先补映射 |
| 识猫函数不在本仓库 | 依赖独立的图像识别函数 | 不部署则识猫页不可用 |

---

## 14. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面一直空白/报错，控制台提示进入 Demo 模式 | `appSecret.js` 缺失或 `alipay_cloud` 为空 | 按第 4 节补齐，四个必填项为 `envId`/`secretId`/`secretKey`（`endpoint` 可省） |
| `url not in domain list` | 域名白名单没配全 | request / uploadFile / downloadFile 三处都要加 |
| `module '.../@alipay/faas-web-sdk.js' is not defined` | 没构建 npm | 开发者工具 → 工具 → 构建 npm |
| 调用报「函数不存在或者没有生效的版本」 | 函数没部署，或代码没生效 | 检查函数名、部署状态，试运行 `deploy_test` |
| 请求报鉴权失败 / 401 / 403 | AK/SK 错误、AK/SK 被轮换、或 `appId` 不被接受 | 核对 AK/SK；`appId` 填微信小程序 AppID，若仍失败可尝试去掉该字段 |
| 所有需要登录的接口都返回 `needLogin` | `app_secret` 没配，或 AppSecret 不对 | 补齐 `MP_APPID`/`MP_SECRET`，看云函数日志里 `jscode2session` 的 `errcode` |
| 首页首屏偶发空白 | 首屏查询早于登录完成 | 设计如此（`dbOp` 放行匿名只读），若持续空白查 `dbOp` 日志 |
| 照片一直不出现 | 定时触发器没配，或 `photoProcess` 报错 | 看 `timeTrigger` 日志的 `processed`/`ok` 字段，内存不足会 OOM |
| 写入报「集合不存在 / collection not found」 | 极少见，集合是写入时自动建的 | 检查云函数是否用了正确的环境、`app_secret` 是否有写权限；手动在控制台建一次也可绕过 |
| 榜单不更新 | 当天已算过 | 试运行 `{"force_rank": true}` 强制刷新 |
| `cpt` 报「获取输入信息失败：Incorrect function.」 | `fn deploy --create` 是交互式命令，当前环境没有终端 | 在带终端的机器上创建一次，或直接在控制台建函数 |
| `cpt` 报「xxx 环境不存在」 | `-e` 传了环境 ID | 改传**环境名称**，用 `cpt cloudbase env list` 查 |
