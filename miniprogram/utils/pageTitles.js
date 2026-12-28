// 守卫页面的导航栏标题。这些页面的 json 不写 navigationBarTitleText，
// 访问判定通过后才由 pageAccess 设置，判定前原生标题为空。
// 未列出的守卫页（commentBoard、ratingDetail）用全局标题「笃行猫谱」。
module.exports = {
  "pages/joy/newsList/newsList": "公告",
  "pages/joy/detailNews/detailNews": "公告详情",
  "pages/joy/sciDetail/sciDetail": "猫咪知识",
  "pages/game/guess/guess": "猜猜我是谁",
  "pages/game/memory/memory": "记忆翻牌",
  "pages/game/puzzle/puzzle": "猫咪拼图",
  "pages/game/merge/merge": "合成咪",
  "pages/game/detective/detective": "猫谱侦探",
  "pages/game/eagleEye/eagleEye": "火眼金睛",
  "pages/info/myAchievement/myAchievement": "我的成就",
  "pages/adoption/applyAdoption/applyAdoption": "申请领养",
  "pages/info/myAdoption/myAdoption": "我的领养",
  "pages/genealogy/addPhoto/addPhoto": "添加照片",
  "pages/genealogy/feedbackDetail/feedbackDetail": "信息反馈",
  "pages/info/feedback/feedback": "信息反馈",
  "pages/info/feedback/myFeedback/myFeedback": "我的反馈",
  "pages/info/reward/reward": "投喂罐头",
};
