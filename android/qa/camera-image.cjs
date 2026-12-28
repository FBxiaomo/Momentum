// Disposable QR camera screenshot smoke only. Use local temp fixture URI, never real user data.
const fs = require('node:fs')
const path = require('node:path')
const temp = process.env.RUNNER_TEMP
const QR = require(path.join(temp, 'node_modules/qrcode'))
const {PNG} = require(path.join(temp, 'node_modules/pngjs'))
async function main() {
  const uri = fs.readFileSync(process.argv[2], 'utf8')
  const qr = PNG.sync.read(await QR.toBuffer(uri, {width: 240, margin: 4, errorCorrectionLevel:'L'}))
// Camera imagefile backend on API35 crops the 1280x720 fixture toward its left
  // side in portrait (run 52300822761 showed the original center QR clipped at
  // the right of the 1080x2340 viewport). Calibrate the source position and scale
  // from that actual compositor frame, not by changing the application's camera.
  const camera = new PNG({width:1280,height:720})
  camera.data.fill(255)
  PNG.bitblt(qr, camera, 0, 0, qr.width, qr.height, 350-(qr.width>>1), (camera.height-qr.height)>>1)
  fs.writeFileSync(process.argv[3], PNG.sync.write(camera))
}
main().catch(e => { console.error(e); process.exit(1) })
