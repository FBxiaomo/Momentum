// 仅一次性模拟器远端使用。走真实连接的分块暂存，不记录内容或实际用户文件。
const fs = require("node:fs")
const path = require("node:path")

module.exports = function exerciseUpload({tmp, messages, deviceId, projectId, sessionId, connectionId, payload, authorized, uploads}) {
  if (process.env.GITHUB_ACTIONS !== "true" || !uploads || !authorized() ||
    projectId !== "pc-project" || sessionId !== "pc-session") throw Error("Unexpected upload context")
  const owner = { deviceId, connectionId, projectId, sessionId, root:tmp }
  const data = payload.data || {}
  if (payload.command === "session.upload.chunk") {
    const receipt = uploads.append(owner, data)
    fs.appendFileSync(path.join(tmp, "qa-upload-parts"), receipt.nextOffset + "\n")
    return receipt
  }
  if (payload.command === "session.upload.cancel") {
    uploads.cancel(owner, data.uploadId)
    return { ok:true }
  }
  if (payload.command !== "session.send" || data.text || data.attachments) throw Error("Expected a single staged send")
  const received = uploads.take(owner, data.attachmentUploadId)
  const file = received[0]
  if (received.length !== 1 || file.name !== "qa-15mb.txt" || file.kind !== "doc") throw Error("Unexpected staged document")
  const bytes = Buffer.from(file.data, "base64")
  if (bytes.length !== 15 * 1024 * 1024 || bytes.some(value => value !== 65)) throw Error("Staged document mismatch")
  fs.writeFileSync(path.join(tmp, "qa-upload-ok"), String(bytes.length), {flag:"wx"})
  messages.push({type:"assistant",message:{content:"电脑端已收到 15 MB 文档"}})
  return { sessionId }
}
