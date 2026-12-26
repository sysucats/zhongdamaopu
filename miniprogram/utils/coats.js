// 花色表：喵ID 卡（components/poster）按这张表画猫。
//
// 加一个花色：在 COATS 里加一行，名字和「校区/区域/花色」里的选项一致。叫法不同的，在 aliases 里加一条。
// 带白的猫写 layouts，其余写 pattern，二选一。
//
// 每行的字段：
//   pattern  花纹画法，从下面选一种：
//              plain 纯色　stripes 全身条纹　brow 只有额头几道
//              torbie 条纹加一块橘　points 深耳深脸　tortie 玳瑁
//   layouts  带白的猫有哪几种长法，数字是出现的比重：
//              muzzle 只有嘴和胸口白　tuxedo 倒 V 白到鼻梁　blaze 白道冲上额头　split 两边盖过眼睛、中间白
//              patch 一边大一边只到耳朵　ears 只有耳朵一圈　cap 头顶一片
//   base     毛底
//   patches  两块颜色，左右每只猫不同
//   ears     耳朵 [左, 右]，不写就和色块同色，没有色块就和毛底同色
//   stripe   条纹
//   light    嘴和下巴的浅色，虎斑类用
//   face     脸中间的深色（points 用）
//   eye      固定的眼睛颜色，不写就每只猫不同
//   dark     深色猫：嘴线换浅色
//   bg       卡片背面的底色
//   accent   评分图的颜色
export const WHITE = '#fffaf3';
export const BLACK = '#393332';
export const ORANGE = '#ee9a52';

const COATS = {
  狸花: { pattern: 'stripes', base: '#bca58b', stripe: '#705746', light: '#ddcfbc', bg: '#c3d3a4', accent: '#7d5c42' },
  彩狸: { pattern: 'torbie', base: '#b29780', patches: [ORANGE, '#b29780'], stripe: '#594338', light: '#d8c8b8', bg: '#b9cfc4', accent: '#c56b30' },
  狸白: { base: WHITE, patches: ['#b99a71', '#b99a71'], stripe: '#564438', layouts: { blaze: 3, tuxedo: 3, muzzle: 2, patch: 1, ears: 1 }, bg: '#bdd0de', accent: '#7a5c38' },
  三花: { base: WHITE, patches: [ORANGE, BLACK], layouts: { split: 3, patch: 2, ears: 2, blaze: 2, tuxedo: 1 }, bg: '#bcd0b4', accent: '#d9772b' },
  玳瑁: { pattern: 'tortie', base: BLACK, patches: [ORANGE, '#c96d38'], ears: [ORANGE, BLACK], dark: true, bg: '#d9a9a0', accent: '#b5622a' },
  雀色: { pattern: 'brow', base: '#ab8258', stripe: '#6b4a33', light: '#cfae86', bg: '#c9d3a6', accent: '#8a6442' },
  纯橘: { pattern: 'stripes', base: '#f2a65a', stripe: '#d4782f', light: '#fbdcb4', bg: '#a9cfe0', accent: '#c9651c' },
  橘白: { base: WHITE, patches: [ORANGE, ORANGE], stripe: '#d4782f', layouts: { tuxedo: 3, blaze: 2, muzzle: 2, ears: 1, cap: 1 }, bg: '#9fb8d6', accent: '#d4782f' },
  奶牛: { base: WHITE, patches: [BLACK, BLACK], layouts: { tuxedo: 4, muzzle: 3, split: 1, patch: 1, ears: 1 }, bg: '#f0c04e', accent: BLACK },
  黑: { pattern: 'plain', base: '#3a3433', dark: true, bg: '#7fb0de', accent: BLACK },
  白: { pattern: 'plain', base: '#ffffff', bg: '#e9a7a0', accent: '#c9706a' },
  蓝猫: { pattern: 'plain', base: '#8795a8', bg: '#f1d9a6', accent: '#5f7088' },
  蓝白: { base: WHITE, patches: ['#8795a8', '#8795a8'], layouts: { blaze: 3, tuxedo: 2, muzzle: 1 }, bg: '#f2c6a4', accent: '#5f7088' },
  暹罗: { pattern: 'points', base: '#f1dfc5', patches: ['#d5b795', '#d5b795'], ears: ['#60483e', '#60483e'], face: '#a07d65', eye: '#7fb2e0', bg: '#a8c3cf', accent: '#8a6551' },
  布偶: { base: '#fbf6ee', patches: ['#a39084', '#a39084'], ears: ['#75625a', '#75625a'], eye: '#7fb2e0', layouts: { blaze: 3, tuxedo: 2 }, bg: '#c9bfe0', accent: '#8a7468' },
  银虎斑: { pattern: 'stripes', base: '#c2c4c8', stripe: '#57575f', light: '#e4e5e8', bg: '#e3b7a8', accent: '#57575f' },
  其它: { base: '#9186c6', patches: ['#7a6eb3', '#e1dafa'], layouts: { split: 2, patch: 2, ears: 1 }, bg: '#eadfb4', accent: '#7a6eb3' },
};

const aliases = { 雀猫: '雀色', 橘猫: '纯橘', 黑猫: '黑', 白猫: '白', 纯白: '白' };

// 后台填的花色名 → 表里的一行，认不出的按「其它」
export function coatOf(colour) {
  return COATS[aliases[colour] || colour] || COATS.其它;
}
