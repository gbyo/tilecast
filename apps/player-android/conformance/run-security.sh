#!/usr/bin/env bash
# Android driver for the shared external extension security corpus.
#
# Invoked by packages/player-runtime/conformance/security.mjs --engine
# android. Like run-android.sh it never boots or manages an emulator:
# attach exactly one device or running emulator. It assembles the test
# APKs, pushes the corpus fixture, the security host and the fixture store
# into app-private storage, reverses the host canary port so the device
# reaches it at 127.0.0.1, runs ExtensionSecurityCorpusTest once, and pulls
# result.json into --out.
#
#   run-security.sh --fixture FILE --host-script FILE --cas-root DIR \
#     --out DIR --canary-port PORT
set -euo pipefail

FIXTURE=""; HOST_SCRIPT=""; CAS_ROOT=""; OUT=""; PORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --fixture) FIXTURE="$2"; shift 2 ;;
    --host-script) HOST_SCRIPT="$2"; shift 2 ;;
    --cas-root) CAS_ROOT="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --canary-port) PORT="$2"; shift 2 ;;
    *) echo "run-security: unknown argument $1" >&2; exit 64 ;;
  esac
done
if [ -z "$FIXTURE" ] || [ -z "$HOST_SCRIPT" ] || [ -z "$CAS_ROOT" ] || [ -z "$OUT" ] || [ -z "$PORT" ]; then
  echo "run-security: --fixture, --host-script, --cas-root, --out and --canary-port are required" >&2
  exit 64
fi
case "$PORT" in *[!0-9]*) echo "run-security: --canary-port is a number" >&2; exit 64 ;; esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="$HERE/.."
APP_ID="org.tilecast.player"
TEST_ID="$APP_ID.test"

command -v adb >/dev/null || { echo "run-security: adb is not on PATH" >&2; exit 69; }
[ -f "$FIXTURE" ] || { echo "run-security: fixture missing: $FIXTURE" >&2; exit 66; }
[ -f "$HOST_SCRIPT" ] || { echo "run-security: host script missing: $HOST_SCRIPT" >&2; exit 66; }
[ -d "$CAS_ROOT" ] || { echo "run-security: CAS root missing: $CAS_ROOT" >&2; exit 66; }
DEVICES="$(adb devices | awk 'NR>1 && $2=="device" {print $1}')"
if [ "$(echo "$DEVICES" | wc -l)" -ne 1 ]; then
  echo "run-security: exactly one adb device is required (got: $DEVICES)" >&2
  exit 69
fi
# Files pushed over a root adbd end up root-owned and unreadable by the app.
if [ "$(adb shell id -u 2>/dev/null | tr -d '\r')" = "0" ]; then
  echo "run-security: dropping root adb before pushing fixtures"
  adb unroot
  adb wait-for-device
fi

echo "run-security: assembling test APKs"
# A 32-bit x86 emulator (the hosted Android TV image) needs the x86 core.
ABI_ARGS=()
if [ "$(adb shell getprop ro.product.cpu.abi | tr -d '\r')" = "x86" ]; then
  ABI_ARGS=(-PtilecastEmulatorAbis=x86)
fi
(cd "$PROJECT" && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest ${ABI_ARGS[@]+"${ABI_ARGS[@]}"} --console=plain -q)
adb install -r -t "$PROJECT/app/build/outputs/apk/debug/app-debug.apk" >/dev/null
adb install -r -t "$PROJECT/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk" >/dev/null

DEVICE_DATA="$(adb shell run-as "$APP_ID" pwd | tr -d '\r')"
DEVICE_BASE="$DEVICE_DATA/files/conformance"

echo "run-security: copying the corpus into app-private storage"
adb shell "run-as $APP_ID sh -c 'rm -rf files/conformance && mkdir -p files/conformance/in files/conformance/cas'" >/dev/null
push_to_app() {
  adb shell -T "run-as $APP_ID sh -c 'cat > \"$2\"'" < "$1" >/dev/null
}
push_to_app "$HOST_SCRIPT" "files/conformance/in/security-host.js"
push_to_app "$FIXTURE" "files/conformance/in/security.fixture.json"
tar -C "$CAS_ROOT" -cf - . | adb shell -T "run-as $APP_ID tar -xf - -C files/conformance/cas"

cleanup() { adb reverse --remove "tcp:$PORT" >/dev/null 2>&1 || true; }
trap cleanup EXIT
adb reverse "tcp:$PORT" "tcp:$PORT"

mkdir -p "$OUT"
{
  echo "webview:"
  adb shell dumpsys webviewupdate | grep -E "Current|Package" || true
  echo "device:"
  adb shell getprop ro.build.version.sdk
  adb shell getprop ro.product.model
  adb shell getprop ro.build.characteristics
} > "$OUT/android-engine-versions.txt" || true

echo "run-security: running instrumentation"
INSTRUMENT_LOG="$OUT/instrumentation.txt"
adb shell am instrument -w -e conformanceRoot "$DEVICE_BASE" \
  -e class org.tilecast.player.conformance.ExtensionSecurityCorpusTest \
  "$TEST_ID/androidx.test.runner.AndroidJUnitRunner" | tee "$INSTRUMENT_LOG"

echo "run-security: pulling the result"
adb exec-out run-as "$APP_ID" cat files/conformance/out/security/result.json > "$OUT/result.json"
if grep -qE "FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed" "$INSTRUMENT_LOG"; then
  echo "run-security: instrumentation failed" >&2
  exit 1
fi
echo "run-security: done"
