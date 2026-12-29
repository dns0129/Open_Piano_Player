import Foundation
import CoreGraphics

enum PracticeStyle: String, Codable, CaseIterable {
    case numbered, staff, roll

    var label: String {
        switch self {
        case .numbered: return "简谱"
        case .staff: return "五线谱"
        case .roll: return "卷帘"
        }
    }
}

struct PracticeGrid: Equatable {
    let columns: Int
    let rows: Int

    init(tablet: Bool, landscape: Bool) {
        columns = tablet || landscape ? 4 : 2
        rows = tablet || !landscape ? 4 : 2
    }

    var capacity: Int { columns * rows }
    func pages(_ count: Int) -> Int { max(1, (count + capacity - 1) / capacity) }

    func range(page: Int, count: Int) -> Range<Int> {
        let start = min(max(0, page), pages(count) - 1) * capacity
        return start..<min(start + capacity, count)
    }
}

/// Holding a page for reading never seeks the player. Following picks up again
/// on a seek, a resume, or when the musician explicitly asks to find the beat.
struct ReadingPosition {
    private(set) var heldPage: Int?

    func page(for bar: Int, count: Int, grid: PracticeGrid) -> Int {
        min(grid.pages(count) - 1, max(0, heldPage ?? bar / grid.capacity))
    }

    mutating func turn(to page: Int, count: Int, grid: PracticeGrid) {
        guard (0..<grid.pages(count)).contains(page) else { return }
        heldPage = page
    }

    mutating func follow() { heldPage = nil }
}

extension PracticeNotation.Event {
    var flags: Int { max(0, denominator.trailingZeroBitCount - 2) }
    var isRest: Bool { heads.isEmpty }

    /// After the first beat a held sound gets a dash and a silence gets a zero.
    var extensions: Int { max(0, Int(printedBeats + 0.00001) - 1) }
    var numberedDots: Int { extensions > 0 && printedBeats.rounded() == printedBeats ? 0 : dots }
}

struct ScoreColumn {
    let beat: Double
    var attack: Double?
    var left: CGFloat = 0
    var right: CGFloat = 0
    var flex: CGFloat = 0
}

/// Use one horizontal time grid for both hands. A short pickup, a bass chord
/// and a dense run need different widths, but the page always keeps four bars.
struct ScoreSpacing {
    let bar: PracticeNotation.Bar
    let prefix: ScorePrefix
    let columns: [ScoreColumn]
    let minimum: CGFloat
    let weight: CGFloat
    let edge: CGFloat

    init(bar: PracticeNotation.Bar, previous: PracticeNotation.Bar?, first: Bool,
         pageStart: Bool, style: PracticeStyle) {
        self.bar = bar
        let staff = style == .staff
        let prefix = ScorePrefix(bar: bar, previous: previous, first: first, pageStart: pageStart, staff: staff)
        self.prefix = prefix
        var columns: [Int: ScoreColumn] = [:]
        for event in bar.voices.joined() {
            let key = Self.tick(event.beat)
            var col = columns[key] ?? ScoreColumn(beat: event.beat)
            if let onset = event.attack { col.attack = max(col.attack ?? onset, onset) }
            if staff {
                let altered = StaffSpacing.accidentalSlots(event.heads)
                let close = zip(event.heads, event.heads.dropFirst()).contains {
                    abs($0.position - $1.position) == 1
                }
                let extra: CGFloat = close ? 1.08 : 0
                let head: CGFloat = event.denominator == 1 ? 0.94 : 0.72
                let left = head + extra + CGFloat((altered.max() ?? -1) + 1) * 1.24
                col.left = max(col.left, left)
                let tail: CGFloat = event.flags > 0 ? 0.91 : 0
                col.right = max(col.right, head + extra + tail + 0.52 * CGFloat(event.dots))
            } else {
                let sharp = event.heads.contains { $0.alter != 0 }
                col.left = max(col.left, sharp ? 0.96 : 0.45)
                let dots = CGFloat(event.numberedDots) * 0.33
                col.right = max(col.right, 0.46 + dots)
                for i in 0..<event.extensions {
                    let beat = event.beat + event.duration * Double(i + 1) / event.printedBeats
                    let k = Self.tick(beat)
                    var tail = columns[k] ?? ScoreColumn(beat: beat)
                    tail.left = max(tail.left, 0.43)
                    tail.right = max(tail.right, 0.43)
                    columns[k] = tail
                }
            }
            columns[key] = col
        }
        var ordered = columns.keys.sorted().compactMap { columns[$0] }
        for i in ordered.indices {
            let end = i + 1 < ordered.count ? ordered[i + 1].beat : bar.beat + bar.duration
            ordered[i].flex = max(0.22, CGFloat(sqrt(max(0, end - ordered[i].beat))))
        }
        self.columns = ordered
        edge = staff ? 0.58 : 0.34
        let gaps = CGFloat(max(0, ordered.count - 1)) * (staff ? 0.51 : 0.28)
        let ink = ordered.reduce(CGFloat(0)) { $0 + $1.left + $1.right }
        minimum = prefix.width + 2 * edge + gaps + ink
        weight = max(0.50, CGFloat(sqrt(bar.duration)) + CGFloat(ordered.count) * 0.12)
    }

    static func tick(_ beat: Double) -> Int { Int((beat * 100_000).rounded()) }

    func place(start: CGFloat, width: CGFloat, style: PracticeStyle) -> ScoreMeasure {
        let spare = max(0, width - minimum)
        let flex = max(0.01, columns.reduce(CGFloat(0)) { $0 + $1.flex })
        var x = start + prefix.width + edge + spare * 0.10
        var points = [Int: (beat: Double, x: CGFloat)]()
        for col in columns {
            points[Self.tick(col.beat)] = (col.attack ?? col.beat, x + col.left)
            x += col.left + col.right + (style == .staff ? 0.51 : 0.28) + col.flex / flex * spare * 0.90
        }
        return ScoreMeasure(bar: bar, left: start, right: start + width, anchors: points, prefix: prefix)
    }
}

struct ScoreMeasure {
    let bar: PracticeNotation.Bar
    let left, right: CGFloat
    let anchors: [Int: (beat: Double, x: CGFloat)]
    let prefix: ScorePrefix

    func x(_ beat: Double) -> CGFloat { anchors[ScoreSpacing.tick(beat)]?.x ?? 0.5 * (left + right) }

    func groups(_ events: [PracticeNotation.Event]) -> [[Int]] {
        let meter = bar.meter
        let compound = meter[1] == 8 && meter[0] % 3 == 0
        let length = compound ? 1.5 : 4 / Double(meter[1])
        var groups = [[Int]]()
        var previous = -1
        for (i, event) in events.enumerated() {
            let part = Int(floor((event.beat - bar.beat + 0.00001) / length))
            if event.flags == 0 || event.isRest {
                previous = -1
            } else if part == previous, let last = groups.indices.last {
                groups[last].append(i)
            } else {
                groups.append([i])
                previous = part
            }
        }
        return groups
    }

    func tuplets(_ events: [PracticeNotation.Event], ink: ScoreInk, height: CGFloat, above: CGFloat) {
        var i = 0
        while i < events.count {
            guard let number = events[i].tuplet, number > 1 else { i += 1; continue }
            var j = i
            while j + 1 < events.count && j - i + 1 < number && events[j + 1].tuplet == number { j += 1 }
            let a = x(events[i].beat), b = x(events[j].beat)
            let mid = (a + b) * 0.5
            let y = above - 0.85 * height
            ink.label(String(number), mid, y, height: height)
            if b - a >= 2.2 * height {
                for (from, to) in [(a, mid - height * 0.68), (b, mid + height * 0.68)] {
                    ink.line(from, y, to, y, weight: height * 0.075)
                    ink.line(from, y, from, y + height * 0.32, weight: height * 0.075)
                }
            }
            i = j + 1
        }
    }
}
