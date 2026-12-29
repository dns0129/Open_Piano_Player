import XCTest

final class ScoreReadingTests: XCTestCase {
    private let app = XCUIApplication()
    private var window: CGRect { app.windows.firstMatch.frame }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func elements(prefix: String) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
    }

    private func waitUntil(_ message: String, file: StaticString = #filePath, line: UInt = #line,
                           _ ready: @escaping () -> Bool) {
        if ready() { return }
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in ready() }, object: app)
        XCTAssertEqual(XCTWaiter().wait(for: [expectation], timeout: 8), .completed, message, file: file, line: line)
    }

    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let control = element(id)
        waitUntil("Cannot tap \(id)", file: file, line: line) { control.exists && control.isHittable }
        control.tap()
    }

    private func capture(_ title: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = title
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func openScore() {
        tap("account.offline")
        let skip = element("tour.skip")
        let search = element("library.query")
        waitUntil("Expected the tutorial or the library") { skip.exists || search.exists }
        let firstRun = skip.exists
        if firstRun { tap("tour.skip") }
        XCTAssertTrue(search.waitForExistence(timeout: 8))
        capture("reader-00-library")
        tap("library.query")
        search.typeText("Elise")
        XCTAssertTrue(app.staticTexts["搜索结果"].waitForExistence(timeout: 6))
        tap("library.listen.intermediate-beethoven-woo59")
        let preview = element("library.preview.play")
        waitUntil("Expected the preview transport") { preview.exists && preview.label == "暂停试听" }
        tap("library.preview.play")
        waitUntil("Expected a paused preview") { preview.label == "继续试听" }
        capture("reader-00-preview")
        tap("piece.intermediate-beethoven-woo59")
        let numbers = element("practice.numbered")
        XCTAssertTrue(numbers.waitForExistence(timeout: 8))
        if firstRun { checkMode("numbered") }
        else if !numbers.isSelected { tap("practice.numbered") }
        XCTAssertTrue(element("practice.page").waitForExistence(timeout: 8))
        XCTAssertEqual(app.webViews.count, 0)
        // The offline profile may remember a position from a previous run.
        if element("practice.playhead").value as? String != "1" { tap("practice.rewind") }
        checkPlayhead(1)
    }

    private func checkMode(_ name: String) {
        let mode = element("practice." + name)
        waitUntil("Expected the \(name) mode") { mode.isSelected }
    }

    private func checkPlayhead(_ bar: Int, file: StaticString = #filePath, line: UInt = #line) {
        let position = element("practice.playhead")
        waitUntil("Expected playback at bar \(bar)", file: file, line: line) {
            position.value as? String == String(bar)
        }
    }

    private func checkPage(_ page: Int, rows: Int, columns: Int, file: StaticString = #filePath, line: UInt = #line) {
        let count = rows * columns
        let first = (page - 1) * count + 1
        let indicator = element("practice.page")
        let value = "\(page)/\((105 + count - 1) / count)"
        let bars = elements(prefix: "practice.bar.")
        let last = element("practice.bar.\(first + count - 1)")
        waitUntil("Expected page \(value) with \(count) bars", file: file, line: line) {
            indicator.value as? String == value && bars.count == count && last.isHittable
        }

        let bounds = window.insetBy(dx: -1, dy: -1)
        // Read one consistent snapshot, especially during rotation. Individual
        // queries can see different transition frames on a busy simulator.
        var located = [String: CGRect]()
        func collect(_ node: XCUIElementSnapshot) {
            if node.identifier.hasPrefix("practice.bar.") { located[node.identifier] = node.frame }
            for child in node.children { collect(child) }
        }
        guard let tree = try? app.snapshot() else { XCTFail("Cannot inspect score"); return }
        collect(tree)
        XCTAssertEqual(located.count, count)
        var frames: [CGRect] = []
        for index in 0..<count {
            let identifier = "practice.bar.\(first + index)"
            guard let frame = located[identifier] else { XCTFail("Missing \(identifier)"); return }
            XCTAssertTrue(!frame.isEmpty && bounds.contains(frame),
                          "\(identifier) outside \(bounds): \(frame)", file: file, line: line)
            if index % columns > 0 {
                let left = frames[index - 1]
                XCTAssertLessThanOrEqual(left.maxX, frame.minX + 1, "Overlapping columns", file: file, line: line)
                XCTAssertEqual(left.midY, frame.midY, accuracy: 2, "Uneven row", file: file, line: line)
            }
            if index >= columns {
                let above = frames[index - columns]
                XCTAssertLessThanOrEqual(above.maxY, frame.minY + 1, "Overlapping rows", file: file, line: line)
                // Weak pickups and crowded measures intentionally use different widths.
                if index % columns == columns - 1 {
                    XCTAssertEqual(above.maxX, frame.maxX, accuracy: 12, "Unfilled row", file: file, line: line)
                }
            }
            frames.append(frame)
        }
    }

    private func rotateToLandscape() {
        XCUIDevice.shared.orientation = .landscapeLeft
        waitUntil("Window did not rotate") { self.window.width > self.window.height }
    }

    private func checkKeyboard() {
        let keys = elements(prefix: "key.")
        waitUntil("Expected one complete octave") { keys.count == 13 && self.element("key.84").isHittable }
        let bounds = window.insetBy(dx: -1, dy: -1)
        for pitch in [72, 73, 84] {
            let key = element("key.\(pitch)")
            XCTAssertTrue(key.isHittable && !key.frame.isEmpty && bounds.contains(key.frame), "Key \(pitch)")
        }
    }

    func testReader() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        defer { XCUIDevice.shared.orientation = .portrait }
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        openScore()
        let tablet = min(window.width, window.height) > 690
        let columns = tablet ? 4 : 2
        checkMode("numbered")
        XCTAssertEqual(elements(prefix: "key.").count, 0)
        checkPage(1, rows: 4, columns: columns)
        capture("reader-01-numbered-portrait")
        tap("practice.staff")
        checkMode("staff")
        checkPage(1, rows: 4, columns: columns)
        capture("reader-02-staff-portrait")

        if tablet {
            tap("practice.next")
            checkPage(2, rows: 4, columns: 4)
            checkPlayhead(1)
            capture("reader-03-staff-page-2")
            rotateToLandscape()
            checkPage(2, rows: 4, columns: 4)
            checkPlayhead(1)
            capture("reader-04-staff-landscape")
            tap("practice.keys")
            checkKeyboard()
            checkPage(2, rows: 4, columns: 4)
            capture("reader-05-staff-with-keys")
            tap("practice.keys")
            waitUntil("Keyboard did not close") { self.elements(prefix: "key.").count == 0 }
            tap("practice.numbered")
            checkMode("numbered")
            checkPage(2, rows: 4, columns: 4)
            capture("reader-06-numbered-page-2")
            tap("practice.bar.17")
            checkPlayhead(17)
            tap("practice.previous")
            checkPage(1, rows: 4, columns: 4)
            checkPlayhead(17)
            tap("practice.next")
            checkPage(2, rows: 4, columns: 4)
            checkPlayhead(17)
            tap("player.play")
            let position = element("practice.playhead")
            waitUntil("Playback did not advance beyond bar 17") {
                (Int(position.value as? String ?? "") ?? 0) > 17
            }
            tap("player.play")
            let play = element("player.play")
            waitUntil("Playback did not pause") { play.label == "播放" }
        } else {
            rotateToLandscape()
            checkPage(1, rows: 2, columns: 4)
            capture("reader-03-staff-landscape")
            tap("practice.bar.5")
            checkPlayhead(5)
        }

        tap("practice.rewind")
        checkPlayhead(1)
        checkPage(1, rows: tablet ? 4 : 2, columns: 4)
        tap("practice.roll")
        checkMode("roll")
        let roll = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "钢琴卷帘谱")).firstMatch
        XCTAssertTrue(roll.waitForExistence(timeout: 6))
        XCTAssertTrue(!roll.frame.isEmpty && window.insetBy(dx: -1, dy: -1).contains(roll.frame))
        XCTAssertEqual(elements(prefix: "practice.bar.").count, 0)
        capture("reader-07-roll")
        tap("practice.close")
        XCTAssertTrue(element("library.query").waitForExistence(timeout: 6))
    }
}
