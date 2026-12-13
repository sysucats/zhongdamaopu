# :pencil:中大猫谱（笃行猫谱）

*——拍照记录校园内猫猫的成长轨迹* :cat::smiley_cat::heart_eyes_cat:

## 主要功能
**猫猫档案**：创建校园猫猫资料档案，猫猫相册，精选瀑布流。

<img src="https://user-images.githubusercontent.com/8966971/212461452-8a99397b-4e0e-4f0c-bdeb-64b0f7170c53.jpg" height = "200"/>

**用户交互**：用户可以上传照片，发表留言，点赞照片或反馈信息。

<img src="https://user-images.githubusercontent.com/8966971/212461438-f93a6740-c574-44ae-a2bf-b490ffa6dcfe.jpg" height = "200"/>

**丰富功能**：包括拍照识猫，查看科普信息、公告文章等丰富功能。

<img src="https://user-images.githubusercontent.com/8966971/212461458-ffda9eb6-5862-4846-bd57-09102ec0c84a.jpg" height = "200"/>

**管理后台**：部署完成后，资料管理、照片审核等操作均在小程序端完成。

<img src="https://user-images.githubusercontent.com/8966971/212461459-d9600a11-f01c-4837-81af-47794c39dd62.jpg" height = "200"/>

## 体验一下
打开微信，扫码或搜索“笃行猫谱”（原名中大猫谱，23年底更名）。

<img src="./readme/maopu_duxing.png" height = "150" alt="笃行猫谱菊花码" />

各校猫谱的最新名册都在官网：[sysucats.com](https://sysucats.com)

### 朋友们的小程序

|小程序|高校|二维码|小程序|高校|二维码|
|:----:|:----:|:----:|:----:|:----:|:----:|
|CQGCZY小猫之家|重庆工程职业技术学院|<img src="./readme/maopu_cqgc.jpg" height = "100" />|莲峰猫谱|电子科技大学中山学院|<img src="./readme/maopu_lianfeng.png" height = "100" />|
|昆院猫谱|昆明学院KMU|<img src="./readme/maopu_kunyuan.jpg" height = "100" />|猫猫家谱|暨南大学|<img src="./readme/maopu_jiapu.jpg" height = "100" />|
|火大猫谱|火箭军工程大学|<img src="./readme/maopu_huoda.png" height = "100" />|CW猫咪图鉴|重庆外语外事学院|<img src="./readme/maopu_cw.jpg" height = "100" />|
|龙井是公猫|广东药科大学|<img src="./readme/maopu_longjing.png" height = "100" />|技大喵喵屋|深圳技术大学|<img src="./readme/maopu_jida.jpg" height = "100" />|
|招财喵谱|上海财经大学|<img src="./readme/maopu_zhaocai.jpg" height = "100" />|崴喵猫谱|山东大学（威海）|<img src="./readme/maopu_weimao.png" height = "100" />|
|可每猫咪|河海大学|<img src="./readme/maopu_kemei.jpg" height = "100" />|喵汪图鉴|湖南大学|<img src="./readme/maopu_miaowang.jpeg" height = "100" />|
|青猫图鉴|青岛大学|<img src="./readme/maopu_qingmao.png" height = "100" />|小理猫谱|广州理工学院|<img src="./readme/maopu_xiaoli.jpg" height = "100" />|
|一喵九鼎图鉴|河南科技大学|<img src="./readme/maopu_jiuding.jpg" height = "100" />|财猫之家|浙江财经大学|<img src="./readme/maopu_caimao.png" height = "100" />|


如果，你所在校园（/社团/小区...）的猫猫:smile_cat:也盼望拥有一份属于自己的猫猫档案，请你跟随下一章节的指引，为它们部署、发布一份独特的猫谱小程序。

部署完成后，可以邀请你的朋友帮忙管理猫猫信息。我们为此准备了【猫谱-管理员手册】，信息管理无需接触代码。

部署过程中遇到任何问题，可以：
* 加入猫谱技术交流QQ群：956808218
* 在GitHub页面提issue

## 资料整理
|资料名|类型|链接|
|:----:|:----:|:----:|
|猫谱-部署 skill|智能体技能|[mp-deploy-skill](https://github.com/sysucats/mp-deploy-skill)（部署步骤都在这里）|
|猫谱-架构与开发须知|文档|[maintenance/ARCHITECTURE.md](./maintenance/ARCHITECTURE.md)|
|猫谱-管理员手册|文档|https://docs.qq.com/doc/DSEl0aENOSEx5cmtE|
|猫谱-官网（猫谱宇宙）|网站|https://sysucats.com|

# :scroll:部署

:smirk_cat:*无需从零开始，只要一些耐心。*

部署步骤看 [猫谱部署 skill](https://github.com/sysucats/mp-deploy-skill)：后端跑在支付宝云（小程序云），照片存腾讯云 COS。装上 skill 之后说一句「开始部署猫谱」，由智能体带着一步步走完；不想装智能体，直接读 skill 里的 markdown 也够。

**怎么装**：在 WorkBuddy 里说一句「帮我安装猫谱部署 skill」，它会去技能市场搜索并装好；也可以手动 `git clone https://github.com/sysucats/mp-deploy-skill` 到 `~/.workbuddy/skills/mp-deploy-skill`（装好后新开一个会话才生效）。

不熟悉这套代码的话，建议先看 [架构与开发须知](./maintenance/ARCHITECTURE.md)（分层、代码地图、已知限制）。

费用量级：后端每月 5 元左右，COS 存照片 5 元左右。

# :file_folder:目录结构

| 目录 | 说明 |
|---|---|
| `miniprogram/` | 小程序前端，在微信开发者工具里打开的就是它 |
| `functionsCloud/` | 云函数源码，业务接口与定时任务 |
| `maintenance/` | 架构说明、建库初始数据、云端构建脚本 |
| `maintenance/mp-deploy-skill/` | 部署 skill 的本地克隆，独立仓库，不随主仓库提交 |
| `badgeAssets/` | 徽章素材源文件 |
| `readme/` | README 里用到的图片 |
| `wb_code/` | 开发与迁移用的本地脚本，不入库 |
| `data-migration/` | 数据迁移的临时目录，不入库 |

`node_modules/` 是依赖目录，按部署 skill 里的步骤执行 `npm install` 生成，不入库。

# :dancers:开发团队

本项目的开发工作100%用爱发电，特别感谢每一位为此付出的小伙伴。

:computer:代码开发：[Zing22](https://github.com/Zing22)、[Jazon](https://github.com/jxzhn)、[Junius](https://github.com/JunDeer)、[yw](https://github.com/WondrousWisdomcard)、[Lauzeyu](https://github.com/parsifal486)、[Smileye-v](https://github.com/Smileye-v)、[xuannfx](https://github.com/xuannfx)、[LightHouse-1024](https://github.com/LightHouse-1024)、[wloop98](https://github.com/wloop98)、ArcherJo、shangyi、galiao、星期八、[NakanoYuhao](https://github.com/NakanoYuhao)、[ForrestMinter](https://github.com/ForrestMinter)、[Dusker233](https://github.com/Dusker233)、[A-n-k-a](https://github.com/A-n-k-a)、wcnmsbFAF、[Shangshang2077](https://github.com/Shangshang2077)、meimaolu、[liubuzhou](https://github.com/liubuzhou)、[Yanlin2001](https://github.com/Yanlin2001)、[WilliamColton](https://github.com/WilliamColton)、[TheLuminary](https://github.com/TheLuminary)、Anupam Mediratta

:black_nib:UI设计：蓝卷、[Junius](https://github.com/JunDeer)、[yw](https://github.com/WondrousWisdomcard)、[xuannfx](https://github.com/xuannfx)

:notebook:资料整理：笃行志愿服务队及各校区小伙伴

如果你有新的想法或建议，非常欢迎你在QQ群/issue板块发起讨论，或者提交代码PR。

代码迁移过程非常感谢[maopu-EMAS项目](https://github.com/Smileye-v/maopu-EMAS)。

# :ferris_wheel:开源协议

本项目遵循MPL-2.0开源协议。在此基础上，如果你发布了一份新的猫谱，我们希望你能保留中大猫谱的友情链接。待你的线上版本稳定使用一段时间后，请留言告诉我们将你的友链加到中大猫谱小程序中。
