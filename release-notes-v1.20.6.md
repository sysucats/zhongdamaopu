**功能更新**

* 猫友圈空态新增「推荐关注」：关注数少于 10 时推荐活跃猫友，按便利贴活跃度排序并排除待审核内容（[PR#189](https://github.com/sysucats/zhongdamaopu/pull/189)，感谢 @1339068220-bit）
* 公告支持关联猫猫，点公告可直接跳到对应猫猫详情（[PR#190](https://github.com/sysucats/zhongdamaopu/pull/190)，感谢 @1339068220-bit）
* 医疗记录支持上传照片，猫猫详情的时间线显示照片张数与主导人，可一点查看全部（[PR#191](https://github.com/sysucats/zhongdamaopu/pull/191)，感谢 @1339068220-bit）
* 族谱首页支持排序，与筛选按钮并排，搜索栏收起时保留「拍照识猫」入口（[PR#192](https://github.com/sysucats/zhongdamaopu/pull/192)、[PR#196](https://github.com/sysucats/zhongdamaopu/pull/196)，感谢 @1339068220-bit / @xuannfx）
* 族谱搜索栏改为上滑过阈值动画收起、松手自动吸附，搜索词改为点确认后生效（[PR#196](https://github.com/sysucats/zhongdamaopu/pull/196)）
* 管理端新增「照片定位体检」：批量排查缺定位、定位偏离过大的照片，支持按范围筛选与一键清除定位（[PR#193](https://github.com/sysucats/zhongdamaopu/pull/193)，感谢 @1339068220-bit）
* 成就规则通用化：可配置限时徽章（起止日期）、按天数或按猫数统计、限定某只猫触发，并支持超管测试后转上线；系列中含限时徽章时改为平铺三列展示（[PR#198](https://github.com/sysucats/zhongdamaopu/pull/198)）
* 互动成就即时发放：点赞、关注、照片审核通过后立即判定，不必等下次打开成就页（[PR#198](https://github.com/sysucats/zhongdamaopu/pull/198)）
* 成就系统改进：名称与档位胶囊按徽章材质自动着色并保证白底可读；新解锁的徽章显示「新」角标，信息页入口加红点；成就详情邮戳改为消印波浪线（[PR#187](https://github.com/sysucats/zhongdamaopu/pull/187)）
* 徽章管理后台：成就编辑页重组为基本/规则/展示/材质四个分区，保存进度合并进底栏按钮；新增公共滑杆组件，立体厚度改用滑杆调节（[PR#187](https://github.com/sysucats/zhongdamaopu/pull/187)）
* 弹窗统一为「标题栏 / 正文 / 底栏」三段式，正文独立滚动并避开底部安全区；只读标签统一为通用 `.tag`，新增 `medium` 按钮尺寸（[PR#197](https://github.com/sysucats/zhongdamaopu/pull/197)）

**问题修复**

* 修复新解锁徽章不弹窗：云函数读取写入结果的方式有误，导致解锁状态始终被判定为未发生（[PR#187](https://github.com/sysucats/zhongdamaopu/pull/187)）
* 修复解锁弹窗切换徽章时闪加载圈、并发写入下重复记为新解锁（[PR#187](https://github.com/sysucats/zhongdamaopu/pull/187)）
* 修复排行榜个人信息弹窗被裁切，「我的」卡片改为进入「我拍的照片」（[PR#187](https://github.com/sysucats/zhongdamaopu/pull/187)）
* 修复推荐关注出现时机不当：改为关注数少于 10 且首次进入时展示，不再每次切回标签页重算（[PR#189](https://github.com/sysucats/zhongdamaopu/pull/189)）
* 修复照片定位体检的多处可读性与体验问题：默认范围调整为 2000 米，颜色对比度提升、缩略图加载失败合并刷新，清除定位按影响范围分档提示（[PR#193](https://github.com/sysucats/zhongdamaopu/pull/193)）
* 修复族谱排序图标在收起态压住搜索栏、遮挡「拍照识猫」的问题（[PR#192](https://github.com/sysucats/zhongdamaopu/pull/192)、[PR#196](https://github.com/sysucats/zhongdamaopu/pull/196)）

【更新注意（从v1.20.5及以前版本更新）】
本版成就规则改了云函数，**请先部署 `unionOp` 云函数（部署后 `deploy_test` 应返回 `v1.11`），再发布小程序**。顺序反了（新编辑器 + 旧云函数）会让管理员配置的限时、按天数/按猫数、指定猫条件被旧逻辑静默丢弃，而规则一经保存即锁定，无法改回。数据库无需迁移：`achievement_def.rule` 只是可选新增字段，老的 `achievement` 记录没有 `notified` 字段会被视为已通知，不会给老用户补弹解锁。首次使用成就功能时，旧的编号计数器与素材进度会自动迁入 `setting` 集合。

【更新注意（从v1.19.0及以前版本更新）】
喵地图使用到的权限、接口需要单独申请开通，详情查看部署教程的[接口申请章节](https://docs.qq.com/doc/DSFVRSk5XdkZyS3BT?g=NDg5NC03)

【更新注意（从v1.18.3及以前版本更新）】
EMAS的云函数被整合成了`timeTrigger`和`unionOp`两个，在更新时先创建这两个新函数，待小程序全量上线一段时间后，再删除之前的其他旧函数（不删也没影响）。

【更新注意（从v1.17.4以前版本更新）】
v1.17.4修复了菊花码不能正常跳转的问题，需要手动清理一波（只需执行一次，后续更新不用再执行），查阅文档：https://docs.qq.com/doc/DSEV3eHFhUWR4VW1z

【注意（从B站视频过来）】
如果你看的是[B站部署视频](https://www.bilibili.com/video/BV1Sb4y1W7gS)，请了解：随着微信版本更新，原有的微信云开发函数已无法正常使用，请参考文档，将小程序部署到EMAS平台，不需要再激活微信云开发了。
