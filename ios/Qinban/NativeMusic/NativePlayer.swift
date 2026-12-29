import AVFoundation
import Combine
import Foundation

// The transport keeps time in seconds so tempo changes and loop overshoot
// are independent of the UI refresh rate.
struct NativeTimeline {
    private struct Segment {
        let beat, second, bpm: Double
    }

    private let segments: [Segment]

    init(_ score: NativeScore) {
        var points = [Segment(beat: 0, second: 0, bpm: score.tempo)]
        for change in (score.tempoMap ?? []).sorted(by: { $0.beat < $1.beat }) {
            guard let previous = points.last else { break }
            let second = previous.second + (change.beat - previous.beat) * 60 / previous.bpm
            points.append(Segment(beat: change.beat, second: second, bpm: change.bpm))
        }
        segments = points
    }

    func seconds(at beat: Double) -> Double {
        guard let point = segments.last(where: { $0.beat <= beat }) else { return 0 }
        return point.second + (beat - point.beat) * 60 / point.bpm
    }

    func beat(at second: Double) -> Double {
        guard let point = segments.last(where: { $0.second <= second }) else { return 0 }
        return point.beat + (second - point.second) * point.bpm / 60
    }
}

@MainActor
final class NativePlayer: ObservableObject {
    @Published private(set) var beat = 0.0
    @Published private(set) var isPlaying = false
    @Published private(set) var error: String?
    @Published private(set) var score: NativeScore?
    @Published var speed = 1.0 {
        didSet {
            if !speed.isFinite || !(0.5...2).contains(speed) {
                speed = speed.isFinite ? min(2, max(0.5, speed)) : 1
            }
            if isPlaying { restart() }
        }
    }
    @Published var loop: ClosedRange<Double>? {
        didSet {
            if let loop, !loop.lowerBound.isFinite || !loop.upperBound.isFinite ||
                loop.lowerBound < 0 || loop.upperBound > (score?.durationBeats ?? 0) ||
                loop.upperBound <= loop.lowerBound {
                self.loop = nil
            }
            if isPlaying { restart() }
        }
    }

    private let piano = NativePiano()
    private var notes: [NativeNote] = []
    private var timeline: NativeTimeline?
    private var nextNote = 0
    private var clock: Task<Void, Never>?
    private var preparingAudio = false
    private var startTime = ContinuousClock.now
    private var lastUpdate = ContinuousClock.now
    private var startSecond = 0.0
    private var interruptions: AnyCancellable?
    private var previewStop: Task<Void, Never>?

    init() {
        #if os(iOS)
        interruptions = NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.pause() }
        #endif
    }

    func load(_ score: NativeScore) {
        pause()
        self.score = score
        notes = score.notes.sorted { $0.beat < $1.beat }
        timeline = NativeTimeline(score)
        beat = 0
        loop = nil
        error = nil
    }

    func play() {
        guard !isPlaying, score != nil else { return }
        error = nil
        previewStop?.cancel()
        isPlaying = true
        restart()
        guard isPlaying else { return }
        clock = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 8_000_000)
                guard let self, !Task.isCancelled else { return }
                self.advance()
            }
        }
    }

    func toggle() {
        if isPlaying { pause() } else { play() }
    }

    func pause() {
        previewStop?.cancel()
        clock?.cancel()
        clock = nil
        isPlaying = false
        piano.silence()
    }

    /// A/B listening needs the live transport time, even between UI updates.
    func pauseForComparison() {
        if isPlaying, !preparingAudio, loop == nil, let score, let timeline {
            let elapsed = startTime.duration(to: .now) / .seconds(1)
            beat = min(score.durationBeats, timeline.beat(at: startSecond + elapsed * speed))
        }
        pause()
    }

    func stop() {
        pause()
        beat = loop?.lowerBound ?? 0
    }

    func unload() {
        pause()
        score = nil
        loop = nil
        notes = []
        beat = 0
        timeline = nil
        error = nil
        preparingAudio = false
    }

    func toggleTwoBarLoop() {
        if loop != nil { loop = nil; return }
        guard let score else { return }
        let starts = score.measureStarts
        guard !starts.isEmpty else { return }
        let index = starts.lastIndex { $0 <= beat } ?? 0
        let first = min(index, max(0, starts.count - 2))
        let end = first + 2 < starts.count ? starts[first + 2] : score.durationBeats
        beat = starts[first]
        loop = starts[first]...end
    }

    func seek(to beat: Double) {
        guard let score, beat.isFinite else { return }
        self.beat = min(score.durationBeats, max(0, beat))
        if isPlaying { restart() }
    }

    func preview(midi: Int) {
        guard (21...108).contains(midi) else { return }
        error = nil
        previewStop?.cancel()
        piano.prepare { [weak self] error in
            guard let self else { return }
            if let error { self.fail(error); return }
            self.piano.sound(midi: midi, seconds: 0.65, velocity: 0.8) { [weak self] in self?.fail($0) }
            guard !self.isPlaying else { return }
            self.previewStop?.cancel()
            self.previewStop = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 750_000_000)
                guard !Task.isCancelled else { return }
                self?.piano.silence()
            }
        }
    }

    private func restart() {
        guard let timeline, let score else { return }
        let bounds = loop ?? 0...score.durationBeats
        if beat < bounds.lowerBound || beat >= bounds.upperBound {
            beat = bounds.lowerBound
        }
        piano.silence(standby: false)
        preparingAudio = true
        piano.prepare { [weak self] error in
            guard let self, self.isPlaying else { return }
            self.preparingAudio = false
            if let error { self.fail(error); return }
            self.startSecond = timeline.seconds(at: self.beat)
            self.resumeNotes(at: self.beat)
            self.startTime = .now
            self.lastUpdate = self.startTime
        }
    }

    private func advance() {
        guard !preparingAudio, let timeline, let score else { return }
        let now = ContinuousClock.now
        let second = startSecond + (startTime.duration(to: now) / .seconds(1)) * speed
        let end = timeline.seconds(at: loop?.upperBound ?? score.durationBeats)
        let position: Double
        if second >= end {
            guard let loop else {
                beat = score.durationBeats
                pause()
                return
            }
            let lower = timeline.seconds(at: loop.lowerBound)
            let span = end - lower
            guard span > 0 else { pause(); return }
            startSecond = lower + (second - end).truncatingRemainder(dividingBy: span)
            startTime = now
            piano.silence(standby: false)
            position = max(loop.lowerBound, timeline.beat(at: startSecond))
            resumeNotes(at: position)
        } else {
            position = timeline.beat(at: second)
        }
        if second >= end || lastUpdate.duration(to: now) >= .milliseconds(32) {
            beat = position
            lastUpdate = now
        }
        soundDueNotes(at: position)
    }

    private func resumeNotes(at position: Double) {
        nextNote = notes.firstIndex { $0.beat >= position } ?? notes.count
        for note in notes.prefix(nextNote) where note.isSustaining(at: position) {
            sound(note, at: position)
            if !isPlaying { return }
        }
        soundDueNotes(at: position)
    }

    private func soundDueNotes(at position: Double) {
        while nextNote < notes.count && notes[nextNote].beat <= position {
            let note = notes[nextNote]
            nextNote += 1
            sound(note, at: position)
            if !isPlaying { return }
        }
    }

    private func sound(_ note: NativeNote, at position: Double) {
        guard let timeline else { return }
        let end = min(note.beat + note.duration, loop?.upperBound ?? .infinity)
        let duration = (timeline.seconds(at: end) - timeline.seconds(at: position)) / speed
        guard duration > 0 else { return }
        piano.sound(midi: note.midi, seconds: duration, velocity: note.velocity ?? 0.8) { [weak self] in
            self?.fail($0)
        }
    }

    private func fail(_ issue: Error) {
        pause()
        error = issue.localizedDescription
    }
}
