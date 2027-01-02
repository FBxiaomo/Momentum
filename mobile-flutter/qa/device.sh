#!/usr/bin/env bash
set -euo pipefail
api="$1"
out="$RUNNER_TEMP/results"
mkdir -p "$out"
sdk="$ANDROID_HOME/cmdline-tools/latest/bin"
export PATH="$ANDROID_HOME/platform-tools:$sdk:$PATH"
image="system-images;android-$api;google_apis;x86_64"
for attempt in 1 2 3; do
  if "$sdk/sdkmanager" --install platform-tools emulator "$image"; then break; fi
  if [[ "$attempt" == 3 ]]; then exit 1; fi
  sleep $((attempt * 10))
done
adb version
test -c /dev/kvm
sudo setfacl -m "u:$(id -un):rw" /dev/kvm
export ANDROID_USER_HOME="$RUNNER_TEMP/emu-user"
export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$sdk/avdmanager" create avd --name phoneqa --package "$image" --path "$ANDROID_AVD_HOME/phoneqa.avd"
config="$ANDROID_AVD_HOME/phoneqa.avd/config.ini"
sed -i -E '/^(hw\.lcd\.(width|height|density)|hw\.keyboard|skin\.(name|path|dynamic))[[:space:]]*=/d' "$config"
printf '%s\n' 'hw.lcd.width=720' 'hw.lcd.height=1560' 'hw.lcd.density=320' 'skin.dynamic=yes' 'skin.name=720x1560' 'skin.path=720x1560' 'hw.keyboard=yes' >> "$config"
adb start-server
export ANDROID_SERIAL=emulator-5554
"$ANDROID_HOME/emulator/emulator" -avd phoneqa -port 5554 -accel on -no-window -no-snapshot -no-audio -no-boot-anim -camera-back none -camera-front none -gpu swiftshader -cores 3 -memory 3072 >"$RUNNER_TEMP/avd.log" 2>&1 </dev/null &
pid=$!
trap 'grep -E "^(WARNING|ERROR|FATAL)" "$RUNNER_TEMP/avd.log" | tail -15 || true; adb emu kill || true' ERR
for i in {1..145}; do
  kill -0 "$pid" || exit 1
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then break; fi
  sleep 3
done
test "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1
adb shell settings put secure show_ime_with_hard_keyboard 1
adb shell settings put system font_scale 1.0
adb shell settings put system screen_off_timeout 1800000
adb shell cmd uimode night no
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
test "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1
adb install "$RUNNER_TEMP/storage-test/draft-probe.apk"
storage="$(adb shell am instrument -w com.momentum.mobile.debug/com.momentum.mobile.DraftChecks)"
printf '%s\n' "$storage" | grep -E 'B4_STORAGE|INSTRUMENTATION_CODE' || true
grep -q 'result=B4_STORAGE_OK' <<<"$storage"
printf 'B4_STORAGE_OK\n' > "$out/storage.txt"
adb uninstall com.momentum.mobile.debug
apk="$RUNNER_TEMP/phone/flutter-debug-host.apk"
(cd "$RUNNER_TEMP/phone" && sha256sum --check SHA256SUMS)
pkg=com.momentum.mobile.flutterdev
adb shell settings put global angle_gl_driver_selection_pkgs "$pkg"
adb shell settings put global angle_gl_driver_selection_values angle
adb install "$apk"
adb shell cmd package compile -m speed -f "$pkg"
adb shell pm list packages "$pkg" | grep -Fx "package:$pkg"
npm install --prefix "$RUNNER_TEMP" --ignore-scripts --no-audit --no-fund esbuild@0.25.12 ws@8.18.3 zod@4.1.12 qrcode@1.5.4
export QA_COMPOSER_ONLY=true QA_ASSISTANT_ONLY=true QA_FLUTTER_PHONE=true
node android/qa/desktop-fixture.cjs > "$RUNNER_TEMP/peer.log" 2>&1 &
peer=$!
trap 'kill "$peer" 2>/dev/null || true; adb emu kill || true' EXIT
for i in {1..120}; do
  kill -0 "$peer"
  test -s "$RUNNER_TEMP/qa-uri" && break
  sleep .25
done
test -s "$RUNNER_TEMP/qa-uri"
node - <<'NODE'
const tmp=process.env.RUNNER_TEMP;
const fs=require('node:fs'),qr=require(tmp+'/node_modules/qrcode');
const address=fs.readFileSync(tmp+'/qa-uri','utf8');
if(!address.startsWith('momentum://pair?'))throw Error('Unexpected pairing protocol');
qr.toFile(tmp+'/link.png',address,{width:920,margin:5,errorCorrectionLevel:'M'}).catch(()=>{process.exitCode=1});
NODE
adb shell mkdir -p /sdcard/Pictures
adb push "$RUNNER_TEMP/link.png" /sdcard/Pictures/link.png
adb shell content call --uri content://media --method scan_file --arg /sdcard/Pictures/link.png >/dev/null
adb shell wm size > "$out/device.txt"
adb shell wm density >> "$out/device.txt"
printf 'API %s\n' "$api" >> "$out/device.txt"
(cd "$RUNNER_TEMP/phone" && sha256sum ./*.apk) >> "$out/device.txt"
python3 -u -B mobile-flutter/qa/run.py "$out"
