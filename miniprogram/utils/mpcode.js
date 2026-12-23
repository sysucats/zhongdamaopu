import api from "./cloudApi";
import { signCosUrl } from "./common";

// 档案只存 COS 原始地址，这里返回可直接展示/下载的签名地址
async function requestMpCode(cat) {
    cat.mpcode = await api.getMpCode({
        _id: cat._id,
        scene: 'toC=' + cat._no,
        page: 'pages/genealogy/genealogy',
        width: 500,
    });
    return cat.mpcode;
}

// 校验图片能否正常解码
function checkMpCodeUsable(url) {
    return new Promise((resolve) => {
        wx.getImageInfo({
            src: url,
            success: () => resolve(true),
            fail: () => resolve(false),
        });
    });
}

// 生成小程序码
async function generateMpCode(cat) {
    // 没有就先生成一个
    if (!cat.mpcode) {
        await requestMpCode(cat);
    }
    const signed = await signCosUrl(cat.mpcode);
    if (await checkMpCodeUsable(signed)) {
        return signed;
    }
    // 历史坏图：清掉旧地址重新生成，云端会覆盖同一个 COS 对象并更新记录
    cat.mpcode = '';
    await requestMpCode(cat);
    return signCosUrl(cat.mpcode, true);
}

// 展示
async function showMpcode(cat) {
    try {
        const url = await generateMpCode(cat);
        wx.previewImage({ urls: [url] });
    } catch (err) {
        wx.showToast({ title: '小程序码加载失败', icon: 'none' });
        console.error('[小程序码]', err);
    }
}

export {
    generateMpCode, showMpcode
}
