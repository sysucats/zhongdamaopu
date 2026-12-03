# 云函数测试模块

在**开发环境**里系统性验证 `unionOp` / `timeTrigger` / `watermark` 的行为。只跑在 mock 数据上，可以留下垃圾数据、可以改坏数据，但**不做清空集合**这类操作——那既不符合云函数的正常用法，也会让下一轮测试没数据可用。

```bash
npm run test:cloud                     # 跑全部
npm run test:cloud -- --only=trigger   # 只跑某组（支持逗号分隔）
npm run test:cloud -- --keep           # 保留测试数据，方便进库排查
npm run test:cloud -- --list           # 列出所有用例组
npm run test:cloud -- --deploy         # 先把 function/ 同步到 functionsCloud/testRunner 并部署
```

跑完输出分组结果，失败会打印原因并以退出码 1 结束（可直接挂 CI）。

## 用例组

| 组 | 覆盖内容 |
| --- | --- |
| `00-smoke` | 函数在线、testRunner 可用、鉴权（无 token / 伪造 token 被拒）、未知 action、服务端专用 action 被封、dbOp 只读白名单 |
| `10-user` | userOp.get 幂等创建、提权、改昵称、updateRole（改自己 vs 改别人）、isManager、getUserStats |
| `20-curd` | 增删改查权限与字段白名单、软删、`_openid` 注入、photo 的 verified 强制 false、计数器 inc、更新不存在的记录 |
| `30-cat` | 建猫 / 改名 / 软删、catRelationOp（正反关系）、关注取关、评分汇总、getCatStats / getCatLocations / getCatTrajectory |
| `40-media` | getURL 预签名、getTempCOS、managePhoto（history / check / setBest）、commentCheck、getMpCode |
| `50-business` | getAllSci、成就榜 / 成就目录、疫苗 / 病历 / 领养、勋章发放与兑换码、关系规则、管理端列表 |
| `60-trigger` | timeTrigger 全量执行、countPhoto / getTempCOS 结构、**照片处理全链路（下载 → 压缩 → 水印 → 上传 → 回写）**、榜单写入 rankDailyGate、同日重复触发跳过 |

## 实现要点

- **不经过 `cpt fn invoke`**：cpt 1.2.4 解析函数返回体时会 panic（Go nil pointer），只要返回数组或较长的对象就崩。这里用小程序端同一个 `@alipay/faas-web-sdk`，在 Node 里把 `fetch` 换成全局实现（`lib/cloud.mjs`），和真机走同一条链路，还能拿到完整返回值。
- **登录态**：`auth.login` 需要 wx.login 的 code，测试拿不到。`testRunner` 直接往 `session` 集合插一条 token，后续调用带 `__token` 即可。
- **数据隔离**：测试用户固定为 `o_test_maopu_suite`，所有新建记录带 `__suite: 'test-cloud-suite'`，收尾按标记删除（`lib/fixture.mjs`）。不碰真实 openid，不清空任何集合。
- **返回一律 JSON 字符串**：`testRunner` 的返回值统一 `JSON.stringify`，避免平台对返回结构的包装差异。
- **`60-trigger` 的种子照片**：`photoProcess` 要真的下载一张 COS 原图，所以测试照片复用库里已有记录的 `photo_id`。老对象的原图可能已从 COS 删除（签名后仍 403），因此一次造 3 份种子，只要一份跑通即算通过，全 403 则记 skip。

## 依赖的云端函数

| 函数 | 作用 |
| --- | --- |
| `testRunner` | 测试辅助：签发/回收登录态、受限数据库读写（find / findOne / count / insert / update / remove）、ping |
| `watermark` | 把一行文字渲染成透明底白字 PNG（被 `photoProcess` 调用，也被 `40`/`60` 间接覆盖） |

源码分别在 `maintenance/test-cloud/function/`（同步后用 `--deploy` 推到 `functionsCloud/testRunner/`）和 `functionsCloud/watermark/`。

> 部署时注意：cpt 按 `functionsCloud/<函数名>/` 找源码，`cloudbaserc.json` 里的 `path` 对**新建**函数不生效，所以 `testRunner` 的源码必须先在 `functionsCloud/testRunner/` 里。

## Windows 上的创建坑

`cpt cloudbase fn deploy <name> --create` 会强制交互选运行环境，非 TTY 下报 `获取输入信息失败：Incorrect function.`，管道喂 `\n` 和 `winpty -Xallow-non-tty` 都不行。用 `wb_code/cptDeploy.py`（`pywinpty` 起真 PTY，按静默时长回放回车）可以自动化：

```bash
python -u wb_code/cptDeploy.py cloudbase fn deploy testRunner -e maopu --create
```

## 已知限制

- `getMpCode` 依赖微信接口，未配置 / 额度用尽时记 skip，不算代码缺陷。
- `commentCheck` 同理，只看有没有平台层异常。
- 测试会真的往 COS 上传压缩图和水印图（`/compressed`、`/watermark`），开发桶里留下的对象不会自动清理。
