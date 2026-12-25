// 极简测试harness：分组用例、断言、汇总输出
'use strict'

function createRunner(title) {
  const results = []
  function test(name, fn) {
    try {
      const out = fn()
      if (out && typeof out.then === 'function') throw new Error('async test must use testAsync')
      results.push({ name, ok: true })
    } catch (e) {
      results.push({ name, ok: false, err: e && e.stack ? e.stack : String(e) })
    }
  }
  async function testAsync(name, fn) {
    try {
      await fn()
      results.push({ name, ok: true })
    } catch (e) {
      results.push({ name, ok: false, err: e && e.stack ? e.stack : String(e) })
    }
  }
  function report() {
    let failed = 0
    results.forEach((r) => {
      if (!r.ok) failed += 1
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`)
      if (!r.ok) console.log('      ' + r.err.split('\n').slice(0, 12).join('\n      '))
    })
    console.log(`\n[${title}] ${results.length - failed}/${results.length} passed`)
    return failed
  }
  return { test, testAsync, report, results }
}

module.exports = { createRunner }
