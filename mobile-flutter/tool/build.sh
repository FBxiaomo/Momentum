#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
out="$1"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
export CI=true
export FLUTTER_SUPPRESS_ANALYTICS=true
export DART_SUPPRESS_ANALYTICS=true
if ! command -v flutter >/dev/null; then
    : "${RUNNER_TEMP:?Please set up Flutter 3.50.4 locally}"
    sdk="$RUNNER_TEMP/phone-sdk"
    mkdir -p "$sdk"
    curl -fsSL --retry 4 -o "$sdk/flutter.tar.xz" https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.50.4-stable.tar.xz
    echo "42e2c5ae1fb14b1653570b17d5f7b30d11cc3fb412d03e695ef8150bb8abf468  $sdk/flutter.tar.xz" | sha256sum --check
    tar -xf "$sdk/flutter.tar.xz" -C "$sdk"
    export PATH="$sdk/flutter/bin:$PATH"
fi
flutter --version | tee "$out/versions.txt"
python3 -B tool/prepare.py
flutter pub get
dart format lib test
dart analyze lib test
flutter test --no-pub -r expanded
flutter build apk --release --target-platform android-arm64,android-x64 --split-per-abi --no-pub
cp build/app/outputs/flutter-apk/app-arm64-v8a-release.apk "$out/Momentum-Flutter-Dev-arm64.apk"
cp build/app/outputs/flutter-apk/app-x86_64-release.apk "$out/flutter-debug-host.apk"
cp pubspec.lock "$out/pubspec.lock"
(cd "$out"; sha256sum ./*.apk > SHA256SUMS; cat SHA256SUMS)
