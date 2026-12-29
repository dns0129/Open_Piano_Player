import Foundation
import XCTest
@testable import Qinban

final class RecordingTests: XCTestCase {
    private var sample: URL {
        get throws { try XCTUnwrap(Bundle.main.url(forResource: "PracticeChord", withExtension: "m4a")) }
    }

    private func key(_ midi: Int, _ time: Double, amplitude: Double = 0.75) -> DetectedKey {
        DetectedKey(midi: midi, start: time, end: time + 0.36, strength: amplitude)
    }

    private func score(_ notes: [DetectedKey], seconds: Double = 2) throws -> RecordingScore {
        try RecordingScore.make(keys: notes, title: "录音测试", seconds: seconds, options: RecordingOptions(bpm: 120))
    }

    func testModelAndAudioBoundaries() throws {
        let source = try LocalRecording(url: sample)
        XCTAssertEqual(source.duration, 5, accuracy: 0.02)
        XCTAssertEqual(try source.samples(start: 0.4, length: 0.25).count, 5513)
        XCTAssertEqual(try source.samples(start: source.duration - 0.314, length: 0.314).count, 6924)
        XCTAssertThrowsError(try source.samples(start: -1, length: 0.5))
        XCTAssertThrowsError(try source.samples(start: 3, length: 2.1))
        XCTAssertThrowsError(try source.samples(start: 0, length: 0.249))
        XCTAssertThrowsError(try LocalRecording(url: URL(string: "https://example.invalid/no-remote.m4a")!))
        XCTAssertThrowsError(try PitchFrames.infer(Array(repeating: 0, count: 22050), modelURL: nil) { _ in })
        XCTAssertThrowsError(try PitchFrames.infer(Array(repeating: Float.nan, count: 22050), modelURL: nil) { _ in })
        let model = try XCTUnwrap(Bundle.main.url(forResource: "nmp", withExtension: "mlmodelc"))
        let analysis = try RecordingAnalysis.make(source, clip: RecordingRange(duration: source.duration),
                                                  model: model, progress: { _ in })
        let printout = try analysis.render(RecordingOptions(), title: "和弦")
        let doc = printout.document
        XCTAssertEqual(doc.bpm, 96)
        XCTAssertEqual(doc.length, 8)
        XCTAssertEqual(doc.notes.count, 10)
        XCTAssertEqual(doc.notes.filter { $0.beat == 3 }.map(\.midi), [60, 64, 67])
        XCTAssertEqual(doc.notes.filter { $0.midi == 69 }.map(\.beat), [4, 5, 6, 7])
        XCTAssertEqual(printout.notation.bars.count, 2)
        XCTAssertEqual(try analysis.render(RecordingOptions(melody: true), title: "旋律").document.notes.count, 8)
    }

    func testOffsetPreservesSelectedClipAndEnding() throws {
        var window = RecordingRange(duration: 125)
        window.moveStart(5)
        XCTAssertEqual(window.length, 120)
        XCTAssertEqual(window.end, 125)
        window.moveEnd(6.4)
        let document = try RecordingScore.make(keys: [key(61, 0)], title: "片尾", seconds: window.length,
                                               options: RecordingOptions(bpm: 120, eighths: true))
        XCTAssertEqual(document.length, 3)
        XCTAssertEqual(window.time(for: 1, in: document), 5.5, accuracy: 0.00001)
        XCTAssertEqual(window.beat(for: 5.5, in: document), 1, accuracy: 0.00001)
        XCTAssertEqual(window.time(for: 2.9, in: document), 6.4, accuracy: 0.00001)
        window.moveStart(124.99)
        XCTAssertEqual(window.start, 124.75)
        XCTAssertEqual(window.length, 0.25)
        window.moveEnd(.nan)
        XCTAssertEqual(window.end, 125)
    }
func testStablePulsesAndQuietOctaves() throws {
        var attacks = [DetectedKey]()
        for index in 0..<24 where index % 4 != 3 {
            let time = Double(index) * 60 / 116 + [0.01, 0.06, 0.04, 0][index % 4]
            attacks.append(key(50, time))
            attacks.append(key(62, time + 0.023, amplitude: 0.54))
        }
        let keys = DetectedKey.reducePartials(attacks)
        XCTAssertEqual(keys.count, 36)
        XCTAssertEqual(DetectedKey.tempo(keys).bpm, 116)
        let corrected = try score([key(60, 0), key(64, 0), key(67, 0), key(72, 0.01, amplitude: 0.33)])
        XCTAssertEqual(corrected.notes.map(\.midi), [60, 64, 67])
        let raw = try RecordingScore.make(keys: [key(60, 0), key(72, 0, amplitude: 0.33)], title: "",
                                          seconds: 0.6, options: RecordingOptions(removePartials: false))
        XCTAssertEqual(raw.notes.count, 2)
        XCTAssertFalse(raw.title.isEmpty)
    }

    func testTailChordAndRestsStayOnTheThirdPage() throws {
        var keys = [DetectedKey]()
        for index in 0..<192 {
            let time = Double(index) * 0.625 + 0.045
            keys.append(key(60, time))
            if index % 8 == 3 {
                keys.append(key(64, time))
                keys.append(key(67, time))
            }
        }
        let document = try RecordingScore.make(keys: keys, title: "两分钟验证", seconds: 120,
                                               options: RecordingOptions())
        XCTAssertEqual(document.notes.count, 240)
        XCTAssertEqual(document.bpm, 96)
        XCTAssertEqual(document.notes.first?.beat.sign, .plus)
        XCTAssertEqual(document.notes.last?.beat, 191)
        let notation = PracticeNotation(document.score)
        let grid = PracticeGrid(tablet: true, landscape: true)
        XCTAssertEqual(notation.bars.count, 48)
        for style in [PracticeStyle.numbered, .staff] {
            for page in 0..<3 {
                let plan = EngravedPage(notation: notation, grid: grid, page: page, style: style,
                                        size: CGSize(width: 1090, height: 580))
                XCTAssertEqual(plan.rows.count, 4)
                XCTAssertEqual(plan.bars.map(\.index), Array((page * 16)..<(page * 16 + 16)))
            }
        }
    }

    func testEditOnlyOneKeyAndPreventOverlaps() throws {
        let doc = try score([key(60, 0), key(64, 0), key(67, 0), key(60, 0.5)])
        let first = doc.notes[0].id
        let middle = doc.notes[1].id
        XCTAssertThrowsError(try doc.changing(middle, .pitch(60)))
        XCTAssertThrowsError(try doc.changing(first, .duration(1.25)))
        XCTAssertThrowsError(try doc.changing(middle, .position(-0.25)))
        XCTAssertThrowsError(try doc.changing(first, .pitch(109)))
        var replacement = doc.notes[1]
        replacement.midi = 65
        let edited = try doc.changing(middle, .replace(replacement))
        XCTAssertEqual(edited.notes.map(\.midi), [60, 65, 67, 60])
        XCTAssertEqual(edited.notes.map(\.id), doc.notes.map(\.id))
        XCTAssertEqual(try edited.changing(middle, .delete).notes.count, 3)
        XCTAssertTrue(try edited.changing(middle, .otherHand).notes[1].left)
        let added = RecordingScore.Key(id: UUID(), midi: 55, beat: 0, duration: 1, strength: 0.66, left: true)
        let expanded = try edited.changing(first, .add(added))
        XCTAssertEqual(expanded.notes.first?.id, added.id)
        XCTAssertEqual(PracticeNotation(expanded.score).staffCount, 2)
    }
@MainActor
    private func awaitCompletion(_ desk: RecordingDesk) async throws {
        let start = ContinuousClock.now
        while desk.busy != nil {
            if start.duration(to: .now) > .seconds(30) { XCTFail("工作台操作超时"); throw CancellationError() }
            try await Task.sleep(nanoseconds: 12_000_000)
        }
    }

    @MainActor
    func testCancellationAndAccountInvalidation() async throws {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let journey = FirstJourney(storage: root)
        journey.enter(offline: true)
        let space = try XCTUnwrap(journey.recordingSpace)
        let desk = RecordingDesk(space: space)
        desk.open()
        try await awaitCompletion(desk)
        desk.select(try sample)
        desk.select(try sample, example: true)
        try await awaitCompletion(desk)
        XCTAssertEqual(desk.title, "和弦与同音练习")
        desk.recognize()
        desk.cancel()
        XCTAssertNil(desk.printout)
        XCTAssertNotNil(desk.file)
        desk.recognize()
        await Task.yield()
        journey.exit()
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertFalse(space.valid)
        XCTAssertNil(desk.file)
        XCTAssertNil(desk.printout)
        XCTAssertNil(desk.player.score)
        XCTAssertFalse(desk.original.active)
        XCTAssertNil(journey.recordingSpace)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.path))
    }

    @MainActor
    func testSaveFailureKeepsDraftAndRearrangeIsUndoable() async throws {
        let space = RecordingSpace(folder: nil, guest: true)
        let desk = RecordingDesk(space: space, style: .roll)
        desk.open()
        desk.select(try sample)
        try await awaitCompletion(desk)
        desk.recognize()
        try await awaitCompletion(desk)
        XCTAssertNil(desk.notice)
        let first = try XCTUnwrap(desk.printout?.document)
        XCTAssertEqual(desk.style, .numbered)
        let revised = try first.changing(first.notes[0].id, .pitch(61))
        desk.edit(revised, beat: 0)
        try await awaitCompletion(desk)
        XCTAssertEqual(desk.player.score?.notes.first?.midi, 61)
        XCTAssertEqual(desk.printout?.document, revised)
        desk.rearrange(RecordingOptions(melody: true))
        try await awaitCompletion(desk)
        XCTAssertEqual(desk.printout?.document.notes.count, 8)
        XCTAssertEqual(desk.printout?.document.id, first.id)
        desk.undo()
        try await awaitCompletion(desk)
        XCTAssertEqual(desk.printout?.document, revised)
        desk.save(as: "保留草稿")
        try await awaitCompletion(desk)
        XCTAssertNotNil(desk.notice)
        XCTAssertTrue(desk.dirty)
        XCTAssertEqual(desk.printout?.document, revised)
        XCTAssertTrue(desk.items.entries.isEmpty)
        space.revoke()
    }
}
