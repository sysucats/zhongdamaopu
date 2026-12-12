// 小游戏成绩榜写入与查询（猜猜我是谁 / 猫咪拼图 / 记忆翻牌 / 合成咪）
//
// 每人每种模式一条文档：单次最高分 / 累计总分 / 场次。
// 身份只认服务端解析出的 ctx.openid，前端传来的昵称头像不采信，统一从 user 集合读。
// 这个动作公开可读；写成绩要求已登录。

const RANK_COLLECTION = 'game_rank'
const LIMIT = 50
// 拼图按难度分档计分：puzzle3 / puzzle4 / puzzle5；
// 记忆翻牌按对数分档：memory6 / memory8 / memory12；
// 合成咪按目标等级分档：merge5 / merge8 / merge10。共用同一张榜表。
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
}

async function ensureCollection(ctx) {
  try {
    await ctx.cloud.db.createCollection(RANK_COLLECTION)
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

async function submit(ctx) {
  const openid = ctx.openid
  if (!openid) return { ok: false, errMsg: 'not login', needLogin: true }

  const mode = String(ctx.args.mode || '')
  if (!MODES[mode]) return { ok: false, errMsg: 'invalid mode' }

  const score = Math.round(Number(ctx.args.score) || 0)
  if (!(score > 0) || score > 100000) return { ok: false, errMsg: 'invalid score' }
  // rounds 现在统一表示本局步数 / 翻牌次数 / 题数，最高 2000 足够覆盖长局
  const rounds = Math.max(1, Math.min(2000, Math.round(Number(ctx.args.rounds) || 0)))
  const correct = Math.max(0, Math.min(rounds, Math.round(Number(ctx.args.correct) || 0)))

  await ensureCollection(ctx)
  const col = ctx.cloud.db.collection(RANK_COLLECTION)
  const { result: old } = await col.findOne({ openid, mode })
  const profile = await profileOf(ctx, openid)
  const now = new Date()

  if (!old) {
    await col.insertOne({
      openid,
      mode,
      bestScore: score,
      totalScore: score,
      plays: 1,
      bestCorrect: correct,
      bestRounds: rounds,
      nickname: profile.nickname,
      avatarUrl: profile.avatarUrl,
      mdate: now,
    })
  } else {
    const oldBest = Number(old.bestScore) || 0
    const isBest = score > oldBest
    // 同分但步数更少，也算刷新「单次最高」的并列优先纪录
    const tieFewerRounds = score === oldBest && score > 0 && rounds < (Number(old.bestRounds) || 2000)
    await col.updateOne(
      { openid, mode },
      {
        $set: {
          nickname: profile.nickname,
          avatarUrl: profile.avatarUrl,
          mdate: now,
          ...(isBest || tieFewerRounds ? { bestCorrect: correct, bestRounds: rounds } : {}),
        },
        $max: { bestScore: score },
        $inc: { totalScore: score, plays: 1 },
      }
    )
  }

  const { result: mine } = await col.findOne({ openid, mode })
  return { ok: true, mine }
}

async function ranks(ctx) {
  const mode = String(ctx.args.mode || '')
  if (!MODES[mode]) return { ok: false, errMsg: 'invalid mode' }

  await ensureCollection(ctx)
  const col = ctx.cloud.db.collection(RANK_COLLECTION)
  const projection = { openid: 1, mode: 1, bestScore: 1, bestRounds: 1, totalScore: 1, plays: 1, nickname: 1, avatarUrl: 1 }

  // 同分排行：单次最高榜比谁用的步数 / 次数少；总分榜比谁用的场次少；再按时间先后兜底
  const [best, total] = await Promise.all([
    col.find({ mode }, { projection, sort: { bestScore: -1, bestRounds: 1, mdate: 1 }, limit: LIMIT }),
    col.find({ mode }, { projection, sort: { totalScore: -1, plays: 1, mdate: 1 }, limit: LIMIT }),
  ])

  const decorate = (list, key) => (list || []).map((item, i) => ({
    rank: i + 1,
    openid: item.openid,
    nickname: item.nickname || displayName(item.openid, null),
    avatarUrl: item.avatarUrl || '',
    value: Number(item[key]) || 0,
    rounds: Number(item.bestRounds) || 0,
    plays: Number(item.plays) || 0,
    isMe: item.openid === ctx.openid,
  }))

  return {
    ok: true,
    mode,
    best: decorate(best.result, 'bestScore'),
    total: decorate(total.result, 'totalScore'),
    updatedAt: Date.now(),
  }
}

module.exports = async (ctx) => {
  const op = String(ctx.args.op || 'ranks')
  if (op === 'submit') return submit(ctx)
  if (op === 'ranks') return ranks(ctx)
  return { ok: false, errMsg: 'unknown op' }
}
