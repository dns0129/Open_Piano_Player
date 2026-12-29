import XCTest

final class FirstUseTests: XCTestCase {
    private let app = XCUIApplication()
    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = element(id)
        XCTAssertTrue(button.waitForExistence(timeout: 7), "Missing \(id)", file: file, line: line)
        button.tap()
    }

    private func capture(_ title: String) {
        Thread.sleep(forTimeInterval: 0.55)
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = title
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }

    func testFirstRun() {
        continueAfterFailure = false
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        let tablet = app.windows.firstMatch.frame.width > 690
        if tablet { XCUIDevice.shared.orientation = .landscapeLeft }
        XCTAssertTrue(element("account.password").waitForExistence(timeout: 8))
        capture("01-login")
        XCTAssertTrue(app.webViews.count == 0)
        tap("welcome.listen")
        tap("account.register")
        capture("02-signup")
        tap("account.continue")
        XCTAssertTrue(element("account.error").waitForExistence(timeout: 6))
        capture("03-service")
        tap("account.signin")
        tap("account.method")
        capture("04-code")
        tap("account.method")
        tap("account.offline")
        // The time from locating a button to synthesizing its tap can exceed
        // one entire slide on a busy simulator. Pin the page using the actual
        // progress control, then test hands-off paging separately on replay.
        tap("tour.step.0")
        tap("interest.intermediate-beethoven-woo59")
        XCTAssertTrue(element("listen.intermediate-beethoven-woo59").waitForExistence(timeout: 10))
        capture("05-interest")
        tap("tour.next")
        tap("tour.example")
        capture("06-search")
        tap("listen.intermediate-beethoven-woo59")
        capture("07-preview")
        tap("tour.next")
        tap("key.72")
        tap("player.slow")
        tap("player.loop")
        tap("player.play")
        capture("08-keys")
        XCTAssertTrue(app.staticTexts["54 BPM"].waitForExistence(timeout: 4))
        if tablet {
            XCUIDevice.shared.orientation = .portrait
            capture("09-tablet")
        }
        tap("tour.next")
        capture("10-library")
        tap("library.feature")
        tap("player.play")
        capture("11-practice")
        tap("practice.close")
        tap("library.replay")
        XCTAssertTrue(element("tour.query").waitForExistence(timeout: 19), "Automatic paging stalled")
        capture("14-auto-search")
        tap("tour.step.0")
        XCTAssertTrue(element("interest.intermediate-beethoven-woo59").waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.65)
        let lake = app.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.28))
        lake.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.28)))
        XCTAssertTrue(element("tour.query").waitForExistence(timeout: 6))
        tap("tour.query")
        element("tour.query").typeText("Elise")
        capture("12-keyboard")
        tap("tour.skip")
        XCTAssertTrue(element("library.account").waitForExistence(timeout: 6))
        app.terminate()
        app.launch()
        tap("account.offline")
        XCTAssertTrue(element("library.feature").waitForExistence(timeout: 6))
        XCTAssertFalse(element("tour.next").exists)
        capture("13-returning")
    }
}
