import CoreML
import Foundation

enum RecordingIssue: LocalizedError {
    case missingModel, cannotRead, missingAudio, badWindow, excessiveDensity, tooSlow
    var errorDescription: String? {
        switch self {
        case .missingModel: return "本机识别模型不可用，请更新或重新安装琴伴。"
        case .cannotRead: return "音频无法读取，请选择可播放的录音文件。"
        case .missingAudio: return "没有识别到稳定的音符，请选一段更清晰的独奏。"
        case .badWindow: return "请选择 0.25 到 120 秒的片段。"
        case .excessiveDensity: return "这段录音的音符过密，请缩短片段后重试。"
        case .tooSlow: return "按当前速度不足一个十六分音符，请延长选段或调整速度。"
        }
    }
}

/// The model receives 2 seconds minus one frame. Neighbouring windows
/// overlap by 30 frames. Use exact sample offsets even at the 120-second tail.
struct PitchFrames {
    static let rate = 22_050
    static let frame = 256
    static let window = 43_844
    static let padding = 15 * frame
    static let stride = window - 2 * padding
    static let perHop = 142

    let duration: Double
    var levels = [Float]()
    var onsets = [Float]()
    var count: Int { levels.count / 88 }

    func seconds(_ index: Int) -> Double {
        if index >= count { return duration }
        let samples = (index / Self.perHop) * Self.stride + (index % Self.perHop) * Self.frame
        return Double(samples) / Double(Self.rate)
    }

    static func infer(_ samples: [Float], modelURL: URL?,
                      progress: @Sendable (Double) -> Void) throws -> PitchFrames {
        guard (5512...rate * 120 + 1).contains(samples.count) else { throw RecordingIssue.badWindow }
        var peak = Float(0)
        var energy = 0.0
        for level in samples {
            guard level.isFinite else { throw RecordingIssue.cannotRead }
            peak = max(peak, abs(level))
            energy += Double(level * level)
        }
        guard peak > 0.0001, energy / Double(samples.count) > 1e-10 else { throw RecordingIssue.missingAudio }
        try Task.checkCancellation()
        guard let modelURL else { throw RecordingIssue.missingModel }
        let configuration = MLModelConfiguration()
        configuration.computeUnits = .cpuOnly
        guard let model = try? MLModel(contentsOf: modelURL, configuration: configuration) else {
            throw RecordingIssue.missingModel
        }
        let input = try MLMultiArray(shape: [1, NSNumber(value: window), 1], dataType: .float32)
        guard input.strides[1].intValue == 1 else { throw RecordingIssue.missingModel }
        let features = try MLDictionaryFeatureProvider(dictionary: ["input_2": MLFeatureValue(multiArray: input)])
        var output = PitchFrames(duration: Double(samples.count) / Double(rate))
        let total = (samples.count + stride - 1) / stride
        output.levels.reserveCapacity(total * perHop * 88)
        output.onsets.reserveCapacity(total * perHop * 88)
        for step in 0..<total {
            try Task.checkCancellation()
            let start = step * stride
            let origin = start - padding
            let lower = max(0, origin), upper = min(samples.count, origin + window)
            let needed = min(perHop, (samples.count - start + frame - 1) / frame)
            try autoreleasepool {
                input.withUnsafeMutableBytes { bytes, _ in
                    let block = bytes.bindMemory(to: Float.self)
                    block.initialize(repeating: 0)
                    samples.withUnsafeBufferPointer { buffer in
                        if let from = buffer.baseAddress, let target = block.baseAddress {
                            (target + (lower - origin)).update(from: from + lower, count: upper - lower)
                        }
                    }
                }
                let response = try model.prediction(from: features)
                try collect(response, "Identity_1", count: needed, into: &output.levels)
                try collect(response, "Identity_2", count: needed, into: &output.onsets)
            }
            progress(Double(step + 1) / Double(total))
        }
        return output
    }

    private static func collect(_ prediction: MLFeatureProvider, _ key: String, count: Int,
                                into destination: inout [Float]) throws {
        guard let matrix = prediction.featureValue(for: key)?.multiArrayValue,
              matrix.shape.map(\.intValue) == [1, 172, 88],
              matrix.dataType == .float32 else { throw RecordingIssue.missingModel }
        let row = matrix.strides[1].intValue
        let column = matrix.strides[2].intValue
        matrix.withUnsafeBytes { bytes in
            let values = bytes.bindMemory(to: Float.self)
            for frame in 15..<(15 + count) {
                for pitch in 0..<88 {
                    destination.append(values[row * frame + column * pitch])
                }
            }
        }
    }
}
