import XCTest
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
                                  (4, CGSize(width: 476, height: 276)), (6, CGSize(width: 790, height: 930))] {
                check(music, index, style: style, size: size, grid: tablet)
            }
            check(music, 0, style: style, size: CGSize(width: 366, height: 610),
                  grid: PracticeGrid(tablet: false, landscape: false))
            check(music, 1, style: style, size: CGSize(width: 690, height: 202),
                  grid: PracticeGrid(tablet: false, landscape: true))
            check(try plan("C major practice"), 0, style: style, size: CGSize(width: 778, height: 880), grid: tablet)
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
                }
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
}
