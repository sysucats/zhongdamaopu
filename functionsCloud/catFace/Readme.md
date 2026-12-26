# catFace（custom 档识猫服务，支付宝云）

识猫「自定义服务」档的实现体：`mode=custom` 时前端 `app.cloud.function.invoke('catFace', …)` 直连本函数。
功能与 `unionOp` 的 MeowID 路由独立，两条链路互不影响：

| 档位 | mode | 函数 | 说明 |
|---|---|---|---|
| 关闭 | `off` | — | 页面不显示识猫入口 |
| 自定义 | `custom` | **catFace**（本函数） | 旧版独立实现；小程序侧只走 `action: 'search'`（其它 action 前端会直接拦成"原识猫服务不支持此操作"），函数本身另有 `status` / `quota` / `enrollCat` / `enrollBatch` / `syncTasks` / `diagnose` / `saveConfig` 等管理动作，仅控制台手工调 |
| MeowID | `meowid` | `unionOp` → `meowid.js` | 新架构，三件套 + 结算同步 |

## 部署参数（控制台）

- 运行环境：**NODE JS 18**
- 内存：**1024 MB**
- 超时：**180 秒**（支付宝云同步执行硬上限，函数必须在此前自己返回）
- 触发器：无（纯被动调用）

## 环境变量（与 unionOp 共用一套）

| 变量 | 必填 | 说明 |
|---|---|---|
| `MP_APPID` / `MP_SECRET` | 是 | 小程序 AppID / AppSecret（登录态） |
| `OSS_ENDPOINT` / `OSS_BUCKET` | 是 | 腾讯云 COS 地域域名 / 桶名 |
| `OSS_SECRET_ID` / `OSS_SECRET_KEY` | 是 | COS 子账号密钥 |
| `OSS_PORT` | 否 | 默认 443 |
| `MEOWID_BASE_URL` | 否 | 默认 `https://platform.meowid.net` |
| `MEOWID_PROJECT_ID` | 是 | MeowID 项目 ID |
| `MEOWID_API_KEY` | 是 | MeowID API Key，在平台「项目设置」里生成 |
| `MEOWID_TOP_K` / `MEOWID_THRESHOLD` | 否 | 召回条数 / 拒绝阈值 |
| `MEOWID_ENROLL_IMAGES_PER_CAT` | 否 | 每猫注册图张数，**默认 3**（注意与 `unionOp` 侧的默认/下限 5 不是一套口径，见 `index.js` 的 `enrollImagesPerCat`） |
| `MEOWID_ENROLL_DEADLINE_SEC` | 否 | 建档批次预算秒，默认 150，上限 160 |
| `RECOGNIZE_FREE_PER_DAY` 等 | 否 | 每日免费额度 / 广告奖励 |

> 环境变量一旦设置即「锁定」：`saveConfig` 只写未被锁定的字段，锁定项在返回值 `locked` 里列出，
> 避免密钥进数据库。未设置的字段写 `setting` 集合 `_id='meowid'` 文档（与 unionOp 三件套同一份）。

## 时间预算（180s 口径）

```
识别单次          150s   RECOGNIZE_TIMEOUT_MS
建档软预算        150s   ENROLL_DEADLINE_MS（可由 MEOWID_ENROLL_DEADLINE_SEC 调，上限 160s）
建档硬截止        170s   ENROLL_HARD_DEADLINE_MS
客户端等待        165s   miniprogram/utils/cloudApi.js → CATFACE_TIMEOUT_MS
```

链式约束：**云端 150s < 客户端 165s < 平台 180s**，保证函数总在平台强杀前自己返回。

## 与 unionOp 三件套的同步维护

`meowidConfig.js` / `auth.js` / `config.js` / `dateQuery.js` / `_adapter.js` 是从 `unionOp/` 复制的。
改动这些公共文件时，**必须两处同步**（`unionOp/`、`catFace/`），
否则配置读写口径会漂移：

```bash
for f in meowidConfig.js auth.js config.js dateQuery.js _adapter.js _helper.js; do
  cp functionsCloud/unionOp/$f functionsCloud/catFace/$f
done
```
