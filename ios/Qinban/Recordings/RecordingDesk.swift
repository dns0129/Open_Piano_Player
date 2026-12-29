import Foundation
import Combine

@MainActor
final class RecordingSpace: Identifiable {
    let id = UUID()
    let shelf: RecordingShelf
    let guest: Bool
    private(set) var valid = true
    private weak var desk: RecordingDesk?

    init(folder: URL?, guest: Bool) {
        self.guest = guest
        shelf = RecordingShelf(folder: folder)
    }

    func attach(_ next: RecordingDesk) {
        guard valid else { next.invalidate(); return }
        if desk !== next { desk?.invalidate() }
        desk = next
    }

    func close() {
        desk?.invalidate()
        desk = nil
    }

    func revoke() {
        valid = false
        close()
    }
}

@MainActor
final class RecordingDesk: ObservableObject {
    let space: RecordingSpace
    let player = NativePlayer()
    let original = OriginalAudio()
    @Published private(set) var items = RecordingShelf.Listing()
    @Published private(set) var file: LocalRecording?
    @Published private(set) var clip = RecordingRange(duration: 1)
    @Published private(set) var printout: RecordingPrint?
    @Published private(set) var analysis: RecordingAnalysis?
    private struct Previous {
        let document: RecordingScore
        let options: RecordingOptions
        let position: Double
    }
    private var history = [Previous]()
    var canUndo: Bool { !history.isEmpty }
    @Published private(set) var busy: String?
    @Published private(set) var progress: Double?
    @Published private(set) var dirty = false
    @Published var notice: String?
    @Published var title = ""
    @Published var settings = RecordingOptions()
    @Published var style: PracticeStyle
    private(set) var canCancel = false
    private var saved: RecordingScore?
    private var pending: Task<Void, Never>?
    private var token = UUID()
    private var invalid = false

    init(space: RecordingSpace, style: PracticeStyle = .numbered) {
        self.space = space
        self.style = style == .roll ? .numbered : style
    }

    func open() {
        space.attach(self)
        if file == nil && printout == nil && busy == nil { refresh() }
    }

    func invalidate() {
        invalid = true
        reset()
        items = RecordingShelf.Listing()
    }

    func pause() {
        player.pauseForComparison()
        stopOriginal()
    }

    private func stopOriginal() {
        if let now = original.position, let score = printout?.document {
            player.seek(to: clip.beat(for: now, in: score))
        }
        original.stop()
    }

    func cancel() {
        token = UUID()
        pending?.cancel()
        pending = nil
        progress = nil
        busy = nil
        canCancel = false
    }

    private func reset() {
        cancel()
        original.stop()
        player.unload()
        history = []
        printout = nil
        saved = nil
        analysis = nil
        file = nil
        title = ""
        dirty = false
        notice = nil
        settings = RecordingOptions()
    }

    func backToList() {
        reset()
        refresh()
    }

    private func current(_ id: UUID) -> Bool {
        !invalid && space.valid && token == id && !Task.isCancelled
    }

    private func perform(_ label: String, cancellable: Bool = true,
                         action: @escaping @MainActor (UUID) async throws -> Void) {
        guard !invalid, space.valid else { return }
        cancel()
        pause()
        notice = nil
        let request = token
        canCancel = cancellable
        busy = label
        pending = Task { [weak self] in
            guard let self, self.current(request) else { return }
            do { try await action(request) }
            catch is CancellationError { }
            catch {
                if self.current(request) {
                    self.notice = (error as? LocalizedError)?.errorDescription ?? "处理失败，请重试或换一个音频文件。"
                }
            }
            if self.current(request) {
                self.busy = nil
                self.progress = nil
                self.canCancel = false
                self.pending = nil
            }
        }
    }

    func refresh() {
        perform("正在读取本机乐谱") { [self] id in
            let list = try await space.shelf.list()
            if current(id) { items = list }
        }
    }

    func select(_ url: URL, example: Bool = false) {
        guard printout == nil else { return }
        perform("正在读取录音") { [self] id in
            let source = try await processRecording { try LocalRecording(url: url) }
            guard current(id) else { return }
            file = source
            clip = RecordingRange(duration: source.duration)
            title = example ? "和弦与同音练习" : String(source.title.prefix(100))
            settings = RecordingOptions()
        }
    }

    func moveStart(_ value: Double) {
        original.stop()
        clip.moveStart(value)
    }

    func moveEnd(_ value: Double) {
        original.stop()
        clip.moveEnd(value)
    }

    func recognize() {
        guard let file, printout == nil else { return }
        let window = clip
        let options = settings
        let name = title
        let modelURL = Bundle.main.url(forResource: "nmp", withExtension: "mlmodelc")
        perform("正在识别音符") { [self] id in
            let report: @Sendable (Double) -> Void = { [self] part in
                Task { @MainActor [weak self] in
                    guard let self, self.current(id), self.busy != nil else { return }
                    self.progress = max(self.progress ?? 0, part)
                }
            }
            let value = try await processRecording {
                try RecordingAnalysis.make(file, clip: window, model: modelURL, progress: report)
            }
            guard current(id) else { return }
            busy = "正在排谱"
            let result = try await processRecording { try value.render(options, title: name) }
            guard current(id) else { return }
            analysis = value
            present(result, at: 0, remember: false)
        }
    }
func reopen(_ identifier: UUID) {
        guard printout == nil else { return }
        perform("正在打开乐谱") { [self] id in
            let score = try await space.shelf.load(identifier)
            let result = try await processRecording { try RecordingPrint(score) }
            guard current(id) else { return }
            saved = score
            present(result, at: 0, remember: false)
        }
    }

    func remove(_ identifier: UUID) {
        guard printout == nil else { return }
        perform("正在删除", cancellable: false) { [self] id in
            try await space.shelf.remove(identifier)
            guard current(id) else { return }
            items.entries.removeAll { $0.id == identifier }
        }
    }

    func save(as value: String) {
        guard var score = printout?.document else { return }
        score.title = String(value.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
        guard !score.title.isEmpty else { notice = "请为乐谱取一个名字。"; return }
        let document = score
        perform("正在保存到本机", cancellable: false) { [self] id in
            let result = try await processRecording { try RecordingPrint(document) }
            guard current(id) else { return }
            try await space.shelf.save(document)
            guard current(id) else { return }
            saved = document
            present(result, at: player.beat, remember: false)
        }
    }
private func present(_ result: RecordingPrint, at position: Double, remember: Bool) {
        if remember, let current = printout {
            history.append(Previous(document: current.document, options: settings, position: player.beat))
            // Bound the number of kept notes as well as the number of actions.
            while history.count > 24 || history.reduce(0, { $0 + $1.document.notes.count }) > 36_000 {
                history.removeFirst()
            }
        }
        original.stop()
        player.load(result.score)
        player.seek(to: position)
        printout = result
        title = result.document.title
        dirty = result.document != saved
    }

    func edit(_ document: RecordingScore, beat: Double) {
        guard document.id == printout?.document.id, document != printout?.document else { return }
        perform("正在更新乐谱") { [self] id in
            let result = try await processRecording { try RecordingPrint(document) }
            guard current(id) else { return }
            present(result, at: beat, remember: true)
        }
    }

    func rearrange(_ options: RecordingOptions) {
        guard let analysis, let currentDocument = printout?.document else { return }
        let seconds = clip.time(for: player.beat, in: currentDocument)
        perform("正在重新排谱") { [self] id in
            let result = try await processRecording {
                try analysis.render(options, title: currentDocument.title, id: currentDocument.id)
            }
            guard current(id) else { return }
            present(result, at: clip.beat(for: seconds, in: result.document), remember: true)
            settings = options
        }
    }

    func undo() {
        guard let previous = history.last else { return }
        var older = previous.document
        older.title = title
        let restored = older
        perform("正在撤销") { [self] id in
            let result = try await processRecording { try RecordingPrint(restored) }
            guard current(id) else { return }
            history.removeLast()
            settings = previous.options
            present(result, at: previous.position, remember: false)
        }
    }

    func toggleOriginal() {
        guard let file else { return }
        if original.active { stopOriginal(); return }
        player.pauseForComparison()
        let doc = printout?.document
        let window = clip
        let start = doc.map { window.time(for: player.beat, in: $0) } ?? window.start
        let from = doc.map { player.beat >= $0.length ? window.start : start } ?? start
        guard from < window.end else {
            notice = "此处已超过原录音的末尾，请将进度往前移。"
            return
        }
        original.play(file, clip: window, from: from) { [weak self] time in
            guard let doc else { return }
            self?.player.seek(to: window.beat(for: time, in: doc))
        } failure: { [weak self] in
            self?.notice = "无法试听原录音，请检查文件是否可用。"
        }
    }

    func togglePiano() {
        stopOriginal()
        if player.isPlaying { player.pauseForComparison() } else { player.play() }
    }

    func hear(_ midi: Int) {
        pause()
        player.preview(midi: midi)
    }

    func seek(_ beat: Double) {
        let playing = original.active
        original.stop()
        player.seek(to: beat)
        if playing { toggleOriginal() }
    }
}
