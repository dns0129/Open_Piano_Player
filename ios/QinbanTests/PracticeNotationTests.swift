import XCTest
@testable import Qinban

final class PracticeNotationTests: XCTestCase {
    private typealias Fields = [String: Any]

    private func note(_ id: String, _ beat: Double, _ duration: Double, midi: Int = 60,
                      hand: String = "right", fields: Fields = [:]) -> Fields {
        var result: Fields = ["id": id, "hand": hand, "midi": midi, "beat": beat, "duration": duration]
        result.merge(fields) { _, new in new }
        return result
    }

    private func notation(_ notes: [Fields], duration: Double = 4, key: Int = 0,
                          measures: [Fields] = [], rests: [Fields] = [], midi: Bool = false) throws -> PracticeNotation {
        let fields: Fields = [
            "id": "fixture", "title": "Fixture", "composer": "", "tempo": 80,
            "timeSignature": [4, 4], "keySignature": key, "durationBeats": duration,
            "measureMap": measures, "notes": notes, "rests": rests,
            "source": ["kind": midi ? "mutopia-midi" : "fixture"]
        ]
        let data = try JSONSerialization.data(withJSONObject: fields)
        return PracticeNotation(try JSONDecoder().decode(NativeScore.self, from: data))
    }

    func testPickupInheritsSparseKeysAndClampsBeatLookup() throws {
        let score = try notation([note("a", 0, 0.5)], duration: 7, key: 1, measures: [
            ["beat": 0, "duration": 0.5, "timeSignature": [3, 8]],
            ["beat": 0.5, "duration": 1.5, "keySignature": -2],
            ["beat": 2, "duration": 4],
            ["beat": 6, "duration": 1, "keySignature": 0]
        ])
        XCTAssertEqual(score.bars.map(\.key), [1, -2, -2, 0])
        XCTAssertEqual(score.bars.map(\.duration), [0.5, 1.5, 4, 1])
        XCTAssertEqual(score.bars[0].meter, [3, 8])
        XCTAssertEqual(score.bars[1].meter, [4, 4])
        XCTAssertEqual([-1, 0.49, 0.5, 2, 6, 7, 100].map { score.barIndex(at: $0) }, [0, 0, 1, 2, 3, 3, 3])
    }

    func testTwoStavesChordAndOverlappingNoteTies() throws {
        let score = try notation([
            note("a", 0, 5, midi: 67),
            note("b", 0, 1, fields: ["staff": 1, "voice": "2"]),
            note("c", 0, 2, hand: "left")
        ], duration: 8)
        XCTAssertEqual(score.staffCount, 2)
        let upper = score.bars[0].voices[0]
        let lower = score.bars[0].voices[1]
        XCTAssertEqual(upper[0].heads.map(\.midi), [60, 67])
        XCTAssertEqual(upper[0].heads.map(\.tieOut), [false, true])
        XCTAssertTrue(upper[1].heads[0].tieIn)
        XCTAssertTrue(upper.last!.heads[0].tieOut)
        XCTAssertEqual(lower.map(\.beat), [0, 2])
        XCTAssertTrue(lower[1].heads.isEmpty)
        let continuation = score.bars[1].voices[0][0].heads[0]
        XCTAssertTrue(continuation.tieIn)
        XCTAssertFalse(continuation.tieOut)
        XCTAssertTrue(score.bars[1].voices[1][0].heads.isEmpty)
    }

    func testWrittenAndInferredTripletsAndRestBoundaries() throws {
        let rhythm: Fields = ["type": "eighth", "dots": 0, "tuplets": [["actual": 3, "normal": 2]]]
        let score = try notation([
            note("a", 0, 0.333333, fields: ["rhythm": rhythm]),
            note("b", 0.666667, 0.333333),
            note("c", 1, 1.5)
        ], rests: [
            ["beat": 0.333333, "duration": 0.333334, "staff": 1, "rhythm": rhythm, "provenance": "source"],
            ["beat": 2.5, "duration": 0.5, "staff": 1, "provenance": "inferred"]
        ])
        let events = score.bars[0].voices[0]
        XCTAssertEqual(events.count, 5)
        for event in events.prefix(3) {
            XCTAssertEqual(event.duration, 1 / 3, accuracy: 0.000001)
            XCTAssertEqual(event.denominator, 8)
            XCTAssertEqual(event.tuplet, 3)
        }
        XCTAssertTrue(events[1].heads.isEmpty)
        XCTAssertEqual(events[3].dots, 1)
        XCTAssertEqual(events[3].printedBeats, 1.5)
        XCTAssertEqual(events[4].duration, 1.5)
        XCTAssertTrue(events[4].heads.isEmpty)
    }

    func testStaffAccidentalsResetAndFixedDoUsesWrittenPitch() throws {
        let score = try notation([
            note("a", 0, 1, midi: 66), note("b", 1, 1, midi: 65),
            note("c", 2, 1, midi: 65), note("d", 3, 1, midi: 66),
            note("e", 4, 1, midi: 66),
            note("f", 5, 1, midi: 60, fields: ["pitch": ["step": "B", "octave": 3, "alter": 1]])
        ], duration: 8, key: 1)
        let first = score.bars[0].voices[0].compactMap { $0.heads.first }
        XCTAssertEqual(first.map(\.accidental), [nil, 0, nil, 1])
        XCTAssertEqual(first[0].degree, 4)
        XCTAssertEqual(first[0].alter, 1)
        let next = score.bars[1].voices[0]
        XCTAssertNil(next[0].heads[0].accidental)
        XCTAssertEqual(next[1].heads[0].degree, 7)
        XCTAssertEqual(next[1].heads[0].octaveOffset, -1)
        XCTAssertEqual(next[1].heads[0].alter, 1)
    }

    func testExplicitTiesAndMidiReleasePreserveAttackBoundaries() throws {
        let score = try notation([
            note("a", 0, 1 - 1.0 / 192, midi: 61, fields: ["tieTo": "b"]),
            note("b", 1, 1, midi: 61),
            note("c", 2, 1, midi: 61)
        ], key: -2, midi: true)
        let events = score.bars[0].voices[0]
        XCTAssertEqual(events.map(\.beat), [0, 1, 2, 3])
        XCTAssertEqual(events[0].heads[0].step, 1)
        XCTAssertEqual(events[0].heads[0].alter, -1)
        XCTAssertTrue(events[0].heads[0].tieOut)
        XCTAssertTrue(events[1].heads[0].tieIn)
        XCTAssertFalse(events[2].heads[0].tieIn)
    }

    func testOrnamentsShareTimeWithoutDroppingOrMovingAnAttack() throws {
        for offsets in [[0, 1.5, 2, 2.385417, 2.5, 3],
                        [0, 1.385417, 1.442708, 1.5, 2, 2.5, 3],
                        [0, 0.184896, 0.333333, 0.666667, 1, 1.5, 3],
                        [0, 1, 1.75, 1.875, 1.971354, 1.979166, 1.989583, 2, 3]] {
            var input = [Fields]()
            for i in 1..<offsets.count {
                input.append(note(String(i), offsets[i - 1], offsets[i] - offsets[i - 1]))
            }
            let events = try notation(input, duration: 3, midi: true).bars[0].voices[0]
            let attacks = events.compactMap(\.attack)
            XCTAssertEqual(attacks, Array(offsets.dropLast()))
            XCTAssertTrue(events.allSatisfy { $0.duration > 0 })
            XCTAssertEqual(events.reduce(0) { $0 + $1.printedBeats * $1.timeScale }, 3, accuracy: 0.00001)
            XCTAssertEqual(events.reduce(0) { $0 + $1.duration }, 3, accuracy: 0.00001)
        }
    }
}
