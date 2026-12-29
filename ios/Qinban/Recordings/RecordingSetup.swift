import SwiftUI

struct RecordingSetup: View {
    @ObservedObject var desk: RecordingDesk
    let file: LocalRecording
    @Binding var importing: Bool

    private func timestamp(_ seconds: Double) -> String {
        let value = Int((seconds * 100).rounded())
        return String(format: "%d:%02d.%02d", value / 6000, value / 100 % 60, value % 100)
    }

    var body: some View {
        GeometryReader { box in
            let wide = box.size.width >= 780
            let layout = wide ? AnyLayout(HStackLayout(alignment: .top, spacing: 42)) :
                AnyLayout(VStackLayout(alignment: .leading, spacing: 26))
            ScrollView {
                layout {
                    VStack(alignment: .leading, spacing: 18) {
                        HStack(spacing: 12) {
                            Image(systemName: "waveform").font(.title3)
                                .frame(width: 44, height: 48)
                                .background(LakeColor.pine.opacity(0.09), in: RoundedRectangle(cornerRadius: 12))
                            VStack(alignment: .leading, spacing: 4) {
                                Text(desk.title).font(.headline).lineLimit(2).truncationMode(.middle)
                                Text(timestamp(file.duration)).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                            Button("更换") { desk.pause(); importing = true }.frame(minWidth: 44, minHeight: 44)
                                .accessibilityIdentifier("recordings.replace")
                        }
                        Divider()
                        boundary("开始", value: desk.clip.start, range: 0...max(0, file.duration - 0.25), set: desk.moveStart)
                        boundary("结束", value: desk.clip.end,
                                 range: min(file.duration, desk.clip.start + 0.25)...min(file.duration, desk.clip.start + 120),
                                 set: desk.moveEnd)
                        ClipPreview(desk: desk, original: desk.original)
                        Text("移动起点会尽量保留选段时长。每次最多识别 2 分钟。")
                            .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }.frame(maxWidth: .infinity)
                    RecordingSettings(options: $desk.settings, estimate: nil)
                        .frame(maxWidth: .infinity)
                }
                .frame(maxWidth: wide ? 1000 : 540)
                .frame(maxWidth: .infinity)
                .padding(wide ? 36 : 20)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Button(action: desk.recognize) {
                    Label("生成乐谱", systemImage: "music.note")
                }
                .buttonStyle(LakeButton(light: false))
                .accessibilityIdentifier("recordings.generate")
                .frame(maxWidth: 440).padding(.horizontal, 18).padding(.vertical, 8)
                .frame(maxWidth: .infinity).background(.regularMaterial)
            }
        }
    }

    private func boundary(_ name: String, value: Double, range: ClosedRange<Double>,
                          set: @escaping (Double) -> Void) -> some View {
        VStack(spacing: 5) {
            HStack {
                Text(name).font(.subheadline)
                Spacer()
                Text(timestamp(value)).font(.body.monospacedDigit().weight(.medium))
            }
            if range.upperBound > range.lowerBound {
                Slider(value: Binding(get: { value }, set: set), in: range)
                    .accessibilityLabel(name).accessibilityValue(timestamp(value))
            }
        }
    }
}

private struct ClipPreview: View {
    let desk: RecordingDesk
    @ObservedObject var original: OriginalAudio

    var body: some View {
        Button(action: desk.toggleOriginal) {
            HStack {
                Label(original.active ? "停止原声" : "试听选段", systemImage: original.active ? "pause.fill" : "play.fill")
                    .font(.headline)
                Spacer()
                let seconds = original.active ? original.seconds - desk.clip.start : desk.clip.length
                Text(String(format: "%.2f 秒", seconds)).font(.subheadline.monospacedDigit())
            }
            .padding(.horizontal, 18).frame(minHeight: 50)
            .background(LakeColor.pine.opacity(0.085), in: Capsule())
        }
        .accessibilityIdentifier("recordings.clip.play")
    }
}
struct RecordingSettings: View {
    @Binding var options: RecordingOptions
    let estimate: Int?
    private static let keys = ["C♭", "G♭", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E", "B", "F♯", "C♯"]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("排谱设置").font(.song(23))
            Picker("声部", selection: $options.melody) {
                Text("保留和弦").tag(false)
                Text("提取旋律").tag(true)
            }.pickerStyle(.segmented)
            line("拍号") {
                Picker("拍号", selection: $options.meter) {
                    ForEach(RecordedMeter.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }.labelsHidden().pickerStyle(.menu)
            }
            line("最短音符") {
                Picker("最短音符", selection: $options.eighths) {
                    Text("十六分音符").tag(false)
                    Text("八分音符").tag(true)
                }.labelsHidden().pickerStyle(.menu)
            }
            line("调号") {
                Picker("调号", selection: $options.keySignature) {
                    Text("自动").tag(Int?.none)
                    ForEach(-7...7, id: \.self) { key in
                        Text(Self.keys[key + 7]).tag(Optional(key))
                    }
                }.labelsHidden().pickerStyle(.menu)
            }
            Divider()
            Toggle(isOn: Binding(get: { options.bpm == nil },
                                 set: { options.bpm = $0 ? nil : (estimate ?? 96) })) {
                Text(estimate.map { "自动估速 · \($0) BPM" } ?? "自动估速")
            }.frame(minHeight: 44)
            if let bpm = options.bpm {
                let speed = Binding(get: { options.bpm ?? 96 }, set: { options.bpm = $0 })
                Stepper("\(bpm) BPM", value: speed, in: 20...240).monospacedDigit()
                Slider(value: Binding(get: { Double(speed.wrappedValue) }, set: { speed.wrappedValue = Int($0.rounded()) }),
                       in: 20...240, step: 1).accessibilityLabel("每分钟拍数")
                HStack(spacing: 16) {
                    Button("减半") { options.bpm = max(20, Int((Double(bpm) / 2).rounded())) }
                    Button("加倍") { options.bpm = min(240, bpm * 2) }
                }
                .buttonStyle(.bordered).controlSize(.large)
            }
            Toggle("减少泛音", isOn: $options.removePartials).frame(minHeight: 44)
            Text("较轻的八度音也可能被忽略。若有漏音，可关闭后重新排谱。")
                .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func line<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        HStack {
            Text(label)
            Spacer()
            content()
        }.frame(minHeight: 40)
    }
}
