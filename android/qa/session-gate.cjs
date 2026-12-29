// Disposable QA-only rendezvous. No app state or payload is ever written.
const fs = require('node:fs')
const path = require('node:path')
module.exports = async function delayedSnapshot(tmp, timeoutMs = 25000) {
  const file = name => path.join(tmp, 'qa-' + name)
  fs.appendFileSync(file('secondary-entered'), 'enter\n')
  try {
    const until = Date.now() + timeoutMs
    while (fs.existsSync(file('hold-secondary'))) {
      if (Date.now() >= until) throw Error('Fixture timed out waiting for test driver')
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    if (fs.existsSync(file('error-secondary'))) throw Error('会话加载失败，请重试')
  } finally {
    fs.appendFileSync(file('secondary-returned'), 'return\n')
  }
}
