// Disposable, isolated emulator peer. Run only on the GitHub test runner.
const fs = require('node:fs')
const path = require('node:path')
const tmp = process.env.RUNNER_TEMP
if (process.env.GITHUB_ACTIONS !== 'true' || !tmp) throw Error('Requires disposable runner')
const esbuild = require(path.join(tmp, 'node_modules/esbuild'))
async function main() {
  await esbuild.build({
    entryPoints: ['app/main/services/remote-terminal-service.ts'],
    platform: 'node', bundle: true, outfile: path.join(tmp, 'desktop.cjs'),
    external: ['ws', 'zod'],
    plugins: [{ name: 'temporary-home', setup(build) {
      build.onResolve({filter: /utils\/paths$/}, () => ({path: 'home', namespace: 'fixture'}))
      build.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: 'export const emHome = () => process.env.RUNNER_TEMP'}))
    }}]
  })
  const {RemoteTerminalService} = require(path.join(tmp, 'desktop.cjs'))
  const messages = [{type:'assistant', message:{content:'已读取电脑端会话'}}]
  const service = new RemoteTerminalService(async (_, {payload}) => {
    switch(payload.command) {
      case 'project.list': return [{id:'pc-project', name:'桌面联调项目', open:true}]
      case 'session.list': return [{sessionId:'pc-session',title:'跨端连接检查'}]
      case 'capability.models': return {providers:[{currentModel:'QA',models:[{id:'QA'}]}]}
      case 'session.snapshot': return {messages, cache:{permissionMode:'readonly',model:'QA'}}
      case 'session.send':
        if (payload.data.text !== 'hello' || payload.data.permissionMode !== 'readonly') throw Error('Unexpected request')
        messages.push({type:'user',message:{content:payload.data.text}}, {type:'assistant',message:{content:'电脑端已收到消息'}})
        return {sessionId:'pc-session'}
      default: throw Error(payload.command)
    }
  }, {port:47778,pairedFile:path.join(tmp,'qa-devices.json')})
  const offer = await service.createPairingOffer('10.0.2.2')
  fs.writeFileSync(path.join(tmp,'qa-code'), new URL(offer.uri).searchParams.get('c'))
  service.on('pair-request', req => {
    fs.writeFileSync(path.join(tmp,'qa-check'), req.verificationCode)
    const timer = setInterval(() => {
      if (fs.existsSync(path.join(tmp,'qa-approve'))) {
        clearInterval(timer)
        service.acceptPair(req.requestId)
      }
    }, 100)
  })
}
main().catch(e => { console.error(e); process.exit(1) })
