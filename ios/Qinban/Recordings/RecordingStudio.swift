import SwiftUI
import AVFoundation
import UniformTypeIdentifiers

@MainActor
struct RecordingStudio: View {
    @StateObject private var desk: RecordingDesk
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var importing = false
    @State private var confirming = false
    @State private var removing: RecordingShelf.Entry?
    @State private var renaming = false
    @State private var name = ""

    init(space: RecordingSpace, style: PracticeStyle) {
        _desk = StateObject(wrappedValue: RecordingDesk(space: space, style: style))
    }

    var body: some View {
        ZStack {
            LakeColor.paper.ignoresSafeArea()
            VStack(spacing: 0) {
                header
                Divider()
                if let printout = desk.printout {
                    RecordingReader(desk: desk, player: desk.player, original: desk.original, printout: printout)
                } else if let file = desk.file {
                    RecordingSetup(desk: desk, file: file, importing: $importing)
                } else {
                    library
                }
            }
            .disabled(desk.busy != nil)
            .accessibilityHidden(desk.busy != nil)
            if let label = desk.busy {
                Color.black.opacity(0.12).ignoresSafeArea()
                VStack(spacing: 16) {
                    if let progress = desk.progress {
                        ProgressView(value: progress).tint(LakeColor.pine)
                    } else { ProgressView() }
                    Text(label).font(.headline)
                    if desk.canCancel {
                        Button("取消", action: desk.cancel).frame(minHeight: 44)
                            .accessibilityIdentifier("recordings.cancel")
                    }
                }
                .padding(26).frame(maxWidth: 280)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
            }
        }
        .foregroundStyle(LakeColor.ink)
        .tint(LakeColor.pine)
        .preferredColorScheme(.light)
        .interactiveDismissDisabled()
        .animation(reduced ? nil : .easeOut(duration: 0.18), value: desk.file != nil)
        .onAppear { desk.open() }
        .onDisappear { desk.pause() }
        .onChange(of: phase) { value in if value != .active { desk.pause() } }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in
            desk.pause()
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.audio]) { result in
            switch result {
            case let .success(url): desk.select(url)
            case let .failure(error):
                if (error as? CocoaError)?.code != .userCancelled {
                    desk.notice = "没有读取到录音，请在“文件”中确认录音可用后重试。"
                }
            }
        }
        .alert("请检查后重试", isPresented: Binding(get: { desk.notice != nil },
                                                   set: { if !$0 { desk.notice = nil } })) {
            Button("好", role: .cancel) {}
        } message: { Text(desk.notice ?? "") }
        .alert("保存到我的转谱", isPresented: $renaming) {
            TextField("乐谱名称", text: $name)
            Button("取消", role: .cancel) {}
            Button("保存") { desk.save(as: name) }
                .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.count > 100)
        } message: { Text("名称最多 100 字。仅在本机保存乐谱，原录音不随谱保存。") }
        .alert("放弃未保存的更改？", isPresented: $confirming) {
            Button("继续编辑", role: .cancel) {}
            Button("放弃更改", role: .destructive) { desk.backToList() }
        } message: { Text("已保存的版本和原录音都会保留。") }
        .alert("删除这份转谱？", isPresented: Binding(get: { removing != nil },
                                                    set: { if !$0 { removing = nil } }),
               presenting: removing) { entry in
            Button("取消", role: .cancel) {}
            Button("删除", role: .destructive) { desk.remove(entry.id) }
        } message: { entry in
            Text("“\(entry.title)”将从本机移除，不能撤销。原录音不受影响。")
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Button {
                desk.pause()
                if desk.dirty { confirming = true }
                else if desk.file != nil || desk.printout != nil { desk.backToList() }
                else { dismiss() }
            } label: {
                Image(systemName: "chevron.left").font(.body.weight(.semibold))
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(desk.file == nil && desk.printout == nil ? "返回曲库" : "返回我的转谱")
            .accessibilityIdentifier("recordings.back")
            if let result = desk.printout {
                VStack(alignment: .leading, spacing: 2) {
                    Text(result.document.title).font(.song(20)).lineLimit(1).truncationMode(.middle)
                    Text("\(result.document.bpm) BPM  ·  \(result.document.meter.rawValue)  ·  \(result.document.notes.count) 个音符")
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.77)
                        .accessibilityIdentifier("recordings.summary")
                }
                Spacer(minLength: 0)
                Button {
                    desk.pause()
                    name = result.document.title
                    renaming = true
                } label: {
                    Text(desk.dirty ? "保存" : "已保存")
                        .font(.subheadline.weight(.semibold)).lineLimit(1)
                        .padding(.horizontal, 14).frame(minHeight: 34)
                        .foregroundStyle(desk.dirty ? LakeColor.paper : LakeColor.pine)
                        .background(desk.dirty ? LakeColor.pine : LakeColor.pine.opacity(0.09), in: Capsule())
                        .frame(minHeight: 44)
                }
                .accessibilityHint("修改名称并保存到本机")
                .accessibilityIdentifier("recordings.save")
            } else {
                Text(desk.file == nil ? "音频转谱" : "选取片段").font(.song(24)).lineLimit(1)
                Spacer()
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 3)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
private var library: some View {
        GeometryReader { box in
            ScrollView {
                let wide = box.size.width >= 780
                let layout = wide ? AnyLayout(HStackLayout(alignment: .top, spacing: 46)) :
                    AnyLayout(VStackLayout(alignment: .leading, spacing: 30))
                layout {
                    VStack(alignment: .leading, spacing: 16) {
                        ZStack(alignment: .bottomLeading) {
                            GeometryReader { art in
                                Image("EveningLake").renderingMode(.original).resizable().scaledToFill()
                                    .frame(width: art.size.width, height: art.size.height).clipped()
                                LinearGradient(colors: [.clear, LakeColor.night.opacity(0.90)],
                                               startPoint: .top, endPoint: .bottom)
                            }
                            VStack(alignment: .leading, spacing: 10) {
                                Image(systemName: "waveform").font(.title)
                                Text("从录音到乐谱").font(.song(28))
                                Text("在本机生成简谱和五线谱").font(.subheadline)
                            }
                            .padding(22).foregroundStyle(LakeColor.pearl)
                        }
                        .frame(minHeight: wide ? 224 : 158)
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        Button { importing = true } label: {
                            Label("选择音频文件", systemImage: "folder")
                        }
                        .buttonStyle(LakeButton(light: false))
                        .accessibilityIdentifier("recordings.import")
                        Button {
                            if let sample = Bundle.main.url(forResource: "PracticeChord", withExtension: "m4a") {
                                desk.select(sample, example: true)
                            } else { desk.notice = "未找到练习录音，请选择自己的音频文件。" }
                        } label: {
                            Label("试用 5 秒练习录音", systemImage: "play.circle")
                                .font(.subheadline.weight(.medium))
                                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("recordings.example")
                        Text("支持 M4A、WAV、MP3 等，最长 10 分钟，最大 100 MiB。每次可转 2 分钟，清晰独奏效果更好。")
                            .font(.footnote).foregroundStyle(.secondary).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: wide ? 400 : .infinity)
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(spacing: 10) {
                            Text("我的转谱").font(.song(23))
                            Text("\(desk.items.entries.count)").font(.footnote).foregroundStyle(.secondary)
                            Spacer()
                            Button(action: desk.refresh) {
                                Image(systemName: "arrow.clockwise").frame(width: 44, height: 44)
                            }.accessibilityLabel("刷新我的转谱")
                        }
                        if desk.items.unreadableCount > 0 {
                            Text("\(desk.items.unreadableCount) 份乐谱暂时无法读取，原文件已保留。")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        if desk.items.entries.isEmpty && desk.items.unreadableCount == 0 {
                            Label("还没有保存的乐谱", systemImage: "music.note.list")
                                .font(.body).foregroundStyle(.secondary)
                        }
                        ForEach(desk.items.entries) { item in
                            VStack(spacing: 12) {
                                HStack(spacing: 10) {
                                    Button { desk.reopen(item.id) } label: {
                                        HStack(spacing: 12) {
                                            Image(systemName: "music.note").font(.title3)
                                                .frame(width: 44, height: 48)
                                                .background(LakeColor.pine.opacity(0.09), in: RoundedRectangle(cornerRadius: 12))
                                            VStack(alignment: .leading, spacing: 6) {
                                                Text(item.title).font(.headline).lineLimit(2).truncationMode(.middle)
                                                Text("\(item.bpm) BPM  ·  \(item.noteCount) 个音符")
                                                    .font(.footnote).foregroundStyle(.secondary)
                                            }
                                            Spacer(minLength: 0)
                                        }
                                        .contentShape(Rectangle())
                                    }.accessibilityIdentifier("recordings.open.\(item.id.uuidString)")
                                    Menu {
                                        Button("删除本机乐谱", role: .destructive) { removing = item }
                                    } label: {
                                        Image(systemName: "ellipsis").frame(width: 44, height: 44)
                                    }.accessibilityLabel("管理\(item.title)")
                                }
                                Divider()
                            }
                        }
                        Text(desk.space.guest ? "离线体验的乐谱只保存在本机，使用此设备离线体验的人均可查看。" :
                            "只保存在本机当前账号下。更换设备或卸载应用后无法恢复。")
                            .font(.footnote).foregroundStyle(.secondary).lineSpacing(3)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxWidth: wide ? 1080 : 560)
                .padding(wide ? 36 : 20)
                .frame(maxWidth: .infinity)
            }
        }
    }
}
