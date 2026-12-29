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
        // A narrow Split View column is taller than wide on a landscape iPad.
        try await rotate(scene, landscape: width > height || width == 500)
        let frame = CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height))
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: frame, configuration: configuration)
        window.addSubview(view)
        defer {
            view.stopLoading()
            view.removeFromSuperview()
        }
        try await exercise(view, scene: scene, frame: frame, size: "\(width)x\(height)")
    }

    @MainActor
    private func rotate(_ scene: UIWindowScene, landscape: Bool) async throws {
        for _ in 0..<3 {
            if scene.interfaceOrientation.isLandscape == landscape { break }
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: landscape ? .landscapeRight : .portrait))
            let deadline = Date().addingTimeInterval(10)
            while scene.interfaceOrientation.isLandscape != landscape && Date() < deadline {
                try await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        XCTAssertEqual(scene.interfaceOrientation.isLandscape, landscape)
        let bounds=scene.coordinateSpace.bounds
        XCTAssertEqual(bounds.width > bounds.height, landscape)
    }

    @MainActor
    private func exercise(_ view: WKWebView, scene: UIWindowScene, frame: CGRect, size: String) async throws {
        let resource = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "origin", withExtension: "txt"))
        let origin = try XCTUnwrap(URL(string: try String(contentsOf: resource, encoding: .utf8)))
        XCTAssertEqual(origin.host, "localhost")
        print("iPad \(size) · simulator window \(scene.coordinateSpace.bounds)")

        // WebKit's first network process can spend over 25s fetching simulator
        // privacy lists. Time the isolated loopback probe separately, without
        // requesting any app asset or changing the page readiness deadline.
        let startup = Date()
        view.load(URLRequest(url: origin.appendingPathComponent("__webkit.html")))
        while (view.isLoading || view.title != "WebKit ready") && Date().timeIntervalSince(startup) < 90 {
            try await Task.sleep(nanoseconds: 150_000_000)
        }
        print("WebKit startup \(size) \(Date().timeIntervalSince(startup)) seconds")
        guard !view.isLoading && view.title == "WebKit ready" else {
            XCTFail("Simulator WebKit could not load the isolated probe at \(size)")
            return
        }
        let started = Date()
        view.load(URLRequest(url: origin))
        try await inspect(view, name: "\(size)-home", required: ".discover-brand, .discover-search, .discover-tools a[href*='view=audio'], .discover-open[data-go='intermediate-beethoven-woo59'], .discover-cover")
        print("First home inspection \(size) \(Date().timeIntervalSince(started)) seconds")
        // Resource timing alone cannot tell whether WebKit could decode the
        // CSS background. Check the existing images after the first snapshot.
        let decoded = try await view.callAsyncJavaScript("""
            const resources = performance.getEntriesByType('resource');
            const images = await Promise.all(['lake-piano.webp', 'score-covers.webp'].map(async file => {
              const src = resources.find(entry => entry.name.endsWith('/' + file))?.name;
              if (!src || new URL(src).origin !== location.origin) return false;
              const img = new Image();
              img.src = src;
              await img.decode();
              return img.naturalWidth > 0 && img.naturalHeight > 0;
            }));
            return images.every(Boolean);
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(decoded as? Bool, true, "\(size) home artwork")
        if size == "500x834" {
            // Resize the same landscape web view. An offscreen link can still
            // pass a DOM click, so check the real hit target above navigation.
            for (width, height) in [(700, 500), (600, 540), (500, 834)] {
                let label = "\(width)x\(height)"
                view.frame = CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height))
                try await inspect(view, name: "\(label)-resize", required: ".discover-brand, .discover-row, .discover-open, .discover-nav")
                let reachable = try await view.evaluateJavaScript("""
                    (() => {
                      const song = document.querySelector('.discover-open');
                      const row = song.closest('.discover-row').getBoundingClientRect();
                      const link = song.getBoundingClientRect();
                      const nav = document.querySelector('.discover-nav').getBoundingClientRect();
                      const hit = document.elementFromPoint(link.x + link.width / 2, link.y + link.height / 2);
                      return row.bottom <= nav.top + 1 && song.contains(hit);
                    })()
                    """)
                XCTAssertEqual(reachable as? Bool, true, "\(label) first song")
            }
        }
        let audio = try await view.evaluateJavaScript("document.querySelector('.discover-tools a[href*=\"view=audio\"]').href")
        let audioURL = try XCTUnwrap(URL(string: try XCTUnwrap(audio as? String)))
        XCTAssertEqual(audioURL.host, origin.host)
        XCTAssertEqual(audioURL.port, origin.port)

        let opened = try await view.evaluateJavaScript("""
            (() => {
              document.querySelector('[data-notation="staff"]').click();
              const song = document.querySelector('.discover-open[data-go="intermediate-beethoven-woo59"]');
              if (!song || new URL(song.href).origin !== location.origin) return false;
              song.click();
              return true;
            })()
            """)
        XCTAssertEqual(opened as? Bool, true)
        try await inspect(view, name: "\(size)-staff", required: ".notation-root[data-mode=staff] .notation-system svg, .play-button")
        if size == "834x1194" {
            try await verifyRotation(view, scene: scene, frame: frame, mode: "staff")
            _ = try await view.evaluateJavaScript("""
                (() => {
                  const seek = document.getElementById('seek');
                  seek.value = '0';
                  seek.dispatchEvent(new Event('input', { bubbles: true }));
                })()
                """)
        }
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

        if size == "834x1194" {
            try await verifyRotation(view, scene: scene, frame: frame, mode: "numbered")
        }

        let library = try XCTUnwrap(URL(string: "?view=library", relativeTo: origin))
        view.load(URLRequest(url: library))
        try await inspect(view, name: "\(size)-library", required: ".device-header, .device-header [data-nav=search], #library-query")

        view.load(URLRequest(url: audioURL))
        try await inspect(view, name: "\(size)-audio", required: "#transcribe-heading, #choose-audio")
    }

    @MainActor
    private func verifyRotation(_ view: WKWebView, scene: UIWindowScene, frame: CGRect, mode: String) async throws {
        let progress = try await view.evaluateJavaScript("""
            (() => {
              const seek = document.getElementById('seek');
              seek.value = String(Number(seek.max)*0.47);
              seek.dispatchEvent(new Event('input', { bubbles:true }));
              return seek.value;
            })()
            """)
        let original = try XCTUnwrap(progress as? String)
        XCTAssertGreaterThan(Double(original) ?? 0, 0)
        try await Task.sleep(nanoseconds: 850_000_000)
        let bar = try await view.evaluateJavaScript("document.querySelector('.notation-measure.is-current').dataset.measure")
        let active = try XCTUnwrap(bar as? String)
        let index = try XCTUnwrap(Int(active))
        XCTAssertGreaterThanOrEqual(index, 16, "\(mode) seek must move beyond the first page")
        let firstMeasure = index / 16 * 16 + 1
        let required = ".notation-root[data-mode=\(mode)] .notation-measure.is-current .notation-measure-shade, #play, #seek"
        try await inspect(view, name: "834x1194-\(mode)-seek", required: required, firstMeasure: firstMeasure)
        for landscape in [true, false] {
            try await rotate(scene, landscape: landscape)
            view.frame = landscape ? CGRect(x: 0, y: 0, width: frame.height, height: frame.width) : frame
            let label = landscape ? "1194x834" : "834x1194"
            try await inspect(view, name: "\(label)-\(mode)-resume", required: required, firstMeasure: firstMeasure)
            let position = try await view.evaluateJavaScript("document.getElementById('seek').value")
            let selected = try await view.evaluateJavaScript("document.querySelector('.notation-measure.is-current').dataset.measure")
            XCTAssertEqual(position as? String, original)
            XCTAssertEqual(selected as? String, active)
        }
    }

    @MainActor
    private func inspect(_ view: WKWebView, name: String, required: String, firstMeasure: Int = 1) async throws {
        let script = """
            (() => {
              const root = document.documentElement;
              const items = '\(required.replacingOccurrences(of: "'", with: "\\'"))'.split(', ');
              const bounds = items.map(selector => {
                const node = document.querySelector(selector);
                const rect = node?.getBoundingClientRect();
                return rect ? [rect.x, rect.y, rect.width, rect.height] : null;
              });
              const covers = [...document.querySelectorAll('.discover-row .discover-cover img')];
              const artLoaded = !items.includes('.discover-brand') || (covers.length>=10 &&
                covers.every(img => img.complete && img.naturalWidth>0) && ['lake-piano.webp','score-covers.webp'].every(file =>
                performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/'+file) && entry.responseEnd > 0)
              ));
              const score = items[0].includes('notation-root');
              const paperNode = document.getElementById('notation');
              const paper = paperNode?.getBoundingClientRect();
              const viewport = visualViewport;
              const tolerance = 1;
              const clip = paper && {
                left: Math.max(paper.left + paperNode.clientLeft, viewport.offsetLeft),
                top: Math.max(paper.top + paperNode.clientTop, viewport.offsetTop),
                right: Math.min(paper.left + paperNode.clientLeft + paperNode.clientWidth, viewport.offsetLeft + viewport.width),
                bottom: Math.min(paper.top + paperNode.clientTop + paperNode.clientHeight, viewport.offsetTop + viewport.height)
              };
              const fits = box => box && box.width > 0 && box.height > 0
                && box.left >= clip.left - tolerance && box.right <= clip.right + tolerance
                && box.top >= clip.top - tolerance && box.bottom <= clip.bottom + tolerance;
              const noHorizontalScroll = node => !node || (Math.abs(node.scrollLeft) <= tolerance
                && node.scrollWidth <= node.clientWidth + tolerance);
              const rows = [];
              const systems = clip ? document.querySelectorAll('#notation .notation-system') : [];
              for (const row of systems) {
                const box = row.getBoundingClientRect();
                if (box.bottom <= clip.top + tolerance || box.top >= clip.bottom - tolerance) continue;
                const svg = row.querySelector('svg');
                const measures = [...row.querySelectorAll('.notation-measure[data-measure]')];
                const complete = fits(box) && fits(svg?.getBoundingClientRect())
                  && measures.every(bar => fits(bar.getBoundingClientRect()));
                rows.push({
                  numbers: measures.map(bar => Number(bar.dataset.measure) + 1),
                  complete, top: box.top, bottom: box.bottom,
                  noScroll: noHorizontalScroll(row.closest('.notation-row'))
                });
              }
              const completeRows = rows.filter(row => row.complete).length;
              const measureNumbers = rows.flatMap(row => row.numbers);
              const zoom = document.querySelector('[data-zoom-value]')?.textContent.trim();
              const pageReady = zoom === '100%' && rows.length === 4 && completeRows === 4
                && rows.every(row => row.numbers.length === 4 && row.noScroll)
                && measureNumbers.every((number, index) => number === \(firstMeasure) + index)
                && noHorizontalScroll(paperNode) && !!document.querySelector('#notation .notation-hit');
              const ready = innerWidth === \(Int(view.bounds.width)) && innerHeight === \(Int(view.bounds.height))
                && document.readyState === 'complete' && document.fonts.status === 'loaded' && artLoaded
                && (!items.includes('#seek') || (!!paper && !!bounds[0] && bounds[0][1] >= paper.top - 1
                  && bounds[0][1] + bounds[0][3] <= paper.bottom + 1))
                && bounds.every(rect => rect && rect[2] > 0 && rect[3] > 0)
                && (!score || pageReady);
              return JSON.stringify({
                ready, artLoaded, visibleRows: rows.length, completeRows, measureNumbers, rows, zoom, clip,
                expectedFirstMeasure: score ? \(firstMeasure) : undefined,
                paperWidth: paperNode?.clientWidth, paperScrollWidth: paperNode?.scrollWidth,
                width: innerWidth, height: innerHeight, scrollWidth: root.scrollWidth,
                visualWidth: visualViewport.width, visualHeight: visualViewport.height,
                selectors: items, bounds, path: location.pathname + location.search,
                alert: document.querySelector('[role=alert], .empty-state')?.textContent?.slice(0, 120)
              });
            })()
            """
        let deadline = Date().addingTimeInterval(25)
        var report = ""
        var metrics: [String: Any] = [:]
        var settled = false
        while Date() < deadline {
            try await Task.sleep(nanoseconds: 150_000_000)
            if view.isLoading { continue }
            let result = try await view.evaluateJavaScript(script)
            let current = try XCTUnwrap(result as? String)
            metrics = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(current.utf8)) as? [String: Any])
            if current == report && metrics["ready"] as? Bool == true {
                settled = true
                break
            }
            report = current
        }
        print("iPad \(name) \(report)")
        let attachment = XCTAttachment(image: try await view.takeSnapshot(configuration: nil))
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard settled else {
            throw NSError(domain: "iPadLayoutTests", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "\(name) did not settle within 25s, loading=\(view.isLoading), progress=\(view.estimatedProgress), last measurement=\(report)"
            ])
        }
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
            XCTAssertGreaterThanOrEqual(rect[1], -1, "\(name) \(rect)")
            XCTAssertLessThanOrEqual(rect[1] + rect[3], height + 1, "\(name) \(rect)")
        }
    }
}
#endif
