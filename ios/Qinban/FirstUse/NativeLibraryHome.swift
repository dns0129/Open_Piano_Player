import SwiftUI

struct NativeLibraryHome: View {
    @EnvironmentObject private var journey: FirstJourney
    @State private var favorites = false
    @State private var playing: NativePiece?
    @State private var about = false
    @FocusState private var editing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced

    private var results: [NativePiece] {
        let all = NativeLibrary.search(journey.query).filter { !favorites || journey.profile.saved.contains($0.id) }
        if !journey.query.isEmpty { return all }
        let path = journey.profile.interest
        return all.filter(path.recommends) + all.filter { !path.recommends($0) }
    }

    var body: some View {
        GeometryReader { box in
            VStack(spacing: 12) {
                header
                searchBar
                if let error = journey.loadError { Text(error).foregroundStyle(.red) }
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if !favorites && journey.query.isEmpty, let selected = journey.chosen {
                            feature(selected, width: box.size.width)
                        }
                        HStack {
                            Text(journey.query.isEmpty ? (favorites ? "本机收藏" : "精选乐谱") : "搜索结果")
                                .font(.song(23))
                            Text("\(results.count)").font(.footnote.monospacedDigit()).foregroundStyle(.secondary)
                            Spacer()
                            Button {
                                favorites.toggle()
                            } label: {
                                Label(favorites ? "全部" : "收藏", systemImage: favorites ? "music.note.list" : "heart")
                                    .frame(minHeight: 44)
                            }.font(.subheadline.weight(.medium))
                        }
                        if results.isEmpty {
                            empty
                        } else {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 325), spacing: 34)], spacing: 0) {
                                ForEach(results) { piece in row(piece) }
                            }
                        }
                    }
                    .animation(reduced ? nil : .easeOut(duration: 0.22), value: favorites)
                    .padding(.bottom, 36)
                }
                .scrollDismissesKeyboard(.interactively)
            }
            .padding(.horizontal, box.size.width > 740 ? 38 : 21)
            .frame(maxWidth: 1200)
            .frame(maxWidth: .infinity)
        }
        .foregroundStyle(LakeColor.ink)
        .background(LakeColor.paper.ignoresSafeArea())
        .fullScreenCover(item: $playing) { piece in
            NativePractice(piece: piece, player: journey.player)
        }
        .sheet(isPresented: $about) {
            NativeCredits()
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Label("琴伴", systemImage: "pianokeys").font(.song(28))
            Spacer()
            Button { journey.tutorial() } label: {
                Image(systemName: "questionmark.circle").frame(width: 44, height: 44)
            }
            .accessibilityLabel("重看教程")
            .accessibilityIdentifier("library.replay")
            Menu {
                if let email = journey.account.session?.user.email { Text(email) }
                else { Text("离线体验 · 仅此设备") }
                Button("曲谱与音色来源") { about = true }
                Button(journey.account.session == nil ? "返回登录" : "退出登录") { journey.exit() }
                    .accessibilityIdentifier("library.logout")
            } label: {
                Image(systemName: "person.crop.circle").frame(width: 44, height: 44)
            }
            .accessibilityLabel("账号")
            .accessibilityIdentifier("library.account")
        }
        .font(.title2)
    }

    private var searchBar: some View {
        HStack {
            Image(systemName: "magnifyingglass")
            TextField(favorites ? "搜索本机收藏" : "搜索曲名、作曲家", text: $journey.query,
                      prompt: Text(favorites ? "搜索本机收藏" : "搜索曲名、作曲家").foregroundColor(LakeColor.ink.opacity(0.67)))
                .focused($editing).submitLabel(.search).autocorrectionDisabled()
                .accessibilityIdentifier("library.query")
            if !journey.query.isEmpty {
                Button { journey.query = "" } label: {
                    Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("清空搜索")
            }
        }.padding(.horizontal, 15).frame(minHeight: 50)
            .background(LakeColor.pine.opacity(0.075), in: Capsule())
    }

    private func feature(_ piece: NativePiece, width: CGFloat) -> some View {
        Button { open(piece) } label: {
            ZStack(alignment: .bottomLeading) {
                GeometryReader { area in
                    Image("EveningLake", bundle: .main).renderingMode(.original).resizable().scaledToFill()
                        .frame(width: area.size.width, height: area.size.height).clipped()
                    LinearGradient(colors: [.clear, LakeColor.night.opacity(0.88)], startPoint: .top, endPoint: .bottom)
                }
                HStack(alignment: .bottom) {
                    VStack(alignment: .leading, spacing: 7) {
                        Text(piece.title).font(.song(29)).lineLimit(2)
                        Text(piece.shortComposer).font(.subheadline.weight(.medium))
                    }
                    Spacer()
                    Text(journey.profile.recent == piece.id ? "继续练习" : "开始练习")
                        .font(.subheadline.bold()).padding(.horizontal, 15).frame(minHeight: 44)
                        .foregroundStyle(LakeColor.ink).background(LakeColor.pearl, in: Capsule())
                }.padding(20)
            }
            .frame(minHeight: width > 740 ? 254 : 180)
            .clipShape(RoundedRectangle(cornerRadius: 24)).foregroundStyle(LakeColor.pearl)
        }.buttonStyle(.plain).accessibilityIdentifier("library.feature")
    }

    private var empty: some View {
        VStack(spacing: 15) {
            Text(favorites && journey.query.isEmpty ? "点曲名旁的爱心，收藏在这台设备上。" : "没有找到匹配的乐谱，试试只输入曲名。")
            Button(favorites ? "搜索全部乐谱" : "清空搜索") {
                if favorites { favorites = false } else { journey.query = "" }
            }.frame(minHeight: 44)
        }.frame(maxWidth: .infinity).padding(.vertical, 32)
    }

    private func row(_ piece: NativePiece) -> some View {
        let saved = journey.profile.saved.contains(piece.id)
        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button { open(piece) } label: {
                    HStack(spacing: 12) {
                        PieceCover(piece: piece, side: 52)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(piece.title).font(.headline).fixedSize(horizontal: false, vertical: true)
                            Text(piece.shortComposer + " · " + piece.level + " · " + piece.meter)
                                .font(.footnote).foregroundStyle(LakeColor.ink.opacity(0.68))
                        }
                        Spacer(minLength: 0)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("piece." + piece.id)
                Button {
                    if saved { journey.profile.saved.remove(piece.id) }
                    else { journey.profile.saved.insert(piece.id) }
                    journey.persist()
                } label: {
                    Image(systemName: saved ? "heart.fill" : "heart")
                        .foregroundStyle(saved ? Color.red : LakeColor.pine)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel((saved ? "取消收藏" : "收藏") + piece.title)
                .accessibilityIdentifier("heart." + piece.id)
            }
            .padding(.vertical, 12)
            Divider()
        }
    }

    private func open(_ piece: NativePiece) {
        editing = false
        journey.choose(piece)
        guard journey.chosen == piece else { return }
        journey.player.seek(to: journey.profile.positions[piece.id] ?? 0)
        journey.player.speed = journey.profile.rates[piece.id] ?? 1
        journey.profile.recent = piece.id
        journey.persist()
        playing = piece
    }
}

private struct NativePractice: View {
    let piece: NativePiece
    @ObservedObject var player: NativePlayer
    @EnvironmentObject private var journey: FirstJourney
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var pitchRange = 48...72

    var body: some View {
        GeometryReader { box in
            VStack(spacing: 0) {
                HStack {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.down").frame(width: 44, height: 44)
                    }.accessibilityLabel("返回曲库").accessibilityIdentifier("practice.close")
                    Spacer()
                    Text(piece.title).font(.song(23)).lineLimit(2)
                    Spacer()
                    Button { player.stop() } label: {
                        Image(systemName: "backward.end.fill").frame(width: 44, height: 44)
                    }.accessibilityLabel("回到开头")
                }.padding(.vertical, 7)
                if let score = player.score {
                    ScrollView(showsIndicators: false) {
                        VStack(spacing: 20) {
                            HStack {
                                Text("钢琴卷帘谱").font(.subheadline.weight(.medium))
                                Spacer()
                                Text("左手").foregroundStyle(.mint)
                                Text("右手").foregroundStyle(LakeColor.gold)
                            }.font(.subheadline)
                            BeatRoll(player: player, score: score, range: pitchRange)
                                .frame(height: max(165, box.size.height * 0.43))
                            PlayableKeys(player: player, interact: {})
                                .frame(height: max(96, min(box.size.height * 0.15, 190)))
                            if let message = player.error {
                                Text(message).foregroundStyle(LakeColor.gold)
                            }
                        }
                    }
                    .onAppear {
                        let pitches = score.notes.map(\.midi)
                        pitchRange = (pitches.min() ?? 48)...(pitches.max() ?? 72)
                    }
                    HStack {
                        Text("第 \((score.measureStarts.lastIndex { $0 <= player.beat } ?? 0) + 1) 小节")
                        Spacer()
                        Text("\(Int((player.speed * piece.tempo).rounded())) BPM")
                    }.font(.subheadline.monospacedDigit()).padding(.top, 8)
                    Slider(value: Binding(get: { player.beat }, set: { value in
                        if let loop = player.loop, !loop.contains(value) { player.loop = nil }
                        player.seek(to: value)
                    }), in: 0...score.durationBeats)
                    .accessibilityLabel("播放进度")
                    Transport(player: player, interact: {}).frame(maxWidth: 505).padding(.bottom, 10)
                }
            }
            .padding(.horizontal, box.size.width > 740 ? 50 : 22)
        }
        .foregroundStyle(LakeColor.pearl).tint(LakeColor.gold)
        .background(LakeColor.night.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .onChange(of: phase) { value in if value != .active { store() } }
        .onDisappear { player.pause(); store() }
    }

    private func store() {
        journey.profile.positions[piece.id] = player.beat == player.score?.durationBeats ? 0 : player.beat
        journey.profile.rates[piece.id] = player.speed
        journey.persist()
    }
}

private struct NativeCredits: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                Section("音色") {
                    Text("全部曲目使用钢琴试听音色，包括吉他入门练习。")
                    ForEach(["ATTRIBUTION", "LICENSE"], id: \.self) { name in
                        if let url = Bundle.main.url(forResource: name, withExtension: "txt"),
                           let text = try? String(contentsOf: url, encoding: .utf8) {
                            NavigationLink(name == "LICENSE" ? "钢琴采样许可" : "钢琴采样来源") {
                                ScrollView { Text(text).padding().textSelection(.enabled) }
                            }
                        }
                    }
                }
                Section("曲谱") {
                    ForEach(NativeLibrary.items) { item in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(item.title).font(.headline)
                            Text(item.license).font(.footnote).textSelection(.enabled)
                        }
                    }
                }
            }.navigationTitle("曲谱与音色来源").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("完成") { dismiss() } }
        }
    }
}

struct PieceCover: View {
    let piece: NativePiece
    let side: CGFloat

    private static let sheet = Bundle.main.path(forResource: "score-covers", ofType: "webp")
        .flatMap { UIImage(contentsOfFile: $0) }

    var body: some View {
        Group {
            if let image = Self.sheet {
                Image(uiImage: image).resizable()
                    .frame(width: side * 3, height: side * 3)
                    .offset(x: -side * CGFloat(piece.art % 3), y: -side * CGFloat(piece.art / 3))
                    .frame(width: side, height: side, alignment: .topLeading)
            } else {
                Image(systemName: piece.level == "吉他" ? "guitars" : "pianokeys")
                    .frame(width: side, height: side)
                    .background(LakeColor.gold.opacity(0.22))
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: side * 0.2, style: .continuous))
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
