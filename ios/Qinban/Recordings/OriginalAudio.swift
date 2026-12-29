import AVFoundation
import Combine

/// Play only the selected interval. AVPlayer handles seeking in compressed
/// recordings and stops at the clip boundary even if the UI is interrupted.
@MainActor
final class OriginalAudio: ObservableObject {
    @Published private(set) var active = false
    @Published private(set) var seconds = 0.0
    private var audio: AVPlayer?
    private var follow: Task<Void, Never>?
    var position: Double? {
        guard let audio, active else { return nil }
        let now = audio.currentTime().seconds
        return now.isFinite ? max(seconds, now) : seconds
    }

    func stop() {
        follow?.cancel()
        follow = nil
        audio?.pause()
        audio?.replaceCurrentItem(with: nil)
        audio = nil
        active = false
    }

    func play(_ file: LocalRecording, clip: RecordingRange, from start: Double,
              update: @escaping (Double) -> Void, failure: @escaping () -> Void) {
        stop()
        let first = max(clip.start, start)
        guard first < clip.end else { failure(); return }
        let item = AVPlayerItem(url: file.url)
        item.forwardPlaybackEndTime = CMTime(seconds: clip.end, preferredTimescale: 44_100)
        let player = AVPlayer(playerItem: item)
        audio = player
        seconds = first
        active = true
        follow = Task { [weak self] in
            let time = CMTime(seconds: first, preferredTimescale: 44_100)
            let ok = await player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero)
            guard !Task.isCancelled, self?.audio === player else { return }
            guard ok else { self?.stop(); failure(); return }
            player.play()
            var waitingSince = ContinuousClock.now
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 40_000_000)
                guard !Task.isCancelled, let self, self.audio === player else { return }
                let position = player.currentTime().seconds
                if item.status == .failed || player.status == .failed || waitingSince.duration(to: .now) > .seconds(8) {
                    self.stop()
                    failure()
                    return
                }
                guard position.isFinite else { continue }
                let current = min(clip.end, max(first, position))
                if current > self.seconds { waitingSince = .now }
                self.seconds = current
                update(current)
                if current >= clip.end - 0.003 ||
                    (player.timeControlStatus == .paused && current >= clip.end - 0.05) {
                    self.stop()
                    return
                }
            }
        }
    }
}
