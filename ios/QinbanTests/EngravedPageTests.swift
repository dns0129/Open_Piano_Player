import XCTest
import SwiftUI
import UIKit
@testable import Qinban

final class EngravedPageTests: XCTestCase {
    private let tablet = PracticeGrid(tablet: true, landscape: false)
    private func plan(_ name: String) throws -> PracticeNotation {
        try PracticeNotation(XCTUnwrap(NativeLibrary.search(name).first).load())
    }

    private func check(_ notation: PracticeNotation, _ index: Int, style: PracticeStyle,
                       size: CGSize, grid: PracticeGrid, file: StaticString = #filePath, line: UInt = #line) {
        let sheet = EngravedPage(notation: notation, grid: grid, page: index, style: style, size: size)
        let range = grid.range(page: index, count: notation.bars.count)
        XCTAssertEqual(sheet.bars.map(\.index), Array(range), file: file, line: line)
        XCTAssertEqual(sheet.rows.count, (range.count + grid.columns - 1) / grid.columns, file: file, line: line)
        let rightEdges = sheet.rows.filter { $0.bars.count == grid.columns }.compactMap { $0.bars.last?.frame.maxX }
        if let high = rightEdges.max(), let low = rightEdges.min() {
            XCTAssertLessThanOrEqual(high - low, 12, "Unaligned right edges \(rightEdges)", file: file, line: line)
        }
        let paper = CGRect(origin: .zero, size: size)
        for (i, row) in sheet.rows.enumerated() {
            let description = "\(style), page \(index + 1), line \(i + 1), \(size)"
            XCTAssertEqual(row.bars.count, min(grid.columns, range.count - i * grid.columns), description)
            XCTAssertTrue(paper.contains(row.frame), description)
            XCTAssertFalse(row.inkBounds.isEmpty, description)
            XCTAssertTrue(row.frame.insetBy(dx: -0.25, dy: -0.25).contains(row.inkBounds),
                          "\(description) \(row.inkBounds) exceeds \(row.frame)")
            if row.bars.count == grid.columns {
                XCTAssertGreaterThan(row.inkBounds.width / row.frame.width, 0.96, description)
            }
            for bar in row.bars {
                XCTAssertTrue(row.frame.insetBy(dx: -0.25, dy: 0).contains(bar.frame), description)
                XCTAssertFalse(bar.anchors.isEmpty)
                for anchor in bar.anchors {
                    XCTAssertTrue(anchor.x > bar.frame.minX && anchor.x < bar.frame.maxX, description)
                    let point = CGPoint(x: anchor.x, y: bar.frame.midY)
                    XCTAssertEqual(bar.nearest(point), anchor.beat, accuracy: 0.00001)
                    XCTAssertEqual(bar.cursor(anchor.beat), anchor.x, accuracy: 0.1)
                }
            }
        }
    }

    func testActualInkInPortraitKeyboardLandscapeAndCompactSplit() throws {
        XCTAssertTrue(ScoreFace.shared.complete)
        let music = try plan("爱丽丝")
        XCTAssertEqual(music.bars.count, 105)
        for style in [PracticeStyle.staff, .numbered] {
            for (index, size) in [(0, CGSize(width: 790, height: 967)), (1, CGSize(width: 1124, height: 508)),
                                  (1, CGSize(width: 1146, height: 670)),
                                  (4, CGSize(width: 476, height: 276)), (6, CGSize(width: 790, height: 930))] {
                check(music, index, style: style, size: size, grid: tablet)
            }
            check(music, 0, style: style, size: CGSize(width: 366, height: 610),
                  grid: PracticeGrid(tablet: false, landscape: false))
            check(music, 1, style: style, size: CGSize(width: 690, height: 202),
                  grid: PracticeGrid(tablet: false, landscape: true))
            check(try plan("C major practice"), 0, style: style, size: CGSize(width: 778, height: 880), grid: tablet)
            check(try plan("guitar-beginner-first-string"), 0, style: style,
                  size: CGSize(width: 1130, height: 531), grid: tablet)
        }
    }

    func testEveryBundledMeasureAndShortTailStayInOrder() throws {
        XCTAssertEqual(NativeLibrary.items.count, 29)
        for piece in NativeLibrary.items {
            let source = try piece.load()
            let music = PracticeNotation(source)
            XCTAssertEqual(music.bars.map(\.beat), source.measureStarts, piece.id)
            let indices = (0..<tablet.pages(music.bars.count)).flatMap { tablet.range(page: $0, count: music.bars.count) }
            XCTAssertEqual(indices, Array(music.bars.indices), piece.id)
            for bar in music.bars {
                XCTAssertEqual(music.barIndex(at: bar.beat), bar.index, piece.id)
                XCTAssertEqual(bar.voices.count, music.staffCount)
                for voice in bar.voices {
                    XCTAssertNotNil(voice.first)
                    XCTAssertEqual(voice.reduce(0.0) { $0 + $1.duration }, bar.duration, accuracy: 0.00003, piece.id)
                    let written = voice.reduce(0.0) { $0 + $1.printedBeats * $1.timeScale }
                    XCTAssertEqual(written, bar.duration, accuracy: 0.00003, "\(piece.id) bar \(bar.index + 1)")
                }
            }
        }
    }

    func testTappedTripletsResumeAtTheOriginalAttack() throws {
        let source = try XCTUnwrap(NativeLibrary.search("intermediate-beethoven-op49-2-m1").first).load()
        let music = PracticeNotation(source)
        let first = source.notes.filter { $0.hand == "right" && $0.beat >= 2 && $0.beat < 3 }
            .sorted { $0.beat < $1.beat }
        XCTAssertEqual(first.count, 3)
        for style in [PracticeStyle.numbered, .staff] {
            let page = EngravedPage(notation: music, grid: tablet, page: 0, style: style,
                                    size: CGSize(width: 790, height: 967))
            let bar = try XCTUnwrap(page.bars.first)
            for (previous, note) in zip(first, first.dropFirst()) {
                let onset = try XCTUnwrap(bar.anchors.first { abs($0.beat - note.beat) < 0.00001 })
                let position = bar.nearest(CGPoint(x: onset.x, y: bar.frame.midY))
                XCTAssertEqual(position, note.beat, accuracy: 1e-12)
                XCTAssertFalse(previous.isSustaining(at: position))
            }
        }
    }

    func testManualPageAndTransportAreSeparate() throws {
        let music = try plan("爱丽丝")
        let count = music.bars.count
        var reading = ReadingPosition()
        XCTAssertEqual(reading.page(for: 15, count: count, grid: tablet), 0)
        XCTAssertEqual(reading.page(for: 16, count: count, grid: tablet), 1)
        reading.turn(to: 4, count: count, grid: tablet)
        let rotated = PracticeGrid(tablet: true, landscape: true)
        XCTAssertEqual(reading.page(for: 49, count: count, grid: rotated), 4)
        reading.turn(to: 7, count: count, grid: rotated)
        XCTAssertEqual(reading.heldPage, 4)
        reading.follow()
        XCTAssertEqual(reading.page(for: 49, count: count, grid: rotated), 3)
        XCTAssertEqual(tablet.range(page: 6, count: count), 96..<105)
        XCTAssertEqual(music.barIndex(at: .greatestFiniteMagnitude), count - 1)
    }

    func testPriorPracticeProfileDoesNotLosePositionOrFavorites() throws {
        let json = #"{"finished":true,"interest":"钢琴入门","saved":["exercise"],"positions":{"exercise":3.25},"rates":{"exercise":0.75}}"#
        let profile = try JSONDecoder().decode(PracticeProfile.self, from: Data(json.utf8))
        XCTAssertNil(profile.notation)
        XCTAssertEqual(profile.positions["exercise"], 3.25)
        XCTAssertEqual(profile.rates["exercise"], 0.75)
        XCTAssertEqual(profile.saved, ["exercise"])
    }

    @MainActor
    func testListeningInTheLibraryDoesNotReplacePracticeProgress() async throws {
        let journey = FirstJourney(storage: nil)
        journey.enter(offline: true)
        journey.finishTutorial()
        XCTAssertEqual(journey.libraryFeature?.level, "入门")
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(journey.libraryFeature).load().measureStarts.count, 16)
        let target = try XCTUnwrap(NativeLibrary.search("爱丽丝").first)
        let other = try XCTUnwrap(NativeLibrary.search("悲愴").first)
        journey.profile.positions[target.id] = 24.5
        journey.profile.rates[target.id] = 0.75
        journey.profile.recent = other.id
        let initial = journey.profile
        for piece in [target, other, target] {
            let ready = await journey.prepareLibraryPiece(piece, preview: true)
            XCTAssertTrue(ready)
            XCTAssertEqual(journey.player.beat, 0)
            XCTAssertEqual(journey.player.speed, 1)
            XCTAssertNil(journey.player.loop)
            XCTAssertEqual(journey.player.score?.id, piece.id)
            journey.player.seek(to: 4)
            XCTAssertEqual(journey.profile, initial)
            XCTAssertEqual(journey.libraryFeature, other)
        }
        let opened = await journey.prepareLibraryPiece(target, preview: false)
        XCTAssertTrue(opened)
        XCTAssertEqual(journey.player.beat, 24.5)
        XCTAssertEqual(journey.player.speed, 0.75)
        XCTAssertEqual(journey.profile.recent, target.id)
        XCTAssertEqual(journey.libraryFeature, target)
        XCTAssertFalse(journey.player.isPlaying)
        journey.profile.rates[other.id] = 0.75
        let beforeReplay = journey.profile
        let listening = await journey.prepareLibraryPiece(other, preview: true)
        XCTAssertTrue(listening)
        XCTAssertEqual(journey.chosen, target)
        journey.tutorial()
        XCTAssertEqual(journey.player.score?.id, target.id)
        journey.finishTutorial()
        XCTAssertEqual(journey.profile, beforeReplay)
        let reopened = await journey.prepareLibraryPiece(other, preview: false)
        XCTAssertTrue(reopened)
        XCTAssertEqual(journey.player.speed, 0.75)
    }

    /// Put the real reader inside a narrower window, including both toolbars.
    /// The UI test handles rotation and gestures on the full simulator screen.
    @MainActor
    func testNarrowReaderWithLargeTextFollowsPlaybackIntoShortEnding() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = try XCTUnwrap(scene.windows.first { $0.isKeyWindow })
        let parent = try XCTUnwrap(window.rootViewController)
        let tablet = UIDevice.current.userInterfaceIdiom == .pad
        let journey = FirstJourney(storage: nil)
        journey.enter(offline: true)
        journey.finishTutorial()
        let piece = try XCTUnwrap(NativeLibrary.search("intermediate-chopin-op28-04").first)
        journey.choose(piece)
        let score = try XCTUnwrap(journey.player.score)
        let steps = score.measureStarts
        let grid = PracticeGrid(tablet: tablet, landscape: false)
        let last = grid.pages(steps.count) - 1
        XCTAssertGreaterThan(last, 0)
        let width = min(tablet ? 500 : 320, window.bounds.width)
        let height = min(tablet ? 800 : 568, window.bounds.height)
        let controller = UIHostingController(rootView: NativePractice(piece: piece, player: journey.player,
            style: tablet ? .numbered : .staff).environmentObject(journey).dynamicTypeSize(.xLarge))
        parent.addChild(controller)
        let view = try XCTUnwrap(controller.view)
        view.frame = CGRect(x: 0, y: 0, width: width, height: height)
        parent.view.addSubview(view)
        controller.didMove(toParent: parent)
        defer {
            controller.willMove(toParent: nil)
            view.removeFromSuperview()
            controller.removeFromParent()
        }
        for page in [0, last] {
            let range = grid.range(page: page, count: steps.count)
            journey.player.seek(to: steps[range.lowerBound])
            let expected = range.map { "practice.bar.\($0 + 1)" }
            let deadline = Date().addingTimeInterval(12)
            var measurements: [UIAccessibilityElement] = []
            while Date() < deadline {
                try await Task.sleep(nanoseconds: 80_000_000)
                view.layoutIfNeeded()
                guard let book = findBook(view), book.bounds.width > 0,
                      abs(book.contentOffset.x - CGFloat(page) * book.bounds.width) < 0.5 else { continue }
                let pages = book.subviews.compactMap { $0 as? UIScrollView }.filter { !$0.accessibilityElementsHidden }
                measurements = pages.flatMap(\.subviews).flatMap { $0.accessibilityElements ?? [] }
                    .compactMap { $0 as? UIAccessibilityElement }
                if measurements.compactMap(\.accessibilityIdentifier) == expected { break }
            }
            let image = UIGraphicsImageRenderer(bounds: view.bounds).pngData { _ in
                view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
            }
            let shot = XCTAttachment(data: image, uniformTypeIdentifier: "public.png")
            shot.name = page == 0 ? "reader-08-narrow" : "reader-09-ending"
            shot.lifetime = .keepAlways
            add(shot)
            XCTAssertEqual(measurements.compactMap(\.accessibilityIdentifier), expected)
            for element in measurements {
                let paper = try XCTUnwrap(element.accessibilityContainer as? UIView)
                let rect = paper.convert(element.accessibilityFrameInContainerSpace, to: view)
                XCTAssertTrue(view.bounds.insetBy(dx: -1, dy: -1).contains(rect), "Hidden measure \(rect)")
                XCTAssertFalse(rect.isEmpty)
            }
        }
    }

    @MainActor
    private func findBook(_ view: UIView) -> PaperBook? {
        if let book = view as? PaperBook { return book }
        for child in view.subviews {
            if let book = findBook(child) { return book }
        }
        return nil
    }
}
