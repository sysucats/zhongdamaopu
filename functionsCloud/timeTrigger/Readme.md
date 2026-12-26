# timeTrigger 云函数（支付宝云）

定时触发的统一入口，并行跑 5 个子 handler：

| handler | 作用 |
|---|---|
| `countPhoto.js` | 统计每只猫的精选/总照片数 |
| `getBadgeRank.js` | 徽章排行榜（每日 0 点更新，北京时间） |
| `getPhotoRank.js` | 照片排行榜（每日 0 点更新，北京时间） |
| `getTempCOS.js` | 临时 COS 缓存 |
| `photoProcess.js` | **照片自动处理**（jimp 压缩+水印+上传+写库） |
| `detectiveDaily.js` | 预生成猫谱侦探当日题目（独立触发器 `only=detective`，已生成则无影响） |

入口是 `exports.main(event)`，db / functions / httpclient 统一由 `_adapter.js` 包装成 `ctx.cloud`。

## 部署要求

控制台必须配置：

| 配置项 | 值 | 原因 |
|---|---|---|
| 内存 | **1024 MB** | jimp + 双字体（opentype.js + svg2png-wasm）+ cos-sdk 同时加载，512MB 会 OOM |
| 超时 | **60 s** | photoProcess 内部 `TOTAL_BUDGET_MS=45000`，留 15s 给收尾和其他 4 个 handler |
| 环境变量 | `OSS_SECRET_ID` / `OSS_SECRET_KEY` | COS 签名与上传；配全局环境变量即可 |
| 定时触发器 | `0 */5 8-23 * * ?` | 北京时间 8:00–23:55 每 5 分钟一轮，与 60s 超时 + 100 张批量上限配套，避免扎堆 |
| 定时触发器（新增） | `0 5 0 * * ?`，参数 `{"only":"detective"}` | 北京时间每天 00:05 预生成猫谱侦探当日题目；只跑侦探出题，不触发照片/榜单任务 |

**触发器只能在控制台「函数服务 → 触发器」里配，CLI 和 `cloudbaserc.json` 都声明不了。**
控制台要的是 6 段 Quartz 表达式（秒 分 时 日 月 周），按 UTC+8 解释，参数留空 `{}`。

选 8–23 点：`photoProcess` 夜里没有待处理数据，跳过 0:00–8:00 了 96 次冷启动（本函数依赖重，
冷启动开销大）；代价是夜间审核通过的照片要等 8:00 那轮才压缩，榜单也随之在 8:00 更新
（算榜走「当天首次触发」门控，不会漏）。

**不要在客户端 invoke 触发**——客户端走的是"试运行"按钮（前端 jimp），与本函数无关。

## 部署方式

1. 在支付宝云控制台「函数服务」新建函数 `timeTrigger`（或在已有函数上更新代码）
2. 上传本目录代码；`node_modules` 建议用控制台的"远程安装依赖"，`package.json` 已含 `@alipay/faas-server-sdk`
3. 配内存 1024MB、超时 60s，触发器填 `0 */5 8-23 * * ?`、参数 `{}`
4. 试运行参数 `{"deploy_test": true}`，应返回 `v1.10`
5. 等下一次定时触发（最长 5 分钟）看日志里的 `processed` / `ok` 字段

## 关键设计

- **photoProcess 自动批量**：find `{photo_compressed:空, verified:true}` 最多 100 张，单张 ~1-2s
- **60s time budget + 10s 阈值**：剩余 < 10s 不再启动新照片，写 `stop_reason: "time_budget_exceeded"`
- **COS 私有桶签名**：`cos-nodejs-sdk-v5` getObjectUrl 拿 2h 临时签名（COS 保持不变，仍在腾讯云）
- **双字体路由**：opentype.js + svg2png-wasm，emoji 走 NotoEmoji，文字走 font.ttf
- **写库走 `_adapter.js` 的 `db.updateOne`**：跳过 unionOp.managePhoto 的 isManager 鉴权（定时器无 openid）
- **内部调用 unionOp 时无登录态**：`getTempCOS` / `getURL` 在 unionOp 里被列为 PUBLIC_ACTIONS，
  否则定时器取 COS 凭证会被鉴权闸门挡掉

## 目录结构

```
timeTrigger/
├── index.js              # 5 个 handler 并行入口（exports.main）
├── _adapter.js           # 平台 SDK → ctx.cloud 适配层
├── countPhoto.js         # 历史
├── getBadgeRank.js       # 历史
├── getPhotoRank.js       # 历史
├── getTempCOS.js         # 历史
├── photoProcess.js       # 照片处理
├── detectiveDaily.js     # 每日预生成侦探题目（只在 only=detective 触发时运行）
├── package.json          # 含 faas-server-sdk + cos/opentype/svg2png-wasm
├── fonts/
│   ├── font.ttf          # Alimama FangYuanTi VF（7.4MB，主字体）
│   └── NotoEmoji-VariableFont_wght.ttf  # NotoEmoji VF（1.9MB，emoji 字体）
└── Readme.md             # 本文件
```

## 验证

- 后端适配层单测：`node wb_code/verifyBackendAdapter.mjs`（find/count/aggregate/updateOne/findOneAndUpdate 翻译 + upsert 兜底）
- 云函数入口单测：`node wb_code/verifyUnionOpEntry.mjs`（登录、鉴权闸门、身份覆盖）

## 升级日志

| 版本 | 变更 |
|---|---|
| v1.0-v1.1 | 历史：countPhoto 等 4 个 handler |
| v1.2 | 加 time_budget 防超时 |
| v1.3 | photoProcess 引入 opentype.js + svg2png-wasm 双字体 + cos 签名 |
| v1.4 | 加 runPhotoProcess 守门（手动测试模式） |
| v1.5 | **移除守门，正式上线：photoProcess 始终跑** |
| v1.6 | 徽章榜/拍照榜改为每日 0 点（北京时间）更新 |
| v1.7 | **适配 jimp 1.6.1**：require('jimp') 改取命名导出 `.Jimp`/`.JimpMime`、resize 传对象、quality 走 getBuffer 选项、crop 传对象；原图改用 axios 下载 Buffer；字体族改按名字匹配 |
| v1.8 | **迁移到支付宝云**：入口改 `exports.main(event)`，db/functions/httpclient 统一走 `_adapter.js` |
| v1.9 | photoProcess 时间预算 60s → 45s |
| v1.10 | 配置改读环境变量（`OSS_SECRET_ID` / `OSS_SECRET_KEY`） |
| v1.23 | 新增 `only=detective` 入口，配合每天 00:05 的独立触发器预生成猫谱侦探当日题目 |
