// 猫谱侦探：纯逻辑（不碰数据库 / 不依赖云 SDK），方便单测直接 require
//
// 规则：
//   - 每校每天一题，答案只按猫 ID 命中
//   - 比较字段默认 area / colour / gender，空值不参与「相同」判定
//   - 自动排除：候选与每条历史猜测的逐字段相等结果，必须与该行真实反馈完全一致
//   - 排名：总分降序 → 步数升序 → 结算时间（破案 solvedAt / 未破案末次猜测）升序 → 记录 _id 升序

const FIELD_DEFS = [
  { key: 'campus', label: '校区' },
  { key: 'area', label: '区域' },
  { key: 'colour', label: '花色' },
  { key: 'gender', label: '性别' },
  { key: 'adopt', label: '领养' },
]
const MAX_ATTEMPTS = 6
const MAX_SAME_PROFILE = 3
const DEFAULT_TZ = 'Asia/Shanghai'
const RANK_LIMIT = 50
const RANK_RULE_TEXT = '得分越高越靠前，同分步数少、提交早者优先'

// ---------- 计分 ----------
// 破案分 = 步数分（700 × 步数系数）+ 时间分（300 × 时间档）
//   步数系数 = (N + 2 - s) / (N + 1)，N 为当日最大步数，s 为破案步数
//   时间档按提交时的自然时间（校准时区）：00–10 点 1.00，10–13 点 0.85，
//   13–17 点 0.70，17–21 点 0.60，21–24 点 0.50
// 未破案分 = 未破案满分 × (0.7 × 线索系数 + 0.3 × 时间档)
//   未破案满分 = 踩线破案最低分 - 50，保证破案永远高于未破案
const FULL_SCORE = 1000
const STEP_SCORE = 700
const TIME_SCORE = 300
const CLUE_WEIGHT = 0.7
const TIME_WEIGHT = 0.3
const TIME_TIERS = [
  { before: 10, factor: 1 },
  { before: 13, factor: 0.85 },
  { before: 17, factor: 0.7 },
  { before: 21, factor: 0.6 },
  { before: 24, factor: 0.5 },
]

function fieldLabel(key) {
  const def = FIELD_DEFS.find((f) => f.key === key)
  return def ? def.label : key
}

// 字段统一枚举、去空白；空值 / 未知一律视为缺失
function normalizeValue(key, raw) {
  if (raw === null || raw === undefined) return ''
  if (Array.isArray(raw)) return ''
  let s = String(raw).replace(/[\s\u3000]+/g, ' ').trim()
  if (!s) return ''
  if (key === 'adopt') {
    // cat.adopt 数字下标：0 未领养 / 1 已领养 / 2 寻找领养中
    const map = {
      '0': '未领养', '未领养': '未领养',
      '1': '已领养', '已领养': '已领养',
      '2': '寻找领养中', '寻找领养中': '寻找领养中',
    }
    return map[s] || ''
  }
  if (key === 'gender') {
    const low = s.toLowerCase()
    if (['公', '公猫', 'male', 'm', '♂', '男孩', '男孩子'].includes(low)) return '公'
    if (['母', '母猫', 'female', 'f', '♀', '女孩', '女孩子'].includes(low)) return '母'
    if (['未知', 'unknown', '?', '-'].includes(low)) return ''
  }
  return s
}

// 档案里昵称可能是数组、顿号/逗号分隔的字符串
function nicknameList(cat) {
  const raw = cat && cat.nickname
  if (!raw) return []
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean)
  return String(raw).split(/[、,，/|]+/).map((x) => x.trim()).filter(Boolean)
}

function displayName(cat) {
  const name = cat && typeof cat.name === 'string' ? cat.name.trim() : ''
  if (name) return name
  const nicks = nicknameList(cat)
  return nicks[0] || ''
}

function namesOf(cat) {
  const set = new Set()
  const push = (v) => {
    const s = String(v || '').trim()
    if (s) set.add(s)
  }
  push(cat && cat.name)
  nicknameList(cat).forEach(push)
  return Array.from(set)
}

// ---------- 确定性随机（按学校 + 日期，不向客户端下发种子） ----------

function hashSeed(str) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffleWithRng(list, rng) {
  const arr = list.slice()
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

function distinctCount(list) {
  return new Set(list).size
}

function profileKeyOf(cat, fields) {
  return fields.map((f) => cat.fields[f]).join('\u0001')
}

// ---------- 出题池筛选 ----------
// pool 里每条：{ id, name, names[], campus, fields:{campus,area,colour,gender,adopt}, avatarPath, photoPath, characteristics, habit, tutorial, order }
// 返回：{ insufficient:true } 或 { insufficient:false, fields, campus:'', answerId, candidates:[...] }
function selectDaily(pool, dayKey, seedKey) {
  const list = (Array.isArray(pool) ? pool : []).filter((c) => c && c.id && c.name)
  if (list.length < 2) return { insufficient: true, reason: '今日题库不足' }

  const baseTiers = [
    ['area', 'colour', 'gender', 'adopt'],
    ['area', 'colour', 'gender'],
    ['area', 'colour', 'adopt'],
    ['area', 'gender', 'adopt'],
    ['colour', 'gender', 'adopt'],
    ['area', 'colour'],
    ['area', 'gender'],
    ['colour', 'gender'],
    ['area', 'adopt'],
    ['colour', 'adopt'],
    ['gender', 'adopt'],
    ['area'],
    ['colour'],
    ['gender'],
    ['adopt'],
  ]
  // 全校同池出题；校区优先作为比较维度，只有猫缺校区资料时才退回不带校区的层级
  const tierSets = [baseTiers.map((t) => ['campus'].concat(t)), baseTiers]

  for (const tiers of tierSets) {
    for (const tier of tiers) {
      const subset = list.filter((c) => tier.every((f) => c.fields && c.fields[f]))
      if (subset.length < 2) continue
      const enabled = tier.filter((f) => distinctCount(subset.map((c) => c.fields[f])) >= 2)
      if (!enabled.length) continue

      const comboCnt = new Map()
      subset.forEach((c) => {
        const k = profileKeyOf(c, enabled)
        comboCnt.set(k, (comboCnt.get(k) || 0) + 1)
      })
      const validAnswers = subset.filter((c) => comboCnt.get(profileKeyOf(c, enabled)) <= MAX_SAME_PROFILE)
      if (!validAnswers.length) continue

      const rng = mulberry32(hashSeed(String(seedKey || dayKey)))
      const sortedAnswers = validAnswers.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)))
      const picked = sortedAnswers[Math.floor(rng() * sortedAnswers.length)]
      const candidates = shuffleWithRng(
        subset.slice().sort((a, b) => String(a.id).localeCompare(String(b.id))),
        rng
      ).map((c) => Object.assign({}, c))

      return {
        insufficient: false,
        fields: enabled.slice(),
        campus: '',
        answerId: picked.id,
        candidates,
      }
    }
  }

  return { insufficient: true, reason: '今日题库不足' }
}

// ---------- 反馈 / 排除 ----------

function feedbackOf(guessFields, answerFields, fields) {
  const out = {}
  fields.forEach((f) => {
    const gv = guessFields[f] || ''
    const av = answerFields[f] || ''
    out[f] = !!gv && !!av && gv === av
  })
  return out
}

function candidateById(daily, id) {
  return (daily.candidates || []).find((c) => c.id === id) || null
}

// guesses: [{ catId, feedback:{field:boolean} }]
// 只采用 feedback 里明确给出的字段（对上的为 true，随机揭示的错误为 false），
// 未知字段不参与排除
function remainingCandidates(daily, guesses) {
  const fields = daily.fields || []
  const list = daily.candidates || []
  const gs = Array.isArray(guesses) ? guesses : []
  const byId = new Map(list.map((c) => [c.id, c]))
  const guessed = new Set(gs.map((g) => g.catId))
  return list.filter((c) => {
    if (guessed.has(c.id)) return false
    for (const g of gs) {
      const gc = byId.get(g.catId)
      if (!gc) return false
      const fb = (g.feedback && typeof g.feedback === 'object') ? g.feedback : {}
      for (const f of fields) {
        if (!Object.prototype.hasOwnProperty.call(fb, f) || typeof fb[f] !== 'boolean') continue
        const same = (c.fields[f] || '') === (gc.fields[f] || '')
        if (same !== (fb[f] === true)) return false
      }
    }
    return true
  })
}

// 连续作答时累积已揭示的线索，返回每条猜测的展示用标记：
//   - 某字段出现过 ✓，说明答案在该字段的取值已知，后续猜测按此值判对错
//   - 某个取值出现过 ×，后续再猜到这个取值仍记为错误
function historyMarks(daily, guesses) {
  const fields = daily && Array.isArray(daily.fields) ? daily.fields : []
  const defs = FIELD_DEFS.filter((d) => fields.includes(d.key))
  const list = Array.isArray(guesses) ? guesses : []
  const confirmed = {}
  const wrongValues = {}
  return list.map((g) => {
    const gc = candidateById(daily, g.catId)
    const fb = (g.feedback && typeof g.feedback === 'object') ? g.feedback : {}
    const marks = defs.map((d) => {
      const value = gc ? (gc.fields[d.key] || '') : ''
      let state
      if (Object.prototype.hasOwnProperty.call(fb, d.key) && typeof fb[d.key] === 'boolean') {
        state = fb[d.key] ? 'ok' : 'wrong'
      } else if (Object.prototype.hasOwnProperty.call(confirmed, d.key)) {
        state = value && value === confirmed[d.key] ? 'ok' : 'wrong'
      } else if (value && wrongValues[d.key] && wrongValues[d.key].has(value)) {
        state = 'wrong'
      } else {
        state = 'unknown'
      }
      return { key: d.key, label: d.label, value, ok: state === 'ok', state }
    })
    defs.forEach((d) => {
      const value = gc ? (gc.fields[d.key] || '') : ''
      if (!value) return
      if (fb[d.key] === true) {
        confirmed[d.key] = value
      } else if (fb[d.key] === false) {
        if (!wrongValues[d.key]) wrongValues[d.key] = new Set()
        wrongValues[d.key].add(value)
      }
    })
    return marks
  })
}

// 猜错的属性里随机揭示一条；与答案相同的属性全部直接揭示
function revealFeedback(guessFields, answerFields, fields, seed) {
  const full = feedbackOf(guessFields, answerFields, fields)
  const list = fields || []
  const mismatches = list.filter((f) => !full[f])
  const out = {}
  list.forEach((f) => {
    if (full[f]) out[f] = true
  })
  if (mismatches.length) {
    const idx = hashSeed(String(seed || '')) % mismatches.length
    out[mismatches[idx]] = false
  }
  return out
}

// ---------- 日期 / 时区 ----------

function dayKeyOf(date, tz) {
  const d = date instanceof Date ? date : new Date(date)
  const zone = tz || DEFAULT_TZ
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d)
    const get = (t) => (parts.find((p) => p.type === t) || {}).value
    return `${get('year')}-${get('month')}-${get('day')}`
  } catch (e) {
    const bj = new Date(d.getTime() + 8 * 3600 * 1000)
    return `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')}`
  }
}

function dayKeyToUTCDate(dayKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''))
  if (!m) return null
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
}

function addDaysKey(dayKey, delta) {
  const d = dayKeyToUTCDate(dayKey)
  if (!d) return ''
  d.setUTCDate(d.getUTCDate() + (Number(delta) || 0))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

function dateLabelOf(dayKey) {
  const d = dayKeyToUTCDate(dayKey)
  if (!d) return String(dayKey || '')
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`
}

// 学校时区 24 小时制 HH:mm:ss
function formatClock(ms, tz) {
  const d = ms instanceof Date ? ms : new Date(ms)
  if (isNaN(d.getTime())) return ''
  const zone = tz || DEFAULT_TZ
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(d)
    const get = (t) => (parts.find((p) => p.type === t) || {}).value
    return `${get('hour')}:${get('minute')}:${get('second')}`
  } catch (e) {
    const bj = new Date(d.getTime() + 8 * 3600 * 1000)
    return [bj.getUTCHours(), bj.getUTCMinutes(), bj.getUTCSeconds()]
      .map((n) => String(n).padStart(2, '0')).join(':')
  }
}

// ---------- 排行 / 统计 ----------

function timeMs(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  const t = Date.parse(value)
  return isNaN(t) ? 0 : t
}

function clamp01(value) {
  const n = Number(value) || 0
  return n < 0 ? 0 : (n > 1 ? 1 : n)
}

function localHour(ms, tz) {
  const d = ms instanceof Date ? ms : new Date(ms)
  if (isNaN(d.getTime())) return null
  const zone = tz || DEFAULT_TZ
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
    }).formatToParts(d)
    const hit = parts.find((p) => p.type === 'hour')
    return hit ? Number(hit.value) % 24 : null
  } catch (e) {
    return new Date(d.getTime() + 8 * 3600 * 1000).getUTCHours()
  }
}

function timeFactor(ms, tz) {
  const hour = localHour(ms, tz)
  if (hour === null) return 0.5
  const hit = TIME_TIERS.find((t) => hour < t.before)
  return hit ? hit.factor : 0.5
}

function stepFactor(steps, maxAttempts) {
  const n = Math.max(1, Math.floor(Number(maxAttempts) || MAX_ATTEMPTS))
  const s = Number(steps)
  if (!(s >= 1)) return 0
  return clamp01((n + 2 - Math.min(s, n)) / (n + 1))
}

// 已确认的正确线索：当日启用字段里，在任意一次猜测反馈中出现过 true 的字段
function confirmedClues(daily, guesses) {
  const fields = Array.isArray(daily && daily.fields) ? daily.fields : []
  const list = Array.isArray(guesses) ? guesses : []
  const seen = {}
  list.forEach((g) => {
    const fb = g && g.feedback && typeof g.feedback === 'object' ? g.feedback : {}
    fields.forEach((f) => { if (fb[f] === true) seen[f] = true })
  })
  const clues = fields.reduce((n, f) => n + (seen[f] ? 1 : 0), 0)
  const fieldCount = fields.length
  return { clues, fieldCount, ratio: fieldCount ? clues / fieldCount : 0 }
}

function solveScore(steps, ms, maxAttempts, tz) {
  const n = Math.max(1, Math.floor(Number(maxAttempts) || MAX_ATTEMPTS))
  const tf = timeFactor(ms, tz)
  const stepScore = Math.round(STEP_SCORE * stepFactor(steps, n))
  const timeScore = Math.round(TIME_SCORE * tf)
  const score = Math.min(FULL_SCORE, stepScore + timeScore)
  return {
    status: 'solved',
    score,
    stepScore,
    timeScore,
    steps: Number(steps) || 0,
    maxAttempts: n,
    timeFactor: tf,
    at: timeMs(ms),
  }
}

function failScore(daily, guesses, ms, maxAttempts, tz) {
  const n = Math.max(1, Math.floor(Number(maxAttempts) || (daily && Number(daily.maxAttempts)) || MAX_ATTEMPTS))
  const clue = confirmedClues(daily, guesses)
  const tf = timeFactor(ms, tz)
  const solveMin = STEP_SCORE * 2 / (n + 1) + TIME_SCORE * TIME_TIERS[TIME_TIERS.length - 1].factor
  const cap = Math.max(0, solveMin - 50)
  const clueScore = Math.round(cap * CLUE_WEIGHT * clue.ratio)
  const timeScore = Math.round(cap * TIME_WEIGHT * tf)
  return {
    status: 'failed',
    score: clueScore + timeScore,
    clueScore,
    timeScore,
    clues: clue.clues,
    fieldCount: clue.fieldCount,
    clueRatio: clue.ratio,
    maxAttempts: n,
    timeFactor: tf,
    at: timeMs(ms),
  }
}

// 结算记录（solved / failed）的完整得分明细；进行中的记录返回 null
function scoreRun(daily, run) {
  if (!run || (run.status !== 'solved' && run.status !== 'failed')) return null
  const tz = (daily && daily.timezone) || DEFAULT_TZ
  const n = (daily && Number(daily.maxAttempts)) || MAX_ATTEMPTS
  const guesses = Array.isArray(run.guesses) ? run.guesses : []
  if (run.status === 'solved') {
    const last = guesses[guesses.length - 1]
    const ms = timeMs(run.solvedAt) || timeMs(last && last.at)
    return solveScore(Number(run.steps) || guesses.length || 1, ms, n, tz)
  }
  const last = guesses[guesses.length - 1]
  const ms = timeMs(last && last.at) || timeMs(run.updatedAt)
  return failScore(daily, guesses, ms, n, tz)
}

// 结算时间：破案用 solvedAt，未破案用最后一次猜测时间
function finishTimeMs(run) {
  if (!run) return 0
  if (run.status === 'solved') {
    const t = timeMs(run.solvedAt)
    if (t) return t
  }
  const guesses = Array.isArray(run.guesses) ? run.guesses : []
  const last = guesses[guesses.length - 1]
  const t = timeMs(last && last.at)
  if (t) return t
  return timeMs(run.updatedAt)
}

function compareScored(a, b) {
  const sa = Number(a.score) || 0
  const sb = Number(b.score) || 0
  if (sa !== sb) return sb - sa
  const ta = Number(a.steps) || 0
  const tb = Number(b.steps) || 0
  if (ta !== tb) return ta - tb
  const fa = finishTimeMs(a)
  const fb = finishTimeMs(b)
  if (fa !== fb) return fa - fb
  const ia = String(a._id || '')
  const ib = String(b._id || '')
  return ia < ib ? -1 : (ia > ib ? 1 : 0)
}

function sortScored(runs) {
  return (runs || [])
    .filter((r) => r && (r.status === 'solved' || r.status === 'failed'))
    .slice()
    .sort(compareScored)
}

function anonymousName(openid) {
  return '猫友' + String(openid || '').slice(-4)
}

function publicNickname(name, openid) {
  const n = typeof name === 'string' ? name.trim() : ''
  return n ? n.slice(0, 20) : anonymousName(openid)
}

// runs 为当天全部记录（一人一条，含进行中），me 为当前 openid（未登录为 null）
// 已结算（破案 / 未破案）都上榜，按总分从高到低排；未走先破案优先，未破案最高分也不会超过破案最低分。
function buildLeaderboard(runs, me, tz) {
  const list = Array.isArray(runs) ? runs : []
  const sorted = sortScored(list)
  const participants = list.length
  const solved = list.filter((r) => r && r.status === 'solved')
  const solvedCount = solved.length
  const top = sorted.slice(0, RANK_LIMIT).map((r, i) => {
    const ft = finishTimeMs(r)
    return {
      rank: i + 1,
      nickname: publicNickname(r.nickname, r.openid),
      avatarUrl: typeof r.avatarUrl === 'string' ? r.avatarUrl : '',
      score: Number(r.score) || 0,
      steps: Number(r.steps) || 0,
      status: r.status === 'solved' ? 'solved' : 'failed',
      solvedAt: r.status === 'solved' ? timeMs(r.solvedAt) : null,
      timeLabel: ft ? formatClock(ft, tz) : '',
      isMe: !!me && r.openid === me,
    }
  })

  let mine = null
  if (me) {
    const mineRun = list.find((r) => r.openid === me)
    if (mineRun) {
      const idx = sorted.findIndex((r) => r.openid === me)
      if (idx >= 0) {
        const r = sorted[idx]
        const ft = finishTimeMs(r)
        mine = {
          state: idx < RANK_LIMIT ? 'ranked' : 'out_of_top50',
          rank: idx + 1,
          inTop50: idx < RANK_LIMIT,
          score: Number(r.score) || 0,
          steps: Number(r.steps) || 0,
          solvedAt: r.status === 'solved' ? timeMs(r.solvedAt) : null,
          timeLabel: ft ? formatClock(ft, tz) : '',
          status: r.status || 'solved',
        }
      } else {
        mine = {
          state: mineRun.status === 'failed' ? 'failed' : 'playing',
          rank: null,
          inTop50: false,
          score: null,
          steps: Array.isArray(mineRun.guesses) ? mineRun.guesses.length : 0,
          solvedAt: null,
          timeLabel: '',
          status: mineRun.status || 'playing',
        }
      }
    } else {
      mine = { state: 'none', rank: null, inTop50: false, score: null, steps: 0, solvedAt: null, timeLabel: '', status: 'none' }
    }
  }

  const stepsSum = solved.reduce((n, r) => n + (Number(r.steps) || 0), 0)
  return {
    list: top,
    top,
    participants,
    solved: solvedCount,
    solveRate: participants > 0 ? solvedCount / participants : null,
    avgSteps: solvedCount > 0 ? stepsSum / solvedCount : null,
    mine,
    rule: RANK_RULE_TEXT,
  }
}

// openid 在该校的全部记录（一人一天一条）→ 累计与连续天数
function computePersonal(runs, todayKey) {
  const list = (Array.isArray(runs) ? runs : []).filter((r) => r && r.dayKey && Array.isArray(r.guesses) && r.guesses.length > 0)
  const participated = new Set()
  const solvedSet = new Set()
  list.forEach((r) => {
    participated.add(r.dayKey)
    if (r.status === 'solved') solvedSet.add(r.dayKey)
  })
  let streakDays = 0
  if (todayKey) {
    const todayRun = list.find((r) => r.dayKey === todayKey)
    if (!todayRun || todayRun.status !== 'failed') {
      let cursor = (todayRun && todayRun.status === 'solved') ? todayKey : addDaysKey(todayKey, -1)
      while (cursor && solvedSet.has(cursor)) {
        streakDays += 1
        cursor = addDaysKey(cursor, -1)
      }
    }
  }
  return {
    participationDays: participated.size,
    solvedDays: solvedSet.size,
    streakDays,
  }
}

module.exports = {
  FIELD_DEFS,
  MAX_ATTEMPTS,
  MAX_SAME_PROFILE,
  DEFAULT_TZ,
  RANK_LIMIT,
  RANK_RULE_TEXT,
  FULL_SCORE,
  STEP_SCORE,
  TIME_SCORE,
  CLUE_WEIGHT,
  TIME_WEIGHT,
  TIME_TIERS,
  fieldLabel,
  normalizeValue,
  nicknameList,
  displayName,
  namesOf,
  hashSeed,
  mulberry32,
  shuffleWithRng,
  selectDaily,
  feedbackOf,
  revealFeedback,
  historyMarks,
  candidateById,
  remainingCandidates,
  dayKeyOf,
  dayKeyToUTCDate,
  addDaysKey,
  dateLabelOf,
  formatClock,
  timeMs,
  localHour,
  timeFactor,
  stepFactor,
  confirmedClues,
  solveScore,
  failScore,
  scoreRun,
  finishTimeMs,
  compareScored,
  sortScored,
  publicNickname,
  anonymousName,
  buildLeaderboard,
  computePersonal,
}
