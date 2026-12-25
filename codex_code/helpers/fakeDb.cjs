// 轻量内存数据库：模拟 detectiveOp 用到的 ctx.cloud.db.collection 接口
// find / findOne / insertOne / updateOne / count / aggregate（$match $sort $group $skip $limit）
'use strict'

function clone(v) {
  if (v instanceof Date) return new Date(v.getTime())
  if (Array.isArray(v)) return v.map(clone)
  if (v && typeof v === 'object') {
    const o = {}
    Object.keys(v).forEach((k) => { o[k] = clone(v[k]) })
    return o
  }
  return v
}

function getPath(obj, path) {
  const parts = String(path).split('.')
  let cur = obj
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined
    cur = cur[p]
  }
  return cur
}

function matches(doc, cond) {
  if (!cond || typeof cond !== 'object') return true
  for (const key of Object.keys(cond)) {
    const expected = cond[key]
    if (key === '$and') {
      if (!Array.isArray(expected) || !expected.every((c) => matches(doc, c))) return false
      continue
    }
    if (key === '$or') {
      if (!Array.isArray(expected) || !expected.some((c) => matches(doc, c))) return false
      continue
    }
    const actual = key.includes('.') ? getPath(doc, key) : doc[key]
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
      const ops = Object.keys(expected)
      const isOp = ops.some((k) => k.startsWith('$'))
      if (isOp) {
        for (const op of ops) {
          const v = expected[op]
          if (op === '$ne') {
            if (actual === v) return false
          } else if (op === '$in') {
            if (!Array.isArray(v) || !v.some((x) => x === actual)) return false
          } else if (op === '$nin') {
            if (Array.isArray(v) && v.some((x) => x === actual)) return false
          } else if (op === '$exists') {
            const exists = actual !== undefined
            if (!!v !== exists) return false
          } else if (op === '$regex') {
            if (typeof actual !== 'string') return false
            const re = new RegExp(v, 'i')
            if (!re.test(actual)) return false
          } else if (op === '$gt') {
            if (!(actual > v)) return false
          } else if (op === '$gte') {
            if (!(actual >= v)) return false
          } else if (op === '$lt') {
            if (!(actual < v)) return false
          } else if (op === '$lte') {
            if (!(actual <= v)) return false
          } else {
            throw new Error('fakeDb unsupported operator ' + op)
          }
        }
        continue
      }
    }
    if (actual !== expected) return false
  }
  return true
}

function sortDocs(list, sort) {
  if (!sort) return list
  const keys = Object.keys(sort)
  return list.slice().sort((a, b) => {
    for (const k of keys) {
      const dir = sort[k] === -1 ? -1 : 1
      let va = k.includes('.') ? getPath(a, k) : a[k]
      let vb = k.includes('.') ? getPath(b, k) : b[k]
      if (va instanceof Date) va = va.getTime()
      if (vb instanceof Date) vb = vb.getTime()
      if (va === undefined) va = null
      if (vb === undefined) vb = null
      if (va === vb) continue
      if (va === null) return 1 * dir
      if (vb === null) return -1 * dir
      return (va < vb ? -1 : 1) * dir
    }
    return 0
  })
}

function project(doc, projection) {
  if (!projection) return clone(doc)
  const out = {}
  Object.keys(projection).forEach((k) => {
    if (k === '_id') return
    if (projection[k]) out[k] = clone(doc[k])
  })
  if (projection._id !== 0 && doc._id !== undefined) out._id = doc._id
  return out
}

function createFakeDb(initial) {
  const store = {}
  const seq = { value: 0 }

  function col(name) {
    if (!store[name]) store[name] = []
    return store[name]
  }
  if (initial) {
    Object.keys(initial).forEach((name) => {
      store[name] = (initial[name] || []).map(clone)
    })
  }

  function collection(name) {
    return {
      async find(condition, options) {
        const opts = options || {}
        let list = col(name).filter((d) => matches(d, condition || {}))
        if (opts.sort) list = sortDocs(list, opts.sort)
        const skip = typeof opts.skip === 'number' ? opts.skip : 0
        const limit = typeof opts.limit === 'number' ? opts.limit : 100
        list = list.slice(skip, skip + limit)
        return { result: list.map((d) => project(d, opts.projection)) }
      },
      async findOne(condition, options) {
        const opts = options || {}
        let list = col(name).filter((d) => matches(d, condition || {}))
        if (opts.sort) list = sortDocs(list, opts.sort)
        const d = list[0]
        return { result: d ? project(d, opts.projection) : null }
      },
      async count(condition) {
        return { result: col(name).filter((d) => matches(d, condition || {})).length }
      },
      async insertOne(doc) {
        const copy = clone(doc)
        if (copy._id === undefined) copy._id = `auto_${++seq.value}`
        const existing = col(name).find((d) => d._id === copy._id)
        if (existing) {
          const err = new Error('E11000 duplicate key error collection: ' + name + ' index: _id_ dup key: ' + copy._id)
          throw err
        }
        col(name).push(copy)
        return { result: { ok: 1, _id: copy._id, insertedId: copy._id }, ok: 1, _id: copy._id }
      },
      async updateOne(condition, update) {
        const list = col(name)
        const targets = list.filter((d) => matches(d, condition || {}))
        if (!targets.length) {
          const payload = { ok: 1, n: 0, nModified: 0, matchedCount: 0, modifiedCount: 0 }
          return Object.assign({ result: payload }, payload)
        }
        const target = targets[0]
        const ops = update || {}
        const set = ops.$set || {}
        Object.keys(set).forEach((k) => {
          if (k.includes('.')) {
            const parts = k.split('.')
            let cur = target
            for (let i = 0; i < parts.length - 1; i++) {
              if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}
              cur = cur[parts[i]]
            }
            cur[parts[parts.length - 1]] = clone(set[k])
          } else {
            target[k] = clone(set[k])
          }
        })
        if (ops.$push) {
          Object.keys(ops.$push).forEach((k) => {
            if (!Array.isArray(target[k])) target[k] = []
            target[k].push(clone(ops.$push[k]))
          })
        }
        if (ops.$unset) {
          Object.keys(ops.$unset).forEach((k) => { delete target[k] })
        }
        const payload = { ok: 1, n: targets.length, nModified: targets.length, matchedCount: targets.length, modifiedCount: targets.length }
        return Object.assign({ result: payload }, payload)
      },
      async deleteOne(condition) {
        const list = col(name)
        const idx = list.findIndex((d) => matches(d, condition || {}))
        if (idx < 0) {
          const payload = { ok: 1, n: 0, deletedCount: 0, deleted: 0 }
          return Object.assign({ result: payload }, payload)
        }
        list.splice(idx, 1)
        const payload = { ok: 1, n: 1, deletedCount: 1, deleted: 1 }
        return Object.assign({ result: payload }, payload)
      },
      async deleteMany(condition) {
        const list = col(name)
        let n = 0
        for (let i = list.length - 1; i >= 0; i -= 1) {
          if (matches(list[i], condition || {})) { list.splice(i, 1); n += 1 }
        }
        const payload = { ok: 1, n, deletedCount: n, deleted: n }
        return Object.assign({ result: payload }, payload)
      },
      async aggregate(pipeline) {
        let rows = col(name).map(clone)
        for (const stage of pipeline || []) {
          const op = Object.keys(stage)[0]
          const arg = stage[op]
          if (op === '$match') {
            rows = rows.filter((d) => matches(d, arg))
          } else if (op === '$sort') {
            rows = sortDocs(rows, arg)
          } else if (op === '$skip') {
            rows = rows.slice(arg)
          } else if (op === '$limit') {
            rows = rows.slice(0, arg)
          } else if (op === '$group') {
            const idExpr = arg._id
            const groups = new Map()
            rows.forEach((d) => {
              let k
              if (typeof idExpr === 'string' && idExpr.startsWith('$')) k = getPath(d, idExpr.slice(1))
              else k = JSON.stringify(idExpr)
              if (!groups.has(k)) groups.set(k, [])
              groups.get(k).push(d)
            })
            const out = []
            groups.forEach((items, key) => {
              const row = { _id: key }
              Object.keys(arg).forEach((field) => {
                if (field === '_id') return
                const spec = arg[field]
                const acc = Object.keys(spec)[0]
                const expr = spec[acc]
                if (acc === '$first') {
                  const src = typeof expr === 'string' && expr.startsWith('$') ? getPath(items[0], expr.slice(1)) : expr
                  row[field] = src
                } else if (acc === '$sum') {
                  row[field] = items.reduce((n, it) => n + (Number(typeof expr === 'string' && expr.startsWith('$') ? getPath(it, expr.slice(1)) : expr) || 0), 0)
                } else {
                  throw new Error('fakeDb unsupported group accumulator ' + acc)
                }
              })
              out.push(row)
            })
            rows = out
          } else {
            throw new Error('fakeDb unsupported stage ' + op)
          }
        }
        return { result: rows }
      },
    }
  }

  return {
    collection,
    raw(name) { return col(name) },
    all() { return store },
    createCollection() { return Promise.resolve() },
  }
}

module.exports = { createFakeDb, matches, clone }
