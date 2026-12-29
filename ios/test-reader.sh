#!/usr/bin/env bash
# Run on an isolated simulator with the default non-production configuration.
set -euo pipefail
cd "$(dirname "$0")"
phase="${1:-all}"
suite="${QINBAN_SUITE:-reader}"
[[ "$suite" == reader || "$suite" == recordings ]] || exit 2
out="${RUNNER_TEMP:-$PWD/build}/reader"
mkdir -p "$out"
export NSUnbufferedIO=YES
base=(-project Qinban.xcodeproj -scheme Qinban-Reader -configuration Debug -derivedDataPath DerivedData -parallel-testing-enabled NO -jobs 2)
if [[ "$phase" == build || "$phase" == all ]]; then
  bash generate.sh
  xcodebuild "${base[@]}" -destination 'generic/platform=iOS Simulator' build-for-testing >"$out/build.log" 2>&1 || {
    grep -E 'error:|warning:' "$out/build.log" | head -70 || true
    tail -14 "$out/build.log"; exit 1
  }
  product=DerivedData/Build/Products/Debug-iphonesimulator/Qinban.app
  test -s "$product/QinbanSymbols.ttf"
  test -s "$product/QinbanSymbols-OFL.txt"
  test -d "$product/nmp.mlmodelc"
  test -s "$product/BasicPitch-Apache-2.0.txt"
  test -s "$product/PracticeChord.m4a"
  if find "$product" \( -iname '*.js' -o -iname '*.html' \) | grep .; then
    echo "Unexpected web resources in the native reader" >&2; exit 1
  fi
  echo "Compiled native reader and tests. Font, model and attributions are present. Suite $suite."
  if [[ -n "${RUNNER_TEMP:-}" ]]; then
    ditto -c -k --keepParent "$product" "$out/Qinban-Simulator.zip"
  fi
fi

run_reader() {
  local family="$1" device bundle status=0
  device=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
kind=sys.argv[1]
items=[d for os,devices in json.load(sys.stdin)["devices"].items() if ".iOS-" in os
       for d in devices if d["name"].startswith(kind) and d["isAvailable"]]
items.sort(key=lambda d: ("Pro 11" in d["name"], d["name"] in ["iPhone 16","iPhone 17","iPhone 15"],
                          "Max" not in d["name"], "Pro" in d["name"]), reverse=True)
if not items: raise SystemExit(f"No {kind} simulator available")
print(items[0]["name"],file=sys.stderr)
print(items[0]["udid"])' "$family")
  local expected='ScoreReadingTests testReader'
  local test_args=(-only-testing:QinbanUITests/ScoreReadingTests/testReader)
  if [[ "$suite" == recordings ]]; then
    expected='RecordingStudioTests testRecordings'
    test_args=(-only-testing:QinbanUITests/RecordingStudioTests/testRecordings)
    if [[ "$family" == iPad ]]; then
      test_args+=(-only-testing:QinbanTests/RecordingShelfTests -only-testing:QinbanTests/RecordingTests)
    fi
  elif [[ "$family" == iPad ]]; then
    test_args+=(-only-testing:QinbanTests/PracticeNotationTests -only-testing:QinbanTests/EngravedPageTests)
  fi
  mkdir -p "$out/$family"
  bundle="$out/$family/tests-$(date +%s).xcresult"
  xcrun simctl bootstatus "$device" -b 2>&1 | tee "$out/$family/boot.log"
  xcodebuild "${base[@]}" -destination "id=$device" -resultBundlePath "$bundle" \
    "${test_args[@]}" test-without-building 2>&1 | tee "$out/$family/run.log" || status=1
  if [[ -d "$bundle" ]]; then
    xcrun xcresulttool export attachments --path "$bundle" --output-path "$out/$family/screens" || status=1
  fi
  if [[ "$status" == 0 ]]; then
    grep -q "$expected.*passed" "$out/$family/run.log" || status=1
  fi
  if [[ "$status" != 0 && -n "${RUNNER_TEMP:-}" ]]; then
    xcrun simctl io "$device" screenshot "$out/$family/last-state.png" || true
    grep -h 'error:' "$out/$family/run.log" | head -10 | cut -c1-500 || true
  fi
  # A disposable GitHub runner only needs one booted simulator at a time.
  if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
    xcrun simctl shutdown "$device" || true
  fi
  return "$status"
}

case "$phase" in
  build) ;;
  iPad|iPhone) run_reader "$phase" ;;
  all) run_reader iPad; run_reader iPhone ;;
  *) echo 'Expected build, iPad, iPhone or all' >&2; exit 2 ;;
esac
