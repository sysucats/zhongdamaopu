// ============================================================
// 前端数据库兼容层（只读）
//
// 背景：EMAS 的小程序 SDK 能直连数据库，全项目有 145 处
//       app.mpServerless.db.collection(...).find/findOne/count/aggregate 调用。
//       支付宝云的 Web SDK 在小程序端只有 callFunction 和文件存储，没有数据库能力。
//
// 做法：这里实现一个语义与 EMAS 完全一致的 db 对象，内部把查询转成云函数调用
//       （unionOp.dbOp），业务代码一行都不用改。
//
// 性能：同一轮事件循环里发出的多个查询会被合并成一次云函数调用。
//       一屏十几个 Promise.all 查询原本要打十几次网络，合并后只打一次。
// ============================================================

// 与后端 dbOp.js 的批量上限保持一致
const MAX_BATCH = 20

function createDb(callUnionOp) {
  let queue = []
  let scheduled = false

  function settle(batch, err, results) {
    batch.forEach((item, index) => {
      if (err) {
        item.reject(err)
        return
      }
      const res = results && results[index]
      if (res && res.ok) item.resolve(res.result)
      else item.reject(new Error((res && res.errMsg) || '数据库查询失败'))
    })
  }

  async function runBatch(batch) {
    try {
      const payload = await callUnionOp({
        unionAction: 'dbOp',
        tasks: batch.map(item => item.task),
      })
      settle(batch, null, (payload && payload.results) || [])
    } catch (err) {
      settle(batch, err)
    }
  }

  function flush() {
    scheduled = false
    const batch = queue
    queue = []
    if (!batch.length) return

    if (batch.length <= MAX_BATCH) {
      runBatch(batch)
      return
    }
    // 超量就切片，避免被后端上限静默截断导致后面的请求永远不返回
    for (let i = 0; i < batch.length; i += MAX_BATCH) {
      runBatch(batch.slice(i, i + MAX_BATCH))
    }
  }

  function enqueue(task) {
    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject })
      if (!scheduled) {
        scheduled = true
        // 微任务：同一轮同步代码里的查询合并，跨 await 的仍需各走一次
        Promise.resolve().then(flush)
      }
    })
  }

  // EMAS 的形状是 { result: ... }，保持一致
  const unwrap = (promise, fallback) => promise.then(value => ({ result: value === undefined ? fallback : value }))

  function collection(name) {
    const where = query => ({ collection: name, query })

    const writeGuard = opName => () => Promise.reject(
      new Error(`[cloud-db] 前端不允许 ${opName}（只读代理），写操作请走云函数 action`)
    )

    return {
      find: (query, options) => unwrap(enqueue(Object.assign(where(query), { op: 'find', options })), []),
      findOne: (query, options) => unwrap(enqueue(Object.assign(where(query), { op: 'findOne', options })), null),
      count: query => unwrap(enqueue(Object.assign(where(query), { op: 'count' })), 0),
      aggregate: pipeline => unwrap(enqueue({ collection: name, op: 'aggregate', pipeline }), []),

      insertOne: writeGuard('insertOne'),
      insertMany: writeGuard('insertMany'),
      updateOne: writeGuard('updateOne'),
      updateMany: writeGuard('updateMany'),
      deleteOne: writeGuard('deleteOne'),
      deleteMany: writeGuard('deleteMany'),
      findOneAndUpdate: writeGuard('findOneAndUpdate'),
    }
  }

  return { collection }
}

module.exports = { createDb }
