import Foundation

enum RecordedMeter: String, CaseIterable, Codable, Sendable {
    case four = "4/4", three = "3/4", two = "2/4", compound = "6/8"

    var values: [Int] {
        switch self {
        case .four: return [4, 4]
        case .three: return [3, 4]
        case .two: return [2, 4]
        case .compound: return [6, 8]
        }
    }

    var beats: Double { Double(values[0]) * 4 / Double(values[1]) }
}

struct RecordingOptions: Equatable, Sendable {
    var bpm: Int?
    var meter: RecordedMeter = .four
    var melody = false
    var eighths = false
    var removePartials = true
    var keySignature: Int?
}

struct RecordingScore: Codable, Equatable, Identifiable, Sendable {
    struct Key: Codable, Equatable, Identifiable, Sendable {
        let id: UUID
        var midi: Int
        var beat, duration, strength: Double
        var left: Bool

        var label: String {
            let pitch = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]
            return pitch[midi % 12] + String(midi / 12 - 1)
        }
    }

    let version: Int
    let id: UUID
    var title: String
    let meter: RecordedMeter
    let bpm: Int
    let keySignature: Int
    let offsetSeconds: Double
    let length: Double
    var notes: [Key]

    var pieceID: String { "recording-" + id.uuidString.lowercased() }
    var piece: NativePiece {
        NativePiece(id: pieceID, fullTitle: title, composer: "我的转谱", level: "转谱",
                    meter: meter.rawValue, license: "", tempo: Double(bpm), art: 4)
    }
    var score: NativeScore {
        let playable = notes.map { key in
            NativeNote(id: key.id.uuidString, hand: key.left ? "left" : "right", midi: key.midi, beat: key.beat,
                       duration: key.duration, velocity: key.strength, staff: key.left ? 2 : 1,
                       pitch: nil, rhythm: nil, accidental: nil, tieTo: nil)
        }
        return NativeScore(id: pieceID, title: title, composer: "我的转谱", notes: playable,
                           durationBeats: length, tempo: Double(bpm), timeSignature: meter.values,
                           keySignature: keySignature, measureMap: nil, tempoMap: nil, source: nil, rests: nil)
    }

    var valid: Bool {
        guard version == 1, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              title.count <= 100, (20...240).contains(bpm), (-7...7).contains(keySignature),
              abs(offsetSeconds) <= 0.101, (0.25...480.5).contains(length),
              (1...10_000).contains(notes.count), Set(notes.map(\.id)).count == notes.count else { return false }
        var previous = -1.0
        var stops: [Int: Double] = [:]
        for note in notes {
            guard (21...108).contains(note.midi), note.beat >= 0, note.beat >= previous,
                  note.beat + note.duration <= length + 0.000001, note.duration >= 0.25,
                  (0.05...1).contains(note.strength), note.beat >= (stops[note.midi] ?? 0),
                  (note.beat * 4).rounded() == note.beat * 4,
                  (note.duration * 4).rounded() == note.duration * 4 else { return false }
            previous = note.beat
            stops[note.midi] = note.beat + note.duration
        }
        return true
    }

    static func make(keys: [DetectedKey], title: String, seconds: Double,
                     options: RecordingOptions, id: UUID = UUID()) throws -> RecordingScore {
        let candidates = options.removePartials ? DetectedKey.reducePartials(keys) : keys
        guard !candidates.isEmpty else { throw RecordingIssue.missingAudio }
        let bpm = options.bpm ?? DetectedKey.tempo(candidates).bpm
        guard (20...240).contains(bpm), seconds.isFinite, seconds > 0, seconds < 120.001,
              (-7...7).contains(options.keySignature ?? 0) else {
            throw RecordingIssue.badWindow
        }
        let bps = Double(bpm) / 60
        guard seconds * bps >= 0.25 - 0.0001 else { throw RecordingIssue.tooSlow }
        let grid = options.eighths && seconds * bps >= 0.5 ? 0.5 : 0.25
        let length = max(grid, (seconds * bps / grid).rounded() * grid)
        let chords = DetectedKey.chordGroups(candidates)
        let deviations = chords.compactMap { keys -> Double? in
            guard keys.contains(where: { $0.strength >= 0.5 }) else { return nil }
            let beat = keys[keys.count / 2].start * bps
            return beat - (beat * 2).rounded() / 2
        }.sorted()
        var offset = 0.0
        if deviations.count >= 8 {
            let median = deviations[deviations.count / 2]
            if (0.03...0.16).contains(abs(median)), abs(median / bps) <= 0.09,
               deviations.filter({ abs($0 - median) <= 0.06 }).count * 4 >= deviations.count * 3 {
                offset = median / bps
            }
        }
        func snapped(_ sec: Double) -> Double {
            let value = ((sec - offset) * bps / grid).rounded() * grid
            return value <= 0 ? 0 : min(length, value)
        }
        var grouped: [Double: [Int: Key]] = [:]
        for group in chords {
            let beat = min(length - grid, snapped(group[group.count / 2].start))
            for key in group {
                var note = Key(id: UUID(), midi: key.midi, beat: beat, duration: max(grid, snapped(key.end) - beat),
                               strength: max(0.15, min(1, key.strength)), left: !options.melody && key.midi < 60)
                if let old = grouped[beat]?[key.midi] {
                    note.duration = max(note.duration, old.duration)
                    note.strength = max(note.strength, old.strength)
                }
                grouped[beat, default: [:]][key.midi] = note
            }
        }
        var notes = [Key]()
        var last = [Int: Int]()
        for beat in grouped.keys.sorted() {
            guard let group = grouped[beat] else { continue }
            let voices = group.values.sorted { $0.midi < $1.midi }
            if options.melody {
                let candidates = voices.filter { voice in
                    !voices.contains { [12, 19, 24].contains(voice.midi - $0.midi) && voice.strength < $0.strength / 2 }
                }
                if let highest = candidates.last {
                    if let i = notes.indices.last { notes[i].duration = min(notes[i].duration, beat - notes[i].beat) }
                    notes.append(highest)
                }
            } else {
                for voice in voices {
                    if let i = last[voice.midi] { notes[i].duration = min(notes[i].duration, beat - notes[i].beat) }
                    last[voice.midi] = notes.count
                    notes.append(voice)
                }
            }
        }
        guard notes.count <= 10_000 else { throw RecordingIssue.excessiveDensity }
        let safe = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
        let doc = RecordingScore(version: 1, id: id, title: safe.isEmpty ? "录音转谱" : safe, meter: options.meter,
                                 bpm: bpm, keySignature: options.keySignature ?? estimateSignature(notes), offsetSeconds: offset,
                                 length: length, notes: notes)
        guard doc.valid else { throw RecordingIssue.missingAudio }
        return doc
    }

    // Krumhansl–Kessler key profiles only select the written key signature.
    // The pitches themselves are always left intact.
    private static func estimateSignature(_ notes: [Key]) -> Int {
        var weights = [Double](repeating: 0, count: 12)
        for n in notes { weights[n.midi % 12] += n.duration * n.strength }
        guard weights.filter({ $0 > 0 }).count >= 4 else { return 0 }
        let profiles = [
            [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
            [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]
        ]
        var best = 0.0, runnerUp = 0.0, major = 0
        let mean = weights.reduce(0, +) / 12
        let span = sqrt(weights.reduce(0) { $0 + pow($1 - mean, 2) })
        guard span > 0 else { return 0 }
        for (mode, profile) in profiles.enumerated() {
            let average = profile.reduce(0, +) / 12
            let norm = sqrt(profile.reduce(0) { $0 + pow($1 - average, 2) })
            for tonic in 0..<12 {
                var quality = 0.0
                for pitch in 0..<12 {
                    quality += (weights[(pitch + tonic) % 12] - mean) * (profile[pitch] - average) / norm
                }
                quality /= span
                if quality > best {
                    runnerUp = best
                    best = quality
                    major = (tonic + 3 * mode) % 12
                } else { runnerUp = max(quality, runnerUp) }
            }
        }
        guard best >= 0.60, best - runnerUp >= 0.05 else { return 0 }
        return [0, -5, 2, -3, 4, -1, -6, 1, -4, 3, -2, 5][major]
    }
}
