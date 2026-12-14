// npm run share:scan 自动生成，请勿手动编辑。
export const groupRows = [
  { name: "猫谱", rows: [
    {"route":"pages/genealogy/genealogy","name":"猫谱首页","timeline":true,"depth":0},
    {"route":"pages/genealogy/detailCat/detailCat","name":"猫猫详情","timeline":true,"depth":1},
    {"route":"pages/genealogy/detailCat/ratingDetail/ratingDetail","name":"猫猫评分详情","timeline":false,"depth":2},
    {"route":"pages/genealogy/addPhoto/addPhoto","name":"添加照片","timeline":false,"depth":1},
    {"route":"pages/genealogy/commentBoard/commentBoard","name":"便利贴墙","timeline":true,"source":"猫咪头像","dynamic":true,"depth":1},
    {"route":"pages/genealogy/feedbackDetail/feedbackDetail","name":"信息反馈","timeline":false,"depth":1},
  ] },
  { name: "喵友圈", rows: [
    {"route":"pages/followFeed/followFeed","name":"喵友圈","timeline":false,"depth":0},
  ] },
  { name: "猫乐园", rows: [
    {"route":"pages/joy/joy","name":"猫乐园","timeline":true,"depth":0},
    {"route":"pages/joy/detailNews/detailNews","name":"公告详情","timeline":true,"source":"公告配图","dynamic":true,"timelineOnly":true,"depth":1},
    {"route":"pages/joy/sciDetail/sciDetail","name":"猫咪科普","timeline":false,"depth":1},
    {"route":"pages/joy/newsList/newsList","name":"公告","timeline":true,"depth":1},
  ] },
  { name: "榜单", rows: [
    {"route":"pages/leaderboard/leaderboard","name":"榜单","timeline":true,"depth":0},
  ] },
  { name: "关于", rows: [
    {"route":"pages/info/info","name":"关于","timeline":true,"depth":0},
    {"route":"pages/packageA/pages/info/badge/badge","name":"小猫徽章","timeline":true,"depth":1},
    {"route":"pages/packageA/pages/info/badge/badgeHistory/badgeHistory","name":"我的徽章记录","timeline":false,"depth":2},
    {"route":"pages/info/reward/reward","name":"投喂罐头","timeline":false,"depth":1},
    {"route":"pages/info/feedback/feedback","name":"信息反馈","timeline":false,"depth":1},
    {"route":"pages/info/devTeam/devTeam","name":"开发团队","timeline":false,"depth":1},
    {"route":"pages/info/userInfo/userInfo","name":"个人主页","timeline":false,"depth":1},
    {"route":"pages/info/agreement/agreement","name":"用户与隐私协议","timeline":false,"depth":1},
    {"route":"pages/info/dashboard/dashboard","name":"数据看板","timeline":true,"depth":1},
    {"route":"pages/info/myAchievement/myAchievement","name":"我的成就","timeline":false,"depth":1},
  ] },
  { name: "其他", rows: [
    {"route":"pages/map/map","name":"喵地图","timeline":false,"depth":0},
    {"route":"pages/gallery/gallery","name":"喵影","timeline":true,"source":"猫图缩略图","dynamic":true,"depth":0},
    {"route":"pages/game/guess/guess","name":"猜猜我是谁","timeline":true,"depth":0},
    {"route":"pages/game/puzzle/puzzle","name":"猫咪拼图","timeline":true,"depth":0},
    {"route":"pages/game/memory/memory","name":"记忆翻牌","timeline":true,"depth":0},
    {"route":"pages/game/merge/merge","name":"合成咪","timeline":true,"depth":0},
    {"route":"pages/packageA/pages/recognize/recognize","name":"拍照识猫","timeline":true,"source":"内置封面","depth":0},
    {"route":"pages/debug/debug","name":"调试页","timeline":false,"depth":0},
    {"route":"pages/tools/inviteUser/inviteUser","name":"邀请用户","timeline":false,"source":"邀请封面","hint":"管理员发出","depth":0},
  ] },
];
// 扫描时 app.json 里的全部页面。管理页拿它和运行时的页面表比对，发现新页面没扫到就提示重新扫描。
export const scannedRoutes = ["pages/genealogy/genealogy","pages/info/info","pages/joy/joy","pages/leaderboard/leaderboard","pages/followFeed/followFeed","pages/map/map","pages/gallery/gallery","pages/game/guess/guess","pages/game/puzzle/puzzle","pages/game/memory/memory","pages/game/merge/merge","pages/packageA/pages/recognize/recognize","pages/packageA/pages/info/badge/badge","pages/packageA/pages/info/badge/badgeHistory/badgeHistory","pages/manage/imProcess/imProcess","pages/manage/checkPhotos/checkPhotos","pages/manage/filters/filters","pages/manage/managers/managers","pages/manage/checkFeedbacks/checkFeedbacks","pages/manage/replyFeedback/replyFeedback","pages/manage/rewards/rewards","pages/manage/pageSettings/pageSettings","pages/manage/shareCovers/shareCovers","pages/manage/friendLinks/friendLinks","pages/manage/badgeDef/badgeDef","pages/manage/badgeDef/addBadgeDef/addBadgeDef","pages/manage/badgeDef/achievementEditor/achievementEditor","pages/manage/checkComment/checkComment","pages/manage/badgeCode/badgeCode","pages/manage/badgeCode/addBadgeCode/addBadgeCode","pages/manage/catManage/catManage","pages/manage/checkAdoption/checkAdoption","pages/manage/photoLocation/photoLocation","pages/debug/debug","pages/tools/updateUserRole/updateUserRole","pages/tools/inviteUser/inviteUser","pages/adoption/applyAdoption/applyAdoption","pages/genealogy/detailCat/detailCat","pages/genealogy/detailCat/badgeDetail/badgeDetail","pages/genealogy/detailCat/ratingDetail/ratingDetail","pages/genealogy/detailCat/relationGraph/relationGraph","pages/genealogy/detailCat/medicalDetail/medicalDetail","pages/genealogy/addPhoto/addPhoto","pages/genealogy/commentBoard/commentBoard","pages/genealogy/feedbackDetail/feedbackDetail","pages/genealogy/applyMapAccess/applyMapAccess","pages/info/reward/reward","pages/info/feedback/feedback","pages/info/feedback/myFeedback/myFeedback","pages/info/devTeam/devTeam","pages/info/userInfo/userInfo","pages/info/agreement/agreement","pages/info/myFollowCats/myFollowCats","pages/info/dashboard/dashboard","pages/info/myAdoption/myAdoption","pages/info/myFootprint/myFootprint","pages/info/myAchievement/myAchievement","pages/joy/detailNews/detailNews","pages/joy/modifyNews/modifyNews","pages/joy/createNews/createNews","pages/joy/sciDetail/sciDetail","pages/joy/newsList/newsList"];
