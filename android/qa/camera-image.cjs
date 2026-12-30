// Disposable QR camera screenshot smoke only. Use local temp fixture URI, never real user data.
const fs = require('node:fs')
const path = require('node:path')
const temp = process.env.RUNNER_TEMP
const QR = require(path.join(temp, 'node_modules/qrcode'))
const {PNG} = require(path.join(temp, 'node_modules/pngjs'))
async function main() {
  const uri = fs.readFileSync(process.argv[2], 'utf8')
  // imagefile 摄像头还要二次缩放。固定总宽 240px 会让模块交替为 4px 和 5px，
  // 有些一次性二维码在预览内完整可见仍无法识别。按原生模块整数倍绘制，保留四格静区。
  const options = {margin: 4, errorCorrectionLevel: 'M'}
  const columns = QR.create(uri, options).modules.size + 2 * options.margin
  const scale = Math.floor(240 / columns)
  if (scale < 1) throw Error('Disposable QR does not fit the camera frame')
  const qr = PNG.sync.read(await QR.toBuffer(uri, {...options, scale}))
  if (qr.width !== columns * scale) throw Error('Non-integral camera QR module')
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
