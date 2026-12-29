import Foundation
import CoreGraphics

extension ScoreMeasure {
    /// Fixed do. Heads within a chord stack from low to high. Reserve space
    /// for octave dots on *both* sides of a neighbouring pair of digits.
    private func heights(_ heads: [PracticeNotation.Head]) -> [CGFloat] {
        var y: CGFloat = 0
        var positions: [CGFloat] = []
        for (i, head) in heads.enumerated() {
            if i != 0 {
                let space = max(0, heads[i - 1].octaveOffset) + max(0, -head.octaveOffset)
                y -= 1.32 + 0.27 * CGFloat(space)
            }
            positions.append(y)
        }
        return positions
    }

    func numbers(_ staff: Int, on ink: ScoreInk, incoming: inout [Int: CGPoint]) {
        let events = bar.voices[staff]
        for event in events {
            let x = x(event.beat)
            let ys = heights(event.heads)
            let tail = CGFloat(event.flags) * 0.215
            if event.isRest { ink.label("0", x, 0, height: 1) }
            for (i, head) in event.heads.enumerated() {
                let y = ys[i]
                ink.label(String(head.degree), x, y, height: 1)
                if head.alter != 0 {
                    ink.symbol(ScoreGlyph.alteration(head.alter), x - 0.66, y - 0.33, scale: 0.35, centered: true)
                }
                let up = head.octaveOffset > 0
                let below = i == 0 ? tail : 0
                for n in 0..<abs(head.octaveOffset) {
                    let amount = 0.735 + CGFloat(n) * 0.27
                    ink.dot(x, y + (up ? -amount : amount + below), radius: 0.098)
                }
                let tieY = y - 0.68 - CGFloat(max(0, head.octaveOffset)) * 0.27
                if head.tieIn {
                    let point = incoming.removeValue(forKey: head.midi)
                    ink.arc(point?.x ?? left + 0.03, min(point?.y ?? tieY, tieY), x - 0.13,
                            lift: -0.44, weight: 0.042)
                }
                if head.tieOut { incoming[head.midi] = CGPoint(x: x + 0.13, y: tieY) }
            }
            for i in 0..<event.extensions {
                let time = event.beat + event.duration * Double(i + 1) / event.printedBeats
                let next = self.x(time)
                if event.isRest { ink.label("0", next, 0, height: 1) }
                else { ink.line(next - 0.31, 0, next + 0.31, 0, weight: 0.093) }
            }
            for i in 0..<event.numberedDots {
                ink.dot(x + 0.607 + CGFloat(i) * 0.313, -0.03, radius: 0.108)
            }
        }
        // Connect equal subdivisions within a beat. Higher order strokes
        // break independently, e.g. one eighth followed by two sixteenths.
        var bridge = Set<Int>()
        for group in groups(events) { bridge.formUnion(group.dropLast()) }
        for (i, event) in events.enumerated() {
            let center = x(event.beat)
            for level in 0..<event.flags {
                let y = 0.707 + CGFloat(level) * 0.215
                let connected = bridge.contains(i) && events[i + 1].flags > level
                let end = connected ? x(events[i + 1].beat) : center + 0.426
                ink.line(center - 0.426, y, end, y, weight: 0.084)
            }
        }
    }
}
