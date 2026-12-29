import Foundation
import CoreGraphics

extension PracticeNotation.Head {
    var position: Int { 7 * octave + step }
    func staffY(_ staff: Int) -> CGFloat {
        // Treble top line F5. Bass top line A3.
        CGFloat((staff == 0 ? 38 : 26) - position) * 0.5
    }
}

enum StaffSpacing {
    /// A second accidental can share a column only beyond its vertical reach.
    static func accidentalSlots(_ notes: [PracticeNotation.Head]) -> [Int] {
        var used = [Int]()
        return notes.map { note in
            guard note.accidental != nil else { return -1 }
            let slot = used.firstIndex { note.position - $0 >= 6 } ?? used.count
            if slot == used.count { used.append(note.position) } else { used[slot] = note.position }
            return slot
        }
    }
}

struct ScorePrefix {
    let clef: Bool
    let signature: Int
    let cancelled: [Int]
    let meter: [Int]
    let width: CGFloat

    init(bar: PracticeNotation.Bar, previous: PracticeNotation.Bar?, first: Bool, pageStart: Bool, staff: Bool) {
        clef = first && staff
        let changed = previous != nil && previous?.key != bar.key
        signature = staff && (first || changed) ? bar.key : 0
        if staff && changed, let old = previous?.key {
            let keep = old.signum() == bar.key.signum() ? abs(bar.key) : 0
            cancelled = (0..<abs(old)).filter { $0 >= keep }.map { ($0 + 1) * old.signum() }
        } else {
            cancelled = []
        }
        meter = staff && (pageStart || bar.meter != previous?.meter) ? bar.meter : []
        let count = abs(signature) + cancelled.count
        let keyWidth: CGFloat = count > 0 ? CGFloat(count) * 1.12 + 0.44 : 0
        let digits = meter.map { String($0).count }.max() ?? 0
        let timeWidth: CGFloat = digits == 0 ? 0 : CGFloat(digits) * 1.98 + 0.52
        width = (clef ? 3.66 : 0) + keyWidth + timeWidth
    }

    func draw(_ ink: ScoreInk, staff: Int, left: CGFloat) {
        var at = left + 0.36
        if clef {
            ink.symbol(staff == 0 ? ScoreGlyph.treble : ScoreGlyph.bass, at, staff == 0 ? 3 : 1)
            at += 3.37
        }
        if !cancelled.isEmpty || signature != 0 {
            let sharp: [CGFloat] = [0, 1.5, -0.5, 1, 2.5, 0.5, 2]
            let flat: [CGFloat] = [2, 0.5, 2.5, 1, 3, 1.5, 3.5]
            let shift: CGFloat = staff == 0 ? 0 : 1
            func mark(_ order: Int, natural: Bool) {
                let y = (order > 0 ? sharp : flat)[abs(order) - 1] + shift
                ink.symbol(ScoreGlyph.alteration(natural ? 0 : order.signum()), at, y)
                at += 1.12
            }
            for order in cancelled { mark(order, natural: true) }
            for i in 0..<abs(signature) { mark((i + 1) * signature.signum(), natural: false) }
            at += 0.44
        }
        if !meter.isEmpty {
            let maxDigits = meter.map { String($0).count }.max() ?? 1
            for (i, value) in meter.enumerated() {
                let s = String(value)
                let offset = CGFloat(maxDigits - s.count) * 0.99
                for (j, digit) in s.enumerated() {
                    guard let code = digit.wholeNumberValue else { continue }
                    ink.symbol(ScoreGlyph.digit + code, at + offset + CGFloat(j) * 1.98 + 0.91,
                               CGFloat(i * 2 + 1), centered: true)
                }
            }
        }
    }
}

private struct Stem {
    let x, base, tip: CGFloat
    let up: Bool
    let flags: Int

    var sign: CGFloat { up ? -1 : 1 }

    func draw(in ink: ScoreInk, end: CGFloat, flagged: Bool) {
        ink.line(x, base + sign * 0.09, x, end, weight: 0.135)
        if flagged, flags > 0 {
            let code = ScoreGlyph.flag + 2 * min(flags - 1, 5) + (up ? 0 : 1)
            ink.symbol(code, x - 0.066, end)
        }
    }
}

extension ScoreMeasure {
    func staff(_ staff: Int, on ink: ScoreInk, incoming: inout [Int: CGPoint]) {
        let events = bar.voices[staff]
        prefix.draw(ink, staff: staff, left: left)
        var ascending = events.map { event -> Bool in
            let ys = event.heads.map { $0.staffY(staff) }
            return (ys.first ?? 2) + (ys.last ?? 2) > 4
        }
        let groups = groups(events).filter { $0.count > 1 }
        let joined = Set(groups.joined())
        for group in groups {
            let all = group.flatMap { i in events[i].heads.map { $0.staffY(staff) } }
            let up = ((all.min() ?? 2) + (all.max() ?? 2)) > 4
            for i in group { ascending[i] = up }
        }
        var stems: [Int: Stem] = [:]
        for (index, event) in events.enumerated() {
            let x = x(event.beat)
            if event.isRest {
                let fullBar = events.count == 1 && bar.duration >= 1
                let glyph = fullBar ? ScoreGlyph.rest - 2 :
                    ScoreGlyph.rest + min(6, event.denominator.trailingZeroBitCount - 2)
                let at = fullBar ? (left + prefix.width + right) * 0.5 : x
                ink.symbol(glyph, at, glyph == ScoreGlyph.rest - 2 ? 1 : 2, centered: true)
                if !fullBar { dots(event.dots, after: at + 0.8, y: 1.5, ink: ink) }
                continue
            }
            let up = ascending[index]
            let heads = event.heads
            let ys = heads.map { $0.staffY(staff) }
            let low = ys.max() ?? 2, high = ys.min() ?? 2
            let column = StaffSpacing.accidentalSlots(heads)
            let whole = event.denominator == 1
            let glyph = whole ? ScoreGlyph.whole : (event.denominator == 2 ? ScoreGlyph.half : ScoreGlyph.filled)
            let radius: CGFloat = whole ? 0.85 : 0.59
            var offsets = Array(repeating: CGFloat(0), count: heads.count)
            // Stack seconds on opposite sides of the stem.
            let order = up ? Array(heads.indices) : Array(heads.indices.reversed())
            for (a, b) in zip(order, order.dropFirst()) where abs(ys[b] - ys[a]) < 0.99 && offsets[a] == 0 {
                offsets[b] = (up ? 1 : -1) * (radius * 2 - 0.12)
            }
            let minX = x + (offsets.min() ?? 0), maxX = x + (offsets.max() ?? 0)
            for y in stride(from: -1.0 as CGFloat, through: high, by: -1) {
                ink.line(minX - radius - 0.25, y, maxX + radius + 0.25, y, weight: 0.15)
            }
            for y in stride(from: 5.0 as CGFloat, through: low, by: 1) {
                ink.line(minX - radius - 0.25, y, maxX + radius + 0.25, y, weight: 0.15)
            }
            for (i, head) in heads.enumerated() {
                let cx = x + offsets[i], y = ys[i]
                if let accidental = head.accidental {
                    let dx = radius + 0.80 + CGFloat(column[i]) * 1.24
                    ink.symbol(ScoreGlyph.alteration(accidental), minX - dx, y, scale: 0.91, centered: true)
                }
                ink.symbol(glyph, cx, y, centered: true)
                if event.dots > 0 {
                    let dotY = y.rounded() == y ? y - 0.5 : y
                    dots(event.dots, after: maxX + radius, y: dotY, ink: ink)
                }
                let side: CGFloat = heads.count > 1 ? (i == 0 ? 1 : -1) : (up ? 1 : -1)
                let tieY = y + 0.49 * side
                if head.tieIn {
                    let start = incoming.removeValue(forKey: head.midi)
                    let startX = start?.x ?? left + prefix.width + 0.04
                    ink.arc(startX, start?.y ?? tieY, cx - radius * 0.65, lift: side * 0.74, weight: 0.06)
                }
                if head.tieOut { incoming[head.midi] = CGPoint(x: cx + radius * 0.65, y: tieY) }
            }
            guard !whole else { continue }
            let stemX = x + (up ? 1 : -1) * (radius - 0.064)
            let length: CGFloat = 3.35 + 0.52 * CGFloat(max(0, event.flags - 2))
            let end = up ? min(2, high - length) : max(2, low + length)
            let stem = Stem(x: stemX, base: up ? low : high, tip: end, up: up, flags: event.flags)
            if joined.contains(index) { stems[index] = stem }
            else { stem.draw(in: ink, end: end, flagged: true) }
        }
        for group in groups { beam(group.compactMap { stems[$0] }, ink: ink) }
    }

    private func dots(_ count: Int, after x: CGFloat, y: CGFloat, ink: ScoreInk) {
        for i in 0..<count { ink.dot(x + 0.42 + CGFloat(i) * 0.51, y, radius: 0.158) }
    }

    private func beam(_ stems: [Stem], ink: ScoreInk) {
        guard let first = stems.first, let last = stems.last, last.x > first.x else { return }
        let slope = min(0.11, max(-0.11, (last.tip - first.tip) / (last.x - first.x)))
        let intercepts = stems.map { $0.tip - slope * ($0.x - first.x) }
        let origin = (first.up ? intercepts.min() : intercepts.max()) ?? first.tip
        func tip(_ x: CGFloat, _ level: Int) -> CGFloat {
            origin + slope * (x - first.x) - first.sign * CGFloat(level) * 0.76
        }
        for (i, stem) in stems.enumerated() {
            stem.draw(in: ink, end: tip(stem.x, 0), flagged: false)
            for level in 0..<min(stem.flags, 6) {
                let next = i + 1 < stems.count ? stems[i + 1] : nil
                let previous = i > 0 ? stems[i - 1] : nil
                let end: CGFloat
                if let next, next.flags > level {
                    end = next.x
                } else if let previous, previous.flags > level {
                    continue
                } else if let other = next ?? previous {
                    end = stem.x + min(1.1, abs(other.x - stem.x) * 0.42) * (next == nil ? -1 : 1)
                } else { continue }
                ink.line(stem.x, tip(stem.x, level), end, tip(end, level), weight: 0.46)
            }
        }
    }
}
