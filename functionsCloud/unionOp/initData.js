// 首次部署时灌入业务初始数据（science 科普问答、setting 后台配置）。
//
// 只在集合为空时写入，重复调用不会产生重复记录；
// 集合里已有数据就跳过，所以这个动作即使被人误调也改不了现有内容。
// 数据由 maintenance/scripts/deploy.mjs 从 maintenance/initDatabase 生成到 seedData.js。

const SEEDS = [
    { collection: 'science', key: 'science' },
    { collection: 'setting', key: 'setting' },
]

module.exports = async (ctx) => {
    let seed
    try {
        seed = require('./seedData.js')
    } catch (e) {
        return { ok: false, errMsg: '缺少 seedData.js，请用 npm run deploy 部署（脚本会生成）' }
    }

    const result = []
    for (const { collection, key } of SEEDS) {
        const docs = seed[key] || []
        if (!docs.length) {
            result.push({ collection, skipped: '种子数据为空' })
            continue
        }
        const { result: total } = await ctx.cloud.db.collection(collection).count()
        if (total > 0) {
            result.push({ collection, skipped: `已有 ${total} 条` })
            continue
        }
        for (const doc of docs) {
            await ctx.cloud.db.collection(collection).insertOne(doc)
        }
        result.push({ collection, inserted: docs.length })
    }
    return { ok: true, result }
}
