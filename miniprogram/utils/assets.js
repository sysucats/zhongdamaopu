// 包内静态资源路径，集中一处引用。
//
// 为什么不放 config.js：config.js 是各校 fork 时手工改的文件（文字、主题色、校区），
// 在里面加新 key，别人拉代码没合并就会拿到 undefined，图片直接空白。
// 这些路径与「本校长什么样」无关，单独放这里，跟着代码一起更新。
module.exports = {
    // 没有 logo 或加载失败的友链兜底图：用中性的猫头占位（同关注 / 足迹页的猫头像占位），
    // 不用某个真实猫谱的 logo，免得被认成那条友链
    fallbackLogo: "/pages/public/images/info/btn/cat_head.png",
    // 本机小程序 logo：关于页顶部、友链提交时的默认图标
    appLogo: "/pages/public/images/app_logo.png",
};
