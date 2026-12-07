import AVFoundation
import Foundation

/// What her voice sounds like right now, for lip sync on a stage that isn't in the audio
/// path (the phone's stage is a web view). The player's output tap pushes what it is about
/// to play, down-mixed to 16 kHz mono; the stage drains it on its own clock and runs the
/// same viseme analysis the web page uses. Holds at most half a second.
public final class MouthBus: @unchecked Sendable {
    public static let shared = MouthBus()
    public static let sampleRate: Double = 16_000

    private let lock = NSLock()
    private var pending: [Float] = []
    private var carry: Double = 0
    private let limit = 8_000

    public init() {}

    /// From the audio thread: average down to 16 kHz.
    public func push(_ buffer: AVAudioPCMBuffer) {
        guard let channels = buffer.floatChannelData, buffer.frameLength > 0 else { return }
        let rate = buffer.format.sampleRate
        guard rate >= Self.sampleRate else { return }
        let step = rate / Self.sampleRate
        let frames = Int(buffer.frameLength)
        let count = Int(buffer.format.channelCount)
        var out: [Float] = []
        out.reserveCapacity(Int(Double(frames) / step) + 1)
        var position = carry
        while position + step <= Double(frames) {
            let start = Int(position)
            let end = min(frames, Int(position + step))
            var sum: Float = 0
            for i in start..<end {
                var mixed: Float = 0
                for c in 0..<count { mixed += channels[c][i] }
                sum += mixed / Float(count)
            }
            out.append(sum / Float(max(1, end - start)))
            position += step
        }
        lock.lock()
        carry = position - Double(frames)
        pending.append(contentsOf: out)
        if pending.count > limit { pending.removeFirst(pending.count - limit) }
        lock.unlock()
    }

    /// Everything pushed since the last drain.
    public func drain() -> [Float] {
        lock.lock()
        defer { lock.unlock() }
        let out = pending
        pending.removeAll(keepingCapacity: true)
        return out
    }

    public func clear() {
        lock.lock()
        pending.removeAll(keepingCapacity: true)
        carry = 0
        lock.unlock()
    }
}
