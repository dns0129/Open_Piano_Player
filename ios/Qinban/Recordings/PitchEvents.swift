import Foundation

struct DetectedKey: Equatable, Sendable {
    let midi: Int
    let start, end, strength: Double
    var attack: Double = 1
    var earlyArtifact = false
}

extension PitchFrames {
    /// Track a key through short activation gaps. A second genuine attack
    /// splits even if the pedal keeps its previous activation alive.
    func detectedKeys() throws -> [DetectedKey] {
        var result = [DetectedKey]()
        guard count >= 5 else { throw RecordingIssue.missingAudio }
        for pitch in 0..<88 {
            try Task.checkCancellation()
            func level(_ i: Int) -> Float { i < 0 || i >= count ? 0 : levels[i * 88 + pitch] }
            func onset(_ i: Int) -> Float { i < 0 || i >= count ? 0 : onsets[i * 88 + pitch] }
            var start: Int?
            var last = -1
            func close(at stop: Int) {
                guard let first = start else { return }
                start = nil
                let end = min(stop, last + 1)
                guard end - first >= 5, seconds(end) - seconds(first) >= 0.055 else { return }
                let sum = (first..<end).reduce(0.0) { $0 + Double(level($1)) }
                let power = sum / Double(end - first)
                if power >= 0.20 {
                    let peak = (max(0, first - 2)..<min(first + 4, end)).map(onset).max() ?? 0
                    result.append(DetectedKey(midi: pitch + 21, start: seconds(first),
                                              end: seconds(end), strength: min(1, power), attack: Double(peak)))
                }
            }
            for i in 0..<count {
                let hit = onset(i)
                let peak = hit >= 0.5 && hit > onset(i - 1) && hit >= onset(i + 1)
                let fresh = level(i) >= 0.40 && start == nil
                if peak || fresh {
                    let future = (i..<(i + 6)).filter { level($0) >= 0.30 }
                    if future.count >= 4 {
                        if let existing = start, peak, i - existing >= 6 { close(at: i) }
                        if start == nil { start = i; last = i }
                    }
                }
                if level(i) >= 0.30 { last = i }
                if start != nil && i - last >= 5 { close(at: i) }
            }
            close(at: count)
        }
        guard !result.isEmpty else { throw RecordingIssue.missingAudio }
        guard result.count <= 20_000 else { throw RecordingIssue.excessiveDensity }
        return result.sorted { ($0.start, $0.midi) < ($1.start, $1.midi) }
    }
}

extension DetectedKey {
    static func reducePartials(_ all: [DetectedKey]) -> [DetectedKey] {
        let input = all.filter { !$0.earlyArtifact }
        let harmonics = Set([12, 19, 24, 28, 31, 34, 36])
        // Look for several weak copies of a clearly struck chord. A lone octave
        // or a sustained upper voice is insufficient evidence for suppression.
        var doubled = Set<Int>()
        var offset = 0
        for group in chordGroups(input, tolerance: 0.055) {
            defer { offset += group.count }
            guard group.count >= 5 else { continue }
            var bases = [Int: DetectedKey]()
            for key in group where key.strength >= 0.45 { bases[key.midi] = key }
            guard bases.count >= 3 else { continue }
            let copies = group.indices.filter { i in
                let key = group[i]
                guard let lower = bases[key.midi - 12] else { return false }
                return key.strength < 0.45 && lower.strength - key.strength >= 0.1 &&
                    key.end - key.start <= lower.end - lower.start + 0.05
            }
            if Set(copies.map { group[$0].midi }).count >= 2 {
                doubled.formUnion(copies.map { offset + $0 })
            }
        }
        var first = 0
        var kept = [DetectedKey]()
        for (index, k) in input.enumerated() where !doubled.contains(index) {
            while first < input.count && input[first].start < k.start - 0.12 { first += 1 }
            var i = first, partial = false
            while k.strength < 0.45 && i < input.count && input[i].start <= k.start + 0.055 {
                let base = input[i]
                let aligned = k.start - base.start <= 0.055
                let delayed = k.attack < 0.34 && base.attack >= 0.65 && k.end <= base.end
                if harmonics.contains(k.midi - base.midi), base.strength >= 0.50,
                   aligned || delayed, k.strength < (aligned ? 0.65 : 0.72) * base.strength,
                   k.end <= base.end + 0.055 {
                    partial = true
                    break
                }
                i += 1
            }
            if !partial { kept.append(k) }
        }
        return kept
    }

    static func chordGroups(_ keys: [DetectedKey], tolerance: Double = 0.035) -> [[DetectedKey]] {
        var result = [[DetectedKey]]()
        for k in keys {
            if let last = result.indices.last, k.start - result[last][0].start <= tolerance {
                result[last].append(k)
            } else { result.append([k]) }
        }
        return result
    }

    static func tempo(_ keys: [DetectedKey]) -> (bpm: Int, reliable: Bool) {
        let attacks = keys.indices.compactMap { index -> Double? in
            let key = keys[index]
            if index > 0, key.start - keys[index - 1].start <= 0.055 { return nil }
            if index + 1 < keys.count, key.end - key.start <= 0.1 {
                let next = keys[index + 1]
                let shift = next.start - key.start
                if shift > 0.055, shift < 0.12, next.end - next.start >= 0.2 { return nil }
            }
            return key.start
        }
        let intervals = zip(attacks, attacks.dropFirst()).map { $1 - $0 }.filter { $0 >= 0.12 && $0 <= 2.4 }
        guard intervals.count >= 3 else { return (90, false) }
        let long = intervals.count >= 12 && (attacks.last ?? 0) - (attacks.first ?? 0) >= 8
        var best = (bpm: 90, fit: 0.0, score: -Double.infinity)
        for bpm in 55...180 {
            let bps = Double(bpm) / 60
            // A pianist's attack jitter is measured in seconds. A fixed
            // beat tolerance alone unfairly rewards a half-speed pulse.
            let tolerance = max(0.065, min(0.11, 0.055 * bps))
            var sum = 0.0
            var singles = 0.0
            for delta in intervals {
                let beats = delta * bps
                let rounded = (beats * 2).rounded() / 2
                let error = abs(beats - rounded)
                sum += exp(-pow(error / tolerance, 2)) * (rounded == rounded.rounded() ? 1 : 0.77)
                if rounded == 1 && error < 0.15 { singles += 1 }
            }
            let fit = sum / Double(intervals.count)
            var score = fit - abs(log2(Double(bpm) / 100)) * 0.045
            if long {
                var a = 0.0, b = 0.0, c = 0.0, d = 0.0
                for time in attacks {
                    let angle = 2 * Double.pi * bps * time
                    let x = cos(angle), y = sin(angle)
                    a += x; b += y; c += x * x - y * y; d += 2 * x * y
                }
                let pulse = hypot(a, b) / Double(attacks.count)
                let coherence = max(pulse, hypot(c, d) / Double(attacks.count))
                score += coherence * coherence * (0.13 + 0.16 * max(0, 3 * singles / Double(intervals.count) - 2))
                // For long runs of one strike per beat separated by rests, the
                // half-speed grid can fit jitter better but only on its offbeats.
                // Require both stable phase and a majority of single intervals.
                let support = min(1, max(0, 5 * (singles / Double(intervals.count) - 0.5)))
                score += pulse * pulse * support * 0.11
            }
            if score > best.score { best = (bpm, fit, score) }
        }
        return (best.bpm, best.fit >= 0.56)
    }
}
extension DetectedKey {
    /// Compare the fundamental of a brief predicted anticipation and its main
    /// attack. Keep the raw event so the user can turn off the filter later.
    static func checkingAttacks(_ keys: [DetectedKey], in samples: [Float]) throws -> [DetectedKey] {
        var notes = keys
        var following = [Int: DetectedKey]()
        for index in keys.indices.reversed() {
            try Task.checkCancellation()
            let key = keys[index]
            defer { following[key.midi] = key }
            guard let next = following[key.midi], next.strength >= 0.60,
                  next.end - next.start >= 0.16, key.strength < min(0.65, 0.9 * next.strength),
                  (0.065...0.2).contains(next.start - key.start), key.end - key.start <= 0.16,
                  abs(next.start - key.end) <= 0.045 else { continue }
            let rate = Double(PitchFrames.rate)
            let count = Int(min(0.11, key.end - key.start, next.start - key.start - 0.01) * rate)
            let hz = 440 * pow(2.0, Double(key.midi - 69) / 12)
            guard Double(count) * hz >= rate * 4 else { continue }
            let phase = 2 * Double.pi * hz / rate
            func amplitude(at time: Double) -> Double {
                let offset = Int((time * rate).rounded())
                guard offset >= 0, offset + count <= samples.count else { return .nan }
                var real = 0.0, imaginary = 0.0
                for i in 0..<count {
                    let x = Double(i)
                    let window = 1 - cos(2 * Double.pi * x / Double(count - 1))
                    let value = Double(samples[offset + i]) * window
                    real += value * cos(phase * x)
                    imaginary += value * sin(phase * x)
                }
                return 2 * hypot(real, imaginary) / Double(count)
            }
            let main = amplitude(at: next.start)
            if main >= 0.02, amplitude(at: key.start) < 0.01 * main { notes[index].earlyArtifact = true }
        }
        return notes
    }
}
