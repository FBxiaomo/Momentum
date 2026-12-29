// Explicit integration check against a configured relay. Uses only disposable projects and devices.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const esbuild = require('esbuild')
const { WebSocket } = require('ws')
const { once } = require('node:events')

async function main() {
  const configFile = process.argv[2]
  if (!configFile) throw new Error('Usage: node mobile-relay/smoke.cjs <relay config>')
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'momentum-relay-smoke-'))
  const sockets = []
  let service
  try {
    const bundle = await esbuild.build({
      stdin: {
        contents: 'export * from "./app/main/services/remote-terminal-service"; export * from "./app/main/services/remote-crypto";',
        resolveDir: path.resolve(__dirname, '..'), sourcefile: 'smoke.ts',
      },
      bundle: true, platform: 'node', format: 'cjs', write: false,
      external: ['ws', 'zod'],
      plugins: [{ name: 'isolated-home', setup(build) {
        build.onResolve({ filter: /utils\/paths$/ }, () => ({ path: 'home', namespace: 'smoke' }))
        build.onLoad({ filter: /.*/, namespace: 'smoke' }, () => ({
          contents: 'export const emHome = () => ' + JSON.stringify(home),
        }))
      } }],
    })
    const moduleContainer = { exports: {} }
    new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(require, moduleContainer, moduleContainer.exports)
    const api = moduleContainer.exports
    service = new api.RemoteTerminalService(async (_, command) => {
      assert.equal(command.payload.command, 'project.list')
      return [{ id: 'relay-smoke', name: '公网联调项目' }]
    }, { port: 0, pairedFile: path.join(home, 'devices.json'), relayFile: configFile })
    const offer = await service.createPairingOffer()
    const compact = new URL(offer.uri).searchParams
    const legacy = new URL(offer.legacyUri).searchParams
    const der = new crypto.X509Certificate(config.certificate).raw
    assert.ok(compact.get('pin') === crypto.createHash('sha256').update(der).digest('base64url'))
    assert.ok(!compact.has('cert') && !legacy.has('pin') && legacy.get('cert') === der.toString('base64url'))
    for (const key of ['h', 'p', 'r', 'c']) assert.ok(compact.get(key) && compact.get(key) === legacy.get(key))
    const modules = uri => require('qrcode').create(uri, { errorCorrectionLevel: 'L' }).modules.size
    assert.ok(modules(offer.uri) < modules(offer.legacyUri))
    console.log('QR modules per side (legacy, compact):', modules(offer.legacyUri), modules(offer.uri))
    async function phone(pin = compact.get('pin')) {
      const ws = new WebSocket(`wss://${config.host}:${config.port}/phone`, {
        ca: config.certificate, headers: { Authorization: 'Bearer ' + compact.get('r') }, handshakeTimeout: 8000,
        checkServerIdentity(host, peer) {
          return require('node:tls').checkServerIdentity(host, peer) ||
            (crypto.createHash('sha256').update(peer.raw).digest('base64url') === pin
              ? undefined : new Error('Relay certificate mismatch'))
        },
      })
      sockets.push(ws)
      await once(ws, 'open')
      return ws
    }
    async function exchange(ws, message) {
      const response = once(ws, 'message')
      ws.send(JSON.stringify(message))
      return JSON.parse((await response)[0].toString())
    }
    await assert.rejects(phone('A'.repeat(43)), /Relay certificate mismatch/)
    const first = await phone()
    const lookup = await exchange(first, { type: 'mobile-pair-lookup', code: new URL(offer.uri).searchParams.get('c') })
    assert.equal(lookup.type, 'mobile-pair-offer')
    const remote = api.unpackPairingPayload(lookup.payload)
    const deviceId = crypto.randomUUID()
    const pair = api.generateRemoteKeyPair()
    const keys = api.deriveRemoteKeys(api.computeRemoteSecret(pair.privateKey, remote.publicKey))
    service.once('pair-request', request => {
      assert.equal(request.verificationCode, api.pairingCode(keys.auth, remote.token))
      assert.equal(service.acceptPair(request.requestId), true)
    })
    const accepted = await exchange(first, { type: 'mobile-pair-init', token: remote.token, deviceId, deviceName: 'Relay QA', publicKey: pair.publicKey })
    assert.equal(accepted.type, 'mobile-pair-accepted')
    assert.equal(accepted.proof, api.remoteProof(keys.auth, `pair-accepted:${remote.token}:${deviceId}`))
    first.close()
    for (let attempt = 0; attempt < 2; attempt++) {
      const ws = await phone()
      const connectionId = crypto.randomUUID()
      const nonce = crypto.randomUUID()
      const ack = await exchange(ws, { type: 'mobile-hello', deviceId, connectionId, nonce,
        proof: api.remoteProof(keys.auth, `hello:${deviceId}:${connectionId}:${nonce}`) })
      assert.equal(ack.proof, api.remoteProof(keys.auth, `hello-ack:${deviceId}:${connectionId}:${nonce}`))
      const frame = await exchange(ws, { type: 'mobile-encrypted', ...api.encryptRemoteMessage(keys.clientToServer,
        'c2s', connectionId, 1, JSON.stringify({ version: 1, connectionId, sequence: 1, sentAt: Date.now(),
          kind: 'command', requestId: crypto.randomUUID(), payload: { command: 'project.list' } })) })
      const result = JSON.parse(api.decryptRemoteMessage(keys.serverToClient, 's2c', connectionId, frame))
      assert.equal(result.payload.data[0].id, 'relay-smoke')
      if (attempt === 0) { ws.close(); await once(ws, 'close') }
      else {
        const revoked = once(ws, 'close')
        assert.equal(service.revokeDevice(deviceId), true)
        assert.equal((await revoked)[0], 1008)
      }
    }
    console.log('PASS: WSS, QR lookup, verification code, encrypted project read, reconnect, revocation')
  } finally {
    sockets.forEach(socket => socket.terminate())
    service?.close()
  }
}
const deadline = setTimeout(() => { console.error('Relay smoke timed out'); process.exit(1) }, 40000)
main().then(() => clearTimeout(deadline), error => {
  clearTimeout(deadline)
  console.error(error.message)
  process.exitCode = 1
})
