// 猫谱侦探：纯逻辑（不碰数据库 / 不依赖云 SDK），方便单测直接 require
//
// 规则：
//   - 每校每天一题，答案只按猫 ID 命中
//   - 比较字段默认 area / colour / gender，空值不参与「相同」判定
//   - 自动排除：候选与每条历史猜测的逐字段相等结果，必须与该行真实反馈完全一致
//   - 排名：步数升序 → 服务器 solvedAt（毫秒）升序 → 记录 _id 升序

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
const RANK_RULE_TEXT = '步数越少越靠前，同步数先破案者优先'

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

function compareSolved(a, b) {
  const sa = Number(a.steps) || 0
  const sb = Number(b.steps) || 0
  if (sa !== sb) return sa - sb
  const ta = timeMs(a.solvedAt)
  const tb = timeMs(b.solvedAt)
  if (ta !== tb) return ta - tb
  const ia = String(a._id || '')
  const ib = String(b._id || '')
  return ia < ib ? -1 : (ia > ib ? 1 : 0)
}

function sortSolved(runs) {
  return (runs || []).filter((r) => r && r.status === 'solved').slice().sort(compareSolved)
}

function anonymousName(openid) {
  return '猫友' + String(openid || '').slice(-4)
}

function publicNickname(name, openid) {
  const n = typeof name === 'string' ? name.trim() : ''
  return n ? n.slice(0, 20) : anonymousName(openid)
}

// runs 为当天该校全部记录（一人一条），me 为当前 openid（未登录为 null）
function buildLeaderboard(runs, me, tz) {
  const list = Array.isArray(runs) ? runs : []
  const solved = sortSolved(list)
  const participants = list.length
  const solvedCount = solved.length
  const top = solved.slice(0, RANK_LIMIT).map((r, i) => ({
    rank: i + 1,
    nickname: publicNickname(r.nickname, r.openid),
    avatarUrl: typeof r.avatarUrl === 'string' ? r.avatarUrl : '',
    steps: Number(r.steps) || 0,
    solvedAt: timeMs(r.solvedAt),
    timeLabel: formatClock(timeMs(r.solvedAt), tz),
    isMe: !!me && r.openid === me,
  }))

  let mine = null
  if (me) {
    const mineRun = list.find((r) => r.openid === me)
    if (mineRun) {
      const idx = solved.findIndex((r) => r.openid === me)
      if (idx >= 0) {
        const r = solved[idx]
        mine = {
          state: idx < RANK_LIMIT ? 'ranked' : 'out_of_top50',
          rank: idx + 1,
          inTop50: idx < RANK_LIMIT,
          steps: Number(r.steps) || 0,
          solvedAt: timeMs(r.solvedAt),
          timeLabel: formatClock(timeMs(r.solvedAt), tz),
          status: 'solved',
        }
      } else {
        mine = {
          state: mineRun.status === 'failed' ? 'failed' : 'playing',
          rank: null,
          inTop50: false,
          steps: Array.isArray(mineRun.guesses) ? mineRun.guesses.length : 0,
          solvedAt: null,
          timeLabel: '',
          status: mineRun.status || 'playing',
        }
      }
    } else {
      mine = { state: 'none', rank: null, inTop50: false, steps: 0, solvedAt: null, timeLabel: '', status: 'none' }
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
  compareSolved,
  sortSolved,
  publicNickname,
  anonymousName,
  buildLeaderboard,
  computePersonal,
}
