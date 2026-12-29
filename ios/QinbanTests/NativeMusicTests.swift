import AVFoundation
import XCTest
@testable import Qinban

final class NativeMusicTests: XCTestCase {
    func testPublicCatalogueAndSearch() {
        XCTAssertEqual(NativeLibrary.items.count, 29)
        XCTAssertEqual(NativeLibrary.search("", level: "吉他").count, 4)
        XCTAssertEqual(NativeLibrary.search("肖邦", level: "入门").count, 0)
        XCTAssertEqual(NativeLibrary.search("Burgmuller").count, 7)
        XCTAssertEqual(NativeLibrary.search("贝多芬").count, 7)
        for query in ["爱丽丝", "致愛麗絲", "FÜR ELISE", "Beethoven Elise"] {
            XCTAssertEqual(NativeLibrary.search(query).map(\.id), ["intermediate-beethoven-woo59"])
        }
        XCTAssertEqual(NativeLibrary.search("悲愴").first?.id, "intermediate-beethoven-op13-m2")
        XCTAssertEqual(NativeLibrary.search("ＢＷＶ ７７９").first?.id, "intermediate-bach-bwv779")
    }

    func testAllScoresAndTempoChanges() throws {
        for piece in NativeLibrary.items {
            let score = try piece.load()
            let timeline = NativeTimeline(score)
            XCTAssertEqual(score.tempo, piece.tempo)
            XCTAssertEqual(score.measureStarts.first, 0)
            for beat in score.measureStarts {
                XCTAssertEqual(timeline.beat(at: timeline.seconds(at: beat)), beat, accuracy: 0.000001)
            }
        }
        let pickup = try XCTUnwrap(NativeLibrary.search("爱丽丝").first).load()
        XCTAssertEqual(Array(pickup.measureStarts.prefix(3)), [0, 0.5, 2])
        let changing = try XCTUnwrap(NativeLibrary.search("Op.28 No.4").first).load()
        let timeline = NativeTimeline(changing)
        XCTAssertEqual(timeline.seconds(at: 34.5), 34 * 60.0 / 48 + 30.0 / 46, accuracy: 0.000001)
    }

    @MainActor
    func testBundledPianoSamples() throws {
        let samples = try NativePiano.readSamples()
        XCTAssertEqual(samples.count, 30)
        for sample in samples {
            let url = try XCTUnwrap(Bundle.main.url(forResource: sample.file, withExtension: nil))
            let file = try AVAudioFile(forReading: url)
            XCTAssertEqual(file.processingFormat.channelCount, 2)
            XCTAssertEqual(file.processingFormat.sampleRate, 44100)
            XCTAssertGreaterThan(file.length, 0)
        }
    }

    @MainActor
    func testTransportBoundsAndReset() throws {
        let player = NativePlayer()
        let exercise = try XCTUnwrap(NativeLibrary.items.last).load()
        player.load(exercise)
        XCTAssertEqual(exercise.measureStarts, [0, 4])
        player.seek(to: 100)
        XCTAssertEqual(player.beat, 8)
        player.seek(to: -1)
        XCTAssertEqual(player.beat, 0)
        player.speed = 3
        XCTAssertEqual(player.speed, 2)
        player.loop = 2...4
        player.stop()
        XCTAssertEqual(player.beat, 2)
        XCTAssertFalse(player.isPlaying)
        player.loop = 4...4
        XCTAssertNil(player.loop)
        player.loop = 1...3
        player.load(exercise)
        XCTAssertNil(player.loop)
        XCTAssertEqual(player.beat, 0)
    }
}
