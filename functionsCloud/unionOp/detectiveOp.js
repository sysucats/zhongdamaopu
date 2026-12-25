// 猫谱侦探：每日委托 / 推理提交 / 今日榜与统计
//
// 一个小程序就是一个学校，题目和进度都不按学校分维度；时区固定 Asia/Shanghai。
// 全部数据只落一个集合 detective，靠 _id 前缀和 kind 区分：
//   detective_daily_${dayKey}          每日题目元数据（答案、比较字段、暂停状态）
//   detective_daily_${dayKey}_c${i}    候选快照分块（写完所有分块后 meta.ready 才为 true）
//   detective_run_${dayKey}_${openid}  玩家当日进度（_id 固定保证一人一天一条）
//
// 所有写入只认 ctx.openid 与服务器时间；客户端不能上传命中、步数、破案时间。

const core = require('./detectiveCore.js')

const COLLECTION = 'detective'
const KIND_DAILY = 'daily'
const KIND_CHUNK = 'chunk'
const KIND_RUN = 'run'
const TZ = core.DEFAULT_TZ

const CAT_PAGE = 1000
const CAT_MAX = 10000
const CHUNK_SIZE = 40
const WAIT_READY_MS = 90
const WAIT_READY_TRIES = 15
const SEARCH_LIMIT = 30

function dailyDocId(dayKey) {
  // 候选池规则版本。切换候选资格后使用新快照，避免继续读取旧的每日题目。
  return `detective_daily_${dayKey}_v4`
}

function runDocId(dayKey, openid) {
  return `detective_run_${dayKey}_${openid}`
}

function chunkDocId(dailyId, idx) {
  return `${dailyId}_c${idx}`
}

function isDuplicateError(err) {
  const msg = String((err && (err.message || err.errMsg || err)) || '')
  return /duplicate|E11000|已存在|exists|conflict/i.test(msg)
}

function unwrapFind(res) {
  if (Array.isArray(res)) return res
  return (res && res.result) || []
}

function unwrapOne(res) {
  if (!res) return null
  return res.result !== undefined ? res.result : res
}

function affected(res) {
  if (!res) return 0
  if (typeof res.n === 'number') return res.n
  if (typeof res.matchedCount === 'number') return res.matchedCount
  if (res.result && typeof res.result.n === 'number') return res.result.n
  if (res.result && typeof res.result.matchedCount === 'number') return res.result.matchedCount
  return 0
}

// ---------- 出题池 ----------

function catNameOf(cat) {
  return core.displayName(cat)
}

async function loadCats(ctx) {
  const list = []
  for (let skip = 0; skip < CAT_MAX; skip += CAT_PAGE) {
    const res = await ctx.cloud.db.collection('cat').find(
      {
        deleted: { $ne: 1 },
      },
      {
        projection: {
          _id: 1, name: 1, nickname: 1, campus: 1, area: 1, colour: 1, gender: 1, adopt: 1,
          characteristics: 1, habit: 1, tutorial: 1,
        },
        skip,
        limit: CAT_PAGE,
        sort: { _id: 1 },
      }
    )
    const page = unwrapFind(res)
    list.push(...page)
    if (page.length < CAT_PAGE) break
  }
  return list
}

// 每只猫固定一张照片：精选优先、其次 _id 倒序（定长 ID，字符序即写入序）
async function loadPhotoRefs(ctx) {
  const map = new Map()
  const head = [
    { $match: { verified: true } },
    { $sort: { best: -1, _id: -1 } },
    {
      $group: {
        _id: '$cat_id',
      photoDocId: { $first: '$_id' },
        compressed: { $first: '$photo_compressed' },
        photoId: { $first: '$photo_id' },
      },
    },
  ]
  for (let skip = 0; skip < 5000; skip += 1000) {
    const res = await ctx.cloud.db.collection('photo').aggregate(
      head.concat([{ $skip: skip }, { $limit: 1000 }])
    )
    const rows = unwrapFind(res)
    rows.forEach((row) => {
      const compressed = row.compressed === 'deleted' ? '' : (row.compressed || '')
      const photoId = row.photoId === 'deleted' ? '' : (row.photoId || '')
      if (!compressed && !photoId) return
      map.set(row._id, {
        photoId: row.photoDocId || row.photoId || '',
        avatarPath: compressed || photoId,
        photoPath: photoId || compressed,
      })
    })
    if (rows.length < 1000) break
  }
  return map
}

async function buildPool(ctx) {
  const [cats, photos] = await Promise.all([loadCats(ctx), loadPhotoRefs(ctx)])
  const pool = []
  cats.forEach((cat) => {
    const name = catNameOf(cat)
    if (!name) return
    const photo = photos.get(cat._id)
    if (!photo) return
    const campus = typeof cat.campus === 'string' ? cat.campus.trim() : ''
    const fields = {
      campus: core.normalizeValue('campus', cat.campus),
      area: core.normalizeValue('area', cat.area),
      colour: core.normalizeValue('colour', cat.colour),
      gender: core.normalizeValue('gender', cat.gender),
      adopt: core.normalizeValue('adopt', cat.adopt),
    }
    pool.push({
      id: cat._id,
      name,
      names: core.namesOf(cat),
      campus,
      fields,
      avatarPath: photo.avatarPath,
      photoPath: photo.photoPath,
      photoId: photo.photoId,
      characteristics: typeof cat.characteristics === 'string' ? cat.characteristics : '',
      habit: typeof cat.habit === 'string' ? cat.habit : '',
      tutorial: typeof cat.tutorial === 'string' ? cat.tutorial : '',
    })
  })
  pool.sort((a, b) => String(a.id).localeCompare(String(b.id)))
  return pool
}

// 初始模糊线索只保存元数据，不生成或上传裁剪图片。
// 日期和答案照片 ID 共同决定片段，写入 daily 快照后所有用户保持一致。
function clueSeed(text) {
  let hash = 2166136261
  String(text || '').split('').forEach((ch) => {
    hash ^= ch.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  })
  return hash >>> 0
}

function initialClueOf(dayKey, answer, rotationOverride) {
  if (!answer) return null
  const seed = clueSeed(`${dayKey}|${answer.photoId || answer.photoPath || answer.id}`)
  const grid = 3
  const count = 6
  let state = seed || 1
  const indices = []
  while (indices.length < count) {
    state = Math.imul(state ^ (state >>> 16), 2246822519) >>> 0
    const index = state % (grid * grid)
    if (!indices.includes(index)) indices.push(index)
  }
  return {
    photoId: answer.photoId || answer.photoPath || '',
    grid,
    count,
    indices,
    blur: { type: 'css', radius: 3 },
    rotation: [0, 90, 180, 270].includes(rotationOverride)
      ? rotationOverride
      : [0, 90, 180, 270][seed % 4],
  }
}

function publicClue(clue) {
  if (!clue) return null
  return {
    photoId: clue.photoId || '',
    grid: 3,
    count: 6,
    indices: [0, 1, 2, 3, 4, 5],
    blur: { type: 'css', radius: 3 },
    rotation: [0, 90, 180, 270].includes(Number(clue.rotation)) ? Number(clue.rotation) : 0,
  }
}

async function ensureInitialClue(ctx, daily) {
  if (!daily || daily.insufficient) return daily
  if (daily.initialClue) {
    const safeClue = publicClue(daily.initialClue)
    const hadExtraFields = daily.initialClue.photoPath || daily.initialClue.answerId
    daily.initialClue = safeClue
    if (hadExtraFields) {
      try {
        await ctx.cloud.db.collection(COLLECTION).updateOne(
          { _id: daily._id },
          { $set: { initialClue: safeClue } }
        )
      } catch (e) { /* 清理失败不影响本次读取 */ }
    }
    return daily
  }
  const answer = core.candidateById(daily, daily.answerId)
  const clue = initialClueOf(daily.dayKey, answer)
  if (!clue) return daily
  daily.initialClue = publicClue(clue)
  try {
    await ctx.cloud.db.collection(COLLECTION).updateOne(
      { _id: daily._id, initialClue: { $exists: false } },
      { $set: { initialClue: daily.initialClue } }
    )
  } catch (e) { /* 写入失败时仍使用同一确定性配置 */ }
  return daily
}

// ---------- 每日快照 ----------

async function readDaily(ctx, dailyId) {
  const meta = unwrapOne(await ctx.cloud.db.collection(COLLECTION).findOne({ _id: dailyId }))
  if (!meta) return null
  if (!meta.ready) return { meta, building: true, daily: null }
  const daily = {
    _id: meta._id,
    dayKey: meta.dayKey,
    timezone: meta.timezone || TZ,
    fields: meta.fields || [],
    campus: meta.campus || '',
    answerId: meta.answerId || '',
    insufficient: !!meta.insufficient,
    candidateCount: meta.candidateCount || 0,
    initialClue: publicClue(meta.initialClue),
    paused: !!meta.paused,
    pausedReason: meta.pausedReason || '',
    candidates: [],
  }
  if (!daily.insufficient && meta.chunkCount > 0) {
    const ids = []
    for (let i = 0; i < meta.chunkCount; i += 1) ids.push(chunkDocId(dailyId, i))
    const rows = await Promise.all(
      ids.map((id) => ctx.cloud.db.collection(COLLECTION).findOne({ _id: id }))
    )
    for (let i = 0; i < rows.length; i += 1) {
      const row = unwrapOne(rows[i])
      if (!row || !Array.isArray(row.items)) return { meta, building: true, daily: null }
      daily.candidates = daily.candidates.concat(row.items)
    }
  }
  return { meta, building: false, daily }
}

async function waitDailyReady(ctx, dailyId) {
  for (let i = 0; i < WAIT_READY_TRIES; i += 1) {
    const got = await readDaily(ctx, dailyId)
    if (got && !got.building) return got.daily
    await new Promise((resolve) => setTimeout(resolve, WAIT_READY_MS))
  }
  return null
}

async function ensureDaily(ctx, dayKey, tz) {
  const dailyId = dailyDocId(dayKey)
  const existing = await readDaily(ctx, dailyId)
  if (existing && !existing.building) return ensureInitialClue(ctx, existing.daily)
  if (existing && existing.building) return waitDailyReady(ctx, dailyId)

  const pool = await buildPool(ctx)
  const picked = core.selectDaily(pool, dayKey, ctx.rebuildSeed || dayKey)
  const col = ctx.cloud.db.collection(COLLECTION)
  const now = new Date()

  if (picked.insufficient) {
    const meta = {
      _id: dailyId,
      kind: KIND_DAILY,
      dayKey, timezone: tz,
      insufficient: true,
      ready: true,
      fields: [],
      campus: '',
      answerId: '',
      candidateCount: 0,
      chunkCount: 0,
      createdAt: now,
    }
    try {
      await col.insertOne(meta)
      return Object.assign({}, meta, { candidates: [], paused: false })
    } catch (err) {
      if (!isDuplicateError(err)) throw err
      return waitDailyReady(ctx, dailyId)
    }
  }

  const chunks = []
  for (let i = 0; i < picked.candidates.length; i += CHUNK_SIZE) {
    chunks.push(picked.candidates.slice(i, i + CHUNK_SIZE))
  }
  const meta = {
    _id: dailyId,
    kind: KIND_DAILY,
    dayKey, timezone: tz,
    insufficient: false,
    ready: false,
    fields: picked.fields,
    campus: picked.campus,
    answerId: picked.answerId,
    candidateCount: picked.candidates.length,
    initialClue: initialClueOf(dayKey, picked.candidates.find((c) => c.id === picked.answerId), ctx.clueRotation),
    chunkCount: chunks.length,
    createdAt: now,
  }
  try {
    await col.insertOne(meta)
  } catch (err) {
    if (!isDuplicateError(err)) throw err
    // 另一个请求抢先发布了这一天的题：读它写好的完整快照
    return waitDailyReady(ctx, dailyId)
  }

  // 写分块；全部写完再置 ready，避免读到半截候选
  for (let i = 0; i < chunks.length; i += 1) {
    try {
      await col.insertOne({ _id: chunkDocId(dailyId, i), kind: KIND_CHUNK, dailyId, idx: i, items: chunks[i] })
    } catch (err) {
      if (!isDuplicateError(err)) throw err
    }
  }
  await col.updateOne({ _id: dailyId, ready: false }, { $set: { ready: true } })
  return Object.assign({}, meta, { ready: true, candidates: picked.candidates, paused: false })
}

// 撤回 / 隐藏的资料立即停止展示。领养、去喵星、走失状态仍属于候选猫，不在这里排除。
async function checkIntegrity(ctx, daily) {
  if (!daily || daily.insufficient || daily.paused) return daily
  const ids = (daily.candidates || []).map((c) => c.id)
  if (!ids.length) return daily
  let rows = []
  try {
    const res = await ctx.cloud.db.collection('cat').find(
      { _id: { $in: ids } },
      { projection: { _id: 1, deleted: 1, adopt: 1, to_star: 1, missing: 1 }, limit: Math.min(ids.length, 1000) }
    )
    rows = unwrapFind(res)
  } catch (e) {
    return daily
  }
  const alive = new Set()
  rows.forEach((c) => {
    if (!c) return
    if (c.deleted === 1) return
    alive.add(c._id)
  })
  const broken = ids.some((id) => !alive.has(id))
  if (!broken) return daily
  daily.paused = true
  daily.pausedReason = '今日题目资料有调整，暂停开放'
  try {
    await ctx.cloud.db.collection(COLLECTION).updateOne(
      { _id: daily._id },
      { $set: { paused: true, pausedReason: daily.pausedReason, pausedAt: new Date() } }
    )
  } catch (e) { /* 记录失败不影响本次暂停 */ }
  return daily
}

// ---------- 玩家记录 ----------

async function findRun(ctx, runId) {
  return unwrapOne(await ctx.cloud.db.collection(COLLECTION).findOne({ _id: runId }))
}

async function profileOf(ctx, openid) {
  let nickname = core.anonymousName(openid)
  let avatarUrl = ''
  try {
    const user = unwrapOne(await ctx.cloud.db.collection('user').findOne(
      { openid },
      { projection: { userInfo: 1 } }
    ))
    const info = user && user.userInfo
    if (info && typeof info.nickName === 'string' && info.nickName.trim()) {
      nickname = info.nickName.trim().slice(0, 20)
    }
    if (info && typeof info.avatarUrl === 'string') avatarUrl = info.avatarUrl
  } catch (e) { /* 资料缺失用匿名昵称 */ }
  return { nickname, avatarUrl }
}

function guessTime(g) {
  return core.timeMs(g && g.at)
}

// ---------- 状态组装 ----------

function publicCandidate(c) {
  return {
    id: c.id,
    name: c.name,
    campus: (c.fields && c.fields.campus) || c.campus || '',
    area: (c.fields && c.fields.area) || '',
    avatarPath: c.avatarPath || '',
  }
}

function publicAnswer(c) {
  if (!c) return null
  return {
    id: c.id,
    name: c.name,
    campus: (c.fields && c.fields.campus) || c.campus || '',
    area: (c.fields && c.fields.area) || '',
    colour: (c.fields && c.fields.colour) || '',
    gender: (c.fields && c.fields.gender) || '',
    adopt: (c.fields && c.fields.adopt) || '',
    photoPath: c.photoPath || c.avatarPath || '',
  }
}

async function buildState(ctx, daily, run, openid) {
  const tz = daily.timezone || TZ
  const guesses = (run && Array.isArray(run.guesses)) ? run.guesses : []
  const status = run ? run.status : 'playing'
  const fields = daily.fields || []
  const remaining = daily.insufficient ? [] : core.remainingCandidates(daily, guesses)

  const history = guesses.map((g, i) => {
    const gc = core.candidateById(daily, g.catId)
    return {
      step: i + 1,
      catId: g.catId,
      name: gc ? gc.name : '猫咪',
      at: guessTime(g),
      eliminated: Number(g.eliminated) || 0,
      marks: core.FIELD_DEFS.filter((d) => fields.includes(d.key)).map((d) => ({
        key: d.key,
        label: d.label,
        value: gc ? (gc.fields[d.key] || '') : '',
        ok: !!(g.feedback && g.feedback[d.key]),
      })),
    }
  })

  const lastHist = history[history.length - 1]
  const guessNote = lastHist && lastHist.marks.length && status !== 'solved' && lastHist.marks.every((m) => m.ok)
    ? '档案一样，再看看照片'
    : ''
  const answerCat = core.candidateById(daily, daily.answerId)

  const finished = status === 'solved' || status === 'failed'
  const attemptsUsed = guesses.length
  const solvedAtMs = run && run.solvedAt ? core.timeMs(run.solvedAt) : null

  return {
    dayKey: daily.dayKey,
    timezone: tz,
    dateLabel: core.dateLabelOf(daily.dayKey),
    fields,
    fieldDefs: core.FIELD_DEFS.filter((d) => fields.includes(d.key)),
    campus: daily.campus || '',
    insufficient: !!daily.insufficient,
    paused: !!daily.paused,
    pausedReason: daily.pausedReason || '',
    status,
    started: attemptsUsed > 0,
    maxAttempts: core.MAX_ATTEMPTS,
    attemptsUsed,
    attemptsLeft: Math.max(0, core.MAX_ATTEMPTS - attemptsUsed),
    version: run ? (Number(run.version) || 0) : 0,
    totalCandidates: daily.candidateCount || 0,
    // 初始线索只在尚未作答的状态返回，避免作答后继续暴露答案照片标识。
    initialClue: guesses.length
      ? null
      : (daily.initialClue
        ? Object.assign(publicClue(daily.initialClue), { photoPath: answerCat.avatarPath || answerCat.photoPath || '' })
        : null),
    remainingCount: remaining.length,
    candidates: remaining.map(publicCandidate),
    history,
    guessNote,
    // 反馈只走逐次猜测的档案对比表格，不再下发照片或文字提示
    hints: [],
    answer: finished ? publicAnswer(answerCat) : null,
    solvedAt: solvedAtMs,
    solvedTimeLabel: solvedAtMs ? core.formatClock(solvedAtMs, tz) : '',
    hasOpenid: !!openid,
  }
}

async function todayState(ctx, dayKey, tz) {
  let daily = await ensureDaily(ctx, dayKey, tz)
  if (!daily) return null
  daily = await checkIntegrity(ctx, daily)
  const run = ctx.openid ? await findRun(ctx, runDocId(dayKey, ctx.openid)) : null
  return buildState(ctx, daily, run, ctx.openid)
}

// ---------- 操作 ----------

async function opToday(ctx) {
  const dayKey = core.dayKeyOf(new Date(), TZ)
  const state = await todayState(ctx, dayKey, TZ)
  if (!state) return { ok: false, code: 'GENERATING', errMsg: '今日题目正在生成，请稍后再试' }
  return { ok: true, state }
}

async function opGuess(ctx) {
  const openid = ctx.openid
  if (!openid) return { ok: false, code: 'NEED_LOGIN', errMsg: 'not logged in', needLogin: true }
  const args = ctx.args || {}
  const now = new Date()
  const todayKey = core.dayKeyOf(now, TZ)

  if (typeof args.dayKey !== 'string' || args.dayKey !== todayKey) {
    return { ok: false, code: 'DAY_CHANGED', errMsg: '日期已变化', today: todayKey }
  }
  const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : ''
  if (!requestId || requestId.length > 80) {
    return { ok: false, code: 'BAD_REQUEST', errMsg: '缺少请求编号' }
  }
  const catId = typeof args.catId === 'string' ? args.catId : ''
  const expectedVersion = Number(args.expectedVersion)
  if (!catId || !Number.isInteger(expectedVersion) || expectedVersion < 0) {
    return { ok: false, code: 'BAD_REQUEST', errMsg: '参数不完整' }
  }

  let daily = await ensureDaily(ctx, todayKey, TZ)
  if (!daily) return { ok: false, code: 'GENERATING', errMsg: '今日题目正在生成，请稍后再试' }
  daily = await checkIntegrity(ctx, daily)
  const runId = runDocId(todayKey, openid)
  let run = await findRun(ctx, runId)

  if (daily.paused) {
    return { ok: false, code: 'PAUSED', state: await buildState(ctx, daily, run, openid) }
  }
  if (daily.insufficient) {
    return { ok: false, code: 'INSUFFICIENT', state: await buildState(ctx, daily, run, openid) }
  }

  // 同一请求重试只生效一次：先查已处理 requestId
  if (run && Array.isArray(run.guesses) && run.guesses.some((g) => g.requestId === requestId)) {
    return { ok: true, duplicate: true, state: await buildState(ctx, daily, run, openid) }
  }

  const curVersion = run ? (Number(run.version) || 0) : 0
  if (expectedVersion !== curVersion) {
    return { ok: false, code: 'VERSION_CONFLICT', state: await buildState(ctx, daily, run, openid) }
  }
  if (run && run.status !== 'playing') {
    return { ok: false, code: 'ENDED', state: await buildState(ctx, daily, run, openid) }
  }

  const prevGuesses = run && Array.isArray(run.guesses) ? run.guesses : []
  const remainingBefore = core.remainingCandidates(daily, prevGuesses)
  const target = remainingBefore.find((c) => c.id === catId)
  if (!target) {
    // 非法 ID、已猜过、已被排除（含上一轮排除）都拒绝，不扣次数
    return { ok: false, code: 'INVALID_GUESS', state: await buildState(ctx, daily, run, openid) }
  }
  const answer = core.candidateById(daily, daily.answerId)
  if (!answer) return { ok: false, code: 'ERROR', errMsg: '今日题目异常' }

  const feedback = core.feedbackOf(target.fields, answer.fields, daily.fields)
  const step = prevGuesses.length + 1
  const solved = target.id === daily.answerId
  const failed = !solved && step >= core.MAX_ATTEMPTS
  const nextStatus = solved ? 'solved' : (failed ? 'failed' : 'playing')
  const newGuess = { catId: target.id, requestId, at: now, feedback, eliminated: 0 }
  const nextGuesses = prevGuesses.concat([newGuess])
  const remainingAfter = core.remainingCandidates(daily, nextGuesses)
  newGuess.eliminated = Math.max(0, remainingBefore.length - 1 - remainingAfter.length)

  const col = ctx.cloud.db.collection(COLLECTION)

  if (!run) {
    const profile = await profileOf(ctx, openid)
    const doc = {
      _id: runId,
      kind: KIND_RUN,
      dayKey: todayKey,
      openid,
      version: 1,
      guesses: nextGuesses,
      status: nextStatus,
      steps: step,
      solvedAt: solved ? now : null,
      nickname: profile.nickname,
      avatarUrl: profile.avatarUrl,
      createdAt: now,
      updatedAt: now,
    }
    try {
      await col.insertOne(doc)
      run = doc
    } catch (err) {
      if (!isDuplicateError(err)) throw err
      // 并发首猜：另一个请求先建了记录
      run = await findRun(ctx, runId)
      if (run && Array.isArray(run.guesses) && run.guesses.some((g) => g.requestId === requestId)) {
        return { ok: true, duplicate: true, state: await buildState(ctx, daily, run, openid) }
      }
      return { ok: false, code: 'VERSION_CONFLICT', state: await buildState(ctx, daily, run, openid) }
    }
  } else {
    const profile = run.nickname ? null : await profileOf(ctx, openid)
    const patch = {
      version: curVersion + 1,
      guesses: nextGuesses,
      status: nextStatus,
      steps: step,
      solvedAt: solved ? now : null,
      updatedAt: now,
    }
    if (profile) {
      patch.nickname = profile.nickname
      patch.avatarUrl = profile.avatarUrl
    }
    // 条件写入：版本 + 仍在进行中，多端并发只有一个能命中
    const res = await col.updateOne(
      { _id: runId, version: curVersion, status: 'playing' },
      { $set: patch }
    )
    if (!affected(res)) {
      const fresh = await findRun(ctx, runId)
      if (fresh && Array.isArray(fresh.guesses) && fresh.guesses.some((g) => g.requestId === requestId)) {
        return { ok: true, duplicate: true, state: await buildState(ctx, daily, fresh, openid) }
      }
      return { ok: false, code: 'VERSION_CONFLICT', state: await buildState(ctx, daily, fresh, openid) }
    }
    // 写入成功后取回最新记录再组装状态，避免带回上一版进度
    run = (await findRun(ctx, runId)) || Object.assign({}, run, patch)
  }

  return { ok: true, duplicate: false, state: await buildState(ctx, daily, run, openid) }
}

// 重答：删掉自己今天的记录，回到未开始状态（开发/体验版测试用，前端正式版不放入口）
async function opReset(ctx) {
  const openid = ctx.openid
  if (!openid) return { ok: false, code: 'NEED_LOGIN', errMsg: 'not logged in', needLogin: true }
  const todayKey = core.dayKeyOf(new Date(), TZ)
  await ctx.cloud.db.collection(COLLECTION).deleteOne({ _id: runDocId(todayKey, openid), kind: KIND_RUN })
  const state = await todayState(ctx, todayKey, TZ)
  if (!state) return { ok: false, code: 'GENERATING', errMsg: '今日题目正在生成，请稍后再试' }
  return { ok: true, state }
}

// 重建今日题目：删掉今天的题目快照、分块和当天全部进度，按当前代码规则重新出题（开发/体验版测试用）
async function opRebuild(ctx) {
  const openid = ctx.openid
  if (!openid) return { ok: false, code: 'NEED_LOGIN', errMsg: 'not logged in', needLogin: true }
  const todayKey = core.dayKeyOf(new Date(), TZ)
  ctx.rebuildSeed = `${todayKey}|rebuild|${Date.now()}|${Math.random()}`
  ctx.clueRotation = [0, 90, 180, 270][Math.floor(Math.random() * 4)]
  const dailyId = dailyDocId(todayKey)
  const col = ctx.cloud.db.collection(COLLECTION)
  await col.deleteMany({ kind: KIND_CHUNK, dailyId })
  await col.deleteOne({ _id: dailyId, kind: KIND_DAILY })
  await col.deleteMany({ kind: KIND_RUN, dayKey: todayKey })
  const state = await todayState(ctx, todayKey, TZ)
  if (!state) return { ok: false, code: 'GENERATING', errMsg: '今日题目正在生成，请稍后再试' }
  return { ok: true, state }
}

// ---------- 搜索（当日候选快照内按正名 / 昵称匹配） ----------

async function opSearch(ctx) {
  const args = ctx.args || {}
  const keyword = typeof args.keyword === 'string' ? args.keyword.trim().slice(0, 30) : ''
  const dayKey = core.dayKeyOf(new Date(), TZ)
  let daily = await ensureDaily(ctx, dayKey, TZ)
  if (!daily) return { ok: false, code: 'GENERATING', errMsg: '今日题目正在生成，请稍后再试' }
  daily = await checkIntegrity(ctx, daily)
  if (!keyword || daily.insufficient) {
    return { ok: true, dayKey, keyword, total: 0, list: [] }
  }
  const run = ctx.openid ? await findRun(ctx, runDocId(dayKey, ctx.openid)) : null
  const guesses = run && Array.isArray(run.guesses) ? run.guesses : []
  const remaining = new Set(core.remainingCandidates(daily, guesses).map((c) => c.id))
  const kw = keyword.toLowerCase()
  const matched = daily.candidates.filter((c) => {
    const names = [c.name].concat(Array.isArray(c.names) ? c.names : [])
    return names.some((n) => String(n || '').toLowerCase().indexOf(kw) !== -1)
  })
  const list = matched.slice(0, SEARCH_LIMIT).map((c) => ({
    id: c.id,
    name: c.name,
    campus: (c.fields && c.fields.campus) || c.campus || '',
    area: (c.fields && c.fields.area) || '',
    avatarPath: c.avatarPath || '',
    eliminated: !remaining.has(c.id),
  }))
  return { ok: true, dayKey, keyword, total: matched.length, list }
}

async function loadDayRuns(ctx, dayKey) {
  const list = []
  for (let skip = 0; skip < 20000; skip += 500) {
    const res = await ctx.cloud.db.collection(COLLECTION).find(
      { kind: KIND_RUN, dayKey },
      { skip, limit: 500, sort: { steps: 1, solvedAt: 1, _id: 1 } }
    )
    const page = unwrapFind(res)
    list.push(...page)
    if (page.length < 500) break
  }
  return list
}

async function loadUserRuns(ctx, openid) {
  const list = []
  for (let skip = 0; skip < 10000; skip += 500) {
    const res = await ctx.cloud.db.collection(COLLECTION).find(
      { kind: KIND_RUN, openid },
      {
        skip, limit: 500,
        projection: { dayKey: 1, status: 1, guesses: 1, steps: 1, solvedAt: 1 },
      }
    )
    const page = unwrapFind(res)
    list.push(...page)
    if (page.length < 500) break
  }
  return list
}

async function opRanks(ctx) {
  const dayKey = core.dayKeyOf(new Date(), TZ)
  const runs = await loadDayRuns(ctx, dayKey)
  const board = core.buildLeaderboard(runs, ctx.openid || null, TZ)
  let personal = null
  if (ctx.openid) {
    personal = core.computePersonal(await loadUserRuns(ctx, ctx.openid), dayKey)
  }
  return {
    ok: true,
    dayKey,
    dateLabel: core.dateLabelOf(dayKey),
    timezone: TZ,
    list: board.list,
    participants: board.participants,
    solved: board.solved,
    solveRate: board.solveRate,
    avgSteps: board.avgSteps,
    mine: board.mine,
    rule: board.rule,
    personal,
  }
}

async function opStats(ctx) {
  const ranks = await opRanks(ctx)
  if (!ranks.ok) return ranks
  return {
    ok: true,
    dayKey: ranks.dayKey,
    today: {
      participants: ranks.participants,
      solved: ranks.solved,
      solveRate: ranks.solveRate,
      avgSteps: ranks.avgSteps,
    },
    personal: ranks.personal,
  }
}

module.exports = async (ctx) => {
  const op = String((ctx.args && ctx.args.op) || 'today')
  try {
    if (op === 'today') return await opToday(ctx)
    if (op === 'guess') return await opGuess(ctx)
    if (op === 'ranks') return await opRanks(ctx)
    if (op === 'stats') return await opStats(ctx)
    if (op === 'reset') return await opReset(ctx)
    if (op === 'rebuild') return await opRebuild(ctx)
    if (op === 'search') return await opSearch(ctx)
    return { ok: false, code: 'BAD_REQUEST', errMsg: 'unknown op' }
  } catch (e) {
    console.error('[detectiveOp] failed', op, e)
    return { ok: false, code: 'ERROR', errMsg: (e && e.message) || '服务暂时不可用' }
  }
}

// 导出纯函数/常量给测试与文档复用
module.exports._internal = {
  COLLECTION,
  TZ,
  dailyDocId,
  runDocId,
  buildPool,
  buildState,
  core,
}
