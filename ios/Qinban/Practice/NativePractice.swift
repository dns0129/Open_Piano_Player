import SwiftUI

struct NativePractice: View {
    let piece: NativePiece
    @ObservedObject var player: NativePlayer
    @EnvironmentObject private var journey: FirstJourney
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var style: PracticeStyle
    @State private var notation: PracticeNotation?
    @State private var reading = ReadingPosition()
    @State private var pitchRange = 48...72
    @State private var keysVisible = false
    @State private var pickingPage = false
    @Namespace private var selector

    init(piece: NativePiece, player: NativePlayer, style: PracticeStyle) {
        self.piece = piece
        self.player = player
        _style = State(initialValue: style)
    }

    private var roll: Bool { style == .roll }
    private var foreground: Color { roll ? LakeColor.pearl : LakeColor.ink }
    private var accent: Color { roll ? LakeColor.gold : LakeColor.pine }

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size
            let tablet = UIDevice.current.userInterfaceIdiom == .pad
            let grid = PracticeGrid(tablet: tablet, landscape: size.width > size.height)
            let wide = size.width >= 650
            let dense = size.height < 515
            let padding: CGFloat = wide ? min(32, size.width * 0.027) : 12
            if let score = player.score, let notation {
                let count = notation.bars.count
                let bar = notation.barIndex(at: player.beat)
                let page = reading.page(for: bar, count: count, grid: grid)
                VStack(spacing: 0) {
                    header(size: size, grid: grid, notation: notation, page: page)
                        .padding(.horizontal, max(6, padding - 6))
                        .padding(.vertical, dense ? 0 : 5)
                    Divider()
                    if let error = player.error {
                        Text(error).font(.footnote).foregroundStyle(roll ? LakeColor.gold : .red)
                            .padding(.horizontal, padding).accessibilityAddTraits(.isStaticText)
                    }
                    if roll {
                        rollSurface(score: score, dense: dense).padding(.horizontal, padding)
                    } else if ScoreFace.shared.complete {
                        ScoreBook(notation: notation, grid: grid, style: style, page: page,
                                  beat: player.beat, bar: bar, reducedMotion: reduced,
                                  turn: { turn($0, grid: grid, count: count) }, seek: seek)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .padding(.horizontal, padding)
                        if keysVisible {
                            keys(height: min(148, max(52, size.height * 0.135)))
                                .padding(.horizontal, padding).padding(.bottom, dense ? 2 : 8)
                        }
                    } else {
                        Spacer()
                        Text("乐谱字体加载失败，可以切到卷帘继续练习。")
                            .multilineTextAlignment(.center).padding()
                        Spacer()
                    }
                    Divider()
                    practiceBar(score: score, bar: bar, compact: size.width < 600)
                        .padding(.horizontal, padding).padding(.vertical, dense ? 1 : 6)
                }
                .confirmationDialog("选择页码", isPresented: $pickingPage) {
                    ForEach(0..<grid.pages(count), id: \.self) { i in
                        let range = grid.range(page: i, count: count)
                        Button("第 \(i + 1) 页　\(range.lowerBound + 1)–\(range.upperBound) 小节") {
                            turn(i, grid: grid, count: count)
                        }
                    }
                    Button("取消", role: .cancel) {}
                }
            } else {
                ProgressView("正在排谱").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .foregroundStyle(foreground)
        .tint(accent)
        .background((roll ? LakeColor.night : LakeColor.paper).ignoresSafeArea())
        .preferredColorScheme(roll ? .dark : .light)
        .task(id: piece.id) {
            guard let score = player.score, score.id == piece.id, notation == nil else { return }
            let job = Task.detached(priority: .userInitiated) { PracticeNotation(score) }
            let prepared = await job.value
            guard !Task.isCancelled, player.score?.id == score.id else { return }
            let pitches = score.notes.map(\.midi)
            pitchRange = (pitches.min() ?? 48)...(pitches.max() ?? 72)
            notation = prepared
        }
        .onChange(of: phase) { value in if value != .active { store() } }
        .onChange(of: player.isPlaying) { active in if active { reading.follow() } }
        .onDisappear { player.pause(); store() }
    }

    @ViewBuilder
    private func header(size: CGSize, grid: PracticeGrid, notation: PracticeNotation, page: Int) -> some View {
        let wide = size.width >= 650
        let dense = size.height < 515
        let count = notation.bars.count
        let meter = notation.bars[grid.range(page: page, count: count).lowerBound].meter
        let signature = meter.map(String.init).joined(separator: "/")
        let subtitle = style == .numbered ? "1=C  ·  \(signature)" : signature
        VStack(spacing: 0) {
            HStack(spacing: wide ? 10 : 3) {
                Button { dismiss() } label: {
                    Image(systemName: "chevron.down").font(.system(size: 17, weight: .semibold))
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("返回曲库").accessibilityIdentifier("practice.close")
                VStack(alignment: .leading, spacing: 1) {
                    Text(piece.title).font(.song(wide ? 22 : 20)).lineLimit(1).minimumScaleFactor(0.73)
                        .accessibilityLabel(piece.fullTitle)
                    if !dense || !roll {
                        Text(size.width > 770 ? "\(piece.shortComposer)  ·  \(subtitle)" : subtitle)
                            .font(.caption.monospacedDigit()).foregroundStyle(foreground.opacity(0.71))
                            .lineLimit(1).minimumScaleFactor(0.78)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if wide {
                    modes.frame(width: min(272, size.width * 0.35))
                    Spacer(minLength: 0).frame(maxWidth: max(0, (size.width - 762) / 2))
                }
                if !roll {
                    Button {
                        keysVisible.toggle()
                    } label: {
                        Image(systemName: "pianokeys")
                            .font(.system(size: 20, weight: .medium))
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                            .background(keysVisible ? LakeColor.pine.opacity(0.12) : Color.clear, in: Circle())
                    }
                    .accessibilityLabel(keysVisible ? "收起琴键" : "展开琴键")
                    .accessibilityIdentifier("practice.keys")
                    if wide { pager(grid: grid, page: page, count: count) }
                } else if wide {
                    handLegend
                }
            }
            if !wide {
                HStack(spacing: 0) {
                    modes.frame(maxWidth: 224)
                    Spacer(minLength: 0)
                    if roll { handLegend }
                    else { pager(grid: grid, page: page, count: count) }
                }
            }
        }
        .buttonStyle(.plain)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private var modes: some View {
        HStack(spacing: 0) {
            ForEach(PracticeStyle.allCases, id: \.self) { option in
                let selected = style == option
                Button { style = option } label: {
                    Text(option.label)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1).minimumScaleFactor(0.72)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .foregroundStyle(selected ? (roll ? LakeColor.night : .white) : foreground)
                        .background {
                            if selected {
                                Capsule().fill(roll ? LakeColor.pearl : LakeColor.pine)
                                    .matchedGeometryEffect(id: "mode", in: selector)
                            }
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("practice." + option.rawValue)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.horizontal, 4)
        .background(foreground.opacity(roll ? 0.12 : 0.065), in: Capsule())
        .animation(reduced ? nil : .easeOut(duration: 0.16), value: style)
    }

    private var handLegend: some View {
        HStack(spacing: 14) {
            Text("左手").foregroundStyle(.mint)
            Text("右手").foregroundStyle(LakeColor.gold)
        }.font(.subheadline.weight(.medium)).padding(.horizontal, 9)
    }

    private func pager(grid: PracticeGrid, page: Int, count: Int) -> some View {
        let total = grid.pages(count)
        return HStack(spacing: 0) {
            Button { turn(page - 1, grid: grid, count: count) } label: {
                Image(systemName: "chevron.left").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .disabled(page == 0).opacity(page == 0 ? 0.32 : 1)
            .keyboardShortcut(.leftArrow, modifiers: [])
            .accessibilityLabel("上一页").accessibilityIdentifier("practice.previous")
            Button { pickingPage = true } label: {
                Text("\(page + 1) / \(total)")
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .lineLimit(1).minimumScaleFactor(0.70)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("practice.page").accessibilityLabel("选择页码")
            .accessibilityValue("\(page + 1)/\(total)")
            Button { turn(page + 1, grid: grid, count: count) } label: {
                Image(systemName: "chevron.right").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .disabled(page + 1 >= total).opacity(page + 1 >= total ? 0.32 : 1)
            .keyboardShortcut(.rightArrow, modifiers: [])
            .accessibilityLabel("下一页").accessibilityIdentifier("practice.next")
        }.font(.body.weight(.medium))
    }

    private func rollSurface(score: NativeScore, dense: Bool) -> some View {
        GeometryReader { viewport in
            let height = max(48, min(dense ? 77 : 180, viewport.size.height * 0.25))
            VStack(spacing: dense ? 5 : 14) {
                BeatRoll(player: player, score: score, range: pitchRange)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("钢琴卷帘谱")
                keys(height: height)
            }
            .padding(.vertical, dense ? 4 : 12)
        }
    }

    private func keys(height: CGFloat) -> some View {
        PlayableKeys(player: player, interact: {})
            .frame(height: height)
            .padding(4)
            .background(LakeColor.night, in: RoundedRectangle(cornerRadius: 15))
    }

    private func practiceBar(score: NativeScore, bar: Int, compact: Bool) -> some View {
        let bpm = Int((player.speed * (score.tempoMap?.last { $0.beat <= player.beat }?.bpm ?? piece.tempo)).rounded())
        return VStack(spacing: 1) {
            if compact { progress(score: score, bar: bar) }
            HStack(spacing: compact ? 3 : 12) {
                Button {
                    player.pause()
                    player.loop = nil
                    player.seek(to: 0)
                    reading.follow()
                } label: {
                    Image(systemName: "backward.end.fill").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("回到开头").accessibilityIdentifier("practice.rewind")
                Button {
                    if !player.isPlaying { reading.follow() }
                    player.toggle()
                } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                        .font(.body.weight(.bold))
                        .foregroundStyle(roll ? LakeColor.night : .white)
                        .frame(width: 46, height: 46)
                        .background(roll ? LakeColor.pearl : LakeColor.pine, in: Circle())
                }
                .keyboardShortcut(.space, modifiers: [])
                .accessibilityLabel(player.isPlaying ? "暂停" : "播放")
                .accessibilityIdentifier("player.play")
                if compact { Spacer(minLength: 0) }
                else { progress(score: score, bar: bar) }
                Button {
                    player.speed = player.speed == 1 ? 0.75 : 1
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "metronome")
                        Text("\(bpm) BPM").monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                    }
                    .frame(minHeight: 44).padding(.horizontal, 6)
                    .background(player.speed == 1 ? Color.clear : accent.opacity(0.14), in: Capsule())
                }
                .accessibilityLabel(player.speed == 1 ? "慢一点" : "恢复原速")
                .accessibilityValue("每分钟 \(bpm) 拍").accessibilityIdentifier("player.slow")
                Button {
                    reading.follow()
                    player.toggleTwoBarLoop()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "repeat")
                        if !compact { Text(player.loop == nil ? "循环" : "退出").lineLimit(1) }
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .padding(.horizontal, compact ? 0 : 6)
                    .background(player.loop == nil ? Color.clear : accent.opacity(0.16), in: Capsule())
                }
                .accessibilityLabel(player.loop == nil ? "循环两小节" : "退出循环")
                .accessibilityAddTraits(player.loop != nil ? .isSelected : [])
                .accessibilityIdentifier("player.loop")
            }
        }.buttonStyle(.plain).font(.subheadline.weight(.medium))
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private func progress(score: NativeScore, bar: Int) -> some View {
        HStack(spacing: 10) {
            Button { reading.follow() } label: {
                HStack(spacing: 4) {
                    if reading.heldPage != nil && !roll { Image(systemName: "scope") }
                    Text("第 \(bar + 1) 小节").monospacedDigit().lineLimit(1).minimumScaleFactor(0.76)
                }
                .frame(minWidth: 69, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("定位到正在播放的小节").accessibilityValue(String(bar + 1))
            .accessibilityIdentifier("practice.playhead")
            Slider(value: Binding(get: { player.beat }, set: seek), in: 0...score.durationBeats)
                .accessibilityLabel("播放进度").accessibilityIdentifier("practice.slider")
        }
    }

    private func turn(_ page: Int, grid: PracticeGrid, count: Int) {
        reading.turn(to: page, count: count, grid: grid)
    }

    private func seek(_ beat: Double) {
        reading.follow()
        if let loop = player.loop, beat < loop.lowerBound || beat >= loop.upperBound { player.loop = nil }
        player.seek(to: beat)
    }

    private func store() {
        guard player.score?.id == piece.id else { return }
        journey.profile.positions[piece.id] = player.beat == player.score?.durationBeats ? 0 : player.beat
        journey.profile.rates[piece.id] = player.speed
        journey.profile.notation = style
        journey.persist()
    }
}
