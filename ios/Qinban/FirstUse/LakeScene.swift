import SwiftUI

enum LakeColor {
    static let night = Color(red: 0.022, green: 0.148, blue: 0.135)
    static let pearl = Color(red: 1, green: 0.978, blue: 0.91)
    static let gold = Color(red: 1, green: 0.842, blue: 0.594)
    static let pine = Color(red: 0.105, green: 0.28, blue: 0.224)
    static let paper = Color(red: 1, green: 0.995, blue: 0.979)
    static let ink = Color(red: 0.067, green: 0.182, blue: 0.153)
}

extension Font {
    static func song(_ size: CGFloat) -> Font {
        .custom("STSongti-SC-Bold", size: size, relativeTo: .title2)
    }
}

struct LakeButton: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.isEnabled) private var enabled
    var light = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .padding(.horizontal, 18)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity, minHeight: 54)
            .foregroundStyle(light ? LakeColor.night : LakeColor.paper)
            .background(light ? LakeColor.pearl : LakeColor.pine, in: Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.82 : 1) : 0.65)
            .scaleEffect(configuration.isPressed && !reduced ? 0.975 : 1)
            .animation(reduced ? nil : .spring(response: 0.25, dampingFraction: 0.76), value: configuration.isPressed)
    }
}

struct QinbanMark: View {
    var size: CGFloat = 40
    var body: some View {
        HStack(spacing: size * 0.23) {
            Image(systemName: "pianokeys")
                .font(.system(size: size * 0.72, weight: .medium))
                .accessibilityHidden(true)
            Text("琴伴").font(.song(size)).tracking(size * 0.1)
        }
        .foregroundStyle(LakeColor.pearl)
        .shadow(color: .black.opacity(0.28), radius: 12, y: 2)
        .accessibilityElement(children: .combine)
    }
}

// The sun, floating pollen and reflections share the artwork's coordinate space.
// Only this drawing layer ticks. The form, carousel and artwork stay at rest.
struct LakeScene: View {
    enum SceneKind { case piano, journey }
    var kind: SceneKind
    var progress: CGFloat = 0.5
    var wide = false
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size
            let ratio: CGFloat = kind == .piano ? 1 : 3
            let height = max(size.height, size.width / ratio)
            let width = height * ratio
            let focus = kind == .piano ? CGFloat(0.5) : max(0, min(progress, 1))
            ZStack {
                Image(kind == .piano ? "PianoLake" : "EveningLake", bundle: .main)
                    .renderingMode(.original)
                    .resizable()
                LakeLight(piano: kind == .piano, quiet: reduced || phase != .active)
            }
            .frame(width: width, height: height)
            .offset(x: (size.width - width) * focus, y: (size.height - height) * (kind == .piano ? 0.52 : 0.48))
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .overlay(alignment: .bottom) {
                LinearGradient(stops: [
                    .init(color: .black.opacity(0.35), location: 0),
                    .init(color: .clear, location: 0.37),
                    .init(color: .clear, location: wide ? 0.82 : 0.64),
                    .init(color: LakeColor.night, location: 1)
                ], startPoint: .top, endPoint: .bottom)
            }
            .overlay {
                if wide {
                    LinearGradient(colors: [.clear, LakeColor.night], startPoint: UnitPoint(x: 0.73, y: 0.5), endPoint: .trailing)
                }
            }
            .clipped()
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

private struct LakeLight: View {
    let piano: Bool
    let quiet: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: quiet)) { tick in
            Canvas { context, size in
                let t = quiet ? 0 : tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3600)
                let h = size.height
                let sun = CGPoint(x: size.width * (piano ? 0.72 : 0.5), y: h * (piano ? 0.315 : 0.50))
                let r = h * (0.15 + 0.015 * sin(t * 0.84))
                let glow = Gradient(colors: [LakeColor.gold.opacity(0.24), .clear])
                context.blendMode = .plusLighter
                context.fill(Path(CGRect(origin: .zero, size: size)),
                             with: .radialGradient(glow, center: sun, startRadius: 0, endRadius: r))

                for i in 0..<25 {
                    let a = Double(i) * 31.41
                    let ripple = sin(1.9 * t + Double(i) * 2.18)
                    let x = sun.x + h * (sin(a * 0.29) * 0.068 + sin(t * 0.46 + a) * 0.019)
                    let y = h * ((piano ? 0.54 : 0.66) + Double(i) * 0.006)
                    let w = h * (0.023 + 0.017 * ripple)
                    let rect = CGRect(x: x - w / 2, y: y, width: w, height: max(0.65, h * 0.0018))
                    context.fill(Path(ellipseIn: rect), with: .color(LakeColor.gold.opacity(0.16 + 0.15 * ripple)))
                }
                for i in 0..<(piano ? 32 : 78) {
                    let seed = Double(i + 1) * 1.734
                    let x = size.width * (0.5 + 0.48 * sin(seed * 4.73)) + h * 0.03 * sin(t * 0.55 + seed)
                    let y = h * (0.57 + 0.31 * sin(seed * 2.41) + 0.048 * cos(t * 0.63 + seed))
                    let alpha = pow((1 + sin(t * 1.16 + seed * 3.8)) / 2, 2)
                    let d = max(1.1, min(3.8, h * (0.0038 + 0.002 * sin(seed))))
                    let spot = CGRect(x: x, y: y, width: d, height: d)
                    context.fill(Path(ellipseIn: spot.insetBy(dx: -d, dy: -d)), with: .color(LakeColor.gold.opacity(0.13 * alpha)))
                    context.fill(Path(ellipseIn: spot), with: .color(LakeColor.gold.opacity(0.88 * alpha)))
                }
            }
        }
    }
}

struct PulseBars: View {
    let active: Bool
    var bars = 7
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: !active || reduced)) { tick in
            let t = active && !reduced ? tick.date.timeIntervalSinceReferenceDate * 9 : 0
            HStack(spacing: 2.3) {
                ForEach(0..<bars, id: \.self) { i in
                    Capsule().frame(width: 2.2, height: 4 + 14 * abs(sin(t + Double(i) * 0.91)))
                }
            }
            .frame(height: 21)
        }.accessibilityHidden(true)
    }
}
