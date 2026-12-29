import Foundation

/// Immutable engraving data. All positions are in the player's absolute quarter beats.
struct PracticeNotation {
    struct Bar {
        let index: Int
        let beat, duration: Double
        let meter: [Int]
        let key: Int
        let voices: [[Event]]
    }

    struct Event {
        let beat, duration: Double
        let attack: Double?
        let heads: [Head]
        let denominator, dots: Int
        let tuplet: Int?
        let timeScale: Double

        var printedBeats: Double {
            4 / Double(denominator) * (2 - pow(0.5, Double(dots)))
        }
    }

    struct Head {
        let midi, step, octave, alter: Int
        let accidental: Int?
        let tieIn, tieOut: Bool

        var degree: Int { step + 1 }
        var octaveOffset: Int { octave - 4 }
    }

    let bars: [Bar]
    let staffCount: Int

    init(_ score: NativeScore) {
        let rests = (score.rests ?? []).filter { $0.provenance != "inferred" }
        let twoStaves = score.notes.contains { $0.staffIndex == 1 } || rests.contains { $0.staff == 2 }
        let count = twoStaves ? 2 : 1
        let starts = score.measureStarts
        let map = score.measureMap ?? []
        let defaultLength = Double(score.timeSignature[0]) * 4 / Double(score.timeSignature[1])
        var key = score.keySignature
        let measures = starts.indices.map { index -> Bar in
            let bar = map.isEmpty ? nil : map[index]
            key = bar?.keySignature ?? key
            let duration = bar?.duration ?? min(defaultLength, score.durationBeats - starts[index])
            return Bar(index: index, beat: starts[index], duration: duration,
                       meter: bar?.timeSignature ?? score.timeSignature, key: key, voices: [])
        }

        let staves = (0..<count).map { staff in
            Self.engrave(score, rests: rests, staff: staff, measures: measures)
        }
        staffCount = count
        bars = measures.map { bar in
            Bar(index: bar.index, beat: bar.beat, duration: bar.duration, meter: bar.meter,
                key: bar.key, voices: staves.map { $0[bar.index] })
        }
    }

    func barIndex(at beat: Double) -> Int {
        Self.index(at: beat, in: bars)
    }

    private static func index(at beat: Double, in bars: [Bar]) -> Int {
        var low = 0
        var high = bars.count
        while low < high {
            let middle = low + (high - low) / 2
            if bars[middle].beat <= beat + 0.0000001 {
                low = middle + 1
            } else {
                high = middle
            }
        }
        return max(0, low - 1)
    }
}

private extension PracticeNotation {
    static let epsilon = 0.00001

    struct Span {
        let beat, end: Double
        let note: NativeNote?
        let pitch: Pitch?
        let rhythm: NativeNote.Rhythm?
        let tieIn, tieOut: Bool
    }

    static func engrave(_ score: NativeScore, rests: [NativeScore.Rest], staff: Int,
                        measures: [Bar]) -> [[Event]] {
        let notes = score.notes.filter { $0.staffIndex == staff }.sorted { $0.beat < $1.beat }
        let midi = score.source?.kind.lowercased().contains("midi") == true
        let ids = Dictionary(notes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var incoming: [String: Pitch] = [:]
        var spans: [Span] = []
        var next = 0
        for (i, note) in notes.enumerated() {
            let beat = snap(note.beat)
            let bar = measures[index(at: beat, in: measures)]
            var end = snap(note.beat + note.duration)
            if midi && note.rhythm == nil {
                // A MIDI release can precede the following attack or barline by one tick.
                next = max(next, i + 1)
                while next < notes.count && notes[next].beat <= note.beat + epsilon {
                    next += 1
                }
                var boundary = bar.beat + bar.duration
                if next < notes.count { boundary = min(boundary, snap(notes[next].beat)) }
                if end <= boundary && boundary - end <= 1 / 128 { end = boundary }
            }
            let previous = incoming[note.id]
            let pitch = previous ?? Pitch(note, key: bar.key)
            var tieOut = false
            if let id = note.tieTo, let target = ids[id], target.midi == note.midi,
               abs(target.beat - end) < epsilon {
                incoming[id] = pitch
                tieOut = true
            }
            spans.append(Span(beat: beat, end: end, note: note, pitch: pitch, rhythm: note.rhythm,
                              tieIn: previous != nil, tieOut: tieOut))
        }
        for rest in rests where rest.staff == staff + 1 {
            spans.append(Span(beat: snap(rest.beat), end: snap(rest.beat + rest.duration),
                              note: nil, pitch: nil, rhythm: rest.rhythm, tieIn: false, tieOut: false))
        }
        spans.sort { $0.beat < $1.beat }

        // Keep only the current bar's attacks and notes sustained from an earlier bar.
        var cursor = 0
        var active: [Span] = []
        return measures.map { bar in
            let end = bar.beat + bar.duration
            active.removeAll { $0.end <= bar.beat + epsilon }
            while cursor < spans.count && spans[cursor].beat < end - epsilon {
                active.append(spans[cursor])
                cursor += 1
            }
            return events(in: bar, spans: active)
        }
    }

    static func snap(_ beat: Double) -> Double {
        for grid in [4.0, 12, 8, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 768, 1536] {
            let rounded = (beat * grid).rounded() / grid
            if abs(rounded - beat) < epsilon { return rounded }
        }
        return beat
    }

    static func events(in bar: Bar, spans: [Span]) -> [Event] {
        let end = bar.beat + bar.duration
        var boundaries = [bar.beat, end]
        for span in spans {
            if span.beat > bar.beat + epsilon { boundaries.append(span.beat) }
            if span.end < end - epsilon { boundaries.append(span.end) }
        }
        boundaries.sort()
        var cuts = [bar.beat]
        for boundary in boundaries where boundary > cuts[cuts.count - 1] + epsilon {
            cuts.append(boundary)
        }
        let rhythm = Value.plan(cuts)

        var events: [Event] = []
        var accidentals: [Int: Int] = [:]
        var beat = bar.beat
        for (index, stop) in cuts.dropFirst().enumerated() {
            let sounding = spans.filter { $0.beat < stop - epsilon && $0.end > beat + epsilon }
            let notes = sounding.filter { $0.note != nil }
            let sources = notes.isEmpty ? sounding : notes
            let written = sources.first {
                $0.rhythm != nil && abs($0.beat - beat) < epsilon && abs($0.end - stop) < epsilon
            }?.rhythm
            let values = written.flatMap { Value.written($0, duration: stop - beat) } ?? rhythm[index]
            for value in values {
                let attack = notes.compactMap { span in
                    abs(span.beat - beat) < epsilon ? span.note?.beat : nil
                }.max()
                let heads = notes.compactMap { span -> Head? in
                    guard let note = span.note, let pitch = span.pitch else { return nil }
                    let tieIn = span.tieIn || span.beat < beat - epsilon
                    let tieOut = span.tieOut || span.end > beat + value.duration + epsilon
                    let position = pitch.octave * 7 + pitch.step
                    let expected = accidentals[position] ?? Pitch.signature(bar.key, step: pitch.step)
                    var accidental: Int?
                    if !tieIn {
                        if note.accidental != nil || expected != pitch.alter { accidental = pitch.alter }
                        accidentals[position] = pitch.alter
                    }
                    return Head(midi: note.midi, step: pitch.step, octave: pitch.octave,
                                alter: pitch.alter, accidental: accidental, tieIn: tieIn, tieOut: tieOut)
                }.sorted { $0.midi < $1.midi }
                events.append(Event(beat: beat, duration: value.duration, attack: attack, heads: heads,
                                    denominator: value.denominator, dots: value.dots,
                                    tuplet: value.tuplet, timeScale: value.timeScale))
                beat += value.duration
            }
            beat = stop
        }
        return events
    }
}

private extension PracticeNotation {
    struct Pitch {
        static let letters = ["C", "D", "E", "F", "G", "A", "B"]
        static let natural = [0, 2, 4, 5, 7, 9, 11]
        static let sharps = [3, 0, 4, 1, 5, 2, 6]
        static let flats = [6, 2, 5, 1, 4, 0, 3]

        let step, octave, alter: Int

        static func signature(_ key: Int, step: Int) -> Int {
            let order = key < 0 ? flats : sharps
            return order.prefix(abs(key)).contains(step) ? key.signum() : 0
        }

        init(_ note: NativeNote, key: Int) {
            if let written = note.pitch, let step = Self.letters.firstIndex(of: written.step),
               (-2...2).contains(written.alter), (-1...9).contains(written.octave),
               (written.octave + 1) * 12 + Self.natural[step] + written.alter == note.midi {
                self.step = step
                octave = written.octave
                alter = written.alter
                return
            }

            // Prefer the key's spelling, then the fewest alterations, then its sharp/flat direction.
            var bestCost = Int.max
            var bestStep = 0
            var bestAlter = 0
            for step in Self.natural.indices {
                let expected = Self.signature(key, step: step)
                for alter in -2...2 where (note.midi - Self.natural[step] - alter) % 12 == 0 {
                    let opposite = key < 0 ? alter > 0 : alter < 0
                    let cost = abs(alter - expected) * 300 + abs(alter) * 10 + (opposite ? 1 : 0)
                    if cost < bestCost {
                        bestCost = cost
                        bestStep = step
                        bestAlter = alter
                    }
                }
            }
            step = bestStep
            alter = bestAlter
            octave = (note.midi - Self.natural[step] - alter) / 12 - 1
        }
    }

    struct Value {
        let duration: Double
        let denominator, dots: Int
        let tuplet: Int?
        var timeScale: Double = 1

        static let denominators = [
            "whole": 1, "half": 2, "quarter": 4, "eighth": 8, "16th": 16,
            "32nd": 32, "64th": 64, "128th": 128, "256th": 256
        ]

        static let regular: [Value] = {
            var values: [Value] = []
            for denominator in denominators.values.sorted() {
                for dots in (0...3).reversed() {
                    let duration = 4 / Double(denominator) * (2 - pow(0.5, Double(dots)))
                    values.append(Value(duration: duration, denominator: denominator, dots: dots, tuplet: nil))
                }
            }
            return values
        }()

        static func written(_ written: NativeNote.Rhythm, duration: Double) -> [Value]? {
            guard let denominator = denominators[written.type], (0...3).contains(written.dots) else { return nil }
            let tuplets = written.tuplets ?? []
            let expected = 4 / Double(denominator) * (2 - pow(0.5, Double(written.dots)))
            let factor = tuplets.reduce(1.0) { $0 * Double($1.normal) / Double($1.actual) }
            guard abs(expected * factor - duration) < epsilon else { return nil }
            return [Value(duration: duration, denominator: denominator, dots: written.dots,
                          tuplet: tuplets.first?.actual, timeScale: factor)]
        }

        static func exact(_ duration: Double) -> [Value]? {
            if let value = regular.first(where: { abs($0.duration - duration) < epsilon }) {
                return [value]
            }
            for actual in [3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31] {
                let normal = exp2(floor(log2(Double(actual))))
                if let value = regular.first(where: {
                    $0.dots == 0 && abs($0.duration * normal / Double(actual) - duration) < epsilon
                }) {
                    return [Value(duration: duration, denominator: value.denominator, dots: 0,
                                  tuplet: actual, timeScale: normal / Double(actual))]
                }
            }

            if abs(duration * 256 - (duration * 256).rounded()) < epsilon * 256 {
                var remaining = duration
                var values: [Value] = []
                for value in regular where value.dots <= 1 && value.duration >= 1.0 / 64 {
                    while remaining >= value.duration - epsilon {
                        values.append(value)
                        remaining -= value.duration
                    }
                }
                if abs(remaining) < epsilon { return values }
            }
            return nil
        }

        /// MIDI ornaments borrow time from the adjacent note. Round the shared
        /// boundaries, never each duration in isolation. An exact sixteenth-note
        /// boundary closes the group so an adjustment cannot drift into the next.
        static func plan(_ cuts: [Double]) -> [[Value]] {
            var result = zip(cuts, cuts.dropFirst()).map { exact($1 - $0) ?? [] }
            guard result.contains(where: \.isEmpty) else { return result }
            var start = 0
            for end in cuts.indices.dropFirst() {
                let offset = cuts[end] - cuts[0]
                guard end == cuts.count - 1 || abs(offset * 4 - (offset * 4).rounded()) < epsilon else { continue }
                defer { start = end }
                guard result[start..<end].contains(where: \.isEmpty) else { continue }
                let points = cuts[start...end].map { $0 - cuts[start] }
                let span = cuts[end] - cuts[start]
                let ternary = points.contains {
                    abs($0 * 12 - ($0 * 12).rounded()) < epsilon && abs($0 * 4 - ($0 * 4).rounded()) > epsilon
                }
                let grids = ternary ? [24, 48, 96] : [16, 32, 64]
                var resolved = false
                for grid in grids {
                    let scale = Double(grid)
                    let ticks = points.map { Int(($0 * scale).rounded()) }
                    guard abs(Double(ticks.last ?? 0) / scale - span) < epsilon else { continue }
                    let total = ticks[ticks.count - 1]
                    guard total >= end - start else { continue }
                    if grid != grids.last && zip(ticks, ticks.dropFirst()).contains(where: { $0 >= $1 }) { continue }
                    var previous = 0
                    var adjusted = [[Value]]()
                    for i in 1..<ticks.count {
                        let stop = max(previous + 1, min(total - (ticks.count - 1 - i), ticks[i]))
                        let written = Double(stop - previous) / scale
                        let played = points[i] - points[i - 1]
                        let factor = ternary ? 2.0 / 3 : 1.0
                        guard let parts = exact(written / factor) else { break }
                        adjusted.append(parts.map {
                            Value(duration: played * ($0.duration * factor / written), denominator: $0.denominator,
                                  dots: $0.dots, tuplet: ternary ? 3 : nil, timeScale: factor)
                        })
                        previous = stop
                    }
                    if adjusted.count == end - start {
                        result.replaceSubrange(start..<end, with: adjusted)
                        resolved = true
                        break
                    }
                }
                if !resolved {
                    // Preserve every attack in an unmetered fragment shorter
                    // than the smallest glyph supported by our font.
                    for i in start..<end where result[i].isEmpty {
                        let d = cuts[i + 1] - cuts[i]
                        let denominator = Int(exp2(min(8, max(0, log2(4 / d).rounded()))))
                        result[i] = [Value(duration: d, denominator: denominator, dots: 0, tuplet: nil)]
                    }
                }
            }
            return result
        }
    }
}
