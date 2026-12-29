import AVFoundation

@MainActor
final class NativePiano {
    struct Sample: Decodable {
        let midi: Int
        let file: String
    }

    private struct Manifest: Decodable {
        let samples: [Sample]
    }

    nonisolated static func readSamples() throws -> [Sample] {
        let data = try NativeLibrary.resource("manifest")
        return try JSONDecoder().decode(Manifest.self, from: data).samples
    }

    // Configure the output device, decode files and build the graph on a single
    // serial queue. A cold audio service must never stall the account form.
    private let audio = DispatchQueue(label: "qinban.piano", qos: .userInitiated)
    private let output = PianoOutput()
    private var playback = Playback()

    private final class Playback: @unchecked Sendable {
        private let lock = NSLock()
        private var cancelled = false
        var active: Bool {
            lock.lock()
            defer { lock.unlock() }
            return !cancelled
        }
        func cancel() {
            lock.lock()
            cancelled = true
            lock.unlock()
        }
    }

    func silence(standby: Bool = true) {
        playback.cancel()
        playback = Playback()
        audio.async { [output] in output.silence(standby: standby) }
    }

    func prepare(completion: @escaping @MainActor @Sendable (Error?) -> Void) {
        audio.async { [output, playback] in
            guard playback.active else { return }
            do {
                try output.prepare()
                DispatchQueue.main.async { if playback.active { completion(nil) } }
            } catch {
                DispatchQueue.main.async { if playback.active { completion(error) } }
            }
        }
    }

    func sound(midi: Int, seconds: Double, velocity: Double,
               onFailure: @escaping @MainActor @Sendable (Error) -> Void) {
        audio.async { [output, playback] in
            guard playback.active else { return }
            do {
                try output.prepare()
                guard playback.active else { return }
                try output.sound(midi: midi, seconds: seconds, velocity: velocity)
            } catch {
                DispatchQueue.main.async { if playback.active { onFailure(error) } }
            }
        }
    }
}

// Private to the serial audio queue above. No AVAudioEngine objects cross back to SwiftUI.
private final class PianoOutput: @unchecked Sendable {
    typealias Sample = NativePiano.Sample
    private final class Voice {
        let player = AVAudioPlayerNode()
        let pitch = AVAudioUnitVarispeed()
        var endsAt = ContinuousClock.now
    }

    private lazy var engine = AVAudioEngine()
    private var voices: [Voice] = []
    private var samples: [Sample] = []
    private var cache: [Int: AVAudioPCMBuffer] = [:]

    func silence(standby: Bool) {
        guard !voices.isEmpty else { return }
        for voice in voices {
            voice.player.stop()
            voice.endsAt = .now
        }
        if standby { engine.pause() }
    }

    func prepare() throws {
        guard !engine.isRunning else { return }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.ambient, mode: .default)
        try session.setActive(true)
        guard session.sampleRate > 0, session.outputNumberOfChannels > 0 else {
            throw NativeMusicError.unavailableOutput
        }
        #endif
        let route = engine.outputNode.outputFormat(forBus: 0)
        guard route.sampleRate > 0, route.channelCount > 0 else { throw NativeMusicError.unavailableOutput }
        if voices.isEmpty {
            samples = try NativePiano.readSamples()
            guard let sample = samples.first else { throw NativeMusicError.invalidSample }
            let source = try buffer(for: sample)
            prepare(format: source.format)
        }
        engine.prepare()
        try engine.start()
    }

    func sound(midi: Int, seconds: Double, velocity: Double) throws {
        guard let sample = samples.min(by: { abs($0.midi - midi) < abs($1.midi - midi) }) else {
            throw NativeMusicError.invalidSample
        }
        let source = try buffer(for: sample)
        let rate = pow(2.0, Double(midi - sample.midi) / 12)
        let clip = try trimmed(source, seconds: seconds * rate)
        guard let voice = voices.min(by: { $0.endsAt < $1.endsAt }) else { return }
        voice.player.stop()
        voice.pitch.rate = Float(rate)
        voice.player.volume = Float(min(1, max(0, velocity))) * 0.55
        voice.player.scheduleBuffer(clip, at: nil, options: [], completionHandler: nil)
        voice.player.play()
        voice.endsAt = ContinuousClock.now.advanced(by: .seconds(seconds))
    }

    private func prepare(format: AVAudioFormat) {
        for _ in 0..<16 {
            let voice = Voice()
            engine.attach(voice.player)
            engine.attach(voice.pitch)
            engine.connect(voice.player, to: voice.pitch, format: format)
            engine.connect(voice.pitch, to: engine.mainMixerNode, format: format)
            voices.append(voice)
        }
    }

    private func buffer(for sample: Sample) throws -> AVAudioPCMBuffer {
        if let existing = cache[sample.midi] { return existing }
        guard let url = Bundle.main.url(forResource: sample.file, withExtension: nil) else {
            throw NativeMusicError.missingResource
        }
        let file = try AVAudioFile(forReading: url)
        let format = file.processingFormat
        // Decode only the attack and first few seconds of each long recording.
        let frames = AVAudioFrameCount(format.sampleRate * 4)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else {
            throw NativeMusicError.invalidSample
        }
        try file.read(into: buffer)
        cache[sample.midi] = buffer
        return buffer
    }

    private func trimmed(_ source: AVAudioPCMBuffer, seconds: Double) throws -> AVAudioPCMBuffer {
        let format = source.format
        let frames = min(Double(source.frameLength), max(1, seconds * format.sampleRate))
        let count = Int(frames)
        guard count > 0, let original = source.floatChannelData,
              let clip = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let target = clip.floatChannelData else { throw NativeMusicError.invalidSample }
        clip.frameLength = AVAudioFrameCount(count)
        let fade = min(count, Int(format.sampleRate * 0.025))
        for channel in 0..<Int(format.channelCount) {
            target[channel].update(from: original[channel], count: count)
            for offset in 0..<fade {
                target[channel][count - 1 - offset] *= Float(offset) / Float(fade)
            }
        }
        return clip
    }
}
