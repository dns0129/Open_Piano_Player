import Foundation
import CoreGraphics
import CoreText

/// Outlines are independent of the screen scale. One unit is one staff space
/// in traditional notation, or the ink height of a digit in numbered notation.
enum ScoreGlyph {
    static let brace = 0xE000
    static let treble = 0xE050
    static let bass = 0xE062
    static let digit = 0xE080
    static let whole = 0xE0A2
    static let half = 0xE0A3
    static let filled = 0xE0A4
    static let flag = 0xE240
    static let rest = 0xE4E5
    static func alteration(_ value: Int) -> Int {
        switch value {
        case ...(-2): return 0xE264
        case -1: return 0xE260
        case 0: return 0xE261
        case 1: return 0xE262
        default: return 0xE263
        }
    }
}

/// Local subset of the same music typeface as the reader on the web.
/// Loading directly avoids changing the installed font list or relying on
/// the fallback font for private-use SMuFL scalar values.
final class ScoreFace {
    static let shared = ScoreFace(url: Bundle.main.url(forResource: "QinbanSymbols", withExtension: "ttf"))
    let symbols: [Int: CGPath]
    private let letters: [Character: CGPath]

    init(url: URL?) {
        var shapes: [Int: CGPath] = [:]
        if let url, let data = CGDataProvider(url: url as CFURL), let graphic = CGFont(data) {
            let font = CTFontCreateWithGraphicsFont(graphic, 1000, nil, nil)
            for code in [0xE000, 0xE050, 0xE062] + Array(0xE080...0xE089) + Array(0xE0A0...0xE0A4)
                + Array(0xE240...0xE24B) + Array(0xE260...0xE264) + Array(0xE4E2...0xE4EB) {
                if let path = Self.shape(UInt16(code), font) {
                    var t = CGAffineTransform(scaleX: 1 / 250, y: -1 / 250)
                    shapes[code] = path.copy(using: &t)
                }
            }
        }
        symbols = shapes
        let text = CTFontCreateWithName("HelveticaNeue-Medium" as CFString, 100, nil)
        let hand = CTFontCreateWithName("PingFangSC-Medium" as CFString, 100, nil)
        var forms: [Character: CGPath] = [:]
        for c in "0123456789左右" {
            guard let code = c.utf16.first,
                  let path = Self.shape(code, c.isASCII ? text : hand) else { continue }
            let b = path.boundingBoxOfPath
            let u = 1 / max(1, b.height)
            var t = CGAffineTransform(a: u, b: 0, c: 0, d: -u, tx: -b.midX * u, ty: b.midY * u)
            forms[c] = path.copy(using: &t)
        }
        letters = forms
    }

    private static func shape(_ code: UInt16, _ font: CTFont) -> CGPath? {
        var unicode = code
        var glyph = CGGlyph()
        guard CTFontGetGlyphsForCharacters(font, &unicode, &glyph, 1) else { return nil }
        return CTFontCreatePathForGlyph(font, glyph, nil)
    }

    var complete: Bool {
        symbols.count == 45 && letters.count == 12
    }

    func letter(_ c: Character) -> CGPath? { letters[c] }
}

/// A small display list for the static ink of each system. Bounds include
/// every flag, ledger line, tie and octave dot before fitting the page.
final class ScoreInk {
    let face: ScoreFace
    private(set) var bounds = CGRect.null
    private var marks = [CGPath]()
    private var guides = [CGPath]()

    init(_ face: ScoreFace) { self.face = face }

    func draw(in context: CGContext, color: CGColor, guide: CGColor) {
        for (paths, tint) in [(guides, guide), (marks, color)] {
            context.setFillColor(tint)
            for shape in paths {
                context.addPath(shape)
                context.fillPath()
            }
        }
    }

    func add(_ shape: CGPath, quiet: Bool = false) {
        bounds = bounds.union(shape.boundingBoxOfPath)
        if quiet { guides.append(shape) } else { marks.append(shape) }
    }

    func line(_ x: CGFloat, _ y: CGFloat, _ endX: CGFloat, _ endY: CGFloat,
              weight: CGFloat = 0.115, quiet: Bool = false) {
        let path = CGMutablePath()
        path.move(to: CGPoint(x: x, y: y))
        path.addLine(to: CGPoint(x: endX, y: endY))
        add(path.copy(strokingWithWidth: weight, lineCap: .butt, lineJoin: .round, miterLimit: 1), quiet: quiet)
    }

    func dot(_ x: CGFloat, _ y: CGFloat, radius: CGFloat) {
        add(CGPath(ellipseIn: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2),
                   transform: nil))
    }

    func arc(_ x: CGFloat, _ y: CGFloat, _ end: CGFloat, lift: CGFloat, weight: CGFloat) {
        let span = end - x
        guard span > 0.20 else { return }
        let path = CGMutablePath()
        path.move(to: CGPoint(x: x, y: y))
        path.addCurve(to: CGPoint(x: end, y: y),
                      control1: CGPoint(x: x + span * 0.24, y: y + lift),
                      control2: CGPoint(x: end - span * 0.24, y: y + lift))
        path.addCurve(to: CGPoint(x: x, y: y),
                      control1: CGPoint(x: end - span * 0.24, y: y + lift * 0.48),
                      control2: CGPoint(x: x + span * 0.24, y: y + lift * 0.48))
        path.closeSubpath()
        add(path.copy(strokingWithWidth: weight, lineCap: .round, lineJoin: .round, miterLimit: 1))
        add(path)
    }

    /// Staff marks are positioned by their musical baseline. The clef or
    /// accidental's optical anchor is rarely the centre of its bounding box.
    func symbol(_ code: Int, _ x: CGFloat, _ y: CGFloat, scale: CGFloat = 1, centered: Bool = false) {
        guard let path = face.symbols[code] else { return }
        let b = path.boundingBoxOfPath
        var t = CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                                  tx: x - (centered ? b.midX : b.minX) * scale, ty: y)
        if let shape = path.copy(using: &t) { add(shape) }
    }

    func brace(_ x: CGFloat, from start: CGFloat, to end: CGFloat, width: CGFloat) {
        guard let path = face.symbols[ScoreGlyph.brace], end > start else { return }
        let b = path.boundingBoxOfPath
        let sy = (end - start) / b.height
        let sx = width / b.width
        var t = CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: x - b.minX * sx, ty: start - b.minY * sy)
        if let shape = path.copy(using: &t) { add(shape) }
    }

    func label(_ string: String, _ x: CGFloat, _ y: CGFloat, height: CGFloat, quiet: Bool = false) {
        let step = height * 0.81
        let left = x - CGFloat(string.count - 1) * step / 2
        for (i, c) in string.enumerated() {
            guard let path = face.letter(c) else { continue }
            var t = CGAffineTransform(a: height, b: 0, c: 0, d: height, tx: left + CGFloat(i) * step, ty: y)
            if let shape = path.copy(using: &t) { add(shape, quiet: quiet) }
        }
    }
}
