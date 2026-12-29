import SwiftUI
import Combine

struct NativeLibraryHome: View {
    private struct Selection: Equatable {
        let piece: NativePiece
        let preview: Bool
    }

    @EnvironmentObject private var journey: FirstJourney
    @State private var favorites = false
    @State private var playing: NativePiece?
    @State private var selection: Selection?
    @State private var preview: NativePiece?
    @State private var listening = false
    @State private var about = false
    @State private var recording: RecordingSpace?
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
            let matches = results
            let narrow = box.size.width < 380
            VStack(spacing: 12) {
                header
                searchBar
                if let error = journey.loadError { Text(error).foregroundStyle(.red) }
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if !favorites && journey.query.isEmpty, let selected = journey.libraryFeature {
                            feature(selected, width: box.size.width)
                        }
                        HStack(spacing: narrow ? 6 : 10) {
                            Text(journey.query.isEmpty ? (favorites ? "本机收藏" : "精选乐谱") : "搜索结果")
                                .font(.song(23)).lineLimit(1).minimumScaleFactor(0.76)
                            Text("\(matches.count)").font(.footnote.monospacedDigit()).foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                            styleMenu
                            Button {
                                favorites.toggle()
                            } label: {
                                Label(favorites ? "全部" : "收藏", systemImage: favorites ? "music.note.list" : "heart")
                                    .frame(minHeight: 44)
                            }.font(.subheadline.weight(.medium)).lineLimit(1)
                                .accessibilityIdentifier("library.favorites")
                        }
                        if matches.isEmpty {
                            empty
                        } else {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: max(1, min(326, box.size.width - 48))),
                                                         spacing: 28)], spacing: 0) {
                                ForEach(matches) { piece in row(piece, narrow: narrow) }
                            }
                        }
                    }
                    .animation(reduced ? nil : .easeOut(duration: 0.22), value: favorites)
                    .padding(.bottom, 36)
                }
                .scrollDismissesKeyboard(.interactively)
                if let preview {
                    LibraryAudition(piece: preview, player: journey.player,
                                    open: { open(preview) }, close: closePreview)
                        .transition(reduced ? .identity : .move(edge: .bottom).combined(with: .opacity))
                }
            }
            .padding(.horizontal, box.size.width > 740 ? 38 : (narrow ? 14 : 21))
            .animation(reduced ? nil : .easeOut(duration: 0.18), value: preview != nil)
            .frame(maxWidth: 1200)
            .frame(maxWidth: .infinity)
        }
        .foregroundStyle(LakeColor.ink)
        .background(LakeColor.paper.ignoresSafeArea())
        .onReceive(journey.player.$isPlaying.removeDuplicates()) {
            if listening != $0 { listening = $0 }
        }
        .task(id: selection) {
            guard let request = selection else { return }
            let ready = await journey.prepareLibraryPiece(request.piece, preview: request.preview)
            guard !Task.isCancelled, selection == request else { return }
            selection = nil
            preview = nil
            guard ready else { return }
            if request.preview {
                preview = request.piece
                journey.player.play()
            } else {
                playing = request.piece
            }
        }
        .fullScreenCover(item: $playing) { piece in
            NativePractice(piece: piece, player: journey.player, style: journey.profile.notation ?? .numbered)
        }
        .fullScreenCover(item: $recording, onDismiss: { journey.recordingSpace?.close() }) { profile in
            RecordingStudio(space: profile, style: journey.profile.notation ?? .numbered)
        }
        .sheet(isPresented: $about) {
            NativeCredits()
        }
    }

    private var styleMenu: some View {
        let selected = journey.profile.notation ?? .numbered
        return Menu {
            ForEach(PracticeStyle.allCases, id: \.self) { style in
                Button {
                    journey.profile.notation = style
                    journey.persist()
                } label: {
                    if style == selected { Label(style.label, systemImage: "checkmark") }
                    else { Text(style.label) }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(selected.label).font(.subheadline.weight(.medium)).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption2.weight(.bold))
            }
            .padding(.horizontal, 5).frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("打开乐谱的方式").accessibilityValue(selected.label)
        .accessibilityIdentifier("library.notation")
    }

    private var header: some View {
        HStack(spacing: 5) {
            Label("琴伴", systemImage: "pianokeys").font(.song(28)).lineLimit(1).minimumScaleFactor(0.74)
            Spacer(minLength: 0)
            if let profile = journey.recordingSpace {
                Button {
                    editing = false
                    closePreview()
                    journey.player.pause()
                    recording = profile
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "waveform")
                        Text("音频转谱").lineLimit(1).minimumScaleFactor(0.82)
                    }.font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 10).frame(minHeight: 34)
                        .background(LakeColor.pine.opacity(0.09), in: Capsule())
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("library.transcribe")
            }
            Button { closePreview(); journey.tutorial() } label: {
                Image(systemName: "questionmark.circle").frame(width: 44, height: 44)
            }
            .accessibilityLabel("重看教程")
            .accessibilityIdentifier("library.replay")
            Menu {
                if let email = journey.account.session?.user.email { Text(email) }
                else { Text("离线体验 · 仅此设备") }
                Button("曲谱与音色来源") { closePreview(); about = true }
                Button(journey.account.session == nil ? "返回登录" : "退出登录") { closePreview(); journey.exit() }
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

    private func row(_ piece: NativePiece, narrow: Bool) -> some View {
        let saved = journey.profile.saved.contains(piece.id)
        let active = preview == piece && listening
        return VStack(spacing: 0) {
            HStack(spacing: 0) {
                Button { open(piece) } label: {
                    HStack(spacing: narrow ? 8 : 12) {
                        PieceCover(piece: piece, side: narrow ? 44 : 52)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(piece.title).font(.headline).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                                .foregroundStyle(active ? LakeColor.pine : LakeColor.ink)
                            Text(piece.shortComposer + " · " + piece.level + " · " + piece.meter)
                                .font(.footnote).foregroundStyle(LakeColor.ink.opacity(0.72))
                                .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                    }.padding(.trailing, 4).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("piece." + piece.id)
                Button {
                    editing = false
                    if preview == piece, selection == nil { journey.player.toggle() }
                    else { selection = Selection(piece: piece, preview: true) }
                } label: {
                    Group {
                        if selection?.piece == piece {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: active ? "pause.fill" : "play.fill")
                                .font(.system(size: 13, weight: .medium))
                                .offset(x: active ? 0 : 1)
                        }
                    }
                    .foregroundStyle(active ? LakeColor.paper : LakeColor.pine)
                    .frame(width: 34, height: 34)
                    .background(active ? LakeColor.pine : LakeColor.pine.opacity(0.08), in: Circle())
                    .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel((active ? "暂停试听" : "试听") + piece.title)
                .accessibilityIdentifier("library.listen." + piece.id)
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
        selection = Selection(piece: piece, preview: false)
    }

    private func closePreview() {
        selection = nil
        if preview != nil { journey.player.pause() }
        preview = nil
    }
}

// Only the small transport follows playback ticks. Scrolling and searching
// the catalogue should not recalculate every row on each audio update.
private struct LibraryAudition: View {
    let piece: NativePiece
    @ObservedObject var player: NativePlayer
    let open, close: () -> Void

    var body: some View {
        VStack(spacing: 5) {
            if let issue = player.error {
                Text(issue).font(.footnote).foregroundStyle(.red)
            }
            HStack(spacing: 6) {
                Button(action: open) {
                    HStack(spacing: 10) {
                        PieceCover(piece: piece, side: 40)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(piece.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                            Text("查看乐谱").font(.caption).foregroundStyle(LakeColor.pine)
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("library.preview.open")
                Button { player.toggle() } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                        .frame(width: 44, height: 44).foregroundStyle(LakeColor.paper)
                        .background(LakeColor.pine, in: Circle())
                }
                .accessibilityLabel(player.isPlaying ? "暂停试听" : "继续试听")
                .accessibilityIdentifier("library.preview.play")
                Button(action: close) {
                    Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("结束试听").accessibilityIdentifier("library.preview.close")
            }
            ProgressView(value: min(1, max(0, player.beat / (player.score?.durationBeats ?? 1))))
                .tint(LakeColor.pine).accessibilityLabel("试听进度")
        }
        .buttonStyle(.plain)
        .padding(.top, 10).padding(.bottom, 6)
        .overlay(alignment: .top) { Divider() }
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
                if let url = Bundle.main.url(forResource: "QinbanSymbols-OFL", withExtension: "txt"),
                   let license = try? String(contentsOf: url, encoding: .utf8) {
                    Section("乐谱字体") {
                        NavigationLink("Qinban Symbols · 字体许可") {
                            ScrollView { Text(license).padding().textSelection(.enabled) }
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
