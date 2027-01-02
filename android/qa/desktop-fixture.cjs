// Disposable, isolated emulator peer. Run only on the GitHub test runner.
const fs = require('node:fs')
const path = require('node:path')
const tmp = process.env.RUNNER_TEMP
if (process.env.GITHUB_ACTIONS !== 'true' || !tmp) throw Error('Requires disposable runner')
const esbuild = require(path.join(tmp, 'node_modules/esbuild'))
async function main() {
  const { randomBytes } = require('node:crypto')
  const { spawn, execFileSync } = require('node:child_process')
  const key = path.join(tmp, 'relay.key')
  const cert = path.join(tmp, 'relay.crt')
  execFileSync('openssl', ['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','2',
    '-subj','/CN=10.0.2.2','-addext','subjectAltName=IP:10.0.2.2','-keyout',key,'-out',cert], {stdio:'ignore'})
  // The emulator's 10.0.2.2 forwards to the host loopback. The desktop client uses a separate IP
  // SAN for its own loopback connection to the same test relay.
  execFileSync('openssl', ['req','-x509','-new','-key',key,'-days','2','-subj','/CN=10.0.2.2',
    '-addext','subjectAltName=IP:10.0.2.2,IP:127.0.0.1','-out',cert], {stdio:'ignore'})
  // Keep both the disposable relay and desktop listener independent of host services.
  const relayPort = await new Promise((resolve, reject) => {
    const reservation = require('node:net').createServer()
    reservation.once('error', reject)
    reservation.listen(0, '127.0.0.1', () => {
      const port = reservation.address().port
      reservation.close(error => error ? reject(error) : resolve(port))
    })
  })
  const relay = {desktop:randomBytes(32).toString('base64url'),phone:randomBytes(32).toString('base64url'),
    key,cert,port:relayPort,bind:'127.0.0.1'}
  const config = path.join(tmp,'relay-server.json')
  const desktopConfig = path.join(tmp,'relay-desktop.json')
  fs.writeFileSync(config, JSON.stringify(relay))
  fs.writeFileSync(desktopConfig,JSON.stringify({...relay,host:'127.0.0.1',certificate:fs.readFileSync(cert,'utf8')}))
  const startRelay = () => spawn(process.execPath, ['mobile-relay/server.cjs',config],
    {env:{...process.env,NODE_PATH:path.join(tmp,'node_modules')},stdio:'inherit'})
  let relayProcess = startRelay()
  process.on('exit', () => relayProcess?.kill())
  await esbuild.build({
    stdin: {resolveDir: process.cwd(), contents:
      'export { RemoteTerminalService } from "./app/main/services/remote-terminal-service.ts";' +
      'export { RemoteMlinChat } from "./app/main/services/remote-mlin-chat.ts";'},
    platform: 'node', bundle: true, outfile: path.join(tmp, 'desktop.cjs'),
    external: ['ws', 'zod'],
    plugins: [{ name: 'temporary-home', setup(build) {
      build.onResolve({filter: /utils\/paths$/}, () => ({path: 'home', namespace: 'fixture'}))
      build.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: 'export const emHome = () => process.env.RUNNER_TEMP'}))
    }}]
  })
  const {RemoteTerminalService, RemoteMlinChat} = require(path.join(tmp, 'desktop.cjs'))
  const phoneTest = process.env.QA_FLUTTER_PHONE === 'true' && process.env.GITHUB_ACTIONS === 'true'
  const messages = [{type:'assistant', message:{content:'已读取电脑端会话'}}]
  if (phoneTest) {
    messages.unshift(
      {type:'user',message:{content:'帮我整理一下周末的散步路线。'}},
      {type:'assistant',message:{content:'从旧车站出发，沿着海堤向西走。下午四点去灯塔，回程可以经过那家面包店。'}},
      {type:'user',message:{content:'我在手机上继续。现在能看到这段对话吗？'}})
  } else if (process.env.QA_COMPOSER_ONLY === 'true') {
    // Paste through the real code block action. The keyboard must not rewrite this case-sensitive sample.
    const body = fs.readFileSync(path.join(__dirname, 'composer-draft.txt'), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '')
    messages[0].message.content += '\n\n~~~text\n' + body + '\n~~~'
  }
  if (process.env.QA_CONVERSATION_ONLY === 'true') {
    messages[0].message.content = [
      '## 项目检查结果', '',
      '- **已验证**：在页面上检查了长列表切换、抽屉搜索和会话加载，以下是 [详细报告](https://example.org/report_(mobile))。',
      '- **下一步**：核对 `apps/server` 和 **`apps/desktop` 的编译结果**。',
      '', '[本地文件](D:/demo/mobile/README.md#L42)', '',
      '> 以上检查不会改动电脑端的默认供应商。',
      '', '```kotlin', 'val x = "[原始示例](url)"', '```'
    ].join('\n')
  }
  const continuity = process.env.QA_CONTINUITY_ONLY === "true"
  const recovery = process.env.QA_RECOVERY_ONLY === "true"
  async function gate(name) {
    const deadline = Date.now() + 45000
    while (flag(name) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
  }
  if (continuity) messages[0].message.content = [
    "会话手势检查", "", "```text", "0123456789".repeat(13), "```", "", "滚动代码后，仍然留在本页。",
  ].join("\n")
  const flag = name => fs.existsSync(path.join(tmp,name))
  let chosenModel = "QA", chosenLevel = "medium", chosenProvider = "qa-provider", chosenPermission = "restricted"
  const composerTest = process.env.QA_COMPOSER_ONLY === 'true'
  const availableLevels = composerTest ? ['low','medium','high','xhigh','max'] : ['low','medium','high']
  let exampleTitle = '辅助项目会话'
  let exampleArchived = false
  let secondaryPermission = "standard"
  let sending = false
  let sendCount = 0
  let projectOpenCount = 0
  const openedProjects = new Set(['pc-project'])
  const projectRows = [
    {id:'pc-project',name:'桌面联调项目'},
    {id:'secondary-project',name:'辅助项目'},
    {id:'bulk-project',name:'长列表项目'},
  ]
  fs.writeFileSync(path.join(tmp,'qa-project-open-count'),'0')
  const transferPeer = process.env.QA_TRANSFER_ONLY === "true" ? require("./transfer-fixture.cjs")(tmp) : null
  const appConnections = new Set()
  let uploadConnection
  const service = new RemoteTerminalService(async (deviceId, command, authorized, uploads) => {
    const {payload,projectId,sessionId,connectionId} = command
    if (!appConnections.has(connectionId)) {
      appConnections.add(connectionId)
      fs.appendFileSync(path.join(tmp, "qa-connections"), "connected\n")
    }
    if (payload.command === 'session.send' || payload.command === 'mlin.chat.send') {
      fs.appendFileSync(path.join(tmp, 'qa-send-attempts'), payload.command + '\n')
    }
    if (process.env.QA_UPLOAD_ONLY === "true") {
      if (uploadConnection && uploadConnection !== connectionId) fs.writeFileSync(path.join(tmp,"qa-reconnected"),"1")
      uploadConnection = connectionId
    }
    if (payload.command.startsWith("session.upload.") || (payload.command === "session.send" && payload.data?.attachmentUploadId)) {
      return require("./upload-fixture.cjs")({tmp,messages,deviceId,projectId,sessionId,connectionId,payload,authorized,uploads})
    }
    if (transferPeer) {
      transferPeer.observe(connectionId)
      if (payload.command === "session.file.read" || payload.command === "session.snapshot") {
        if (!authorized() || projectId !== "pc-project" || sessionId !== "pc-session") throw Error("Wrong transfer context")
        return payload.command === "session.file.read" ? transferPeer.read(payload.data) : transferPeer.snapshot()
      }
    }
    if (payload.command.startsWith("mlin.chat.")) return mlin.handle(deviceId, command)
    switch(payload.command) {
      case 'project.list': return projectRows.map(project => ({...project,open:openedProjects.has(project.id)}))
      case 'project.open':
        fs.writeFileSync(path.join(tmp,'qa-project-open-count'),String(++projectOpenCount))
        throw Error('Mobile navigation must never request a desktop window')
      case 'session.view': return {ok:true}
      case 'session.list':
        if (payload.data?.summaryOnly !== true) throw Error('Expected lightweight mobile session list')
        if (payload.data.archivedTitles === true) {
          if (projectId !== 'pc-project' || !authorized()) throw Error('Archive outside fixture scope')
          fs.appendFileSync(path.join(tmp,'qa-archive-list'),'titles\n')
          return {archivedTitles:flag('qa-archive-restored')?[]:[{sessionId:'archived',title:'已归档历史'}]}
        }
        if (projectId === 'secondary-project') return [
          ...(flag('qa-home-pending') ? [{sessionId:'pending',title:'等待用户确认的测试任务',status:'running',updatedAt:5000,awaitingInput:true}] : []),
          {sessionId:'secondary-session',title:exampleTitle,status:'idle',updatedAt:2000,archivedAt:exampleArchived ? 1000 : 0},
          {sessionId:'secondary-archive',title:'辅助项目已归档',archivedAt:Date.now(),status:'idle'},
        ]
        if (projectId === 'bulk-project' && flag('qa-search-interrupted')) {
          throw Object.assign(Error('Unavailable summary'), {code:'QA_SUMMARY_FAILED'})
        }
        if (projectId === 'bulk-project' && flag('qa-home-hold')) {
          fs.appendFileSync(path.join(tmp,'qa-home-requested'),'1\n')
          const deadline = Date.now() + 35000
          while (flag('qa-home-hold') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
        }
        if (projectId === 'bulk-project') return Array.from({length:48},(_,index) => ({
          sessionId:'bulk-'+index,title:'历史会话'+String(index+1).padStart(2,'0'),status:'idle',updatedAt:1000+index,
        }))
        if (projectId !== 'pc-project') throw Error('Unknown project')
        return [
          {sessionId:'pc-session',title:'跨端连接检查',updatedAt:3000,status:sending && !flag('qa-send-complete') ? 'running' : 'idle'},
          {sessionId:'pc-task',title:'执行中任务',updatedAt:4000,status:flag('qa-task-complete') ? 'idle' : 'running',
            awaitingInput:flag('qa-task-waiting'),
            ...(flag('qa-archive-task') ? {archivedAt:Date.now()} : {})},
          ...(flag('qa-archive-restored') ? [{sessionId:'archived',title:'已归档历史',status:'idle',updatedAt:3500}]
            : process.env.QA_WORKSPACE_ONLY === 'true' ? [] : [{sessionId:'archived',title:'已归档历史',archivedAt:Date.now(),status:'idle'}]),
          {sessionId:'long',title:'很长很长的历史会话标题，用于验证列表行高不会由于标题长度而变化',status:'idle',updatedAt:1500},
        ]
      case 'capability.models': {
        if (recovery && payload.data?.scope === 'configured') {
          fs.appendFileSync(path.join(tmp, 'qa-catalog-read'), 'catalog\n')
          if (flag('qa-hold-catalog') && !flag('qa-draft-first')) await gate('qa-hold-catalog')
        }
        const list = payload.data?.scope === 'configured' && authorized()
        const providers = [{id:'qa-provider',name:'联调供应商',currentModel:'QA',models:[
          {id:'QA',name:composerTest ? 'Momentum Reasoning Long Model 2026' : 'QA',thinkingLevels:availableLevels},
          {id:'QA-Beta',name:'QA Beta',thinkingLevels:['low','high']},
          ...Array.from({length:7},(_,index)=>({id:'QA-'+index,name:'QA '+index,thinkingLevels:null}))
        ]}]
        if (list && !flag('qa-single-provider')) providers.push({id:'qa-second',name:'第二供应商',currentModel:'QA',models:[
          {id:'QA',name:'同名模型 · QA',thinkingLevels:['high']},
          {id:'rejected',name:'已移除的模型',thinkingLevels:null}
        ]})
        return {features:{backgroundProjects:true,mlinChat:true,sessionProviders:list,autoReview:list},
          currentProvider:'qa-provider',providers}
      }
      case 'mlin.documents.list':
        return [{projectId:'pc-project',projectName:'桌面联调项目',paths:['notes.md'],expiresAt: Date.now()+60000}]
      case 'mlin.documents.read':
        if(projectId !== 'pc-project' || payload.data.paths[0] !== 'notes.md') throw Error('Wrong document')
        return [{path:'notes.md',text:'限时授权文档内容',truncated:false}]
      case 'session.create':
        if (recovery) {
          fs.appendFileSync(path.join(tmp, 'qa-create-read'), 'defaults\n')
          await gate('qa-hold-create')
        }
        if (!projectRows.some(project => project.id === projectId)) throw Error('Unknown project')
        return {draftId:'qa-draft',permissionMode:projectId === 'secondary-project' ? 'auto-review' : 'readonly',model:'QA',provider:'qa-provider',thinkingLevel:'medium'}
      case 'session.rename': {
        if (process.env.QA_SEARCH_ONLY !== 'true' || projectId !== 'secondary-project' ||
            sessionId !== 'secondary-session' || !authorized() || !payload.data.title?.includes('newtitle')) throw Error('Unexpected rename')
        exampleTitle = payload.data.title
        fs.writeFileSync(path.join(tmp,'qa-renamed'),exampleTitle)
        return {ok:true}
      }
      case 'session.archive': {
        if (process.env.QA_SEARCH_ONLY === 'true' && projectId === 'secondary-project' &&
            sessionId === 'secondary-session' && payload.data.archived === true && authorized()) {
          fs.appendFileSync(path.join(tmp,'qa-archive-attempts'),'archive\n')
          if (!flag('qa-retry-archive')) return {ok:false}
          exampleArchived = true
          return {ok:true}
        }
        if (projectId !== 'pc-project' || sessionId !== 'archived' || payload.data.archived !== false || !authorized())
          throw Error('Unexpected archive operation')
        fs.appendFileSync(path.join(tmp,'qa-restore-request'),'restore\n')
        const deadline = Date.now() + 35000
        while (flag('qa-hold-restore') && Date.now()<deadline) await new Promise(resolve => setTimeout(resolve, 40))
        if (!authorized()) throw Error('Disconnected while restoring')
        fs.writeFileSync(path.join(tmp,'qa-archive-restored'),'1')
        return {ok:true}
      }
      case 'session.snapshot':
        if (continuity && projectId === 'pc-project' && sessionId === 'pc-session' &&
            flag('qa-resume-read') && authorized()) fs.appendFileSync(path.join(tmp, 'qa-resume-ok'), 'read\n')
        if (sessionId === 'archived') {
          if (projectId !== 'pc-project' || !flag('qa-archive-restored')) {
            fs.writeFileSync(path.join(tmp,'qa-early-snapshot'),'1')
            throw Error('Premature history read')
          }
          fs.appendFileSync(path.join(tmp,'qa-archive-read'),'history\n')
          return {messages:[{type:'assistant',message:{content:'恢复后才显示的会话正文'}}],status:'idle',
            cache:{permissionMode:'readonly',provider:'qa-provider',model:'QA'}}
        }
        if (sessionId === 'qa-created' && flag('qa-draft-sent')) return {
          messages:[{type:'assistant', message:{content:'草稿首条消息已确认'}}],
          status:'idle',cache:{permissionMode:'readonly',provider:'qa-second',model:'QA',thinkingLevel:'high'}}
        if (sessionId === 'long' && projectId === 'pc-project') {
          if (payload.data.historyBeforeId != null) {
            fs.appendFileSync(path.join(tmp,'qa-page-sizes'),payload.data.historyPageSize + '\n')
            if (payload.data.historyPageSize > 24) throw Object.assign(Error('Select a smaller page'), {code:'HISTORY_TOO_LARGE'})
          }
          const {messages, history} = require('./history-page.cjs')(payload.data)
          if (!history.hasEarlier) fs.appendFileSync(path.join(tmp,'qa-long-expanded'),'expanded\n')
          return {messages, history, status:'idle'}
        }
        if (sessionId === 'secondary-session') await require('./session-gate.cjs')(tmp)
        if (!projectRows.some(project => project.id === projectId)) throw Error('Unknown project')
        if (phoneTest && projectId === 'pc-project' && sessionId === 'pc-task') {
          const active = !flag('qa-task-complete')
          return {
            messages:[
              {type:'user',message:{content:'给这条步道加上几个休息点，再检查路线是否连贯。'}},
              {type:'assistant',message:{content:active ?
                '找到了三处可以停留的地方。我在核对步行距离和开放时间。' : '已停止，可以稍后继续。'}}
            ],
            status:active ? 'running' : 'idle',
            cache:{permissionMode:'readonly',provider:'qa-provider',model:'QA',thinkingLevel:'medium'},
            ...(active ? {execution:{phase:'running',steps:[
              {id:'a',kind:'search',state:'done',durationMs:234},
              {id:'b',kind:'read',state:'done',durationMs:56},
              {id:'c',kind:'script',state:'done',durationMs:1214},
              {id:'d',kind:'command',state:'failed',durationMs:113},
              {id:'e',kind:'read',state:'done',durationMs:82},
              {id:'f',kind:'edit',state:'running'}
            ]}} : {})
          }
        }
        return {messages:projectId === 'pc-project' ? messages :
          [{type:'assistant',message:{content:'辅助项目的会话内容'}}],
          pendingAsks:sessionId === 'pc-task' && flag('qa-task-waiting') ? [{
            requestId:'bf403313-f63a-4160-a164-e82da041a10e',sessionId,allowCustom:true,
            questions:[{id:'q',question:'选择下一步',options:[{value:'continue',label:'继续任务'}]}]
          }] : [],
          status:sessionId === 'pc-task' ? (flag('qa-task-complete') ? 'idle' : 'running') :
            projectId === 'pc-project' && sending && !flag('qa-send-complete') ? 'running' : 'idle',
          cache:sessionId === 'pc-session'
            ? {permissionMode:chosenPermission,model:chosenModel,provider:chosenProvider,thinkingLevel:chosenLevel}
            : {permissionMode:projectId === 'secondary-project' ? secondaryPermission : 'readonly',model:'QA',provider:'qa-provider',thinkingLevel:'medium'},
          thinking:{level:chosenLevel,available:chosenProvider==='qa-second'?['high']:chosenModel==='QA-Beta'?['low','high']:availableLevels}}
      case 'session.setModel': {
        if (!authorized() || projectId !== 'pc-project' || sessionId !== 'pc-session') throw Error('Unexpected model session')
        const {model,provider} = payload.data
        if (model === 'rejected') throw Object.assign(Error('模型已移除，请重新选择'), {code:'UNSUPPORTED_MODEL'})
        if (!(provider === 'qa-provider' && model === 'QA-Beta' || provider === 'qa-second' && model === 'QA')) throw Error('Unexpected model selection')
        chosenModel = model
        chosenProvider = provider
        chosenLevel = provider === 'qa-second' ? 'high' : 'low'
        fs.writeFileSync(path.join(tmp,'qa-chosen-model'),chosenModel)
        fs.appendFileSync(path.join(tmp,'qa-switches'),provider + '/' + model + '\n')
        return {ok:true,model,provider}
      }
      case 'session.setPermission': {
        const mode = payload.data.mode
        if (authorized() && projectId === "secondary-project" && sessionId === "secondary-session" && mode === "auto-review") {
          secondaryPermission = mode
          fs.writeFileSync(path.join(tmp, "qa-permission"), mode)
          return {ok:true, permissionMode:mode}
        }
        if (!authorized() || projectId !== 'pc-project' || sessionId !== 'pc-session' ||
          !['auto-review','readonly'].includes(mode)) throw Error('Unexpected permission selection')
        chosenPermission = mode
        fs.appendFileSync(path.join(tmp,'qa-permissions'),mode + '\n')
        return {ok:true,permissionMode:mode}
      }
      case 'session.setThinking':
        if (composerTest && projectId === 'pc-project' && sessionId === 'pc-session' && authorized() &&
            availableLevels.includes(payload.data.level)) {
          chosenLevel = payload.data.level
          fs.appendFileSync(path.join(tmp,'qa-slider-commits'),chosenLevel+'\n')
          return {ok:true,level:chosenLevel}
        }
        if (projectId !== 'pc-project' || chosenModel !== 'QA-Beta' || payload.data.level !== 'high') throw Error('Unexpected thinking selection')
        chosenLevel = payload.data.level
        fs.writeFileSync(path.join(tmp,'qa-thinking-level'),chosenLevel)
        return {ok:true}
      case 'session.answerAsk':
        if (projectId !== 'pc-project' || sessionId !== 'pc-task' || !flag('qa-task-waiting') ||
            payload.data.requestId !== 'bf403313-f63a-4160-a164-e82da041a10e' ||
            JSON.stringify(payload.data.answers) !== JSON.stringify([{questionId:'q',values:['continue']}]))
          throw Error('Incorrect task answer')
        fs.unlinkSync(path.join(tmp,'qa-task-waiting'))
        fs.writeFileSync(path.join(tmp,'qa-task-complete'),'1')
        fs.appendFileSync(path.join(tmp,'qa-task-answered'),'1\n')
        return {ok:true}
      case 'session.abort':
        if (projectId !== 'pc-project' || sessionId !== 'pc-task') throw Error('Unexpected abort')
        fs.appendFileSync(path.join(tmp,'qa-stopped'),'1\n')
        fs.writeFileSync(path.join(tmp,'qa-task-complete'),'1')
        return {ok:true}
      case 'session.send': {
        if (projectId !== 'pc-project') throw Error('Sent to incorrect project')
        const data = payload.data ?? {}
        if (!sessionId && process.env.QA_CONVERSATION_ONLY === 'true') {
          if (data.text !== 'pending' || data.provider !== 'qa-second' || data.model !== 'QA' ||
            data.permissionMode !== 'readonly' || data.thinkingLevel === 'medium') throw Error('Draft model mismatch')
          fs.writeFileSync(path.join(tmp,'qa-draft-sent'),data.provider + '/' + data.model)
          return {sessionId:'qa-created'}
        }
        if (Array.isArray(data.attachments) && data.attachments.length) {
          const [item] = data.attachments
          if (data.attachments.length !== 1 || data.text !== '' || item.name !== 'qa-image.png' || item.kind !== 'image' ||
              item.mimeType !== 'image/png' || typeof item.data !== 'string' || !item.data.startsWith('iVBOR')) throw Error('Unexpected attachment request')
          if (fs.existsSync(path.join(tmp,'qa-attachment'))) throw Error('Unexpected duplicate attachment')
          const bytes = Buffer.from(item.data, 'base64')
          if (bytes.length <= 1000) throw Error('Attachment bytes were truncated')
          fs.writeFileSync(path.join(tmp,'qa-attachment'), String(bytes.length))
          const marker = `[Image #1: ${path.join(tmp,'uploads','qa-image.png')}]`
          messages.push(
            {type:'user',message:{content:[{type:'text',text:marker},{type:'image',data:item.data,mimeType:item.mimeType}],details:{attachments:[{name:item.name,kind:'image'}]}}},
            {type:'assistant',message:{content:'电脑端已收到图片'}})
          return {sessionId:'pc-session'}
        }
        if (recovery) {
          if (sessionId || data.text !== 'kept' || data.permissionMode !== 'readonly' || data.model !== 'QA' ||
              data.provider !== 'qa-provider') throw Error('Wrong recovered draft settings')
          fs.appendFileSync(path.join(tmp, 'qa-draft-first'), 'sent\n')
          messages.push({type:'assistant',message:{content:'草稿恢复后发送成功'}})
          return {sessionId:'pc-session'}
        }
        if (continuity || process.env.QA_REWRITES_ONLY === 'true') {
          if (sessionId !== 'pc-session' || data.text !== 'first') throw Error('Unexpected continuity send')
          fs.appendFileSync(path.join(tmp, "qa-first-queued"), "one\n")
          const deadline = Date.now()+45000
          while (flag("qa-defer-ack") && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,50))
          const reply = continuity ? "电脑只收到首条消息" : "桌面确认消息 " + (++sendCount)
          messages.push({type:"user",message:{content:data.text}}, {type:"assistant",message:{content:reply}})
          return {sessionId:"pc-session"}
        }
        if (data.text !== 'hello' || data.permissionMode !== 'readonly' || data.provider !== undefined || data.model !== 'QA-Beta' || data.thinkingLevel !== 'high') throw Error('Unexpected request')
        if (++sendCount !== 1) throw Error('Unexpected duplicate send')
        sending = true
        fs.writeFileSync(path.join(tmp,'qa-send-count'),String(sendCount))
        setTimeout(() => {
          const parts = ['这里是分段传输的长回复，手机应完整显示正文，不显示隐藏工具输出。','第二段。','第三段。']
          let text = ''
          for (const [i, part] of parts.entries()) {
            text += part
            service.forwardAppEvent({channel:'agent:stream',sequence:30+i,emittedAt:Date.now(),
              data:{type:'message',partial:true,chatId:'qa-live',timestamp:123,runId:'one',sessionId:'pc-session',
                projectId:'pc-project',blocks:[{type:'tool',text:'隐藏内容不应出现'.repeat(20)},{type:'text',text}]}})
          }
        },1250)
        messages.push({type:'user',message:{content:data.text}}, {type:'assistant',message:{content:'电脑端已收到消息'}})
        return {sessionId:'pc-session'}
      }
      default: throw Error(payload.command)
    }
  }, {port:0,pairedFile:path.join(tmp,'qa-devices.json'),relayFile:desktopConfig})
  const mlin = new RemoteMlinChat({
    devices: service,
    confirm: async () => {
      fs.appendFileSync(path.join(tmp,'qa-mlin-prompts'),'prompt\n')
      await gate('qa-mlin-hold')
      return !flag('qa-mlin-hold')
    },
    run: async (text, valid) => {
      if (!['question', 'walk'].includes(text) || !valid()) throw Error('Unexpected Mlin send')
      fs.appendFileSync(path.join(tmp,'qa-mlin-sent'),'sent\n')
      if (text === 'walk') return [
        '海边散步手记',
        ...Array.from({length:18},(_,i)=>'第 '+(i+1)+' 站　'+[
          '从旧车站沿小路走向海堤，在转角的面包店买两只可颂。',
          '木栈道尽头有一片小沙滩，站在栏杆旁就能看到白色灯塔。',
          '傍晚的海面渐渐变成金色，坐在长椅上给朋友写一张明信片。'
        ][i%3]),
        '散步结束，沿原路回到车站。'
      ].join('\n\n')
      return '本机发起的助手回复'
    },
  })
  if (process.env.QA_ASSISTANT_ONLY === 'true') {
    const revokeChat = setInterval(() => {
      if (!flag('qa-revoke-mlin')) return
      clearInterval(revokeChat)
      const [phone] = service.listDevices()
      if (!phone.mlinChatAuthorized || !service.revokeMlinChat(phone.id, phone.pairedAt)) throw Error('Missing device grant')
    }, 150)
  }
  transferPeer?.attach(service)
  if (phoneTest) {
    const streaming = setInterval(() => {
      if (!flag('qa-stream-while-reading')) return
      clearInterval(streaming)
      let n = 0
      const parts = setInterval(() => {
        ++n
        service.forwardAppEvent({channel:'agent:stream',sequence:40+n,emittedAt:Date.now(),
          data:{type:'message',partial:true,chatId:'qa-history',runId:'qa-reading',timestamp:123,
            projectId:'pc-project',sessionId:'long',
            blocks:[{type:'text',text:'阅读时新增的回复。'+'新段落。'.repeat(n)}]}})
        if (n === 8) {
          clearInterval(parts)
          fs.writeFileSync(path.join(tmp,'qa-streamed-while-reading'),'8')
        }
      }, 150)
    }, 100)
    const usage = setInterval(() => {
      if (!flag('qa-context')) return
      clearInterval(usage)
      service.forwardAppEvent({
        channel:'agent:context-usage',sequence:21,emittedAt:Date.now(),
        data:{chatId:'qa-live',projectId:'pc-project',sessionId:'pc-session',
          percentage:37.5,totalTokens:48000,maxTokens:128000}
      })
    }, 150)
  }
  const offer = await service.createPairingOffer('10.0.2.2')
  // Terminate the disposable relay process to reproduce a real WSS transport interruption.
  // Restore it on the exact same address/certificate; the desktop and Android must both reconnect.
  let cut = false
  const disruption = setInterval(() => {
    if (!cut && flag('qa-cut-relay')) {
      cut = true
      messages.push({type:'assistant',message:{content:'断线期间的桌面任务更新'}})
      const previous = relayProcess
      relayProcess = undefined
      previous.once('exit', () => fs.writeFileSync(path.join(tmp,'qa-relay-cut'),'1'))
      previous.kill()
    }
    if (cut && !relayProcess && flag('qa-relay-cut') && flag('qa-restore-relay')) {
      relayProcess = startRelay()
      clearInterval(disruption)
    }
  }, 150)
  const revoke = setInterval(() => {
    if (fs.existsSync(path.join(tmp,'qa-revoke'))) {
      clearInterval(revoke)
      service.revokeDevice(service.listDevices()[0].id)
    }
  }, 200)
  const uri = new URL(offer.uri)
  uri.searchParams.set('h','10.0.2.2')
  fs.writeFileSync(path.join(tmp,'qa-uri'), uri.toString())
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
