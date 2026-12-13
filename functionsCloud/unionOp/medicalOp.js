// 医疗记录：疫苗、绝育、就诊、驱虫、伤病等
const { createInternalCtx } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')

// 记录类型：vaccine 疫苗 / sterilize 绝育 / clinic 就诊 / deworm 驱虫 / injury 伤病 / other 其他
const MEDICAL_TYPES = ['vaccine', 'sterilize', 'clinic', 'deworm', 'injury', 'other']

// 医疗记录照片上限（所有类型通用）
const MAX_PHOTOS = 3

// 只清理这只猫医疗照片目录（/medical/{catId}/文件名）下的文件，其他地址一律不删
function isCatMedicalPhoto(url, catId) {
  if (typeof url !== 'string' || !catId) return false
  try {
    const path = decodeURIComponent(new URL(url).pathname)
    const prefix = `/medical/${catId}/`
    if (!path.startsWith(prefix)) return false
    const name = path.slice(prefix.length)
    return !!name && !name.includes('/') && !name.includes('..')
  } catch (error) {
    return false
  }
}

// 只接受 http(s) 字符串 URL、去空去重、最多 3 张（防止老客户端或异常数据写入超大数组）
function normalizePhotos(input) {
  if (!Array.isArray(input)) return []
  const out = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const url = item.trim()
    if (!/^https?:\/\//i.test(url) || out.includes(url)) continue
    if (out.length >= MAX_PHOTOS) break
    out.push(url)
  }
  return out
}

// 尽力删除被移除/随记录删除的照片文件，失败不影响主流程
async function cleanupPhotos(ctx, urls, catId) {
  const targets = (Array.isArray(urls) ? urls : []).filter(url => isCatMedicalPhoto(url, catId))
  if (!targets.length) return
  try {
    await deleteCosFilesHandler(createInternalCtx(ctx, { photoUrls: targets }))
  } catch (error) {
    console.warn('[medicalOp] 照片清理失败（忽略）:', error && error.message)
  }
}

// 主导人：非必填，仅作展示。只接受字符串并截断，避免脏数据/超长文本
function normalizeOwner(recordData) {
  if (recordData.owner !== undefined) {
    recordData.owner = typeof recordData.owner === 'string' ? recordData.owner.trim().slice(0, 30) : ''
  }
  if (recordData.owner_openid !== undefined) {
    recordData.owner_openid = typeof recordData.owner_openid === 'string' ? recordData.owner_openid.trim().slice(0, 128) : ''
  }
}

// 客户端不能写入的字段：记录 ID、录入人和创建时间只由服务端写
function dropServerFields(recordData) {
  delete recordData._id
  delete recordData.created_by
  delete recordData.created_at
}

async function syncSterilization(db, catId) {
  const { result: records } = await db.collection('medical').find({
    cat_id: catId,
    type: 'sterilize'
  }, {
    sort: { record_date: 1 },
    limit: 1
  })
  const firstRecord = records && records[0]
  const recordDate = firstRecord ? new Date(firstRecord.record_date) : null
  // 写 Date 对象而不是 toISOString()：cat.sterilized_time 在库里是 date 类型，
  // 混进字符串会让范围查询（统计页「本月绝育」）漏掉这条猫
  const sterilizedTime = recordDate && !Number.isNaN(recordDate.getTime())
    ? recordDate
    : null
  await db.collection('cat').updateOne({ _id: catId }, {
    $set: { sterilized: !!firstRecord, sterilized_time: sterilizedTime }
  })
}

module.exports = async (ctx) => {
  const openid = ctx.args.openid
  const operation = ctx.args.operation
  const db = ctx.cloud.db

  // 查询操作：所有用户可看（猫咪详情页展示时间线）
  if (operation === 'list') {
    const cat_id = ctx.args.cat_id
    if (!cat_id) {
      return { msg: '缺少猫咪ID', result: false }
    }
    const query = { cat_id: cat_id }
    if (ctx.args.type && MEDICAL_TYPES.includes(ctx.args.type)) {
      query.type = ctx.args.type
    }
    try {
      const { result: records } = await db.collection('medical').find(query, {
        sort: { record_date: -1 },
        limit: 200
      })
      return { msg: '获取成功', result: true, data: records }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 单条记录详情：所有用户可看（医疗记录详情页）
  if (operation === 'get') {
    const record_id = ctx.args.record_id
    if (!record_id) {
      return { msg: '缺少记录ID', result: false }
    }
    try {
      const { result: record } = await db.collection('medical').findOne({ _id: record_id })
      if (!record) {
        return { msg: '记录不存在', result: false }
      }
      return { msg: '获取成功', result: true, data: record }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 以下操作需要管理员权限（与疫苗管理同级）
  const is_manager = await isManagerHandler(createInternalCtx(ctx, {
    openid: openid,
    req: 2
  }))
  if (!is_manager) {
    return { msg: 'not a manager', result: false }
  }

  // 添加医疗记录
  if (operation === 'add') {
    const recordData = ctx.args.data
    if (!recordData || !recordData.cat_id || !recordData.type || !recordData.record_date) {
      return { msg: '缺少必要字段（猫咪、类型、日期）', result: false }
    }
    if (!MEDICAL_TYPES.includes(recordData.type)) {
      return { msg: '未知的记录类型', result: false }
    }

    dropServerFields(recordData)
    recordData.created_by = openid
    recordData.created_at = new Date()
    recordData.updated_at = new Date()
    // 照片：所有类型都支持（疫苗/绝育/就诊/驱虫/伤病/其他），最多 3 张
    recordData.photos = normalizePhotos(recordData.photos)
    normalizeOwner(recordData)

    try {
      const { result } = await db.collection('medical').insertOne(recordData)

      if (recordData.type === 'sterilize') {
        await syncSterilization(db, recordData.cat_id)
      }

      return { msg: '添加成功', result: true, data: result }
    } catch (error) {
      return { msg: '添加失败', error, result: false }
    }
  }

  // 更新医疗记录
  if (operation === 'update') {
    const record_id = ctx.args.record_id
    const recordData = ctx.args.data
    if (!record_id || !recordData) {
      return { msg: '缺少记录ID或数据', result: false }
    }
    if (recordData.type && !MEDICAL_TYPES.includes(recordData.type)) {
      return { msg: '未知的记录类型', result: false }
    }
    if (recordData.cat_id !== undefined) {
      return { msg: '不能修改记录所属猫咪', result: false }
    }
    dropServerFields(recordData)
    recordData.updated_at = new Date()

    try {
      const { result: oldRecord } = await db.collection('medical').findOne({ _id: record_id })
      if (!oldRecord) return { msg: '记录不存在', result: false }
      const wasSterilization = oldRecord.type === 'sterilize'
      const catId = oldRecord.cat_id

      // 照片：不传则保持原样（兼容旧版前端，避免老客户端保存时冲掉照片）；
      // 传了就规范化。所有类型都支持，改类型时照片原样保留（旧记录可随时补图）
      if (recordData.photos !== undefined) {
        recordData.photos = normalizePhotos(recordData.photos)
      }
      normalizeOwner(recordData)

      const { result } = await db.collection('medical').updateOne({
        _id: record_id
      }, {
        $set: recordData
      })

      // 被移除的照片同步从 COS 删掉，避免留下孤儿文件
      const oldPhotos = Array.isArray(oldRecord.photos) ? oldRecord.photos : []
      const keptPhotos = Array.isArray(recordData.photos) ? recordData.photos : oldPhotos
      const removedPhotos = oldPhotos.filter(url => !keptPhotos.includes(url))
      await cleanupPhotos(ctx, removedPhotos, catId)
      if (wasSterilization || recordData.type === 'sterilize') {
        await syncSterilization(db, catId)
      }
      return { msg: '更新成功', result: true, data: result }
    } catch (error) {
      return { msg: '更新失败', error, result: false }
    }
  }

  // 删除医疗记录
  if (operation === 'remove') {
    const record_id = ctx.args.record_id
    if (!record_id) {
      return { msg: '缺少记录ID', result: false }
    }
    try {
      const { result: oldRecord } = await db.collection('medical').findOne({ _id: record_id })
      if (!oldRecord) return { msg: '记录不存在', result: false }
      const { result } = await db.collection('medical').deleteOne({
        _id: record_id
      })
      // 记录删掉后，照片文件一并清理
      await cleanupPhotos(ctx, oldRecord.photos, oldRecord.cat_id)
      if (oldRecord.type === 'sterilize') {
        await syncSterilization(db, oldRecord.cat_id)
      }
      return { msg: '删除成功', result: true, data: result }
    } catch (error) {
      return { msg: '删除失败', error, result: false }
    }
  }

  return { msg: '未知操作', result: false }
}
