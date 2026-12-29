import SwiftUI

struct RecordingNoteEditor: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var desk: RecordingDesk
    let score: RecordingScore
    @State private var current: RecordingScore.Key
    @State private var draft: RecordingScore.Key
    @State private var adding = false
    @State private var message: String?

    init(desk: RecordingDesk, score: RecordingScore, selected: RecordingScore.Key) {
        self.desk = desk
        self.score = score
        _current = State(initialValue: selected)
        _draft = State(initialValue: selected)
    }

    private var position: Int { score.notes.firstIndex { $0.id == current.id } ?? 0 }
    private var changed: Bool { adding || draft != current }
    private var group: [RecordingScore.Key] { score.notes.filter { $0.beat == current.beat } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        Button { select(score.notes[position - 1]) } label: {
                            Image(systemName: "chevron.left").frame(width: 44, height: 44)
                        }.disabled(changed || position == 0).accessibilityLabel("上一个音符")
                        Spacer()
                        Text("\(position + 1) / \(score.notes.count)").font(.headline.monospacedDigit())
                        Spacer()
                        Button { select(score.notes[position + 1]) } label: {
                            Image(systemName: "chevron.right").frame(width: 44, height: 44)
                        }.disabled(changed || position + 1 >= score.notes.count).accessibilityLabel("下一个音符")
                    }
                    .buttonStyle(.borderless)
                    if group.count > 1 {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 10) {
                                ForEach(group) { note in
                                    Button { select(note) } label: {
                                        Text(note.label).font(.headline)
                                            .frame(minWidth: 54, minHeight: 44)
                                            .foregroundStyle(note.id == current.id ? LakeColor.paper : LakeColor.ink)
                                            .background(note.id == current.id ? LakeColor.pine : LakeColor.pine.opacity(0.08),
                                                        in: Capsule())
                                    }.buttonStyle(.borderless).disabled(changed)
                                }
                            }
                        }
                    }
                } header: { Text(group.count > 1 ? "同拍音符" : "音符") }
                Section {
                    HStack {
                        Button { desk.hear(draft.midi) } label: {
                            Label(draft.label, systemImage: "speaker.wave.2.fill")
                                .font(.title3.bold()).frame(minHeight: 44)
                        }.buttonStyle(.borderless)
                            .accessibilityLabel("试听 \(draft.label)").accessibilityIdentifier("recordings.pitch")
                        Spacer()
                        Button { shift(-1) } label: {
                            Image(systemName: "minus").frame(width: 44, height: 44)
                        }.buttonStyle(.borderless).disabled(draft.midi <= 21)
                            .accessibilityLabel("降半音").accessibilityIdentifier("recordings.lower")
                        Button { shift(1) } label: {
                            Image(systemName: "plus").frame(width: 44, height: 44)
                        }.buttonStyle(.borderless).disabled(draft.midi >= 108)
                            .accessibilityLabel("升半音").accessibilityIdentifier("recordings.raise")
                    }
                    HStack {
                        Button("降八度") { shift(-12) }.disabled(draft.midi < 33)
                        Spacer()
                        Button("升八度") { shift(12) }.disabled(draft.midi > 96)
                    }.buttonStyle(.borderless).frame(minHeight: 44)
                    Picker("手别", selection: $draft.left) {
                        Text("右手").tag(false)
                        Text("左手").tag(true)
                    }.pickerStyle(.segmented)
                    Stepper(value: $draft.beat, in: 0...max(0, score.length - draft.duration), step: 0.25) {
                        let bar = Int(draft.beat / score.meter.beats) + 1
                        let beat = 1 + draft.beat.truncatingRemainder(dividingBy: score.meter.beats)
                        Text("第 \(bar) 小节 · 第 \(beat.formatted()) 拍")
                    }
                    Stepper(value: $draft.duration, in: 0.25...max(0.25, score.length - draft.beat), step: 0.25) {
                        Text("时值 \(draft.duration.formatted()) 拍")
                    }
                } header: { Text("音高与节奏") } footer: {
                    if let message { Text(message).foregroundStyle(.red) }
                    else { Text("以四分音符为一拍，每次微调四分之一拍。") }
                }
                if !adding {
                    Section {
                        Button("添加音符") {
                            let pitch = draft.midi <= 104 ? draft.midi + 4 : draft.midi - 4
                            draft = RecordingScore.Key(id: UUID(), midi: pitch, beat: current.beat, duration: current.duration,
                                                       strength: current.strength, left: current.left)
                            adding = true
                        }.disabled(changed || score.notes.count >= 10_000)
                        Button("删除音符", role: .destructive) { commit(deleting: true) }
                            .disabled(score.notes.count == 1).accessibilityIdentifier("recordings.deleteNote")
                    }
                }
            }
            .onChange(of: draft) { _ in message = nil }
            .navigationTitle(adding ? "添加音符" : "校对音符")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { commit() }
                        .accessibilityIdentifier("recordings.confirmNote")
                }
            }
        }
        .interactiveDismissDisabled(changed)
        .tint(LakeColor.pine)
    }

    private func select(_ note: RecordingScore.Key) {
        current = note
        draft = note
        desk.seek(note.beat)
        desk.hear(note.midi)
    }

    private func shift(_ step: Int) {
        let pitch = draft.midi + step
        guard (21...108).contains(pitch) else { return }
        draft.midi = pitch
        desk.hear(pitch)
    }

    private func commit(deleting: Bool = false) {
        do {
            let next: RecordingScore
            if deleting { next = try score.changing(current.id, .delete) }
            else if adding { next = try score.changing(current.id, .add(draft)) }
            else { next = try score.changing(current.id, .replace(draft)) }
            desk.edit(next, beat: deleting ? current.beat : draft.beat)
            dismiss()
        } catch { message = error.localizedDescription }
    }
}
