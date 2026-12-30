// 仅一次性模拟器的文件和进度样例。内容、项目和路径均为隔离测试数据。
const fs = require("node:fs")
const path = require("node:path")

module.exports = function transferPeer(tmp) {
  if (process.env.QA_TRANSFER_ONLY !== "true" || process.env.GITHUB_ACTIONS !== "true") throw Error("Disposable fixture only")
  const flag = name => fs.existsSync(path.join(tmp, name))
  const text = Buffer.from("# 会话文档已打开\n\n只在点击后传输。\n")
  const art = fs.readFileSync("android/app/src/main/res/drawable-nodpi/launcher_brand.png")
  const refs = [
    {id:"qa-link",name:"qa-notes.md",target:"docs/qa-notes.md#L1",mime:"text/markdown"},
    {id:"qa-png",name:"qa-view.png",mime:"image/png",preview:art.toString("base64"),inline:true},
    {id:"qa-denied",name:"gone.txt",target:"docs/gone.txt",mime:"text/plain"}
  ]
  const result = { type:"assistant",uuid:"artifact", message:{content:
    "本次任务的交付内容\n\n[打开本地文档](docs/qa-notes.md#L1)\n\n[测试已移除文件](docs/gone.txt)"}, mobileFiles:refs }
  const steps = [
    {id:"b1",kind:"command",state:"done",durationMs:234},
    {id:"b2",kind:"command",state:"done",durationMs:210},
    {id:"r3",kind:"read",state:"done",durationMs:130},
    {id:"e4",kind:"edit",state:"done",durationMs:721}
  ]
  let firstConnection, running = false, done = false, failed = false, sequence = 11
  return {
    observe(id) {
      if (firstConnection && firstConnection !== id) fs.writeFileSync(path.join(tmp, "qa-reconnected"),"1")
      firstConnection = id
    },
    snapshot() {
      fs.appendFileSync(path.join(tmp,"qa-stream-reads"),JSON.stringify({sequence,running,done})+"\n")
      const messages = [result]
      if (done) messages.push({ type:"assistant",uuid:"end", message:{content:"本轮任务已结束"},
        execution:{phase:"done",steps} })
      if (failed) messages.push({type:"user",uuid:"early-failure",message:{content:"这次回复还没开始执行"},
        execution:{phase:"failed",steps:[]}})
      return {messages, status:running ? "running" : "idle", eventSequence:sequence,
        ...(running ? {execution:{phase:"running",steps:[...steps.slice(0,3),{...steps[3],state:"running"}]}} : {}),
        cache:{permissionMode:"readonly",provider:"qa-provider",model:"QA",thinkingLevel:"medium"} }
    },
    read(data) {
      if (Object.keys(data).some(k=>!["id","offset","revision"].includes(k))) throw Error("Unexpected file arguments")
      const ref = refs.find(r=>r.id === data.id)
      if (!ref || ref.id === "qa-denied") throw Object.assign(Error("Not available"), {code:"FILE_UNAVAILABLE"})
      const bytes = ref.id === "qa-png" ? art : text
      if (data.offset > 0 && data.revision !== "fixture-1") throw Error("Revision lost between chunks")
      fs.appendFileSync(path.join(tmp,"qa-file-read"),ref.id + "/" + data.offset + "\n")
      return {id:ref.id,name:ref.name,mime:ref.mime,size:bytes.length,offset:data.offset,revision:"fixture-1",
        data:bytes.subarray(data.offset,data.offset + 8192).toString("base64")}
    },
    attach(service) {
      const send = item => service.forwardAppEvent({channel:"agent:stream",sequence:++sequence,emittedAt:Date.now(),
        data:{projectId:"pc-project",sessionId:"pc-session",chatId:"batch",runId:"batch-1", ...item}})
      const timer=setInterval(()=>{
        if (!running && !done && flag("qa-run-activity")) {
          running = true
          send({type:"turn_start"})
          for (const [toolCallId,toolName] of [["b1","bash"],["b2","powershell"],["r3","read"],["e4","edit"]]) {
            send({type:"tool_progress",toolCallId,toolName,toolArgs:{command:"不可见的测试参数"}})
            if (toolCallId !== "e4") {
              send({type:"tool_done",toolCallId,toolName,durationMs:120})
              send({type:"tool_result",toolCallId,toolName,durationMs:120,content:"不发送的底层输出"})
            }
          }
          for (let i=1;i<=320;i++) send({type:"message",partial:true,timestamp:22,
            blocks:[{type:"text",text:"连续流片段 " + i}]})
          fs.writeFileSync(path.join(tmp,"qa-burst-sent"),"320")
        }
        if (running && flag("qa-end-activity")) {
          running=false
          done=true
          send({type:"tool_done",toolCallId:"e4",toolName:"edit",durationMs:721})
          send({type:"turn_end",outcome:"completed"})
        }
        if (done && !failed && flag("qa-fail-next")) {
          failed = true
          send({type:"turn_start",runId:"batch-2"})
          send({type:"error",runId:"batch-2",message:"不发送的底层错误"})
          send({type:"turn_end",outcome:"failed",runId:"batch-2"})
          clearInterval(timer)
        }
      },150)
    }
  }
}
