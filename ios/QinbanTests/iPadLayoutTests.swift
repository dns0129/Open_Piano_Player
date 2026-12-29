#if os(iOS) && targetEnvironment(simulator) && IPAD_LAYOUT_TESTS
import UIKit
import WebKit
import XCTest

final class iPadLayoutTests: XCTestCase {
    @MainActor
    func testPortrait() async throws {
        try await verify(width: 834, height: 1194)
    }

    @MainActor
    func testLandscape() async throws {
        try await verify(width: 1194, height: 834)
    }

    @MainActor
    func testNarrowWindow() async throws {
        try await verify(width: 500, height: 834)
    }

    @MainActor
    private func verify(width: Int, height: Int) async throws {
        XCTAssertEqual(UIDevice.current.userInterfaceIdiom, .pad)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = try XCTUnwrap(scene.windows.first(where: { $0.isKeyWindow }))
        let landscape = width > height
        if scene.interfaceOrientation.isLandscape != landscape {
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: landscape ? .landscapeRight : .portrait))
            let deadline = Date().addingTimeInterval(8)
            while scene.interfaceOrientation.isLandscape != landscape && Date() < deadline {
                try await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        XCTAssertEqual(scene.interfaceOrientation.isLandscape, landscape)
        let frame = CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height))
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: frame, configuration: configuration)
        window.addSubview(view)
        defer {
            view.stopLoading()
            view.removeFromSuperview()
        }
        let resource = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "origin", withExtension: "txt"))
        let origin = try XCTUnwrap(URL(string: try String(contentsOf: resource, encoding: .utf8)))
        XCTAssertEqual(origin.host, "localhost")
        let size = "\(width)x\(height)"
        print("iPad \(size) · simulator window \(window.bounds)")

        view.load(URLRequest(url: origin))
        try await inspect(view, name: "\(size)-home", required: ".discover-brand, .discover-search, .discover-tools a[href*='view=audio']")
        let audio = try await view.evaluateJavaScript("document.querySelector('.discover-tools a[href*=\"view=audio\"]').href")
        let audioURL = try XCTUnwrap(URL(string: try XCTUnwrap(audio as? String)))
        XCTAssertEqual(audioURL.host, origin.host)
        XCTAssertEqual(audioURL.port, origin.port)

        let practice = try XCTUnwrap(URL(string: "?score=qinban-practice-demo&mode=staff", relativeTo: origin))
        view.load(URLRequest(url: practice))
        try await inspect(view, name: "\(size)-staff", required: ".notation-root[data-mode=staff] .notation-system svg, .play-button")
        let switched = try await view.evaluateJavaScript("""
            (() => {
              const button = document.querySelector('.notation-switch [data-mode=numbered]');
              const picker = document.querySelector('.notation-switch select');
              if (button?.offsetWidth) button.click();
              else if (picker?.offsetWidth) {
                picker.value = 'numbered';
                picker.dispatchEvent(new Event('change', { bubbles: true }));
              } else return false;
              return true;
            })()
            """)
        XCTAssertEqual(switched as? Bool, true)
        try await inspect(view, name: "\(size)-numbered", required: ".notation-root[data-mode=numbered] .notation-system svg, .play-button")

        view.load(URLRequest(url: audioURL))
        try await inspect(view, name: "\(size)-audio", required: "#transcribe-heading, #choose-audio")
    }

    @MainActor
    private func inspect(_ view: WKWebView, name: String, required: String) async throws {
        let script = """
            (() => {
              const root = document.documentElement;
              const items = '\(required.replacingOccurrences(of: "'", with: "\\'"))'.split(', ');
              const bounds = items.map(selector => {
                const node = document.querySelector(selector);
                const rect = node?.getBoundingClientRect();
                return rect ? [rect.x, rect.y, rect.width, rect.height] : null;
              });
              const ready = document.readyState === 'complete' && document.fonts.status === 'loaded'
                && bounds.every(rect => rect && rect[2] > 0 && rect[3] > 0)
                && (!items[0].includes('notation-root') || !!document.querySelector('.notation-hit'));
              return JSON.stringify({
                ready, width: innerWidth, height: innerHeight, scrollWidth: root.scrollWidth,
                visualWidth: visualViewport.width, visualHeight: visualViewport.height,
                selectors: items, bounds, path: location.pathname + location.search,
                alert: document.querySelector('[role=alert], .empty-state')?.textContent?.slice(0, 120)
              });
            })()
            """
        let deadline = Date().addingTimeInterval(25)
        var report = ""
        var metrics: [String: Any] = [:]
        while Date() < deadline {
            try await Task.sleep(nanoseconds: 150_000_000)
            if view.isLoading { continue }
            let result = try await view.evaluateJavaScript(script)
            let current = try XCTUnwrap(result as? String)
            metrics = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(current.utf8)) as? [String: Any])
            if current == report && metrics["ready"] as? Bool == true { break }
            report = current
        }
        print("iPad \(name) \(report)")
        let attachment = XCTAttachment(image: try await view.takeSnapshot(configuration: nil))
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertEqual(metrics["ready"] as? Bool, true, "\(name) \(report)")
        let width = Double(view.bounds.width)
        let height = Double(view.bounds.height)
        for key in ["width", "visualWidth"] {
            XCTAssertEqual(try XCTUnwrap(metrics[key] as? Double), width, accuracy: 1, "\(name) \(key)")
        }
        for key in ["height", "visualHeight"] {
            XCTAssertEqual(try XCTUnwrap(metrics[key] as? Double), height, accuracy: 1, "\(name) \(key)")
        }
        XCTAssertLessThanOrEqual(try XCTUnwrap(metrics["scrollWidth"] as? Double), width + 1, name)
        for rect in try XCTUnwrap(metrics["bounds"] as? [[Double]]) {
            XCTAssertGreaterThanOrEqual(rect[0], -1, "\(name) \(rect)")
            XCTAssertLessThanOrEqual(rect[0] + rect[2], width + 1, "\(name) \(rect)")
            XCTAssertGreaterThan(rect[1] + rect[3], 0, "\(name) \(rect)")
            XCTAssertLessThan(rect[1], height, "\(name) \(rect)")
        }
    }
}
#endif
