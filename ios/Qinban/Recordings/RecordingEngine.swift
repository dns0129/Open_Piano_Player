import Foundation

/// A fresh, immutable rendering and player input for each committed edit.
struct RecordingPrint: Sendable {
    let revision = UUID()
    let document: RecordingScore
    let score: NativeScore
    let notation: PracticeNotation

    init(_ document: RecordingScore) throws {
        try Task.checkCancellation()
        guard document.valid else { throw RecordingIssue.missingAudio }
        self.document = document
        let score = document.score
        self.score = score
        self.notation = PracticeNotation(score)
        try Task.checkCancellation()
    }
}

struct RecordingAnalysis: Sendable {
    let keys: [DetectedKey]
    let clip: RecordingRange
    let automatic: Int
    let reliable: Bool

    static func make(_ file: LocalRecording, clip: RecordingRange,
                     model: URL?, progress: @Sendable (Double) -> Void) throws -> RecordingAnalysis {
        let signal = try file.samples(start: clip.start, length: clip.length)
        progress(0.08)
        let frames = try PitchFrames.infer(signal, modelURL: model) { progress(0.08 + $0 * 0.80) }
        let keys = try DetectedKey.checkingAttacks(frames.detectedKeys(), in: signal)
        try Task.checkCancellation()
        let estimate = DetectedKey.tempo(DetectedKey.reducePartials(keys))
        progress(0.94)
        return RecordingAnalysis(keys: keys, clip: clip, automatic: estimate.bpm, reliable: estimate.reliable)
    }

    func render(_ options: RecordingOptions, title: String, id: UUID = UUID()) throws -> RecordingPrint {
        try Task.checkCancellation()
        var settings = options
        if settings.bpm == nil && settings.removePartials { settings.bpm = automatic }
        let result = try RecordingScore.make(keys: keys, title: title, seconds: clip.length, options: settings, id: id)
        return try RecordingPrint(result)
    }
}

/// Cancel the CPU job as well as the task waiting for its result.
func processRecording<T: Sendable>(_ action: @escaping @Sendable () throws -> T) async throws -> T {
    try Task.checkCancellation()
    let work = Task.detached(priority: .userInitiated, operation: action)
    let result = try await withTaskCancellationHandler(operation: {
        try await work.value
    }, onCancel: { work.cancel() })
    try Task.checkCancellation()
    return result
}
