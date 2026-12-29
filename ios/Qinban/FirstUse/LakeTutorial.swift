import SwiftUI

private struct SlideFrames: PreferenceKey {
    static var defaultValue: [Int: CGFloat] = [:]
    static func reduce(value: inout [Int: CGFloat], nextValue: () -> [Int: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

struct LakeTutorial: View {
    @EnvironmentObject private var journey: FirstJourney
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.scenePhase) private var phase
    @Environment(\.verticalSizeClass) private var orientation
    @Environment(\.dynamicTypeSize) private var type
    @State private var page = 0
    @State private var pan: CGFloat = 0
    @GestureState(resetTransaction: Transaction(animation: .spring(response: 0.52, dampingFraction: 0.87))) private var sweep: CGFloat = 0
    @State private var paused = false
    @State private var fraction = 0.0
    @State private var text = ""
    @FocusState private var editing: Bool

    private var automatic: Bool { !paused && !voiceOver && !reduced && !editing && phase == .active }
    private var curve: Animation? { reduced ? nil : .spring(response: 0.52, dampingFraction: 0.87) }

    var body: some View {
        GeometryReader { box in
            let wide = (box.size.width >= 940 || (box.size.width >= 610 && orientation == .compact)) && !type.isAccessibilitySize
            let h = box.size.height
            let w = box.size.width
            let side = wide ? min(508, w * 0.51) : w
            let artH = wide ? h : max(90, min(w * 0.93, h - (type.isAccessibilitySize ? 570 : 416)))
            let artW = wide ? w - side + 66 : w
            let inset = box.safeAreaInsets
            ZStack(alignment: .topLeading) {
                LakeColor.night.ignoresSafeArea()
                LakeScene(kind: .journey, progress: reduced ? 0.5 : pan + sweep, wide: wide)
                    .frame(width: artW + inset.leading + (wide ? 0 : inset.trailing),
                           height: artH + inset.top + (wide ? inset.bottom : 0))
                    .offset(x: -inset.leading, y: -inset.top)
                // On iPad the illustration occupies most of the screen. It is a
                // swipe surface too, with the same direction and end stops as the pager.
                Color.clear.frame(width: artW, height: artH)
                    .contentShape(Rectangle())
                    .gesture(artGesture(width: artW))
                    .accessibilityHidden(true)
                if wide { QinbanMark(size: 38).padding(34).allowsHitTesting(false) }
                VStack(spacing: 0) {
                    header.padding(.top, wide ? 20 : 8)
                    Spacer(minLength: 0)
                    VStack(spacing: 0) {
                        progress
                        pager
                        footer
                    }
                    .frame(height: wide ? max(190, min(h - 89, 580)) : max(150, h - artH + 28))
                    .frame(maxWidth: 590)
                    if wide { Spacer(minLength: 0) }
                }
                .frame(width: side, height: h)
                .frame(width: w, alignment: .trailing)
            }
            .frame(width: w, height: h)
        }
        .foregroundStyle(LakeColor.pearl)
        .tint(LakeColor.gold)
        .task(id: "\(automatic)-\(page)") {
            fraction = 0
            guard automatic else { return }
            let start = ContinuousClock.now
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 64_000_000) } catch { return }
                let interval = start.duration(to: .now).components
                let elapsed = Double(interval.seconds) + Double(interval.attoseconds) / 1e18
                fraction = min(1, elapsed / 9)
                guard fraction < 1 else {
                    if page == 2 { paused = true }
                    else { withAnimation(curve) { page += 1 } }
                    return
                }
            }
        }
        .onChange(of: page) { current in
            journey.player.pause()
            if current == 2 { journey.preparePractice(from: matches) }
            editing = false
            withAnimation(curve) { pan = CGFloat(current) * 0.5 }
        }
        .onChange(of: editing) { if $0 { paused = true } }
        .onDisappear { journey.player.pause() }
    }

    private func artGesture(width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 10)
            .updating($sweep) { drag, state, _ in
                guard abs(drag.translation.width) > abs(drag.translation.height) else { return }
                state = min(0.5, max(-0.5, -drag.translation.width / max(1, width) * 0.5))
            }
            .onChanged { _ in paused = true }
            .onEnded { drag in
                let distance = drag.predictedEndTranslation.width
                guard abs(distance) > min(90, width * 0.18),
                      abs(drag.translation.width) > abs(drag.translation.height) else { return }
                go(min(2, max(0, page + (distance < 0 ? 1 : -1))))
            }
    }

    private var header: some View {
        HStack {
            if !reduced && !voiceOver {
                Button {
                    if editing { editing = false }
                    paused.toggle()
                    if !paused { journey.player.pause() }
                } label: {
                    Image(systemName: paused ? "play.fill" : "pause.fill")
                        .font(.footnote)
                        .frame(width: 44, height: 44).background(LakeColor.night.opacity(0.54), in: Circle())
                        .overlay(Circle().stroke(.white.opacity(0.32)))
                }
                .accessibilityLabel(paused ? "继续自动翻页" : "暂停自动翻页")
                .accessibilityIdentifier("tour.auto")
            }
            Spacer()
            Button {
                journey.finishTutorial()
            } label: {
                Text("跳过").font(.subheadline.weight(.medium))
                    .padding(.horizontal, 16).frame(minHeight: 44)
                    .background(LakeColor.night.opacity(0.54), in: Capsule())
            }
            .accessibilityIdentifier("tour.skip")
        }
        .padding(.horizontal, 24)
    }

    private var progress: some View {
        HStack(spacing: 9) {
            ForEach(0..<3) { i in
                Button { go(i) } label: {
                    GeometryReader { bar in
                        let fill = i < page ? 1.0 : i != page ? 0 : automatic ? max(0.10, fraction) : 1.0
                        ZStack(alignment: .leading) {
                            Capsule().fill(.white.opacity(0.2))
                            Capsule().fill(LakeColor.gold).frame(width: bar.size.width * fill)
                        }.frame(height: 3)
                    }
                    .frame(height: 3)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(["选择兴趣", "找谱试听", "慢练一段"][i])
                .accessibilityIdentifier("tour.step.\(i)")
                .accessibilityAddTraits(page == i ? .isSelected : [])
            }
        }
        .padding(.horizontal, 28)
    }

    private var pager: some View {
        TabView(selection: $page) {
            ForEach(0..<3) { i in
                ScrollView(showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 18) {
                        if i == 0 { interests }
                        if i == 1 { search }
                        if i == 2 {
                            Text("慢一点，听清每个音").font(.song(29))
                            if let item = journey.chosen {
                                TutorialPiano(piece: item, player: journey.player, interact: { paused = true })
                            }
                        }
                        if let message = journey.loadError {
                            Text(message).font(.subheadline).foregroundStyle(LakeColor.gold)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 28)
                    .padding(.bottom, 6)
                }
                .scrollDismissesKeyboard(.interactively)
                .background {
                    GeometryReader { geo in
                        Color.clear.preference(key: SlideFrames.self, value: [
                            i: (CGFloat(i) - geo.frame(in: .named("slides")).minX / max(1, geo.size.width)) * 0.5
                        ])
                    }
                }
                .tag(i)
                .accessibilityHidden(page != i)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .coordinateSpace(name: "slides")
        .onPreferenceChange(SlideFrames.self) { frames in
            if !reduced, let value = frames[page], abs(value - pan) < 0.52 {
                pan = value
            }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in paused = true })
    }

    private var interests: some View {
        Group {
            Text("想从哪一首开始？").font(.song(29))
            HStack(alignment: .top, spacing: 12) {
                ForEach(MusicPath.allCases, id: \.self) { path in
                    let selected = journey.profile.interest == path
                    Button {
                        paused = true
                        withAnimation(curve) { journey.select(path) }
                    } label: {
                        VStack(spacing: 10) {
                            Image(systemName: path.icon)
                                .font(.system(size: 25, weight: .medium))
                                .frame(height: 32)
                            Text(path.rawValue).font(.subheadline.weight(.medium))
                        }
                        .frame(maxWidth: .infinity, minHeight: 84)
                        .padding(.vertical, 6)
                        .background(selected ? LakeColor.pearl : .white.opacity(0.078), in: RoundedRectangle(cornerRadius: 20))
                        .foregroundStyle(selected ? LakeColor.night : LakeColor.pearl)
                    }
                    .accessibilityIdentifier("interest." + path.firstID)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            if let item = journey.chosen {
                PreviewRow(item: item, player: journey.player) {
                    paused = true
                    journey.player.toggle()
                }
                .id(item.id)
                .transition(reduced ? .opacity : .opacity.combined(with: .offset(y: 8)))
            }
        }
    }

    private var matches: [NativePiece] {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let catalogue = NativeLibrary.items.filter(journey.profile.interest.recommends)
            guard let chosen = journey.chosen else { return catalogue }
            return [chosen] + catalogue.filter { $0 != chosen }
        }
        return NativeLibrary.search(text)
    }

    private var search: some View {
        Group {
            Text("找一首你喜欢的曲子").font(.song(28))
            HStack(spacing: 9) {
                Image(systemName: "magnifyingglass")
                TextField("搜索曲名、作曲家", text: $text,
                          prompt: Text("搜索曲名、作曲家").foregroundColor(LakeColor.pearl.opacity(0.72)))
                    .focused($editing).autocorrectionDisabled()
                    .submitLabel(.search)
                    .accessibilityIdentifier("tour.query")
                if !text.isEmpty {
                    Button { text = ""; paused = true } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                    }.accessibilityLabel("清空搜索")
                } else {
                    Button("试搜贝多芬") { paused = true; text = "贝多芬"; editing = false }
                        .font(.footnote).foregroundStyle(LakeColor.gold).fixedSize()
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("tour.example")
                }
            }
            .padding(.horizontal, 14).frame(minHeight: 50)
            .background(.white.opacity(0.11), in: RoundedRectangle(cornerRadius: 15))
            if matches.isEmpty {
                Text("没找到这首曲子，试试只输入曲名。").font(.subheadline)
            } else {
                VStack(spacing: 2) {
                    ForEach(matches.prefix(3)) { item in
                        PreviewRow(item: item, player: journey.player, compact: true) {
                            paused = true
                            editing = false
                            if journey.chosen != item { journey.choose(item) }
                            if journey.chosen == item { journey.player.toggle() }
                        }
                    }
                    if matches.count > 3 {
                        Button("查看全部 \(matches.count) 首") {
                            journey.query = text
                            journey.finishTutorial()
                        }.font(.footnote).frame(minHeight: 44).foregroundStyle(LakeColor.gold)
                    }
                }
            }
        }
    }

    private var footer: some View {
        HStack {
            if page > 0 {
                Button { go(page - 1) } label: {
                    Image(systemName: "chevron.left").font(.headline)
                        .frame(width: 54, height: 54)
                        .overlay(Circle().stroke(.white.opacity(0.25)))
                }
                .accessibilityLabel("上一步")
            }
            Button {
                if page == 2 { journey.finishTutorial() }
                else if page == 1 && matches.isEmpty { text = ""; go(0) }
                else { go(page + 1) }
            } label: {
                Text(page == 1 && matches.isEmpty ? "重新选曲" : ["试试找谱", "练习这一首", "进入曲库"][page])
            }
            .buttonStyle(LakeButton())
            .accessibilityIdentifier("tour.next")
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 12)
    }

    private func go(_ target: Int) {
        paused = true
        editing = false
        withAnimation(curve) { page = target }
    }
}

struct PreviewRow: View {
    let item: NativePiece
    @ObservedObject var player: NativePlayer
    var compact = false
    let play: () -> Void

    var body: some View {
        let selected = item.id == player.score?.id
        let active = selected && player.isPlaying
        Button(action: play) {
            HStack(spacing: 12) {
                PieceCover(piece: item, side: compact ? 40 : 50)
                VStack(alignment: .leading, spacing: 5) {
                    Text(item.title).font(.song(compact ? 17 : 21)).lineLimit(2)
                    Text(item.shortComposer + " · " + item.level).font(.footnote)
                        .foregroundStyle(LakeColor.pearl.opacity(0.77)).lineLimit(2)
                }
                Spacer()
                if active { PulseBars(active: true).foregroundStyle(LakeColor.gold) }
                Image(systemName: active ? "pause.fill" : "play.fill")
                    .font(.system(size: 15))
                    .frame(width: 42, height: 42)
                    .foregroundStyle(selected ? LakeColor.night : LakeColor.pearl)
                    .background(selected ? LakeColor.gold : .white.opacity(0.12), in: Circle())
            }
            .contentShape(Rectangle())
            .frame(minHeight: compact ? 54 : 65)
        }
        .accessibilityLabel((active ? "暂停" : "试听") + item.title)
        .accessibilityIdentifier("listen." + item.id)
    }
}
