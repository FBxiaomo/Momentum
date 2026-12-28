// Disposable QR camera screenshot smoke only. Use local temp fixture URI, never real user data.
const fs = require('node:fs')
const path = require('node:path')
const temp = process.env.RUNNER_TEMP
const QR = require(path.join(temp, 'node_modules/qrcode'))
const {PNG} = require(path.join(temp, 'node_modules/pngjs'))
async function main() {
  const uri = fs.readFileSync(process.argv[2], 'utf8')
  const qr = PNG.sync.read(await QR.toBuffer(uri, {width: 432, margin: 4, errorCorrectionLevel:'L'}))
  // Place a square in the middle of a landscape camera frame; it remains centered on rotation.
  const camera = new PNG({width:1280,height:720})
  camera.data.fill(255)
  PNG.bitblt(qr, camera, 0, 0, qr.width, qr.height, (camera.width-qr.width)>>1, (camera.height-qr.height)>>1)
  fs.writeFileSync(process.argv[3], PNG.sync.write(camera))
}
main().catch(e => { console.error(e); process.exit(1) })
