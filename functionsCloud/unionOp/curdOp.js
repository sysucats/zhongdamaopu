const { createHash } = require('crypto')
const { updateUser } = require('./userOp.js')
const serials = require('./achievementSerial.js')
const { awardMetric } = require('./achievement.js')
const { createInternalCtx, reviveDates } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')
const { DOC_ID: SHARE_COVERS_ID } = require('./shareCover.js')
// 操作对应collection需要的等级
const permissionNeed = {
    "add": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 2,
        "comment": 0,
        "feedback": 0,
        "inter": 0,
        "news": 3,
        "photo": 0,
        "photo_rank": 3,
        "badge_code": 99,
        "rating": 0,
        "reward": 3,
        "science": 3,
        "setting": 3,
        "sticker": 0,
        "user": 99,
        "vaccine": 2,
    },
    "update": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 2,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 3,
        "rating": 1,
        "reward": 1,
        "science": 1,
        "setting": 99,
        "sticker": 1,
        "user": 1,
        "vaccine": 2,
    },
    "remove": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 99,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 99,
        "science": 99,
        "setting": 99,
        "sticker": 1,
        "user": 99,
        "vaccine": 2,
    },
    "set": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 2,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 1,
        "science": 1,
        "setting": 1,
        "user": 99,
        "vaccine": 2,
    },
    "inc": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 0,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "photo": 0,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 1,
        "science": 1,
        "setting": 99,
        "user": 99,
        "vaccine": 99,
    },
    "read": {
        "badge_code": 3,
        "vaccine": 0,
    }
}

// 允许创建者操作（user.openid == doc._openid）
const permissionAuthor = {
    "add": {},
    "update": {
        "feedback": true,
        "rating": true,
        "user": true,
    },
    "remove": {
        "comment": true
    },
    "set": {},
    "inc": {},
    "read": {},
}

module.exports = async (ctx) => {
    const openid = ctx.args?.openid
    if (!openid) {
        return;
    }
    const collection = ctx.args?.collection
    if (!collection) {
        return "no collection name.";
    }
    const operation = ctx.args?.operation;  // DB 操作 ["add", "update", "remove", "set", "inc", "read"]
    const permissionLevel = permissionNeed[operation][collection];  // 操作要求的最低权限
    if (permissionLevel === undefined) {
        return { errMsg: 'unk req.', ok: false };;
    }
    const item_id = ctx.args?.item_id;
    var data = reviveDates(ctx.args?.data);
    if (collection === 'setting') {
        const reserved = operation === 'add' ? data?._id === SHARE_COVERS_ID
            : typeof item_id !== 'string' || item_id === SHARE_COVERS_ID;
        if (reserved) return { ok: false, errMsg: 'invalid setting target' };
    }

    if (collection === 'user' && operation === 'update') {
        return updateUser(ctx, data || {}, item_id);
    }

    // 检查权限
    if (permissionLevel) {
        const allowAuthor = permissionAuthor[operation][collection];
        const permission = await check_permission(collection, item_id, openid, permissionLevel, allowAuthor);
        if (!permission) {
            return { errMsg: 'not a manager', ok: false };
        }
    }

    if (operation == "add") {  // 添加记录
        if (collection === 'inter') return addLike(ctx, data);
        if (collection === 'photo') {
            data = pick(data, ['cat_id', 'photo_id', 'photo_file_id', 'user_id', 'shooting_date', 'photographer', 'latitude', 'longitude']);
            data.verified = false;
            data.best = false;
        }
        if (collection === 'comment') {
            data = pick(data, ['cat_id', 'photo_id', 'content', 'paper_color']);
            data.user_openid = openid;
            data.needVerify = true;
        }
        if (collection === 'sticker') {
            data = pick(data, ['cat_id', 'url']);
            data.verified = false;
            if (!isStickerUrlForCat(data.url, data.cat_id)) {
                return { ok: false, errMsg: 'invalid sticker url' };
            }
            const { result: dupSticker } = await ctx.cloud.db.collection('sticker').findOne({ url: data.url });
            if (dupSticker) return { ok: false, errMsg: 'sticker already exists' };
        }
        // 前端可能需要跟据 _openid 字段进行数据库搜索，故手动保存
        if (openid) {
            data._openid = openid;
        }
        data.create_date = new Date();
        data.mdate = data.mdate || new Date();
        // 旧版解锁入口同步分配编号，保留 insertedId 返回格式。
        if (collection === 'achievement') {
            return await serials.allocate(ctx.cloud.db, data.key, serialNo =>
                ctx.cloud.db.collection('achievement').insertOne({ ...data, serialNo })
            );
        }
        return await ctx.cloud.db.collection(collection).insertOne(data);
    }
    else if (operation == "update") {  // 更新记录
        let approvedComment = null;
        if (collection === 'comment') {
            const { result: current } = await ctx.cloud.db.collection('comment').findOne({ _id: item_id });
            if (wasApproved(current) || data.review_action === 'pass'
                || (data.needVerify === false && data.deleted !== true && data.review_action !== 'delete')) {
                data.approvedOnce = true;
                // 首次通过审核：作者的便利贴类成就随之检查
                if (current && !wasApproved(current)) approvedComment = current;
            } else delete data.approvedOnce;
        }
        // photo.mdate 是上传时间：每只猫的最新照片和月度照片榜都按它算，
        // 管理员修正位置等改动不能让老照片变成「新照片」
        if (collection === 'photo') delete data.mdate;
        else data.mdate = new Date();
        const updated = await ctx.cloud.db.collection(collection).updateOne({ _id: item_id }, { $set: data });
        if (approvedComment) await awardMetric(ctx.cloud.db, approvedComment._openid || approvedComment.user_openid, 'comment');
        return updated;
    }
    else if (operation == "remove") {  // 移除记录
        if (collection === 'comment') {
            const { result: current } = await ctx.cloud.db.collection('comment').findOne({ _id: item_id });
            return await ctx.cloud.db.collection('comment').updateOne(
                { _id: item_id }, { $set: { deleted: true, ...(wasApproved(current) ? { approvedOnce: true } : {}), mdate: new Date() } }
            );
        }
        if (collection == "news") {  // 删除公告关联的图片和封面
            await delete_photo_for_news(item_id);
        }
        if (collection === 'sticker') {  // 删除表情包时一并清理 COS 文件（只删本猫 sticker 目录）
            try {
                const { result: sticker } = await ctx.cloud.db.collection('sticker').findOne({ _id: item_id });
                if (sticker && isStickerUrlForCat(sticker.url, sticker.cat_id)) {
                    const cleanup = await deleteCosFilesHandler(createInternalCtx(ctx, { photoUrls: [sticker.url] }));
                    const failed = ((cleanup && cleanup.results) || []).find(r => !r.success);
                    if (failed) console.warn('[curdOp] sticker COS cleanup failed:', failed.error);
                }
            } catch (err) {
                console.warn('[curdOp] sticker COS cleanup error:', err && err.message);
            }
        }
        return await ctx.cloud.db.collection(collection).deleteOne({ _id: item_id });
    }
    else if (operation == "set") {  // 创建记录
        return await ctx.cloud.db.collection(collection).findOneAndUpdate({ _id: item_id }, { $set: data })
    }
    else if (operation == "inc") {  // +1 操作
        const type = ctx.args.type;
        if (type == "pop") {
            return await ctx.cloud.db.collection(collection).updateOne({ _id: item_id }, { $inc: { popularity: 1 } })
        }
        else if (type == "like") {
            return { ok: false, errMsg: 'like count is maintained by add inter' };
        }
        else {
            return { errMsg: `unk type ${type}`, ok: false };
        }
    }
    else if (operation == "read") {
        const { skip, limit, projection } = ctx.args;
        const { result } = await ctx.cloud.db.collection(collection).find({}, { skip, sort: { genTime: -1 }, limit, projection })
        return result;
    }
    else {
        return { errMsg: `unk operation ${operation}`, ok: false };
    }

    // 权限检查
    async function check_permission(collection, item_id, openid, level, allowAuthor) {
        // 是否满足管理员等级
        if (await isManagerHandler(createInternalCtx(ctx, { openid: openid, req: level }))) {
            return true
        }

        // 是否允许创建者修改
        var res = false;
        if (allowAuthor) {
            const { result: item } = await ctx.cloud.db.collection(collection).findOne({ _id: item_id });
            // user 集合用 openid 字段，其他集合用 _openid 字段
            const ownerField = collection === 'user' ? item?.openid : item?._openid;
            return ownerField === openid;
        }
        return res;
    }

    // 删除图片
    async function delete_photo_for_news(item_id) {
        let { result: item } = await ctx.cloud.db.collection('news').findOne({ _id: item_id });
        if (item.coverPathId) {
            var photoIDs = [item.coverPathId];
            if (item.photosPathId.length > 0) {
                photoIDs.concat(item.photosPathId);
            }
            await deleteFilesHandler(createInternalCtx(ctx, { photoIDs: photoIDs }));
        } else {
            var photoUrls = [item.coverPath];
            if (item.photosPath.length > 0) {
                photoUrls.concat(item.photosPath);
            }
            await deleteCosFilesHandler(createInternalCtx(ctx, { photoUrls: photoUrls }));
        }
    }
}

function pick(input, fields) {
    return Object.fromEntries(fields.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
}

// 表情包地址必须位于本猫专属 COS 目录 /sticker/{catId}/ 下，避免误删其他图片或借审核删除他人文件
function isStickerUrlForCat(url, catId) {
    if (typeof url !== 'string' || typeof catId !== 'string' || !catId) return false;
    try {
        const path = decodeURIComponent(new URL(url).pathname);
        const prefix = `/sticker/${catId}/`;
        if (!path.startsWith(prefix)) return false;
        const name = path.slice(prefix.length);
        return !!name && !name.includes('/') && !name.includes('..');
    } catch (err) {
        return false;
    }
}

async function addLike(ctx, input) {
    const db = ctx.cloud.db, openid = ctx.args.openid;
    if (input.type !== 10000 || typeof input.item_id !== 'string' || !input.item_id) {
        return { ok: false, errMsg: 'invalid like' };
    }
    // 旧客户端未传 item_type，按现有三种内容查找目标。
    const types = input.item_type ? [input.item_type] : ['photo', 'comment', 'cat'];
    let targetType;
    for (const type of types) {
        if (!['photo', 'comment', 'cat'].includes(type)) continue;
        const { result: item } = await db.collection(type).findOne({ _id: input.item_id });
        if (item && !item.deleted && (type !== 'photo' || item.verified === true)
            && (type !== 'comment' || !item.needVerify)) {
            targetType = type;
            break;
        }
    }
    if (!targetType) return { ok: false, errMsg: 'like target unavailable' };
    const records = db.collection('inter');
    const query = { type: 10000, item_id: input.item_id, $or: [{ _openid: openid }, { uid: openid }] };
    if ((await records.findOne(query)).result) return { ok: true, alreadyLiked: true };
    const _id = 'like_' + createHash('sha256').update(`${openid}\0${input.item_id}`).digest('hex').slice(0, 40);
    let inserted;
    try {
        inserted = await records.insertOne({ _id, _openid: openid, uid: openid, type: 10000,
            item_id: input.item_id, item_type: targetType, count: 1, create_date: new Date(), mdate: new Date() });
    } catch (error) {
        if ((await records.findOne({ _id })).result) return { ok: true, alreadyLiked: true };
        throw error;
    }
    await db.collection(targetType).updateOne({ _id: input.item_id }, { $inc: { like_count: 1 } });
    await awardMetric(db, openid, 'like');
    return { ...inserted, ok: true };
}

function wasApproved(comment) {
    return Boolean(comment && (comment.approvedOnce || comment.review_action === 'pass'
        || (comment.needVerify !== true && !comment.deleted && comment.review_action !== 'delete')));
}
