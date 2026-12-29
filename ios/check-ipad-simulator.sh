#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != Darwin ]] || ! command -v xcodegen >/dev/null; then
  echo "需要安装 Xcode、iOS Simulator 和 XcodeGen 的 Mac。" >&2
  exit 2
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/qinban-ipad.XXXXXXXX")"
artifacts="${RUNNER_TEMP:-$work}/ipad-layout"
mkdir -p "$artifacts"
server=""
cleanup() {
  if [[ -n "$server" ]]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  if [[ -n "${RUNNER_TEMP:-}" ]]; then
    rm -rf "$work"
  else
    echo "测试文件保存在 $work"
  fi
}
trap cleanup EXIT

device="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
ipads = [d for runtime, group in devices.items() if ".iOS-" in runtime
         for d in group if d["name"].startswith("iPad") and d["isAvailable"]]
if not ipads:
    sys.exit("未找到可用的 iPad 模拟器。")
ipads.sort(key=lambda d: (
    "iPad Pro 11" in d["name"] and "4th generation" in d["name"],
    "iPad Pro 11" in d["name"],
    "iPad Pro 13" in d["name"],
    "iPad mini" not in d["name"]
), reverse=True)
print(ipads[0]["name"], file=sys.stderr)
print(ipads[0]["udid"])
')"

npm ci
VITE_STATIC_SITE=1 npm run build

# Bind only the freshly built static directory, using an ephemeral port.
python3 - "$work/origin.txt" >"$artifacts/http.log" 2>&1 <<'PY' &
import http.server, pathlib, sys
from functools import partial

class LocalHandler(http.server.SimpleHTTPRequestHandler):
    # Isolate simulator WebKit startup from the app's first uncached request.
    # These two tiny responses exist only in this private test server.
    def do_GET(self):
        if self.path == "/__webkit.html":
            kind, body = "text/html", b'<!doctype html><script src="/__webkit.js"></script>'
        elif self.path == "/__webkit.js":
            kind, body = "text/javascript", b'document.title = "WebKit ready";'
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Content-Security-Policy", "default-src 'self' data: blob: 'unsafe-inline'; connect-src 'self'")
        super().end_headers()

with http.server.ThreadingHTTPServer(("127.0.0.1", 0), partial(LocalHandler, directory="dist")) as server:
    pathlib.Path(sys.argv[1]).write_text(f"http://localhost:{server.server_port}/")
    server.serve_forever()
PY
server=$!
for attempt in {1..50}; do
  if [[ -s "$work/origin.txt" ]]; then break; fi
  kill -0 "$server"
  sleep 0.1
done
curl --fail --silent --show-error "$(cat "$work/origin.txt")" >/dev/null
cp ios/QinbanTests/iPadLayoutTests.swift "$work/"
cd "$work"

# A blank UIKit test host keeps production startup, credentials and StoreKit
# out of the simulator. Neither the host nor this spec enters Qinban.xcodeproj.
cat >Host.swift <<'SWIFT'
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}
SWIFT
cat >project.yml <<'YAML'
name: Layout
options:
  deploymentTarget:
    iOS: "16.0"
settings:
  base:
    TARGETED_DEVICE_FAMILY: "2"
    SWIFT_VERSION: "5.0"
targets:
  LayoutHost:
    type: application
    platform: iOS
    sources: [Host.swift]
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: com.example.qinban.layout
    info:
      path: Info.plist
      properties:
        NSAppTransportSecurity:
          NSAllowsLocalNetworking: true
        UILaunchScreen: {}
        UIRequiresFullScreen: true
        UISupportedInterfaceOrientations:
          - UIInterfaceOrientationPortrait
          - UIInterfaceOrientationPortraitUpsideDown
          - UIInterfaceOrientationLandscapeLeft
          - UIInterfaceOrientationLandscapeRight
        UIApplicationSceneManifest:
          UIApplicationSupportsMultipleScenes: false
          UISceneConfigurations:
            UIWindowSceneSessionRoleApplication:
              - UISceneDelegateClassName: LayoutHost.SceneDelegate
  LayoutTests:
    type: bundle.unit-test
    platform: iOS
    sources:
      - iPadLayoutTests.swift
      - path: origin.txt
        buildPhase: resources
    dependencies:
      - target: LayoutHost
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: com.example.qinban.layout.tests
        GENERATE_INFOPLIST_FILE: "YES"
        SWIFT_ACTIVE_COMPILATION_CONDITIONS: IPAD_LAYOUT_TESTS
schemes:
  Layout:
    build:
      targets:
        LayoutHost: all
        LayoutTests: [test]
    test:
      targets: [LayoutTests]
YAML
xcodegen generate
status=0
xcodebuild test -project Layout.xcodeproj -scheme Layout \
  -destination "platform=iOS Simulator,id=$device" \
  -parallel-testing-enabled NO -derivedDataPath DerivedData \
  -resultBundlePath Layout.xcresult CODE_SIGNING_ALLOWED=NO \
  2>&1 | tee "$artifacts/test.log" || status=$?
if [[ -d Layout.xcresult ]]; then
  xcrun xcresulttool export attachments --path Layout.xcresult \
    --output-path "$artifacts/attachments" || status=1
fi
exit "$status"
