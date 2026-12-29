const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const gate = require('./session-gate.cjs')
test('controlled session delay, inline error, retry and bounded timeout',async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'momentum-qa-gate-'))
  const file=s=>path.join(tmp,'qa-'+s)
  try {
    fs.writeFileSync(file('hold-secondary'),'')
    let complete = false
    const pending = gate(tmp).then(()=>{ complete = true })
    await new Promise(r=>setTimeout(r,50))
    assert.equal(complete,false)
    fs.unlinkSync(file('hold-secondary'))
    await pending
    fs.writeFileSync(file('error-secondary'),'')
    await assert.rejects(gate(tmp),/会话加载失败/)
    fs.unlinkSync(file('error-secondary'))
    await gate(tmp)
    fs.writeFileSync(file('hold-secondary'),'')
    await assert.rejects(gate(tmp,10),/timed out/)
    assert.equal(fs.readFileSync(file('secondary-returned'),'utf8').trim().split('\n').length,4)
  } finally {
    for (const file of fs.readdirSync(tmp)) fs.unlinkSync(path.join(tmp,file))
    fs.rmdirSync(tmp)
  }
})
