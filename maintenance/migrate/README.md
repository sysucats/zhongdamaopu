# 数据导入（mongodump → 支付宝云）

把旧环境（EMAS / MongoDB）的 mongodump 搬进支付宝云数据库。适合首次部署、换环境、恢复备份。

整个流程是脚本化的，不需要手工敲数据库命令。三条命令：解析 → 导入 → 校验。

---

## 0. 准备

```bash
# bson 解析依赖（只有这一步需要额外装）
cd maintenance/migrate && npm install && cd -

# 把 dump 解开（目录名形如 db_xxx），放到 data-migration/
mkdir -p data-migration
tar -xzf /path/to/dump.tar.gz -C data-migration/
```

`data-migration/` 已被 `.gitignore` 忽略，**不要把它提交进仓库**（里面有用户数据和个人信息）。

---

## 1. 解析：dump → ndjson + 类型清单

```bash
node maintenance/migrate/extract.mjs
# 有多个 dump 目录时指定：
node maintenance/migrate/extract.mjs --dump=data-migration/db_xxx
```

产物：

| 文件 | 内容 |
|---|---|
| `ndjson/<集合>.ndjson` | 每行一条文档，日期写成 `{"$date":"ISO"}` |
| `types.json` | 每个集合每个字段在**源库**的 bson 类型（校验用） |
| `manifest.json` | 条数、字节、索引 |

解析时做的类型转换（与小程序新增数据保持一致）：

| 源库 | 目标库 | 为什么 |
|---|---|---|
| `ObjectId` | 24 位 hex **字符串** | 代码里大量 `String(id)` 比较 |
| `Date` | `Date` | 经 `$date` 标记过一遍，写入时还原 |
| `Long` | `number` | 避免 long/int 查询差异 |
| `Binary` / `Decimal` | 原样保留标记 | 本项目实际没用到 |

字段级清洗在 `schema.mjs` 的 `FIELD_FIXES` 里，目前只有一条：`user.mapAccess.applyDate` 历史上写过 `"2026-09-16 10:19:33"` 这种字符串（iOS 上 `new Date` 会 Invalid Date），统一转成 Date。

文档级过滤在 `DOC_FILTERS` 里，命中的文档在这一步直接丢掉，不进 ndjson，后面的条数和校验都按过滤后的算，输出里会标「过滤 N 条」：

- `inter`：`type` / `count` 是字符串、或 `item_id` 不是合法 id 的记录。这些是旧接口时期扫描器写进来的注入探测载荷（SQL 注入、log4j、fastjson 之类），代码只会写数字类型和照片 `_id`
- `setting`：`KEEP_TARGET` 里列的文档（见第 2 节），源库里的同名文档不导

---

## 2. 看计划：哪些导、哪些跳过

```bash
node maintenance/migrate/run.mjs --plan
```

集合的取舍写在 `schema.mjs` 的 `SKIP` 里，默认**全部导入**，只排除这几类：

| 集合 | 为什么不导 |
|---|---|
| `app_secret` | 含 `MP_SECRET` / `OSS_SECRET_KEY` 明文密钥；代码已改读环境变量。导入等于把密钥写进库 |
| `badge_rank` / `photo_rank` | `timeTrigger` 能重算，导旧值只会立刻过期 |

不导的集合**不会**被清空，除非它在 `SKIP` 里标了 `purge: true`。

`KEEP_TARGET` 列的是**以新库为准**的文档：只在新库里配置过的东西，目前是 `setting` 里的友链配置和友链中心账号（`friendLink`、`hubAccount`、`hubConfig`、`hubDailyGate`、`hubState`，含私钥）。清库、计数、抽样都会带上 `keepIds` 把它们排除，所以重新导入不会冲掉新库里的友链设置。脚本只按 `_id` 圈范围，不会把这些文档的内容读到本机。新库里再加只在新库配置的文档时，记得补进这里。

---

## 3. 部署导入函数（一次性）

导入走一个专用的云函数 `migrate`，刻意做成独立函数：迁移代码不该常驻业务函数，删掉就等于彻底关闭写入口。

```bash
cpt cloudbase fn deploy migrate -e <环境名> --create
```

首次创建时会问运行环境，选 **NODE JS 18**（与业务函数一致），其余回车。

### 鉴权机制

函数读取同目录的 `secret.js`：

- 文件**不存在** → 函数整体禁用，返回 `migration disabled`
- 文件存在但 `__secret` 对不上 → 返回 `bad secret`

`secret.js` 由 `run.mjs` 首次运行时随机生成，已在 `.gitignore` 里。所以部署上去的这份代码默认是打不开的，secret 也不会进仓库。

---

## 4. 清库 + 导入 + 校验

```bash
# 全流程（清库需要 --yes）
node maintenance/migrate/run.mjs --all --yes

# 或者分步：
node maintenance/migrate/run.mjs --reset --yes
node maintenance/migrate/run.mjs --import
node maintenance/migrate/run.mjs --verify
```

- 每批 **1000 条 / 1.2MB**（平台 `add()` 单次上限就是 1000 条，超了报「参数 data 最大长度 1000」）
- 串行 + 失败重试 3 次；单集合导完立刻核对条数
- 条数对不上时自动逐条补插（见下面「批量写入静默丢数据」）
- 清库会逐集合确认「删完剩 0 条」才继续

跑完应该看到：

```
集合                            导出      发送      云端  结果
photo                      98741   98741   98741  OK
...
日期字段已还原为 Date
全部一致
```

---

## 5. 收尾

```bash
# 算榜单（photo_rank / badge_rank 由 timeTrigger 重算）
# 控制台试运行 timeTrigger，参数 {"force_rank": true}

# 关掉写入口：删掉函数，或者删 secret.js 后重新部署
cpt cloudbase fn remove migrate -e <环境名>

# 复查字段类型有没有混（date / string 混写会让范围查询静默返回 0 条）
node maintenance/scripts/typecheck.mjs
```

---

## 排错

| 现象 | 原因 | 处理 |
|---|---|---|
| `migration disabled` | 没生成 secret.js，或部署时没带上 | 跑一次 `run.mjs --verify` 生成，再重新部署 |
| `bad secret` | secret.js 重新生成过，但云端还是旧版本 | 重新部署 migrate |
| `参数 data 最大长度 1000` | 单批超过 1000 条 | 改 `MAX_DOCS`，两边要一致（`run.mjs` 和 `functionsCloud/migrate/index.js`） |
| 条数对但查询查不到 | 日期没还原成 Date，库里存成了 `{$date:...}` 对象 | 看 `--verify` 是否报「仍是 {$date} 对象」，重导该集合 |
| 某个集合差几条 | 导入中途失败，或**批量写入静默丢数据**（`add` 返回 ok 但库里少；2026-12-04 实测 `setting` 57 条只落前 9 条，丢的都是带 `:` `-` 的自定义字符串 `_id`） | 脚本已自动逐条补插，看输出里的「补插 N」；没补干净就重跑 `--import` |
| 函数 60s 超时 | 单批太大或集合特别大 | 调小 `MAX_DOCS` / `MAX_BYTES` |

---

## 只导一个集合

`run.mjs` 目前一次导全部。只想补一个集合时，临时办法：

```bash
# 清空该集合
node -e "..."   # 或直接在控制台删除文档

# 用 ndjson 行数切批后调 insert（参考 run.mjs 的 importCollection）
```

需要的话给 `run.mjs` 加 `--only=<集合>` 即可，切批逻辑已经按集合封装好了。
