import Foundation

struct RecordingRange: Equatable, Sendable {
    let total: Double
    private(set) var start: Double = 0
    private(set) var end: Double

    init(duration: Double) {
        total = duration
        end = min(120, duration)
    }

    var length: Double { min(120, max(0.25, end - start)) }

    mutating func moveStart(_ value: Double) {
        guard value.isFinite else { return }
        let previousLength = length
        start = min(total - 0.25, max(0, value))
        end = min(total, start + previousLength)
    }

    mutating func moveEnd(_ value: Double) {
        guard value.isFinite else { return }
        end = min(total, min(start + 120, max(start + 0.25, value)))
    }

    /// Seconds are measured from the beginning of the *file*, not the analysis window.
    func time(for beat: Double, in doc: RecordingScore) -> Double {
        min(end, max(start, start + doc.offsetSeconds + beat * 60 / Double(doc.bpm)))
    }

    func beat(for time: Double, in doc: RecordingScore) -> Double {
        min(doc.length, max(0, (time - start - doc.offsetSeconds) * Double(doc.bpm) / 60))
    }
}

extension RecordingScore {
    enum Adjustment {
        case pitch(Int)
        case position(Double)
        case duration(Double)
        case otherHand
        case delete
        case add(Key)
        case replace(Key)
    }

    enum EditIssue: LocalizedError {
        case invalid, collision, last, missing
        var errorDescription: String? {
            switch self {
            case .invalid: return "音高或时值超出范围，请调整后重试。"
            case .collision: return "与同一琴键上的其他音重叠，请先调整起音或时值。"
            case .last: return "至少保留一个音符。"
            case .missing: return "请重新选择要校对的音符。"
            }
        }
    }

    func closest(to beat: Double) -> Key? {
        notes.min { abs($0.beat - beat) < abs($1.beat - beat) }
    }

    func changing(_ id: UUID, _ adjustment: Adjustment) throws -> RecordingScore {
        guard let index = notes.firstIndex(where: { $0.id == id }) else { throw EditIssue.missing }
        var next = self
        var note = notes[index]
        next.notes.remove(at: index)
        switch adjustment {
        case .delete:
            guard !next.notes.isEmpty else { throw EditIssue.last }
            return next
        case let .add(added):
            next.notes = notes
            note = added
        case let .replace(updated):
            guard updated.id == id else { throw EditIssue.missing }
            note = updated
        case let .pitch(midi): note.midi = midi
        case let .position(beat): note.beat = beat
        case let .duration(duration): note.duration = duration
        case .otherHand: note.left.toggle()
        }
        guard !next.notes.contains(where: {
            $0.midi == note.midi && $0.beat < note.beat + note.duration && note.beat < $0.beat + $0.duration
        }) else { throw EditIssue.collision }
        let insert = next.notes.firstIndex { ($0.beat, $0.midi) > (note.beat, note.midi) } ?? next.notes.endIndex
        next.notes.insert(note, at: insert)
        guard next.valid else { throw EditIssue.invalid }
        return next
    }
}
