// A synthetic fixture, not a reimplementation of Momentum's production reader.
// Fail explicitly if Android reverts to downloading a full history on first open.
module.exports = function historyPage(options = {}) {
  const {view,historyLimit,historyAnchor} = options
  if (view !== 'android' || ![48,96].includes(historyLimit))
    throw Error('Expected Android wire history request with a 48-turn first page or 96-turn expansion')
  if (historyLimit === 96 && typeof historyAnchor !== 'string')
    throw Error('Expansion must carry an anchor')
  const messages = Array.from({length:64},(_,i) => {
    const n = String(i+1).padStart(2,'0')
    return {type:'assistant',uuid:'qa-row-'+n,message:{content:'历史正文'+n}}
  })
  return {messages:messages.slice(-historyLimit),history:{hasEarlier:historyLimit<messages.length}}
}
