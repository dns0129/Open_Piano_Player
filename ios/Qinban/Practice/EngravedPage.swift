import Foundation
import CoreGraphics

/// Actual drawing and touch information are produced by one layout pass.
struct EngravedPage {
    struct Bar {
        let index: Int
        let beat, end: Double
        let frame: CGRect
        let anchors: [(beat: Double, x: CGFloat)]

        func nearest(_ point: CGPoint) -> Double {
            anchors.min { abs($0.x - point.x) < abs($1.x - point.x) }?.beat ?? beat
        }

        func cursor(_ time: Double) -> CGFloat {
            guard let start = anchors.last(where: { $0.beat <= time + 0.000001 }) else {
                return anchors.first?.x ?? frame.minX
            }
            let finish = anchors.first { $0.beat > start.beat } ?? (beat: end, x: frame.maxX)
            let t = min(1, max(0, (time - start.beat) / max(0.000001, finish.beat - start.beat)))
            return min(frame.maxX - 1, start.x + CGFloat(t) * (finish.x - start.x))
        }
    }

    struct Layer {
        let ink: ScoreInk
        let origin: CGPoint
        let unit: CGFloat

        var bounds: CGRect {
            ink.bounds.applying(CGAffineTransform(a: unit, b: 0, c: 0, d: unit, tx: origin.x, ty: origin.y))
        }
    }

    struct Row {
        let frame: CGRect
        let layers: [Layer]
        let bars: [Bar]
        var inkBounds: CGRect { layers.reduce(CGRect.null) { $0.union($1.bounds) } }
    }

    let rows: [Row]
    let bars: [Bar]

    init(notation: PracticeNotation, grid: PracticeGrid, page: Int, style: PracticeStyle,
         size: CGSize, face: ScoreFace = .shared) {
        let range = grid.range(page: page, count: notation.bars.count)
        guard !range.isEmpty, size.width > 20, size.height > 20, style != .roll else {
            rows = []; bars = []; return
        }
        let height = size.height / CGFloat(grid.rows)
        let inset = min(6, max(1, height * 0.023))
        let lines = stride(from: range.lowerBound, to: range.upperBound, by: grid.columns).map { start in
            (start..<min(start + grid.columns, range.upperBound)).map { i in
                ScoreSpacing(bar: notation.bars[i], previous: i > 0 ? notation.bars[i - 1] : nil,
                             first: i == start, pageStart: i == range.lowerBound, style: style)
            }
        }
        // Give tall chords and ledger lines a share of the empty vertical
        // space in neighbouring systems instead of halving a single line's font.
        let heights = ScoreSystem.heights(lines, count: notation.bars.count, hands: notation.staffCount,
                                          style: style, available: height, face: face)
        var result: [Row] = []
        var y: CGFloat = 0
        for (i, spacing) in lines.enumerated() {
            let frame = CGRect(x: 2, y: y, width: size.width - 4, height: heights[i])
                .insetBy(dx: 0, dy: inset)
            y += heights[i]
            let row = ScoreSystem.make(spacing: spacing, count: notation.bars.count,
                                       hands: notation.staffCount, columns: grid.columns,
                                       frame: frame, style: style, face: face)
            result.append(row)
        }
        rows = result
        bars = result.flatMap(\.bars)
    }

    func draw(in context: CGContext, ink: CGColor, guide: CGColor) {
        for row in rows {
            for layer in row.layers {
                context.saveGState()
                context.translateBy(x: layer.origin.x, y: layer.origin.y)
                context.scaleBy(x: layer.unit, y: layer.unit)
                layer.ink.draw(in: context, color: ink, guide: guide)
                context.restoreGState()
            }
        }
    }
}

private struct ScoreSystem {
    let measures: [ScoreMeasure]
    let layers: [EngravedPage.Layer]
    let bounds: CGRect

    static func heights(_ lines: [[ScoreSpacing]], count: Int, hands: Int, style: PracticeStyle,
                        available: CGFloat, face: ScoreFace) -> [CGFloat] {
        guard lines.count > 1 else { return [available] }
        let natural = lines.map {
            ScoreSystem($0, style, count, hands, 2, 0, face).bounds.height
        }
        let sum = max(0.01, natural.reduce(0, +))
        let fixed = min(available * 0.52, max(32, available * 0.25))
        let flexible = (available - fixed) * CGFloat(lines.count)
        return natural.map { fixed + flexible * $0 / sum }
    }

    static func make(spacing: [ScoreSpacing], count: Int, hands: Int, columns: Int,
                     frame: CGRect, style: PracticeStyle, face: ScoreFace) -> EngravedPage.Row {
        let staff = style == .staff
        let margin: CGFloat = hands == 1 ? 0.24 : (staff ? 1.54 : 1.81)
        let minimum = spacing.reduce(margin + 0.35) { $0 + $1.minimum }
        let tagSize = min(10.5, max(6, frame.height / 12))
        let gap: CGFloat = max(3.5, min(8, frame.height / 22))
        let room = max(3, frame.height - tagSize - gap - 2)
        let maxUnit = staff ? min(12.4, room / 15) : min(25.6, room / 5.7)
        let nominal = frame.width * CGFloat(spacing.count) / CGFloat(columns)
        let width = count <= columns ? frame.width : min(frame.width, max(nominal, minimum * maxUnit))
        var unit = max(0.01, min(maxUnit, width / minimum))
        var system = ScoreSystem(spacing, style, count, hands, margin, width / unit, face)
        // Re-spacing a beamed passage changes its slope and sometimes its
        // height. Refit until the right edge stabilises. Merely scaling that
        // second pass can leave a short line after rotating a tablet.
        for _ in 0..<5 {
            let fit = min(unit, room / system.bounds.height, width / system.bounds.width)
            if (unit - fit) * system.bounds.width <= 0.25 { break }
            unit = fit
            system = ScoreSystem(spacing, style, count, hands, margin, width / unit, face)
        }
        unit = min(unit, room / system.bounds.height, width / system.bounds.width)
        let left = frame.minX - system.bounds.minX * unit
        let top = frame.midY + (tagSize + gap) / 2 - system.bounds.midY * unit
        let labelY = top + system.bounds.minY * unit - tagSize * 0.5 - gap
        var layers: [EngravedPage.Layer] = system.layers.map { layer in
            let origin = CGPoint(x: left + unit * layer.origin.x, y: top + unit * layer.origin.y)
            return EngravedPage.Layer(ink: layer.ink, origin: origin, unit: unit)
        }
        let labels = ScoreInk(face)
        var bars = [EngravedPage.Bar]()
        for measure in system.measures {
            let bar = measure.bar
            let x = left + measure.left * unit
            let right = left + measure.right * unit
            let title = String(bar.index + 1)
            let offset = min((right - x) / 2, CGFloat(title.count) * tagSize * 0.43 + 2)
            labels.label(title, x + offset, labelY, height: min(tagSize, (right - x) / CGFloat(title.count)), quiet: true)
            let box = CGRect(x: x, y: frame.minY, width: right - x, height: frame.height)
            let anchors = measure.anchors.values.sorted { $0.beat < $1.beat }.map {
                (beat: max(bar.beat, $0.beat), x: left + $0.x * unit)
            }
            bars.append(.init(index: bar.index, beat: bar.beat, end: bar.beat + bar.duration,
                              frame: box, anchors: anchors))
        }
        layers.append(.init(ink: labels, origin: .zero, unit: 1))
        return EngravedPage.Row(frame: frame, layers: layers, bars: bars)
    }

    private init(_ spacing: [ScoreSpacing], _ style: PracticeStyle, _ total: Int,
                 _ hands: Int, _ margin: CGFloat, _ width: CGFloat, _ face: ScoreFace) {
        let base = spacing.reduce(margin + 0.35) { $0 + $1.minimum }
        let weight = spacing.reduce(CGFloat(0)) { $0 + $1.weight }
        let extra = max(0, width - base)
        var x = margin
        var bars = [ScoreMeasure]()
        for item in spacing {
            let length = item.minimum + extra * item.weight / max(0.01, weight)
            bars.append(item.place(start: x, width: length, style: style))
            x += length
        }
        measures = bars
        let staff = style == .staff
        var layers = [EngravedPage.Layer]()
        var edges = [(top: CGFloat, bottom: CGFloat)]()
        var bottom: CGFloat = 0
        var bounds = CGRect.null
        for hand in 0..<hands {
            let pen = ScoreInk(face)
            var outgoing: [Int: CGPoint] = [:]
            if staff {
                for line in 0...4 {
                    pen.line(margin, CGFloat(line), x, CGFloat(line), weight: 0.112, quiet: true)
                }
            } else if hands > 1 {
                pen.label(hand == 0 ? "右" : "左", 0.55, 0, height: 0.64, quiet: true)
            }
            for bar in bars {
                if staff { bar.staff(hand, on: pen, incoming: &outgoing) }
                else { bar.numbers(hand, on: pen, incoming: &outgoing) }
            }
            for point in outgoing.values {
                pen.arc(point.x, point.y, x - 0.06, lift: staff ? -0.7 : -0.44, weight: staff ? 0.06 : 0.04)
            }
            let top = pen.bounds.minY
            for bar in bars {
                bar.tuplets(bar.bar.voices[hand], ink: pen, height: staff ? 1.15 : 0.65, above: top)
            }
            let gap: CGFloat = hand == 0 ? 0 : (staff ? 1.14 : 0.86)
            let origin = bottom + gap - pen.bounds.minY
            let layer = EngravedPage.Layer(ink: pen, origin: CGPoint(x: 0, y: origin), unit: 1)
            layers.append(layer)
            bounds = bounds.union(layer.bounds)
            bottom = layer.bounds.maxY
            if staff {
                edges.append((origin, origin + 4))
            } else {
                edges.append((min(origin - 0.8, layer.bounds.minY), max(origin + 0.8, layer.bounds.maxY)))
            }
        }
        let frame = ScoreInk(face)
        let top = edges.first?.top ?? 0, baseY = edges.last?.bottom ?? bottom
        if staff {
            if hands > 1 { frame.brace(0, from: top, to: baseY, width: 1.27) }
            frame.line(margin, top, margin, baseY)
        }
        for bar in bars {
            let final = bar.bar.index == total - 1
            if staff {
                frame.line(bar.right, top, bar.right, baseY, weight: final ? 0.42 : 0.14)
                if final { frame.line(bar.right - 0.55, top, bar.right - 0.55, baseY) }
            } else {
                for edge in edges {
                    frame.line(bar.right, edge.top, bar.right, edge.bottom, weight: final ? 0.13 : 0.06)
                    if final { frame.line(bar.right - 0.22, edge.top, bar.right - 0.22, edge.bottom, weight: 0.055) }
                }
            }
        }
        layers.insert(.init(ink: frame, origin: .zero, unit: 1), at: 0)
        // A single numbered voice has no clef, brace or hand label. Keep the
        // first bar's touch area and number inside the sheet even in that case.
        let fullInk = bounds.union(frame.bounds)
        self.bounds = fullInk.union(CGRect(x: margin, y: fullInk.minY, width: x - margin, height: fullInk.height))
        self.layers = layers
    }
}
