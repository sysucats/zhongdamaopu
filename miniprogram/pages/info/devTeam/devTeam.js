import { text as text_cfg } from "../../../config";

const share_text = text_cfg.app_name + ' - ' + text_cfg.info.share_tip;

Page({
  /**
   * 页面的初始数据
   */
  data: {
    text_cfg: text_cfg,
    github_link: "https://github.com/sysucats/zhongdamaopu",
    update_log: [{
      version: "v2.1.2",
      content: [
        "修复友链显示和设置问题"
      ],
      time: "2026/12/7"
    }, {
      version: "v2.1.1",
      content: [
        "猫谱宇宙启动，友链功能升级"
      ],
      time: "2026/12/5"
    }, {
      version: "v2.0.0",
      content: [
        "后端迁移到支付宝云，云函数与数据库访问层重写"
      ],
      time: "2026/12/3"
    }, {
      version: "v1.20.6",
      content: [
        "猫友圈新增推荐关注，公告可关联猫猫（感谢1339068220-bit）",
        "医疗记录支持上传照片，族谱首页支持排序与搜索栏收起（感谢1339068220-bit、xuannfx）",
        "成就支持限时、按天数或猫数统计与指定猫触发（感谢xuannfx）",
        "新增照片定位体检工具，弹窗统一为三段式",
      ],
      time: "2026/11/30"
    }, {
      version: "v1.20.5",
      content: [
        "更新首页UI（感谢xuannfx）",
      ],
      time: "2026/11/22"
    }, {
      version: "v1.20.4",
      content: [
        "旧版本遗留代码清理",
        "用户成就徽章处理"
      ],
      time: "2026/11/14"
    }, {
      version: "v1.20.3",
      content: [
        "整合医疗记录并统一页面样式与照片加载体验（感谢xuannfx）",
        "修复一些代码规范性问题"
      ],
      time: "2026/11/12"
    }, {
      version: "v1.20.1",
      content: [
        "新增成就、常驻点定位等功能（感谢ForrestMinter）",
        "整理部分图标",
        "优化审核页面UI"
      ],
      time: "2026/09/25"
    }, {
      version: "v1.19.7",
      content: [
        "修复UI小BUG",
        "安全性增强（感谢2289088768）",
      ],
      time: "2026/09/22"
    }, {
      version: "v1.19.6",
      content: [
        "首页卡片点击功能更新",
      ],
      time: "2026/06/27"
    }, {
      version: "v1.19.5",
      content: [
        "首页样式更新",
        "喵地图问题修复",
      ],
      time: "2026/06/26"
    }, {
      version: "v1.19.4",
      content: [
        "迁移识猫到EMAS",
      ],
      time: "2026/06/21"
    }, {
      version: "v1.19.3",
      content: [
        "重构地图定位数据结构",
      ],
      time: "2026/06/20"
    }, {
      version: "v1.19.2",
      content: [
        "更新地图定位方式",
      ],
      time: "2026/06/18"
    }, {
      version: "v1.19.1",
      content: [
        "喵地图审核及使用优化",
      ],
      time: "2026/06/08"
    }, {
      version: "v1.19.0",
      content: [
        "新增喵地图功能（感谢NakanoYuhao）",
        "修复个性化部署脚本（感谢A-n-k-a）",
        "一些安全修复",
      ],
      time: "2026/06/06"
    }, {
      version: "v1.18.5",
      content: [
        "合并后端云函数",
      ],
      time: "2026/04/30"
    }, {
      version: "v1.18.4",
      content: [
        "修复照片处理BUG",
        "取消照片处理数量100限制",
        "页面管理禁止隐藏关于页",
      ],
      time: "2026/01/18"
    }, {
      version: "v1.18.3",
      content: [
        "修复新增猫猫关系Bug（感谢LightHouse-1024）"
      ],
      time: "2026/01/07"
    }, {
      version: "v1.18.2",
      content: [
        "猫际关系图谱可以长按跳转（感谢wloop98）",
        "修复便利贴重复上传bug（感谢wloop98）"
      ],
      time: "2026/01/01"
    }, {
      version: "v1.18.1",
      content: [
        "优化关系图布局算法和修复背景图（感谢xuannfx）",
        "修复相册排序（感谢wloop98）",
        "增加cat软删除",
      ],
      time: "2025/12/14"
    }, {
      version: "v1.18.0",
      content: [
        "重构猫咪关系，实现猫际关系图（感谢xuannfx）",
        "修复已知BUG（感谢Dusker233）",
      ],
      time: "2025/12/06"
    }, {
      version: "v1.17.4",
      content: [
        "修复已知BUG（感谢LightHouse-1024、xuannfx）",
      ],
      time: "2025/11/16"
    }, {
      version: "v1.17.3",
      content: [
        "数据看板入口公开给所有用户",
        "修复已知BUG（感谢LightHouse-1024）",
      ],
      time: "2025/11/16"
    }, {
      version: "v1.17.2",
      content: [
        "修复已知BUG（感谢LightHouse-1024）",
      ],
      time: "2025/11/02"
    }, {
      version: "v1.17.1",
      content: [
        "修复已知BUG（感谢xuannfx）",
      ],
      time: "2025/10/07"
    }, {
      version: "v1.17.0",
      content: [
        "管理员数据看板重磅上线（感谢xuannfx）",
      ],
      time: "2025/10/03"
    }, {
      version: "v1.16.4",
      content: [
        "修复已知BUG（感谢LightHouse-1024、xuannfx）",
      ],
      time: "2025/9/29"
    }, {
      version: "v1.16.3",
      content: [
        "修复徽章BUG（LightHouse-1024大佬提供）",
        "修复云函数已知问题",
      ],
      time: "2025/6/29"
    }, {
      version: "v1.16.2",
      content: [
        "修复部分BUG",
        "修复部署指引，准备发布EMAS版",
      ],
      time: "2025/6/29"
    }, {
      version: "v1.16.1",
      content: [
        "修复部分BUG，修改后端为按量付费",
      ],
      time: "2025/6/26"
    }, {
      version: "v1.16.0",
      content: [
        "迁移到EMAS，感谢Smileye-v大佬",
      ],
      time: "2025/6/23"
    }, {
      version: "v1.15.1",
      content: [
        "统一主题色背景的文字颜色变量",
      ],
      time: "2025/3/14"
    }, {
      version: "v1.15.0",
      content: [
        "猫猫详情页面支持查看疫苗记录",
        "优化猫猫详情页面样式和弹窗组件交互",
        "重构管理页面目录结构",
        "修复mask组件的事件穿透问题",
        "优化喵友圈页面性能和缓存策略",
        "统一管理页面权限提示样式",
      ],
      time: "2025/3/14"
    }, {
      version: "v1.14.4",
      content: [
        "修复版本控制功能"
      ],
      time: "2024/11/16"
    }, {
      version: "v1.14.3",
      content: [
        "更新个人主页（xuann大佬提供）"
      ],
      time: "2024/11/03"
    }, {
      version: "v1.14.2",
      content: [
        "更新喵友圈UI（xuann大佬提供）",
      ],
      time: "2024/07/14"
    }, {
      version: "v1.14.1",
      content: [
        "更新喵友圈UI",
        "更新关注数",
        "代码分包优化",
      ],
      time: "2024/06/29"
    }, {
      version: "v1.14.0",
      content: [
        "新增喵ID海报生成功能（xuann大佬提供）",
        "新增关注猫猫功能",
        "尝试解决缓存问题",
      ],
      time: "2024/06/14"
    }, {
      version: "v1.13.4",
      content: [
        "修复用户头像设置问题",
      ],
      time: "2024/06/03"
    }, {
      version: "v1.13.3",
      content: [
        "修复猫猫部分UI问题",
        "修复重复评分bug",
      ],
      time: "2024/05/22"
    }, {
      version: "v1.13.2",
      content: [
        "增加猫猫评分",
      ],
      time: "2024/05/19"
    }, {
      version: "v1.13.1",
      content: [
        "修改关于页统计数和文档链接",
      ],
      time: "2024/05/18"
    }, {
      version: "v1.13.0",
      content: [
        "合入xuann大佬的PR",
        "关于页UI设计改头换面",
      ],
      time: "2024/05/18"
    }, {
      version: "v1.12.13",
      content: [
        "修复照片处理小bug",
        "优化首页白屏提示",
      ],
      time: "2024/04/21"
    }, {
      version: "v1.12.12",
      content: [
        "尝试修复首页白屏问题",
      ],
      time: "2024/02/17"
    }, {
      version: "v1.12.11",
      content: [
        "徽章榜单也按时间划分",
        "优化徽章榜单的统计效率",
      ],
      time: "2024/01/20"
    }, {
      version: "v1.12.10",
      content: [
        "前后端代码小重构",
        "修复Loading框问题",
        "修复用户头像缓存问题"
      ],
      time: "2024/01/19"
    }, {
      version: "v1.12.9",
      content: [
        "尝试修复TabBar设置问题",
        "优化图像处理功能",
        "优化URL签名缓存"
      ],
      time: "2023/10/21"
    }, {
      version: "v1.12.8",
      content: [
        "点赞榜单修复",
        "部署指引优化",
      ],
      time: "2023/7/24"
    }, {
      version: "v1.12.7",
      content: [
        "徽章赠送记录",
        "修复首页空白问题",
        "修复科普页加载问题",
        "为新版发布做准备",
      ],
      time: "2023/7/23"
    }, {
      version: "v1.12.6",
      content: [
        "增加徽章兑换码系统",
      ],
      time: "2023/7/22"
    }, {
      version: "v1.12.5",
      content: [
        "修复PC端识猫问题",
        "留言板升级为便利贴墙"
      ],
      time: "2023/7/18"
    }, {
      version: "v1.12.4",
      content: [
        "修复UI问题",
        "更新徽章排行榜",
        "限制每日徽章获取数量",
      ],
      time: "2023/7/17"
    }, {
      version: "v1.12.3",
      content: [
        "优化徽章系统的加载速度",
        "修复关于页数字不显示的问题"
      ],
      time: "2023/7/17"
    }, {
      version: "v1.12.2",
      content: [
        "修复徽章系统的小问题",
      ],
      time: "2023/7/16"
    }, {
      version: "v1.12.1",
      content: [
        "修复徽章系统的小问题",
      ],
      time: "2023/7/15"
    }, {
      version: "v1.12.0",
      content: [
        "徽章系统上线啦~",
        "精选Tab重置为榜单",
        "修复科普页图片等问题",
      ],
      time: "2023/7/15"
    }, {
      version: "v1.11.0",
      content: [
        "修复常用工具不显示等问题",
        "修复留言无法被发表者删除问题",
        "加速审核列表加载",
        "修改部分UI问题",
        "支持laf接口签名认证",
      ],
      time: "2023/6/25"
    }, {
      version: "v1.10.1",
      content: [
        "减少缓存",
        "增加个人信息修改入口",
      ],
      time: "2023/4/5"
    }, {
      version: "v1.10.0",
      content: [
        "支持Laf 1.0版本"
      ],
      time: "2023/4/5"
    }, {
      version: "v1.9.9",
      content: [
        "调整图像压缩比例"
      ],
      time: "2023/2/18"
    }, {
      version: "v1.9.8",
      content: [
        "修复了一些问题",
        "首页外显校区选项改成单选"
      ],
      time: "2023/1/11"
    }, {
      version: "v1.9.7",
      content: [
        "猫猫照片可以移动了",
        "初始部署优化",
      ],
      time: "2022/12/24"
    }, {
      version: "v1.9.6",
      content: [
        "后台设置页面重构",
        "UI问题修复"
      ],
      time: "2022/12/17"
    }, {
      version: "v1.9.5",
      content: [
        "搞一下安全接口",
        "优化数据库存储"
      ],
      time: "2022/11/16"
    }, {
      version: "v1.9.4",
      content: [
        "缓存数量修复",
        "api访问加固",
      ],
      time: "2022/11/12"
    }, {
      version: "v1.9.3",
      content: [
        "日期bug修复",
      ],
      time: "2022/11/12"
    }, {
      version: "v1.9.2",
      content: [
        "修复内容检测接口",
      ],
      time: "2022/11/11"
    }, {
      version: "v1.9.1",
      content: [
        "图片存储传输优化",
      ],
      time: "2022/11/09"
    }, {
      version: "v1.9.0",
      content: [
        "后台迁移到laf",
        "识猫、精选页UI优化",
      ],
      time: "2022/11/06"
    }, {
      version: "v1.8.15",
      content: [
        "修复底Tab样式",
        "修复特邀问题",
      ],
      time: "2022/10/08"
    }, {
      version: "v1.8.14",
      content: [
        "优化月榜存储",
        "重新实现TabBar",
        "修复重复点赞的bug",
      ],
      time: "2022/10/08"
    }, {
      version: "v1.8.13",
      content: [
        "修复一堆bug...",
      ],
      time: "2022/10/08"
    }, {
      version: "v1.8.12",
      content: [
        "优化下部署流程",
      ],
      time: "2022/10/06"
    }, {
      version: "v1.8.11",
      content: [
        "代码优化请求次数",
      ],
      time: "2022/10/06"
    }, {
      version: "v1.8.10",
      content: [
        "优化精选tab",
      ],
      time: "2022/10/02"
    }, {
      version: "v1.8.9",
      content: [
        "增加精选tab，展示点赞照片",
      ],
      time: "2022/09/24"
    }, {
      version: "v1.8.8",
      content: [
        "首页校区筛选可缓存、分享",
      ],
      time: "2022/09/21"
    }, {
      version: "v1.8.7",
      content: [
        "修复问题TAT",
      ],
      time: "2022/09/19"
    }, {
      version: "v1.8.6",
      content: [
        "优化后台人员管理",
      ],
      time: "2022/09/18"
    }, {
      version: "v1.8.5",
      content: [
        "修复科普图片乱序",
      ],
      time: "2022/09/14"
    }, {
      version: "v1.8.4",
      content: [
        "修复页面UI小问题",
      ],
      time: "2022/07/09"
    }, {
      version: "v1.8.3",
      content: [
        "优化管理页面",
      ],
      time: "2022/07/06"
    }, {
      version: "v1.8.2",
      content: [
        "新增猫猫关系",
        "代码质量"
      ],
      time: "2022/07/02"
    }, {
      version: "v1.8.1",
      content: [
        "管理员审核照片更顺手啦",
        "公告页样式修改"
      ],
      time: "2022/06/25"
    }, {
      version: "v1.8.0",
      content: [
        "公告系统登场啦",
      ],
      time: "2022/06/11"
    }, {
      version: "v1.7.12",
      content: [
        "修复拍照月榜信息获取问题",
      ],
      time: "2022/05/18"
    }, {
      version: "v1.7.11",
      content: [
        "部署、管理流程优化",
      ],
      time: "2022/05/15"
    }, {
      version: "v1.7.10",
      content: [
        "猫猫详情页可以点赞了",
      ],
      time: "2022/04/23"
    }, {
      version: "v1.7.9",
      content: [
        "处理照片和压缩图水印问题",
      ],
      time: "2022/04/05"
    },{
      version: "v1.7.8",
      content: [
        "处理.HECI图像显示问题",
      ],
      time: "2022/04/01"
    }, {
      version: "v1.7.7",
      content: [
        "修复二维码跳转问题",
        "修复cat._no可能冲突问题",
      ],
      time: "2022/03/30"
    }, {
      version: "v1.7.6",
      content: [
        "修复识猫页显示错误",
      ],
      time: "2022/03/23"
    }, {
      version: "v1.7.5",
      content: [
        "修复留言板按钮",
      ],
      time: "2022/03/02"
    }, {
      version: "v1.7.4",
      content: [
        "增加部署指引页",
        "整理内部逻辑",
      ],
      time: "2022/03/02"
    }, {
        version: "v1.7.3",
        content: [
          "识猫图片中有多只猫时可以选择主体了",
          "修复并整理消息订阅配置",
          "重新设计猫猫详情的大图页面",
          "识猫结果可以筛选了",
        ],
        time: "2022/02/09"
      }, {
        version: "v1.7.2",
        content: [
          "修复输入框UI问题",
          "首页的新照片提示可以消除啦",
          "照片管理可以只显示精选",
        ],
        time: "2022/01/28"
      },
      {
        version: "v1.7.1",
        content: [
          "修复重复发送留言的问题",
          "增加评论数量外显",
        ],
        time: "2022/01/16"
      },
      {
        version: "v1.7.0",
        content: [
          "新增猫猫留言板",
        ],
        time: "2022/01/15"
      },
      {
        version: "v1.6.8",
        content: [
          "过滤器优化",
        ],
        time: "2021/12/21"
      },
      {
        version: "v1.6.7",
        content: [
          "增加过滤器提示",
          "优化过滤器逻辑",
        ],
        time: "2021/12/12"
      },
      {
        version: "v1.6.6",
        content: [
          "增加领养状态过滤",
        ],
        time: "2021/12/11"
      },
      {
        version: "v1.6.5",
        content: [
          "安卓机可以聊天中识别猫猫啦",
          "过滤器修复",
        ],
        time: "2021/11/24"
      },
      {
        version: "v1.6.4",
        content: [
          "反馈系统改进",
          "其他UI改进和接口升级",
        ],
        time: "2021/11/24"
      },
      {
        version: "v1.6.3",
        content: [
          "人气值与照片数量有关啦",
          "增加看广告打赏方式",
        ],
        time: "2021/11/21"
      },
      {
        version: "v1.6.2",
        content: [
          "识猫功能现在可以框出识别的猫猫了",
        ],
        time: "2021/10/22"
      },
      {
        version: "v1.6.1",
        content: [
          "修复识猫非正方形图片结果不准确的问题",
          "优化猫猫详情页图片预览",
          "其他BUG修复",
        ],
        time: "2021/10/17"
      },
      {
        version: "v1.6.0",
        content: [
          "现在可以拍照识猫啦！",
          "猫猫相册增加排序功能",
          "后台优化",
        ],
        time: "2021/10/16"
      },
      {
        version: "v1.5.5",
        content: [
          "BUG修复",
        ],
        time: "2021/10/11"
      },
      {
        version: "v1.5.4",
        content: [
          "页面优化",
        ],
        time: " 2021/10/7"
      },
      {
        version: "v1.5.3",
        content: [
          "优化部分UI",
          "关闭串门页入口",
        ],
        time: "2021/9/4"
      },
      {
        version: "v1.5.2",
        content: [
          "增加几个串门设置项",
        ],
        time: " 2021/5/31"
      },
      {
        version: "v1.5.1",
        content: [
          "增加串门功能介绍",
          "UI及已知问题修复",
        ],
        time: " 2021/5/28"
      },
      {
        version: "v1.5.0",
        content: [
          "串门功能上线测试！",
        ],
        time: " 2021/5/25"
      },
      {
        version: "v1.4.16",
        content: [
          "适配微信小程序登录接口修改！！！",
          "现在可以通过云函数自动处理图片了",
        ],
        time: " 2021/4/21"
      },
      {
        version: "v1.4.15",
        content: [
          "后台人员管理增加管理员筛选功能",
          "修复打赏记录月份可能重复添加的问题",
        ],
        time: "2021/3/5"
      },
      {
        version: "v1.4.14",
        content: [
          "现在可以搜索猫猫昵称啦",
        ],
        time: " 2021/2/26"
      },
      {
        version: "v1.4.13",
        content: [
          "猫猫信息页照片反序及布局调整",
          "信息反馈增加新猫问卷",
        ],
        time: "2021/1/3"
      },
      {
        version: "v1.4.12",
        content: [
          "统一CSS颜色变量",
        ],
        time: "2020/12/29"
      },
      {
        version: "v1.4.11",
        content: [
          "猫谱、关于页分享至朋友圈功能，欢迎分享宣传！（目前仅Android系统开放测试）",
          "定时反馈处理提醒",
          "修复Android端无法反馈消息的bug",
        ],
        time: "2020/12/06"
      },
      {
        version: "v1.4.10",
        content: [
          "提醒审核功能",
          "后台页面调整",
        ],
        time: "2020/11/29"
      },
      {
        version: "v1.4.9",
        content: [
          "后台人员管理增加搜索功能",
          "猫谱页、猫咪详情页、反馈页、关于页布局调整",
        ],
        time: "2020/11/23"
      },
      {
        version: "v1.4.8",
        content: [
          "修复赞赏记录后台输入限制bug",
        ],
        time: " 2020/11/5"
      },
      {
        version: "v1.4.7",
        content: [
          "增加友情链接",
        ],
        time: "2020/10/27"
      },
      {
        version: "v1.4.6",
        content: [
          "问题修复",
        ],
        time: " 2020/5/27"
      },
      {
        version: "v1.4.5",
        content: [
          "解决上一版本优化筛选器时因兼容暂缓的问题",
          "后台增加打赏记录编辑（疯狂暗示）",
        ],
        time: " 2020/5/19"
      },
      {
        version: "v1.4.4",
        content: [
          "优化筛选器（重建了数据库，头都秃了）",
        ],
        time: " 2020/5/18"
      },
      {
        version: "v1.4.3",
        content: [
          "压缩图打水印",
          "增加展示压缩图的选项（流量太贵了...）",
        ],
        time: "2020/5/3"
      },
      {
        version: "v1.4.2",
        content: [
          "关闭上传原图通道",
          "增加版本更新提示",
        ],
        time: " 2020/4/26"
      },
      {
        version: "v1.4.1",
        content: [
          "优化猫猫详情页图片预览（感谢华农LoLo同学的建议）",
          "优化后台页面",
        ],
        time: " 2020/4/20"
      },
      {
        version: "v1.4.0",
        content: [
          "修复已知问题",
          "适配微信新的小程序通知方式",
          "增加反馈回复通知功能",
        ],
        time: " 2020/4/18"
      },
      {
        version: "v1.3.3",
        content: [
          "更新打赏链接",
          "修改关于页加载方式，使返回页面时能重新加载后台待处理数字",
        ],
        time: " 2020/4/16"
      },
      {
        version: "v1.3.2",
        content: [
          "修复后台反馈日期显示错误的问题",
          "反馈内容可选中，并增加一键复制",
          "更改管理项样式，更加易于理解",
        ],
        time: " 2020/1/24"
      },
      {
        version: "v1.3.1",
        content: [
          "猫猫详情页增加信息反馈",
        ],
        time: " 2019/11/2"
      },
      {
        version: "v1.3.0",
        content: [
          "适配一下PC版",
          "管理员权限分级、管理系统",
        ],
        time: " 2019/9/14"
      },
      {
        version: "v1.2.3",
        content: [
          "首页样式小调整",
          "清理储存空间",
        ],
        time: "2019/9/7"
      },
      {
        version: "v1.2.2",
        content: [
          "首页加一点点广告（给猫猫救助）",
        ],
        time: " 2019/7/30"
      },
      {
        version: "v1.2.1",
        content: [
          "猫猫详情可生成专属小程序码",
          "上传页面的授权按钮修改",
          "一些微小的数据库修改",
        ],
        time: " 2019/7/24"
      },
      {
        version: "v1.2.0",
        content: [
          "首页支持模糊搜索啦",
          "上传照片时可选订阅审核完成通知",
          "重构用户表，整理相关逻辑",
          "修改后台设置格式",
          "优化审核流程",
        ],
        time: " 2019/7/23"
      },
      {
        version: "v1.1.11",
        content: [
          "增加后台设置项",
          "优化页面逻辑",
        ],
        time: " 2019/7/22"
      },
      {
        version: "v1.1.10",
        content: [
          "猫猫分享从首页跳转进入",
          "优化一些交互",
        ],
        time: "2019/6/9"
      },
      {
        version: "v1.1.9",
        content: [
          "优化精选图片数量计算",
          "修复拍照月榜自己的排名",
          "3月打赏公示",
        ],
        time: "2019/6/7"
      },
      {
        version: "v1.1.8",
        content: [
          "小bug修复",
          "增加返回喵星提示（心痛！）",
        ],
        time: " 2019/5/24"
      },
      {
        version: "v1.1.7",
        content: [
          "首页增加名字搜索",
          "过滤器大变样，可以多选了",
          "可以一键传多张照片（感谢芥子的建议）",
        ],
        time: "2019/5/4"
      },
      {
        version: "v1.1.6",
        content: [
          "4月打赏公示",
          "排行榜样式更新、并列排名",
          "猫猫详情里的下拉颜色问题",
          "修复相册的一些小问题",
          "未知性别不显示",
          "去掉流量提醒",
        ],
        time: "2019/5/2"
      },
      {
        version: "v1.1.5",
        content: [
          "样式小改动",
          "3月打赏公示",
        ],
        time: "2019/4/3"
      },
      {
        version: "v1.1.4",
        content: [
          "有新照片的猫会排序靠前，并带有明显标志",
          "处理重复刷人气值的问题",
          "加快首页照片加载速度",
        ],
        time: " 2019/3/23"
      },
      {
        version: "v1.1.3",
        content: [
          "增加缩略图，缩短首页、相册的加载耗时",
          "预处理水印图，绕开某些安卓闪退问题",
          "首页猫猫在一定范围内打乱顺序展示",
        ],
        time: " 2019/3/20"
      },
      {
        version: "v1.1.2",
        content: [
          "优化首页图片加载",
          "优化上传图片功能，可以同时选多张图啦",
        ],
        time: " 2019/3/12"
      },
      {
        version: "v1.1.1",
        content: [
          "科普页图片搬家、增加文字换行",
          "修复分享功能",
        ],
        time: " 2019/3/10"
      },
      {
        version: "v1.1.0",
        content: [
          "关于页改头换面，增加了四个板块",
          "科普页开始施工了",
          "首页的翻页效果改成了滑溜溜的（我投降）",
          "修复首页快速切换bug",
        ],
        time: "2019/3/9"
      },
    ]

  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: function (options) {

  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady: function () {

  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow: function () {

  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide: function () {

  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload: function () {

  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh: function () {

  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom: function () {

  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  copyOpenSourceLink: function () {
    wx.setClipboardData({
      data: this.data.github_link,
    });
  }
})