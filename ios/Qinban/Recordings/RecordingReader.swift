import SwiftUI

struct RecordingReader: View {
    @ObservedObject var desk: RecordingDesk
    @ObservedObject var player: NativePlayer
    @ObservedObject var original: OriginalAudio
    let printout: RecordingPrint
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var reading = ReadingPosition()
    @State private var edit: RecordingScore.Key?
    @State private var reflow = false
    @State private var settings = RecordingOptions()
    @State private var selectingPage = false
    private var doc: RecordingScore { printout.document }
    private var barCount: Int { printout.notation.bars.count }
    private var currentBar: Int { printout.notation.barIndex(at: player.beat) }
    private var focus: RecordingScore.Key? { doc.closest(to: player.beat) }

    var body: some View {
        GeometryReader { area in
            let dense = area.size.height < 360
            let narrow = area.size.width < 545
            let grid = PracticeGrid(tablet: UIDevice.current.userInterfaceIdiom == .pad,
                                    landscape: area.size.width > area.size.height)
            let page = reading.page(for: currentBar, count: barCount, grid: grid)
            let short = barCount <= grid.columns && area.size.height > 419
            VStack(spacing: 0) {
                HStack(spacing: narrow ? 3 : 12) {
                    modes
                    Spacer(minLength: 0)
                    if !narrow, desk.analysis != nil { arrangeButton }
                    pager(page: page, grid: grid)
                }.padding(.horizontal, narrow ? 9 : 16).padding(.vertical, dense ? 0 : 4)
                Divider()
                if let error = player.error {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                if ScoreFace.shared.complete {
                    ScoreBook(notation: printout.notation, grid: grid, style: desk.style, page: page,
                              beat: player.beat, bar: currentBar, reducedMotion: reduced,
                              turn: { reading.turn(to: $0, count: barCount, grid: grid) }, seek: locate)
                        .id(printout.revision)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .padding(.horizontal, narrow ? 12 : 24)
                        .overlay(alignment: .center) {
                            if short {
                                compactNotes
                                    .padding(.horizontal, narrow ? 20 : 36)
                                    .frame(maxWidth: 780)
                            }
                        }
                } else {
                    Spacer()
                    Text("未能加载乐谱字体，仍可试听或保存。")
                    Spacer()
                }
                Divider()
                controls(narrow: narrow, dense: dense)
                    .padding(.horizontal, narrow ? 7 : 18).padding(.vertical, dense ? 0 : 5)
            }
            .confirmationDialog("选择页码", isPresented: $selectingPage) {
                ForEach(0..<grid.pages(barCount), id: \.self) { i in
                    let span = grid.range(page: i, count: barCount)
                    Button("第 \(i + 1) 页　\(span.lowerBound + 1)–\(span.upperBound) 小节") {
                        reading.turn(to: i, count: barCount, grid: grid)
                    }
                }
                Button("取消", role: .cancel) {}
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .onChange(of: printout.revision) { _ in reading.follow() }
        .onChange(of: player.isPlaying) { if $0 { reading.follow() } }
        .onChange(of: original.active) { if $0 { reading.follow() } }
        .sheet(item: $edit, onDismiss: desk.pause) { selected in
            RecordingNoteEditor(desk: desk, score: doc, selected: selected)
        }
        .sheet(isPresented: $reflow) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        RecordingSettings(options: $settings, estimate: desk.analysis?.automatic)
                        Text("根据本次识别的音符重新排谱，会替换当前校对。可以撤销。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }.padding(22)
                }
                .background(LakeColor.paper.ignoresSafeArea())
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { reflow = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("重新排谱") { reflow = false; desk.rearrange(settings) }
                            .disabled(settings == desk.settings)
                            .accessibilityIdentifier("recordings.apply")
                    }
                }
            }.tint(LakeColor.pine)
        }
    }

    private var modes: some View {
        HStack(spacing: 0) {
            ForEach([PracticeStyle.numbered, .staff], id: \.self) { mode in
                let selected = desk.style == mode
                Button { desk.style = mode } label: {
                    Text(mode.label).font(.subheadline.weight(.semibold)).lineLimit(1)
                        .minimumScaleFactor(0.72).frame(minWidth: 46, maxWidth: .infinity, minHeight: 34)
                        .foregroundStyle(selected ? LakeColor.paper : LakeColor.ink)
                        .background(selected ? LakeColor.pine : .clear, in: Capsule())
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("recordings." + mode.rawValue)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.horizontal, 4).frame(maxWidth: 204)
        .background(LakeColor.pine.opacity(0.075), in: Capsule())
    }

    private func pager(page: Int, grid: PracticeGrid) -> some View {
        HStack(spacing: 1) {
            Button { reading.turn(to: page - 1, count: barCount, grid: grid) } label: {
                Image(systemName: "chevron.left").frame(width: 44, height: 44)
            }.disabled(page == 0).accessibilityLabel("上一页")
            Button { selectingPage = true } label: {
                Text("\(page + 1) / \(grid.pages(barCount))").monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.74).frame(minWidth: 44, minHeight: 44)
            }.accessibilityLabel("选择页码").accessibilityValue("\(page + 1)/\(grid.pages(barCount))")
                .accessibilityIdentifier("recordings.page")
            Button { reading.turn(to: page + 1, count: barCount, grid: grid) } label: {
                Image(systemName: "chevron.right").frame(width: 44, height: 44)
            }.disabled(page + 1 >= grid.pages(barCount)).accessibilityLabel("下一页")
        }.font(.subheadline.weight(.semibold))
    }
private var compactNotes: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("逐音校对").font(.song(21))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 9) {
                    ForEach(doc.notes) { key in
                        let sounding = player.beat >= key.beat && player.beat < key.beat + key.duration
                        Button { select(key) } label: {
                            VStack(spacing: 5) {
                                Text(key.label).font(.body.weight(.medium))
                                Text(key.left ? "左手" : "右手").font(.caption)
                            }
                            .frame(minWidth: 51, minHeight: 60)
                            .foregroundStyle(sounding ? LakeColor.paper : LakeColor.ink)
                            .background(sounding ? LakeColor.pine : LakeColor.pine.opacity(0.07),
                                        in: RoundedRectangle(cornerRadius: 12))
                        }
                        .accessibilityIdentifier("recordings.note.\(key.id.uuidString)")
                    }
                }
            }.fixedSize(horizontal: false, vertical: true)
        }
    }

    private func controls(narrow: Bool, dense: Bool) -> some View {
        VStack(spacing: 1) {
            if !dense {
                HStack(spacing: 12) {
                    Text("第 \(currentBar + 1) 小节").font(.footnote.monospacedDigit()).lineLimit(1)
                    Slider(value: Binding(get: { player.beat }, set: locate), in: 0...doc.length)
                        .accessibilityLabel("乐谱进度")
                    Text(String(format: "%.0f 秒", doc.length * 60 / Double(doc.bpm)))
                        .font(.footnote.monospacedDigit()).foregroundStyle(.secondary)
                }.padding(.horizontal, 6)
            }
            HStack(spacing: narrow ? 5 : 12) {
                Button { locate(0) } label: {
                    Image(systemName: "backward.end.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("回到开头").accessibilityIdentifier("recordings.rewind")
                Button(action: desk.togglePiano) {
                    Label("乐谱", systemImage: player.isPlaying ? "pause.fill" : "play.fill")
                        .font(.subheadline.weight(.medium)).lineLimit(1).minimumScaleFactor(0.75)
                        .padding(.horizontal, narrow ? 9 : 16).frame(minHeight: 44)
                        .foregroundStyle(LakeColor.paper).background(LakeColor.pine, in: Capsule())
                }
                .accessibilityLabel(player.isPlaying ? "暂停乐谱" : "试听乐谱")
                .accessibilityIdentifier("recordings.piano")
                if desk.file != nil {
                    Button(action: desk.toggleOriginal) {
                        Label("原声", systemImage: original.active ? "pause.fill" : "waveform")
                            .font(.subheadline.weight(.medium)).lineLimit(1).minimumScaleFactor(0.75)
                            .padding(.horizontal, narrow ? 8 : 15).frame(minHeight: 44)
                            .background(LakeColor.pine.opacity(0.09), in: Capsule())
                    }
                    .accessibilityLabel(original.active ? "暂停原声" : "试听原声")
                    .accessibilityIdentifier("recordings.original")
                }
                Spacer(minLength: 0)
                if narrow, desk.analysis != nil { arrangeButton }
                Button { if let focus { select(focus) } } label: {
                    Label("校对", systemImage: "pencil")
                        .labelStyle(ReaderLabelStyle(iconOnly: narrow))
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("校对音符").accessibilityIdentifier("recordings.edit")
                Button { desk.undo() } label: {
                    Image(systemName: "arrow.uturn.backward").frame(width: 44, height: 44)
                }
                .disabled(!desk.canUndo).accessibilityLabel("撤销")
                .accessibilityIdentifier("recordings.undo")
            }
        }
        .buttonStyle(.plain)
    }

    private var arrangeButton: some View {
        Button {
            desk.pause()
            settings = desk.settings
            reflow = true
        } label: {
            Image(systemName: "slider.horizontal.3").frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("调整排谱设置").accessibilityIdentifier("recordings.adjust")
    }

    private func locate(_ beat: Double) {
        reading.follow()
        desk.seek(beat)
    }

    private func select(_ note: RecordingScore.Key) {
        desk.pause()
        locate(note.beat)
        edit = note
    }
}

private struct ReaderLabelStyle: LabelStyle {
    let iconOnly: Bool
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            configuration.icon
            if !iconOnly { configuration.title }
        }
    }
}
