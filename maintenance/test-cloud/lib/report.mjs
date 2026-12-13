// 测试结果的收集、断言与打印
// 一个用例失败不影响后面的用例：异常被捕获成 FAIL，只有显式断言才判定失败。

const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const RESET = '\x1b[0m'

export function expect(cond, message) {
  if (!cond) throw new Error(message || '断言失败')
}

export function eq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message ? message + '：' : '') + `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}

export function truthy(value, message) {
  expect(!!value, message)
}

export function falsy(value, message) {
  expect(!value, message)
}

export function includes(haystack, needle, message) {
  const text = typeof haystack === 'string' ? haystack : JSON.stringify(haystack)
  expect(text.includes(needle), (message ? message + '：' : '') + `未找到 ${JSON.stringify(needle)}，实际 ${text.slice(0, 200)}`)
}

export function isArray(value, message) {
  expect(Array.isArray(value), (message || '应为数组') + '，实际 ' + typeof value)
}

export function hasKeys(obj, keys, message) {
  const missing = keys.filter((k) => !(obj && k in obj))
  expect(missing.length === 0, (message || '缺少字段') + ': ' + missing.join(','))
}

export function createReport() {
  const results = []
  let groupName = ''

  return {
    group(name) {
      groupName = name
      process.stdout.write(`\n${BOLD}${name}${RESET}\n`)
    },

    async check(name, fn) {
      const started = Date.now()
      try {
        const detail = await fn()
        const ms = Date.now() - started
        results.push({ group: groupName, name, status: 'pass', detail, ms })
        console.log(`  ${GREEN}✓${RESET} ${name}${detail ? ` ${DIM}${format(detail)}${RESET}` : ''} ${DIM}${ms}ms${RESET}`)
        return true
      } catch (err) {
        const ms = Date.now() - started
        const msg = (err && (err.message || String(err))) || '未知错误'
        results.push({ group: groupName, name, status: 'fail', error: msg, ms })
        console.log(`  ${RED}✗${RESET} ${name} ${DIM}${ms}ms${RESET}`)
        console.log(`    ${RED}${msg}${RESET}`)
        return false
      }
    },

    skip(name, reason) {
      results.push({ group: groupName, name, status: 'skip', error: reason })
      console.log(`  ${YELLOW}-${RESET} ${name} ${DIM}跳过：${reason}${RESET}`)
    },

    summary() {
      const pass = results.filter((r) => r.status === 'pass').length
      const fail = results.filter((r) => r.status === 'fail').length
      const skip = results.filter((r) => r.status === 'skip').length
      return { pass, fail, skip, total: results.length, results }
    },
  }
}

function format(detail) {
  if (detail === true) return ''
  if (typeof detail === 'string') return detail
  if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail)
  return JSON.stringify(detail).slice(0, 160)
}
