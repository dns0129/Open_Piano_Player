import SwiftUI

struct TutorialPiano: View {
    let piece: NativePiece
    @ObservedObject var player: NativePlayer
    let interact: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text(piece.title).font(.headline).lineLimit(2)
                Spacer()
                Text("\(Int((piece.tempo * player.speed).rounded())) BPM")
                    .foregroundStyle(LakeColor.gold).font(.subheadline.monospacedDigit())
            }
            PlayableKeys(player: player, interact: interact)
                .frame(height: 98)
            Transport(player: player, interact: interact)
            if let issue = player.error {
                Text(issue).font(.caption).foregroundStyle(LakeColor.gold)
            }
        }
    }
}

struct Transport: View {
    @ObservedObject var player: NativePlayer
    let interact: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Button {
                interact()
                player.toggle()
            } label: {
                Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.title3)
                    .foregroundStyle(LakeColor.night).frame(width: 48, height: 48)
                    .background(LakeColor.pearl, in: Circle())
            }
            .accessibilityLabel(player.isPlaying ? "暂停" : "播放")
            .accessibilityIdentifier("player.play")
            Spacer(minLength: 0)
            Button {
                interact()
                player.speed = player.speed == 1 ? 0.75 : 1
            } label: {
                Label(player.speed == 1 ? "慢一点" : "原速", systemImage: "tortoise")
                    .frame(minHeight: 46)
                    .foregroundStyle(player.speed == 1 ? LakeColor.pearl : LakeColor.gold)
            }
            .accessibilityIdentifier("player.slow")
            Spacer(minLength: 0)
            Button {
                interact()
                if player.loop != nil {
                    player.loop = nil
                } else if let score = player.score {
                    let starts = score.measureStarts
                    let index = starts.lastIndex { $0 <= player.beat } ?? 0
                    let first = min(index, max(0, starts.count - 2))
                    let end = first + 2 < starts.count ? starts[first + 2] : score.durationBeats
                    let start = starts.isEmpty ? 0 : starts[first]
                    player.seek(to: start)
                    player.loop = start...end
                }
            } label: {
                Label(player.loop == nil ? "循环两小节" : "退出循环", systemImage: "repeat")
                    .frame(minHeight: 46)
                    .foregroundStyle(player.loop == nil ? LakeColor.pearl : LakeColor.gold)
            }
            .accessibilityIdentifier("player.loop")
        }
        .font(.subheadline.weight(.medium))
    }
}

private struct KeyShape: Identifiable {
    let id: Int
    let box: CGRect
    let black: Bool
    static let pitches = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]

    static func octave(base: Int, width: CGFloat, height: CGFloat) -> [KeyShape] {
        let w = width / 8
        var result = [KeyShape]()
        for (index, interval) in [0, 2, 4, 5, 7, 9, 11, 12].enumerated() {
            let x = CGFloat(index) * w
            let white = CGRect(x: x + 0.75, y: 0, width: w - 1.5, height: height)
            result.append(KeyShape(id: base + interval, box: white, black: false))
            if [0, 2, 5, 7, 9].contains(interval) {
                let black = CGRect(x: x + 0.69 * w, y: 0, width: w * 0.62, height: height * 0.59)
                result.append(KeyShape(id: base + interval + 1, box: black, black: true))
            }
        }
        return result
    }
}

struct PlayableKeys: View {
    @ObservedObject var player: NativePlayer
    let interact: () -> Void
    @State private var touched: Int?
    @State private var pulse: Task<Void, Never>?
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        GeometryReader { box in
            let active = Set((player.score?.notes ?? []).filter {
                player.isPlaying && $0.beat <= player.beat && $0.beat + $0.duration > player.beat
            }.map { $0.midi })
            let keys = KeyShape.octave(base: player.score?.startingOctave ?? 60, width: box.size.width, height: box.size.height)
            ZStack(alignment: .topLeading) {
                ForEach(keys) { key in
                    keyView(key, down: active.contains(key.id) || touched == key.id)
                        .frame(width: key.box.width, height: key.box.height)
                        .position(x: key.box.midX, y: key.box.midY)
                        .zIndex(key.black ? 2 : 1)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 13))
        }
        .onDisappear { pulse?.cancel() }
    }

    private func keyView(_ key: KeyShape, down: Bool) -> some View {
        let name = KeyShape.pitches[key.id % 12] + String(key.id / 12 - 1)
        let top = key.black ? Color(white: 0.08) : LakeColor.pearl
        let bottom = key.black ? Color(white: 0.21) : Color.white
        return Button {
            interact()
            touched = key.id
            player.preview(midi: key.id)
            pulse?.cancel()
            pulse = Task {
                do { try await Task.sleep(nanoseconds: 280_000_000) } catch { return }
                touched = nil
            }
        } label: {
            RoundedRectangle(cornerRadius: 5)
                .fill(LinearGradient(colors: down ? [LakeColor.gold, .orange] : [top, bottom],
                                     startPoint: .top, endPoint: .bottom))
                .overlay(alignment: .bottom) {
                    if !key.black {
                        Text(name).font(.caption2.weight(.semibold)).foregroundStyle(LakeColor.ink)
                            .padding(.bottom, 9)
                    }
                }
                .shadow(color: .black.opacity(key.black ? 0.36 : 0), radius: 2, y: 4)
                .scaleEffect(y: down && !reduced ? 0.96 : 1, anchor: .top)
                .animation(reduced ? nil : .easeOut(duration: 0.12), value: down)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("琴键 \(name)")
        .accessibilityIdentifier("key.\(key.id)")
    }
}

// The horizontal axis is metrical beat time, even for pieces with tempo changes.
// The visible window, playhead, seeking and loop all use the same beat domain.
struct BeatRoll: View {
    @ObservedObject var player: NativePlayer
    let score: NativeScore
    let range: ClosedRange<Int>
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        Canvas { context, size in
            let window = min(12, score.durationBeats)
            let start = reduced ? floor(player.beat / window) * window : player.beat - window * 0.2
            let first = min(max(0, start), score.durationBeats - window)
            let unit = size.width / window
            let step = min(21, (size.height - 28) / CGFloat(range.count))
            let offset = (size.height - CGFloat(range.count) * step) * 0.5
            for pitch in range {
                let y = offset + CGFloat(range.upperBound - pitch) * step
                if pitch % 12 == 0 {
                    context.fill(Path(CGRect(x: 0, y: y, width: size.width, height: 1)), with: .color(.white.opacity(0.13)))
                }
            }
            for (i, beat) in score.measureStarts.enumerated() where beat >= first && beat <= first + window {
                let x = (beat - first) * unit
                context.fill(Path(CGRect(x: x, y: 0, width: 0.7, height: size.height)), with: .color(.white.opacity(0.24)))
                context.draw(Text("\(i + 1)").font(.caption2).foregroundColor(.white.opacity(0.7)),
                             at: CGPoint(x: x + 5, y: 5), anchor: .topLeading)
            }
            for note in score.notes where note.beat + note.duration > first && note.beat < first + window {
                let x = (note.beat - first) * unit
                let y = offset + CGFloat(range.upperBound - note.midi) * step
                let lit = player.beat >= note.beat && player.beat < note.beat + note.duration
                let color = note.hand == "left" ? Color.mint : LakeColor.gold
                let bar = CGRect(x: x, y: y, width: max(2, note.duration * unit - 2), height: max(2, step * 0.87))
                context.fill(Path(roundedRect: bar, cornerRadius: 3), with: .color(lit ? .white : color))
                if step >= 15 && bar.width >= 36 {
                    let name = KeyShape.pitches[note.midi % 12] + String(note.midi / 12 - 1)
                    context.draw(Text(name).font(.caption2).foregroundColor(LakeColor.ink),
                                 at: CGPoint(x: bar.midX, y: bar.midY))
                }
            }
            let x = (player.beat - first) * unit
            context.fill(Path(CGRect(x: x, y: 0, width: 2, height: size.height)), with: .color(.white))
        }
        .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14))
        .clipped()
        .accessibilityLabel("钢琴卷帘谱")
        .accessibilityValue("第 \((score.measureStarts.lastIndex { $0 <= player.beat } ?? 0) + 1) 小节")
    }
}
