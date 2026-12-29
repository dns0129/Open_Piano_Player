import XCTest

final class RecordingStudioTests: XCTestCase {
    private let app = XCUIApplication()
    private var window: CGRect { app.windows.firstMatch.frame }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func query(_ prefix: String) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
    }

    private func waitFor(_ message: String, file: StaticString = #filePath, line: UInt = #line,
                         condition: @escaping () -> Bool) {
        if condition() { return }
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: app)
        XCTAssertEqual(XCTWaiter().wait(for: [expectation], timeout: 20), .completed, message, file: file, line: line)
    }

    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let control = element(id)
        waitFor("Missing \(id)", file: file, line: line) { control.exists && control.isHittable }
        control.tap()
    }

    private func capture(_ title: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "recording-" + title
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func checkScore(_ style: String) {
        waitFor("Expected two bars in \(style)") {
            self.element("recordings." + style).isSelected &&
            self.query("practice.bar.").count == 2 && self.element("practice.bar.2").isHittable
        }
        let bounds = window.insetBy(dx: -1, dy: -1)
        for id in ["recordings.save", "recordings.piano", "recordings.edit", "practice.bar.1", "practice.bar.2"] {
            let node = element(id)
            XCTAssertTrue(node.isHittable && !node.frame.isEmpty && bounds.contains(node.frame), id)
        }
        let label = element("recordings.summary").label
        XCTAssertTrue(label.contains("96") && label.contains("10"), label)
        XCTAssertEqual(app.webViews.count, 0)
    }

    func testRecordings() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        defer { XCUIDevice.shared.orientation = .portrait }
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        tap("account.offline")
        waitFor("Offline profile") { self.element("tour.skip").exists || self.element("library.transcribe").exists }
        if element("tour.skip").exists { tap("tour.skip") }
        XCTAssertTrue(element("library.transcribe").waitForExistence(timeout: 10))
        capture("00-library")
        tap("library.transcribe")
        waitFor("Audio importer") { self.element("recordings.import").isHittable }
        capture("01-studio")
        tap("recordings.example")
        waitFor("Prepare example") { self.element("recordings.generate").isHittable }
        capture("02-setup")
        tap("recordings.generate")
        XCTAssertTrue(element("recordings.numbered").waitForExistence(timeout: 45))
        if !element("recordings.numbered").isSelected { tap("recordings.numbered") }
        checkScore("numbered")
        capture("03-numbered")
        tap("recordings.staff")
        checkScore("staff")
        capture("04-staff")
        tap("recordings.edit")
        XCTAssertTrue(element("recordings.pitch").waitForExistence(timeout: 10))
        let pitch = element("recordings.pitch").label
        tap("recordings.raise")
        waitFor("Pitch change") { self.element("recordings.pitch").label != pitch }
        capture("05-correction")
        tap("recordings.confirmNote")
        waitFor("Undo enabled") { self.element("recordings.undo").isEnabled && self.element("recordings.undo").isHittable }
        tap("recordings.undo")
        waitFor("Undo finished") { self.element("recordings.piano").isHittable && !self.element("recordings.undo").isEnabled }
        tap("recordings.original")
        waitFor("Original starts") { self.element("recordings.original").label == "暂停原声" }
        tap("recordings.piano")
        waitFor("Piano replaces the original") {
            self.element("recordings.original").label == "试听原声" && self.element("recordings.piano").label == "暂停乐谱"
        }
        tap("recordings.piano")
        tap("recordings.save")
        let save = app.alerts.buttons["保存"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        save.tap()
        waitFor("Saved locally") { self.element("recordings.save").label == "已保存" }
        tap("recordings.back")
        let row = query("recordings.open.").firstMatch
        waitFor("Saved work in the list") { row.exists && row.isHittable }
        capture("06-saved")
        row.tap()
        checkScore("staff")
        XCTAssertFalse(element("recordings.original").exists)
        XCUIDevice.shared.orientation = .landscapeLeft
        waitFor("Landscape") { self.window.width > self.window.height }
        checkScore("staff")
        capture("07-reopened")
        tap("recordings.back")
        waitFor("Saved work visible") { row.exists && row.isHittable }
        tap("recordings.back")
        XCTAssertTrue(element("library.query").waitForExistence(timeout: 10))
    }
}
