// 小游戏成绩记录（猜猜我是谁 / 猫咪拼图 / 记忆翻牌 / 合成咪）
//
// 每打完一局就插一条记录，不覆盖、不聚合。榜单在读取时用 aggregate 现算，
// 这样「单局最高」和「跨游戏总得分」都出自同一份原始数据，总得分不落库。
//
// 各模式单局满分统一为 1000，跨游戏可以相加；难度差异体现在拿满分的难易上。
//
// 身份只认服务端解析出的 ctx.openid，前端传来的昵称头像不采信，统一从 user 集合读。
// 这个动作公开可读；写成绩要求已登录。
//
// 表：game_record，一局一条。字段
//   openid    微信 openid
//   mode      模式键（见 MODES）
//   runId     无尽模式的局 ID：同一局每步上传都覆盖这一条，其他模式不带
//   score     本局得分，0~1000
//   rounds    本局步数 / 翻牌次数 / 题数
//   correct   本局答对数（只有猜猫有意义）
//   seconds   本局用时，秒，两位小数
//   createdAt 本局结束时间
//   nickname / avatarUrl  写入时的用户资料快照，供榜单直接展示
//
// 建议在控制台给 game_record 建复合索引 { mode: 1, score: -1 }，聚合前的 $match + $sort 能走索引。

const RECORD_COLLECTION = 'game_record'
const FULL_SCORE = 1000
const LIMIT = 50
// 拼图按难度分档计分：puzzle3 / puzzle4 / puzzle5；
// 记忆翻牌按对数分档：memory6 / memory8 / memory12；
// 合成咪按目标等级分档：merge5 / merge8 / merge10，无限模式为 mergeInf。共用同一张表。
const MODES = {
  sprint: true,
  challenge: true,
  puzzle3: true,
  puzzle4: true,
  puzzle5: true,
  memory6: true,
  memory8: true,
  memory12: true,
  merge5: true,
  merge8: true,
  merge10: true,
  mergeInf: true,
  eye10Random: true,
  eye10Colour: true,
  eye60Random: true,
  eye60Colour: true,
}

// 游戏 -> 模式，猫乐园卡片按游戏统计游玩次数；侦探单独存在 detective 集合
const GAME_MODES = {
  eagleEye: ['eye10Random', 'eye10Colour', 'eye60Random', 'eye60Colour'],
  guess: ['sprint', 'challenge'],
  puzzle: ['puzzle3', 'puzzle4', 'puzzle5'],
  memory: ['memory6', 'memory8', 'memory12'],
  merge: ['merge5', 'merge8', 'merge10', 'mergeInf'],
}
const MODE_GAME = {}
Object.keys(GAME_MODES).forEach((game) => {
  GAME_MODES[game].forEach((mode) => { MODE_GAME[mode] = game })
})
const PLAY_GAMES = ['detective'].concat(Object.keys(GAME_MODES))

async function ensureCollection(ctx) {
  try {
    await ctx.cloud.db.createCollection(RECORD_COLLECTION)
  } catch (e) {
    // 集合已存在时 SDK 会报错，忽略即可
  }
}

function displayName(openid, userInfo) {
  const nick = userInfo && typeof userInfo.nickName === 'string' ? userInfo.nickName.trim() : ''
  if (nick) return nick.slice(0, 20)
  return '猫友' + String(openid || '').slice(-4)
}

async function profileOf(ctx, openid) {
  try {
    const { result } = await ctx.cloud.db.collection('user').findOne(
      { openid },
      { projection: { userInfo: 1 } }
    )
    const info = result && result.userInfo
    return {
      nickname: displayName(openid, info),
      avatarUrl: (info && typeof info.avatarUrl === 'string') ? info.avatarUrl : '',
    }
  } catch (e) {
    return { nickname: displayName(openid, null), avatarUrl: '' }
  }
}

// 本局是不是这个人这个模式的最好一局：先比分数，同分比步数，再同分比用时
function betterThan(score, rounds, seconds, prev) {
  if (!prev) return true
  if (score !== prev.score) return score > prev.score
  if (rounds !== prev.rounds) return rounds < prev.rounds
  return seconds > 0 && (prev.seconds <= 0 || seconds < prev.seconds)
}

async function submit(ctx) {
  const openid = ctx.openid
  if (!openid) return { ok: false, errMsg: 'not login', needLogin: true }

  const mode = String(ctx.args.mode || '')
  if (!MODES[mode]) return { ok: false, errMsg: 'invalid mode' }

  const isEye10 = mode === 'eye10Random' || mode === 'eye10Colour'
  const isEye60 = mode === 'eye60Random' || mode === 'eye60Colour'
  const score = Math.round(Number(ctx.args.score) || 0)
  if (!(score > 0) || score > FULL_SCORE) return { ok: false, errMsg: 'invalid score' }
  // rounds 统一表示本局步数 / 翻牌次数 / 题数，上限给无限模式的长局留足
  const rawRounds = Math.round(Number(ctx.args.rounds) || 0)
  if (isEye10 && rawRounds !== 10) return { ok: false, errMsg: 'invalid eye10 rounds' }
  const rounds = Math.max(1, Math.min(9999, rawRounds))
  const correct = Math.max(0, Math.min(rounds, Math.round(Number(ctx.args.correct) || 0)))
  if ((isEye10 || isEye60) && score > Math.min(FULL_SCORE, correct * (isEye10 ? 100 : 50))) return { ok: false, errMsg: 'invalid eye score' }
  const seconds = Math.max(0, Math.min(36000, Math.round((Number(ctx.args.seconds) || 0) * 100) / 100))
  // 无尽模式带 runId：同一局反复上传覆盖同一条记录，不新增场次
  const runId = mode === 'mergeInf' && typeof ctx.args.runId === 'string'
    ? ctx.args.runId.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
    : ''

  await ensureCollection(ctx)
  const col = ctx.cloud.db.collection(RECORD_COLLECTION)

  // 写入前的家底：场次、累计分，以及现行最好一局（排序后取第一条）；
  // 带 runId 时先排除本局旧记录，避免把覆盖前的高分当成别人打出的成绩
  const match = { openid, mode }
  if (runId) match.runId = { $ne: runId }
  const { result: grouped } = await col.aggregate([
    { $match: match },
    { $sort: { score: -1, rounds: 1, seconds: 1, createdAt: 1 } },
    {
      $group: {
        _id: null,
        plays: { $sum: 1 },
        totalScore: { $sum: '$score' },
        score: { $first: '$score' },
        rounds: { $first: '$rounds' },
        seconds: { $first: '$seconds' },
        correct: { $first: '$correct' },
        createdAt: { $first: '$createdAt' },
      },
    },
  ])
  const prev = grouped && grouped[0]

  const profile = await profileOf(ctx, openid)
  const now = new Date()
  if (runId) {
    const { result: existing } = await col.findOne({ openid, mode, runId })
    if (existing) {
      await col.updateOne(
        { openid, mode, runId },
        {
          $set: {
            score,
            rounds,
            correct,
            seconds,
            updatedAt: now,
            nickname: profile.nickname,
            avatarUrl: profile.avatarUrl,
          },
        }
      )
    } else {
      await col.insertOne({
        openid,
        mode,
        runId,
        score,
        rounds,
        correct,
        seconds,
        createdAt: now,
        updatedAt: now,
        nickname: profile.nickname,
        avatarUrl: profile.avatarUrl,
      })
    }
  } else {
    await col.insertOne({
      openid,
      mode,
      score,
      rounds,
      correct,
      seconds,
      createdAt: now,
      nickname: profile.nickname,
      avatarUrl: profile.avatarUrl,
    })
  }

  const isNew = betterThan(score, rounds, seconds, prev)
  const bestRow = isNew
    ? { score, rounds, seconds, correct }
    : {
      score: prev.score,
      rounds: prev.rounds,
      seconds: prev.seconds,
      correct: prev.correct,
    }

  return {
    ok: true,
    isNew,
    best: {
      score: Number(bestRow.score) || 0,
      rounds: Number(bestRow.rounds) || 0,
      seconds: Number(bestRow.seconds) || 0,
      correct: Number(bestRow.correct) || 0,
    },
    plays: (prev ? Number(prev.plays) || 0 : 0) + 1,
    totalScore: (prev ? Number(prev.totalScore) || 0 : 0) + score,
  }
}

async function ranks(ctx) {
  // mode 传 'total' 时只给跨游戏总得分榜（猫乐园页用）；其余是单个玩法的最高榜
  const mode = String(ctx.args.mode || '')
  const wantTotal = mode === 'total'
  if (!wantTotal && !MODES[mode]) return { ok: false, errMsg: 'invalid mode' }

  await ensureCollection(ctx)
  const col = ctx.cloud.db.collection(RECORD_COLLECTION)

  // 一次聚合拿到「每人每模式的最好一局」：先按分数高、步数少、用时短、先到排好，
  // 再按 (openid, mode) 分组取第一条。分组数是「人数 × 模式数」，很小。
  // 单模式最高榜和跨游戏总得分榜都从这份结果里算，总得分不落库。
  const [aggRes, playRes] = await Promise.all([
    col.aggregate([
      { $match: { mode: { $in: Object.keys(MODES) } } },
      { $sort: { score: -1, rounds: 1, seconds: 1, createdAt: 1 } },
      {
        $group: {
          _id: { openid: '$openid', mode: '$mode' },
          value: { $first: '$score' },
          rounds: { $first: '$rounds' },
          correct: { $first: '$correct' },
          seconds: { $first: '$seconds' },
          nickname: { $first: '$nickname' },
          avatarUrl: { $first: '$avatarUrl' },
          createdAt: { $first: '$createdAt' },
        },
      },
    ]),
    // 各游戏游玩次数：每个模式记一局，按游戏归并；侦探按每天每人的 run 记录计
    wantTotal
      ? Promise.all([
        col.aggregate([
          { $match: { mode: { $in: Object.keys(MODES) } } },
          { $group: { _id: '$mode', count: { $sum: 1 } } },
        ]).catch(() => null),
        ctx.cloud.db.collection('detective').count({ kind: 'run' }).catch(() => null),
      ])
      : Promise.resolve(null),
  ])
  const { result: grouped } = aggRes
  const playsByGame = {}
  PLAY_GAMES.forEach((id) => { playsByGame[id] = 0 })
  let plays = 0
  if (playRes) {
    const modeRows = (playRes[0] && playRes[0].result) || []
    modeRows.forEach((row) => {
      const game = MODE_GAME[row._id]
      const n = Number(row.count) || 0
      if (!game) return
      playsByGame[game] += n
      plays += n
    })
    const detRes = playRes[1]
    if (detRes) {
      const n = Number(detRes.result) || 0
      playsByGame.detective = n
      plays += n
    }
  }

  const perMode = (grouped || []).map((row) => ({
    openid: row._id.openid,
    mode: row._id.mode,
    nickname: row.nickname || displayName(row._id.openid, null),
    avatarUrl: row.avatarUrl || '',
    value: Number(row.value) || 0,
    rounds: Number(row.rounds) || 0,
    correct: Number(row.correct) || 0,
    seconds: Number(row.seconds) || 0,
    // 聚合把 Date 序列化成 ISO 字符串，这里统一转成毫秒，只用于同分兜底排序
    createdAt: row.createdAt instanceof Date
      ? row.createdAt.getTime()
      : (Date.parse(row.createdAt) || 0),
  }))

  // 单局最高榜只看当前模式
  const bestRows = perMode.filter((row) => row.mode === mode)

  // 总得分：把一个人在各模式的最好一局相加，读取时现算，不写进库
  const users = new Map()
  perMode.forEach((row) => {
    let one = users.get(row.openid)
    if (!one) {
      one = {
        openid: row.openid,
        nickname: row.nickname,
        avatarUrl: row.avatarUrl,
        value: 0,
        plays: 0,
        createdAt: row.createdAt,
      }
      users.set(row.openid, one)
    }
    one.value += row.value
    one.plays += 1
    if (!one.nickname) one.nickname = row.nickname
    if (!one.avatarUrl) one.avatarUrl = row.avatarUrl
    if (row.createdAt < one.createdAt) one.createdAt = row.createdAt
  })
  const totalRows = Array.from(users.values())

  const rankAll = (list, compare) => list.slice().sort(compare)
    .map((item, i) => Object.assign({ rank: i + 1, isMe: item.openid === ctx.openid }, item))

  // 单局最高榜：分数 → 步数 → 用时；总得分榜：总分 → 玩的模式少 → 先到
  const bestAll = rankAll(bestRows, (a, b) => (b.value - a.value) || (a.rounds - b.rounds) || (a.seconds - b.seconds) || (a.createdAt - b.createdAt))
  const totalAll = rankAll(totalRows, (a, b) => (b.value - a.value) || (a.plays - b.plays) || (a.createdAt - b.createdAt))

  // createdAt 只参与排序，不必回传
  const strip = (item) => {
    const clean = Object.assign({}, item)
    delete clean.createdAt
    return clean
  }
  const top = (list) => list.slice(0, LIMIT).map(strip)
  // 自己的那一行单独给一份：不在前 50 也拿得到排名，开始页「当前最佳」和榜外名次靠它
  const mineOf = (list) => {
    const hit = list.find((item) => item.isMe)
    return hit ? strip(hit) : null
  }

  return {
    ok: true,
    mode,
    best: wantTotal ? [] : top(bestAll),
    // 总得分榜给全量，猫乐园页自己分批铺（先 10 条，滑到底再续）；单局榜仍截前 50
    total: wantTotal ? totalAll.map(strip) : top(totalAll),
    mine: wantTotal ? null : mineOf(bestAll),
    totalMine: mineOf(totalAll),
    plays: wantTotal ? plays : 0,
    playsByGame: wantTotal ? playsByGame : null,
    updatedAt: Date.now(),
  }
}

// 我在各模式的最好一局。猫乐园首页四个游戏卡片用它显示成绩，
// 只查自己的记录，不跑全表聚合。
async function myBest(ctx) {
  const openid = ctx.openid
  if (!openid) return { ok: true, modes: {} }

  await ensureCollection(ctx)
  const col = ctx.cloud.db.collection(RECORD_COLLECTION)

  const { result: grouped } = await col.aggregate([
    { $match: { openid } },
    { $sort: { score: -1, rounds: 1, seconds: 1, createdAt: 1 } },
    {
      $group: {
        _id: '$mode',
        score: { $first: '$score' },
        rounds: { $first: '$rounds' },
        seconds: { $first: '$seconds' },
        createdAt: { $first: '$createdAt' },
      },
    },
  ])

  const modes = {}
  ;(grouped || []).forEach((row) => {
    const mode = String(row._id || '')
    if (!MODES[mode]) return
    modes[mode] = {
      score: Number(row.score) || 0,
      rounds: Number(row.rounds) || 0,
      seconds: Number(row.seconds) || 0,
    }
  })

  return { ok: true, modes }
}

module.exports = async (ctx) => {
  const op = String(ctx.args.op || 'ranks')
  if (op === 'submit') return submit(ctx)
  if (op === 'ranks') return ranks(ctx)
  if (op === 'myBest') return myBest(ctx)
  return { ok: false, errMsg: 'unknown op' }
}
