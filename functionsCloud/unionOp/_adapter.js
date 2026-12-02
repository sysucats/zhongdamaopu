// 云函数运行时适配层
//
// 业务 handler 只依赖 ctx.cloud（db / function / file）和 ctx.httpclient，
// 这一层负责把它们翻译成 @alipay/faas-server-sdk 的调用。
//
// 翻译要点：
//   1. 数据库是链式构建器：find(cond, opts) → where().orderBy().skip().limit()
//   2. 更新语句不接受 {$set:{...}}，要翻译成 command.inc() 之类的构造器
//   3. 查询结果统一包成 { result }，find 恒为数组，count 恒为数字
//   4. find/get 不传 limit 时补默认 100 条，单次最多 1000 条
//   5. 入口是 exports.main(event, context)，event 即 ctx.args 的来源

const DEFAULT_LIMIT = 100
// 单次查询上限，避免一次性拉爆内存/超时
const MAX_LIMIT = 1000

let cloudInstance = null

function getCloud() {
  if (cloudInstance) return cloudInstance
  const sdk = require('@alipay/faas-server-sdk')
  cloudInstance = sdk.default || sdk
  // 云端运行时环境变量齐全，init() 用默认值即可；本地调试可用 init({ envId })
  cloudInstance.init()
  return cloudInstance
}

// ---------------- 更新操作符翻译 ----------------

// Mongo 更新操作符 → 支付宝云 command 构造器
const UPDATE_OP_FACTORY = {
  $inc: (cmd, v) => cmd.inc(v),
  $mul: (cmd, v) => cmd.mul(v),
  $min: (cmd, v) => cmd.min(v),
  $max: (cmd, v) => cmd.max(v),
  $push: (cmd, v) => cmd.push(v),
  $addToSet: (cmd, v) => cmd.addToSet(v),
  $pop: (cmd, v) => cmd.pop(v),
  $shift: (cmd, v) => cmd.shift(),
  $unshift: (cmd, v) => cmd.unshift(v),
  $pull: (cmd, v) => cmd.pull(v),
  $pullAll: (cmd, v) => cmd.pullAll(v),
  $rename: (cmd, v) => cmd.rename(v),
}

/**
 * 把 {$set:{a:1}, $inc:{b:2}, $unset:{c:''}} 翻译成支付宝云的 { data: {a:1, b:cmd.inc(2), c:cmd.remove()} }
 * 支持 $set 里的点号路径（'cache.accessToken' 直接当字段名用即可）。
 */
function buildUpdateData(update, cmd) {
  const data = {}
  const ops = update || {}

  for (const key of Object.keys(ops)) {
    const val = ops[key]

    if (key === '$set') {
      Object.assign(data, val)
      continue
    }

    if (key === '$unset') {
      for (const field of Object.keys(val)) data[field] = cmd.remove()
      continue
    }

    const factory = UPDATE_OP_FACTORY[key]
    if (!factory) {
      // 宁可炸掉也不要静默丢更新——静默会让脏数据悄悄写进去
      throw new Error(`[adapter] 不支持的更新操作符: ${key}（集合更新需先补映射）`)
    }
    for (const field of Object.keys(val)) {
      data[field] = factory(cmd, val[field])
    }
  }

  return { data }
}

// ---------------- 查询链构建 ----------------

function applySort(query, sort) {
  let q = query
  // 保持 key 顺序：Mongo 的多字段排序对顺序敏感，不能拿 Object.keys 乱来
  for (const field of Object.keys(sort || {})) {
    q = q.orderBy(field, sort[field] === -1 ? 'desc' : 'asc')
  }
  return q
}

function buildFindQuery(col, condition, options) {
  const opts = options || {}
  let q = col.where(condition || {})

  if (opts.projection) q = q.field(opts.projection)
  q = applySort(q, opts.sort)

  if (typeof opts.skip === 'number' && opts.skip > 0) q = q.skip(opts.skip)

  const limit = typeof opts.limit === 'number' ? opts.limit : DEFAULT_LIMIT
  q = q.limit(Math.min(limit, MAX_LIMIT))

  return q
}

// 聚合阶段名 → 构建器方法名
const AGGREGATE_STAGE_METHOD = {
  $match: 'match',
  $sort: 'sort',
  $skip: 'skip',
  $limit: 'limit',
  $group: 'group',
  $project: 'project',
  $addFields: 'addFields',
  $count: 'count',
  $unwind: 'unwind',
  $lookup: 'lookup',
  $sample: 'sample',
  $sortByCount: 'sortByCount',
}

function buildAggregate(col, pipeline) {
  let ag = col.aggregate()
  for (const stage of pipeline || []) {
    const name = Object.keys(stage)[0]
    const method = AGGREGATE_STAGE_METHOD[name]
    if (!method) {
      throw new Error(`[adapter] 不支持的聚合阶段: ${name}`)
    }
    // 参数原样透传：支付宝云会把普通对象递归序列化后交给 MongoDB，
    // 所以 $substr / $sum 这类表达式写法不用改写。
    ag = ag[method](stage[name])
  }
  return ag.end()
}

// ---------------- Collection 包装 ----------------

function wrapCollection(db, name) {
  const cmd = db.command

  return {
    async find(condition, options) {
      const result = await buildFindQuery(db.collection(name), condition, options).get()
      return { result: result || [] }
    },

    async findOne(condition, options) {
      const opts = Object.assign({}, options, { limit: 1 })
      const result = await buildFindQuery(db.collection(name), condition, opts).get()
      return { result: (result && result[0]) || null }
    },

    async count(condition) {
      const res = await db.collection(name).where(condition || {}).count()
      // 平台返回 { total }，这里统一成数字
      return { result: res && typeof res.total === 'number' ? res.total : 0 }
    },

    async aggregate(pipeline) {
      const result = await buildAggregate(db.collection(name), pipeline)
      return { result: result || [] }
    },

    async insertOne(doc) {
      const res = await db.collection(name).add({ data: doc })
      const id = res && res._id
      // 兼容两种历史用法：{ result: { insertedId } } 和 { result: { _id } }
      return { result: { _id: id, insertedId: id } }
    },

    async insertMany(docs) {
      const res = await db.collection(name).add({ data: docs })
      return { result: { _ids: (res && res._ids) || [] } }
    },

    async updateOne(condition, update) {
      const res = await db.collection(name).where(condition || {}).update(buildUpdateData(update, cmd))
      return { result: { updated: (res && res.count) || 0 } }
    },

    async updateMany(condition, update) {
      // 支付宝云的 update 本身就是多文档语义
      const res = await db.collection(name).where(condition || {}).update(buildUpdateData(update, cmd))
      return { result: { updated: (res && res.count) || 0 } }
    },

    async findOneAndUpdate(condition, update, options) {
      const opts = options || {}
      const col = db.collection(name)
      const found = await col.where(condition || {}).limit(1).get()
      const before = (found && found[0]) || null

      // 支付宝云的 update 不支持 upsert，这里手工补：没命中且要求 upsert 就先按条件建文档
      if (!before) {
        if (!opts.upsert) return { result: null }
        const doc = {}
        for (const field of Object.keys(condition || {})) {
          // 只把等值条件当初始字段，操作符条件没有意义
          if (typeof condition[field] !== 'object' || condition[field] instanceof Date) {
            doc[field] = condition[field]
          }
        }
        if (update && update.$set) Object.assign(doc, update.$set)
        if (update && update.$inc) {
          for (const field of Object.keys(update.$inc)) doc[field] = (doc[field] || 0) + update.$inc[field]
        }
        const res = await col.add({ data: doc })
        return { result: Object.assign({ _id: res && res._id }, doc) }
      }

      const after = await col.where(condition || {}).updateAndReturn(buildUpdateData(update, cmd))
      // 返回更新前的文档；需要新文档时由调用方自行解构
      return { result: before, updated: (after && after.doc) || null }
    },

    async deleteOne(condition) {
      const res = await db.collection(name).where(condition || {}).remove()
      return { result: { deleted: (res && res.count) || 0 } }
    },

    async deleteMany(condition) {
      const res = await db.collection(name).where(condition || {}).remove()
      return { result: { deleted: (res && res.count) || 0 } }
    },
  }
}

function createDb() {
  const db = getCloud().database()
  const cache = new Map()

  return {
    command: db.command,
    collection(name) {
      if (!cache.has(name)) cache.set(name, wrapCollection(db, name))
      return cache.get(name)
    },
    // 破坏性/管理类操作直通
    createCollection: (name) => db.createCollection(name),
    listCollection: (limit, skip) => db.listCollection(limit, skip),
    deleteCollection: (name) => db.deleteCollection(name),
  }
}

// ---------------- 文件存储 ----------------

// 入参是本地临时路径，这里读成 Buffer 上传
function createFileAdapter() {
  const fs = require('fs')
  const cloudSdk = getCloud()

  return {
    async uploadFile(options) {
      const fileContent = fs.readFileSync(options.filePath)
      const res = await cloudSdk.uploadFile({ cloudPath: options.cloudPath, fileContent })
      const fileID = res && res.fileID
      // 统一成 { fileUrl, fileID }，并补一个可访问链接
      let fileUrl = ''
      if (fileID) {
        try {
          const urlRes = await cloudSdk.getTempFileURL({ fileList: [fileID] })
          const item = urlRes && urlRes.fileList && urlRes.fileList[0]
          fileUrl = (item && item.tempFileURL) || ''
        } catch (e) {
          console.log('[adapter] getTempFileURL failed:', e && e.message)
        }
      }
      return { fileID, fileUrl }
    },

    async deleteFile(fileID) {
      // 平台只有批量删除接口
      return await cloudSdk.deleteFile({ fileList: [].concat(fileID) })
    },

    async downloadFile(options) {
      return await cloudSdk.downloadFile({ fileID: options.fileID })
    },

    async getTempFileURL(options) {
      return await cloudSdk.getTempFileURL({ fileList: [].concat(options.fileList || options) })
    },
  }
}

// ---------------- 云函数互调 ----------------

function createFunctionAdapter() {
  const cloudSdk = getCloud()
  return {
    async invoke(name, data) {
      const res = await cloudSdk.callFunction({ name, data })
      // 平台返回 { result, requestID, headers }，这里只保留 result
      return { result: res && res.result }
    },
  }
}

// ---------------- HTTP 客户端（ctx.httpclient）----------------

function createHttpClient() {
  // 延迟加载：timeTrigger 对冷启动体积敏感（见 photoProcess 的 loadHeavyDeps）
  const axios = require('axios')
  return {
    /**
     * @param {string} url
     * @param {{method?:string, headers?:object, data?:any, dataType?:'json'|'text', timeout?:number}} options
     * @returns {Promise<{status:number, data:any, headers:object}>}
     */
    async request(url, options) {
      const opts = options || {}
      const res = await axios.request({
        url,
        method: (opts.method || 'GET').toUpperCase(),
        headers: opts.headers,
        data: opts.data,
        timeout: opts.timeout || 10000,
        responseType: opts.dataType === 'json' ? 'json' : (opts.dataType === 'arraybuffer' ? 'arraybuffer' : 'text'),
        // 微信接口 4xx 也带业务错误码，交给调用方判断，不在这里抛
        validateStatus: () => true,
      })
      let data = res.data
      // responseType=text 但内容其实是 JSON 时解析一次
      if (opts.dataType === 'json' && typeof data === 'string') {
        try { data = JSON.parse(data) } catch (e) { /* 保持原始字符串 */ }
      }
      return { status: res.status, data, headers: res.headers }
    },
  }
}

module.exports = {
  getCloud,
  createDb,
  createFileAdapter,
  createFunctionAdapter,
  createHttpClient,
  buildUpdateData,
  DEFAULT_LIMIT,
  MAX_LIMIT,
}
