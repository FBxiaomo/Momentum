// Dedicated Momentum relay. No target URLs, local command execution or message persistence.
'use strict'
const https = require('node:https')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { WebSocketServer, WebSocket } = require('ws')
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const valid = s => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s)
if (!valid(config.desktop) || !valid(config.phone) || config.desktop === config.phone) throw Error('Invalid credentials')
const matches = (actual, secret) => valid(actual) && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(secret))
const server = https.createServer({
  key: fs.readFileSync(config.key), cert: fs.readFileSync(config.cert),
  minVersion: 'TLSv1.2', maxHeaderSize: 4096, headersTimeout: 8000
}, (_, res) => res.writeHead(404).end())
server.maxConnections = 48
const hub = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024, perMessageDeflate: false })
const pairs = new Map()
let control
let attempts = 0
setInterval(() => { attempts = 0 }, 10000).unref()
function close(socket, code = 1001, reason = '') {
  if (socket?.readyState === WebSocket.OPEN) socket.close(code, reason)
}
const HIGH_WATER_BYTES = 4 * 1024 * 1024
const LOW_WATER_BYTES = 512 * 1024
// 端到端加密帧带连续 sequence，丢一帧就会触发对端 1008 断连，因此背压期间绝不丢帧。
// 队列超过 32MB 说明对端持续慢消费且 TCP 背压无法托住内存，才断开该慢连接保护进程。
const MAX_QUEUE_BYTES = 32 * 1024 * 1024
function forward(src, dst) {
  let queue = []
  let queuedBytes = 0
  let closed = false
  const cleanup = () => { closed = true; clearInterval(timer) }
  const flush = () => {
    if (closed) return
    if (dst.readyState !== WebSocket.OPEN) { close(src, 1001); return }
    while (queue.length && dst.bufferedAmount <= LOW_WATER_BYTES) {
      const item = queue.shift()
      queuedBytes -= item.data.length
      dst.send(item.data, { binary: item.binary })
    }
    if (!queue.length && src.readyState === WebSocket.OPEN) src.resume()
  }
  const timer = setInterval(flush, 50)
  timer.unref()
  src.on('message', (data, binary) => {
    if (closed || dst.readyState !== WebSocket.OPEN) return
    // 队列非空时必须尾部入队：pause() 生效前已解析的同批帧不能绕过队列直接 send，否则密文乱序。
    if (queue.length || dst.bufferedAmount > HIGH_WATER_BYTES) {
      queue.push({ data: Buffer.isBuffer(data) ? data : Buffer.from(data), binary: !!binary })
      queuedBytes += data.length
      src.pause()
      if (queuedBytes > MAX_QUEUE_BYTES) close(src, 1013)
      return
    }
    dst.send(data, { binary: !!binary })
  })
  src.once('close', cleanup)
  src.once('error', cleanup)
}
function register(ws) {
  ws.alive = true
  ws.on('pong', () => { ws.alive = true })
  ws.on('error', () => ws.terminate())
}
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy())
  const refuse = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  if (++attempts > 60 || req.headers.origin) return refuse()
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1]
  const desk = matches(token, config.desktop)
  const route = req.url
  if (desk && route === '/desktop') {
    if (control) return refuse()
    return hub.handleUpgrade(req, socket, head, ws => {
      register(ws)
      control = ws
      ws.on('message', () => close(ws, 1008))
      ws.on('close', () => {
        control = null
        for (const pair of pairs.values()) close(pair.phone)
      })
    })
  }
  if (matches(token, config.phone) && route === '/phone' && control?.readyState === WebSocket.OPEN && pairs.size < 8) {
    return hub.handleUpgrade(req, socket, head, phone => {
      register(phone)
      const id = crypto.randomUUID()
      const pair = { phone }
      pairs.set(id, pair)
      phone.pause()
      pair.timer = setTimeout(() => { if (!pair.desktop) phone.terminate() }, 8000)
      phone.on('close', () => {
        clearTimeout(pair.timer)
        pairs.delete(id)
        close(pair.desktop)
      })
      control.send(id)
    })
  }
  const id = /^\/bridge\/([a-f0-9-]{36})$/.exec(route)?.[1]
  const pair = pairs.get(id)
  if (!desk || !control || !pair || pair.desktop || pair.phone.readyState !== WebSocket.OPEN) return refuse()
  hub.handleUpgrade(req, socket, head, ws => {
    register(ws)
    pair.desktop = ws
    clearTimeout(pair.timer)
    forward(ws, pair.phone)
    forward(pair.phone, ws)
    ws.on('close', (code, reason) => close(pair.phone, code === 1008 ? 1008 : 1000, reason.toString()))
    pair.phone.resume()
  })
})
setInterval(() => {
  for (const ws of hub.clients) {
    if (!ws.alive) ws.terminate()
    else { ws.alive = false; ws.ping() }
  }
}, 25000).unref()
server.listen(config.port, config.bind || '0.0.0.0')
