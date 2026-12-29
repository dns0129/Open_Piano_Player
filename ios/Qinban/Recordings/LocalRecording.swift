import AVFoundation
import Foundation

/// A single file selected by the user. Only the URL and metadata survive decoding.
final class LocalRecording: @unchecked Sendable {
    let url: URL
    let title: String
    let duration: Double

    private let scopedAccess: Bool
    private let frameCount: AVAudioFramePosition
    private let sampleRate: Double
    private static let outputRate = 22_050.0

    private enum Issue: LocalizedError {
        case unreadable, tooLarge, invalidDuration, invalidSelection

        var errorDescription: String? {
            switch self {
            case .unreadable: return "音频无法读取，请重新选择可播放的录音文件。"
            case .tooLarge: return "请选择不超过 100 MiB 的音频文件。"
            case .invalidDuration: return "录音时长须在 0.25 到 600 秒之间。"
            case .invalidSelection: return "请在录音范围内选择 0.25 到 120 秒的片段。"
            }
        }
    }

    init(url: URL) throws {
        guard url.isFileURL else { throw Issue.unreadable }
        // Ordinary local files can be readable without a security scope.
        let access = url.startAccessingSecurityScopedResource()
        do {
            let file = try Self.open(url)
            let rate = file.processingFormat.sampleRate
            let frames = file.length
            let seconds = Double(frames) / rate
            guard (0.25...600).contains(seconds) else { throw Issue.invalidDuration }

            self.url = url
            title = url.deletingPathExtension().lastPathComponent
            duration = seconds
            sampleRate = rate
            frameCount = frames
            scopedAccess = access
        } catch {
            if access { url.stopAccessingSecurityScopedResource() }
            throw error
        }
    }

    deinit {
        if scopedAccess { url.stopAccessingSecurityScopedResource() }
    }

    private static func open(_ url: URL) throws -> AVAudioFile {
        guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              values.isRegularFile == true, let bytes = values.fileSize, bytes > 0 else {
            throw Issue.unreadable
        }
        guard bytes <= 100 * 1024 * 1024 else { throw Issue.tooLarge }
        guard let file = try? AVAudioFile(forReading: url) else { throw Issue.unreadable }
        let format = file.processingFormat
        guard format.commonFormat == .pcmFormatFloat32, !format.isInterleaved,
              (1...8).contains(format.channelCount),
              (1_000...384_000).contains(format.sampleRate), file.length > 0 else {
            throw Issue.unreadable
        }
        // A truncated PCM file can still advertise its original length in the header.
        let source = file.fileFormat.streamDescription.pointee
        if source.mFormatID == kAudioFormatLinearPCM {
            let stride = Int64(source.mBytesPerFrame)
            guard stride > 0, file.length <= Int64(bytes) / stride else { throw Issue.unreadable }
        }
        return file
    }

    func samples(start: Double, length: Double) throws -> [Float] {
        guard start >= 0, (0.25...120).contains(length), start + length <= duration.nextUp else {
            throw Issue.invalidSelection
        }
        try Task.checkCancellation()
        // Each call owns its file cursor and converter, including concurrent calls.
        let file = try Self.open(url)
        guard file.length == frameCount, file.processingFormat.sampleRate == sampleRate else {
            throw Issue.unreadable
        }
        let first = AVAudioFramePosition((start * sampleRate).rounded())
        let end = min(frameCount, AVAudioFramePosition(((start + length) * sampleRate).rounded()))
        file.framePosition = first
        guard file.framePosition == first else { throw Issue.unreadable }
        let target = Int((length * Self.outputRate).rounded())
        return try Self.decode(file, frames: end - first, target: target)
    }

    private static func decode(_ file: AVAudioFile, frames: AVAudioFramePosition,
                               target: Int) throws -> [Float] {
        let input = file.processingFormat
        let channels = Int(input.channelCount)
        let blockSize: AVAudioFrameCount = 8192
        guard let mono = AVAudioFormat(standardFormatWithSampleRate: input.sampleRate, channels: 1),
              let output = AVAudioFormat(standardFormatWithSampleRate: outputRate, channels: 1),
              let source = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: blockSize),
              let mixed = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: blockSize),
              let converted = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: blockSize),
              let converter = AVAudioConverter(from: mono, to: output) else {
            throw Issue.unreadable
        }
        var remaining = frames
        var readError: Error?
        var result = [Float]()
        result.reserveCapacity(target)
        while true {
            try Task.checkCancellation()
            converted.frameLength = 0
            var conversionError: NSError?
            let status = converter.convert(to: converted, error: &conversionError) { requested, state in
                state.pointee = .endOfStream
                guard remaining > 0, readError == nil else { return nil }
                do {
                    try Task.checkCancellation()
                    let count = min(remaining, Int64(blockSize), Int64(requested))
                    guard count > 0 else { throw Issue.unreadable }
                    try file.read(into: source, frameCount: AVAudioFrameCount(count))
                    guard source.frameLength > 0, source.frameLength <= count,
                          let data = source.floatChannelData else { throw Issue.unreadable }
                    remaining -= Int64(source.frameLength)
                    state.pointee = .haveData
                    if channels == 1 { return source }

                    mixed.frameLength = source.frameLength
                    guard let destination = mixed.floatChannelData?[0] else { throw Issue.unreadable }
                    for index in 0..<Int(source.frameLength) {
                        var sum: Float = 0
                        for channel in 0..<channels { sum += data[channel][index] }
                        destination[index] = sum / Float(channels)
                    }
                    return mixed
                } catch {
                    readError = error is CancellationError ? error : Issue.unreadable
                    state.pointee = .endOfStream
                    return nil
                }
            }
            if let readError { throw readError }
            guard status != .error, conversionError == nil,
                  let data = converted.floatChannelData?[0] else { throw Issue.unreadable }
            let count = min(Int(converted.frameLength), target - result.count)
            let block = UnsafeBufferPointer(start: data, count: count)
            guard block.allSatisfy({ $0.isFinite }) else { throw Issue.unreadable }
            result.append(contentsOf: block)
            if status == .endOfStream { break }
            guard converted.frameLength > 0 else { throw Issue.unreadable }
        }
        try Task.checkCancellation()
        guard remaining == 0 else { throw Issue.unreadable }
        // Rounding the two time boundaries at different rates can leave one sample short.
        if result.count == target - 1, let last = result.last { result.append(last) }
        guard result.count == target else { throw Issue.unreadable }
        return result
    }
}
