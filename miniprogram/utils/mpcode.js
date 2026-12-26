import api from "./cloudApi";
import { signCosUrl } from "../utils/common";

// 生成小程序码，返回 COS 原始地址（展示前再签名）
async function generateMpCode(cat) {
    // 如果有就不用再生成了
    if (cat.mpcode) {
        return cat.mpcode;
    }

    try {
        // 如果目前没有，那就先生成一个
        const res = await api.getMpCode({
            _id: cat._id,
            scene: 'toC=' + cat._no,
            page: 'pages/genealogy/genealogy',
            width: 500,
        });
        cat.mpcode = res;
        return cat.mpcode;
    } catch (err) {
        wx.showToast({
            title: '生成小程序码失败',
            icon: 'none'
        });
        throw err;
    }
}

// 校验图片能否正常加载解码
function checkMpCodeUsable(url) {
    return new Promise((resolve) => {
        wx.getImageInfo({
            src: url,
            success: () => resolve(true),
            fail: () => resolve(false),
        });
    });
}

// 展示
async function showMpcode(cat) {
    try {
        let mpcode = await generateMpCode(cat);
        let signed = await signCosUrl(mpcode);
        if (!(await checkMpCodeUsable(signed))) {
            // 历史坏图：清掉旧地址重新生成，云端会覆盖同一个 COS 对象并更新记录
            cat.mpcode = '';
            mpcode = await generateMpCode(cat);
            signed = await signCosUrl(mpcode, true);
        }
        wx.previewImage({
            urls: [signed],
        });
    } catch (err) {
        console.log(err);
    }
}

export {
    generateMpCode, showMpcode
}
