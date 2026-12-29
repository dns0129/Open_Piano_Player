#!/bin/bash
# Run on an isolated simulator. Test credentials are supplied only by URLProtocol in unit tests.
set -euo pipefail
cd "$(dirname "$0")"
out="${RUNNER_TEMP:-$PWD/build}/first-use"
mkdir -p "$out"
kind="${1:-iPhone}"
step="${2:-all}"
device="$(xcrun simctl list devices available -j | python3 -c '
import json,sys
kind=sys.argv[1]
rows=[d for key,items in json.load(sys.stdin)["devices"].items() if ".iOS-" in key for d in items if d["name"].startswith(kind) and d["isAvailable"]]
rows.sort(key=lambda d: ("Pro 11" in d["name"],d["name"] in ("iPhone 16","iPhone 17","iPhone 15"),"Pro Max" not in d["name"],"Pro" in d["name"]),reverse=True)
print(rows[0]["name"],file=sys.stderr)
print(rows[0]["udid"])' "$kind")"
export NSUnbufferedIO=YES
args=(-project Qinban.xcodeproj -configuration Debug -destination "id=$device" -derivedDataPath DerivedData -parallel-testing-enabled NO -jobs 2)
if [[ "$step" == all || "$step" == build ]]; then
  xcodebuild "${args[@]}" -scheme Qinban-FirstUse build-for-testing >"$out/build.log" 2>&1 ||
    { grep -E 'error:|warning:' "$out/build.log" | head -65; tail -18 "$out/build.log"; exit 1; }
  if find DerivedData/Build/Products/Debug-iphonesimulator/Qinban.app -iname '*.js' | grep .; then
    echo "Unexpected script in native application" >&2
    exit 1
  fi
fi
if [[ "$step" == all || "$step" == boot ]]; then
  xcrun simctl boot "$device" || xcrun simctl bootstatus "$device" -b
  xcrun simctl bootstatus "$device" -b
fi
[[ "$step" == all || "$step" == test ]] || exit 0
ditto -c -k --keepParent DerivedData/Build/Products/Debug-iphonesimulator/Qinban.app "$out/Qinban-Simulator.zip"
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 || true
xcrun simctl io "$device" recordVideo --codec=h264 --force "$out/run.mp4" >"$out/capture.log" 2>&1 &
recorder=$!
stop_recording() {
  kill -INT "$recorder" 2>/dev/null || true
  for _ in {1..15}; do
    kill -0 "$recorder" 2>/dev/null || break
    sleep 1
  done
  kill -TERM "$recorder" 2>/dev/null || true
  wait "$recorder" || true
  xcrun simctl status_bar "$device" clear || true
}
trap stop_recording EXIT
status=0
bundle="$PWD/DerivedData/FirstUse.xcresult"
xcodebuild "${args[@]}" -scheme Qinban-FirstUse -resultBundlePath "$bundle" \
  -only-testing:QinbanUITests/FirstUseTests test-without-building 2>&1 | tee "$out/flow.log" || status=1
stop_recording
trap - EXIT
xcrun xcresulttool export attachments --path "$bundle" --output-path "$out/shots" || status=1
if [[ "$status" != 0 && -n "${RUNNER_TEMP:-}" ]]; then
  # On GitHub's disposable simulator retain the app crash reports for this run only.
  for report in "$HOME"/Library/Logs/DiagnosticReports/Qinban-*.ips; do
    if [[ -f "$report" && "$report" -nt "$out/build.log" ]]; then
      cp "$report" "$out/"
      grep -Ei 'exception|termination|lastExceptionBacktrace|asi":' "$report" | cut -c1-600 || true
    fi
  done
fi
exit "$status"
