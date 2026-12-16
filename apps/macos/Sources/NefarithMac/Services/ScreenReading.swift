import CoreGraphics
import CoreText
import Foundation
import Vision

// Taking text, colours and data from the screen (plan f-screen.1). With a screen picture the Mac also
// sends what it read from the full-size frame, before it's scaled down for the model: the text (Apple
// Vision, English and Japanese, lines in reading order) and the screen's main colours as `#RRGGBB` with
// their share. The hub labels both as outside data (apps/hub/capture.ts `lookReadoutBlock`). Nothing is
// kept or logged. Screen only, never the camera.

/// One of the screen's main colours: `#RRGGBB` and its share of the screen (0–1).
struct ScreenColor: Sendable, Equatable {
    var hex: String
    var share: Double
}

/// One line Vision read, with its box in Vision's normalised space (0–1, origin at the bottom left).
struct ReadLine: Sendable, Equatable {
    var text: String
    var box: CGRect
}

enum ScreenReading {
    /// The most text sent; past it, "[cut]" (the hub's LOOK_MAX_TEXT).
    nonisolated static let maxChars = 12_000
    /// Text recognition gets this long; later, the picture goes without text.
    nonisolated static let textSeconds: Double = 1.5
    /// The longest side the frame is read at: a 5K or 6K display is scaled to this first.
    nonisolated static let maxReadEdge = 4096
    /// How many colours are sent, and the smallest share worth naming.
    nonisolated static let colorCount = 6
    nonisolated static let minShare = 0.005
    /// The colour sample's side: the frame is sampled to this many pixels square.
    nonisolated static let sampleSide = 64

    // MARK: Text

    /// Lines in reading order: top to bottom, and pieces side by side on one row left to right, joined by a tab.
    /// Two pieces share a row when their vertical centres are within half the shorter one's height.
    nonisolated static func ordered(_ lines: [ReadLine]) -> [String] {
        let sorted = lines
            .filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            .sorted { $0.box.midY != $1.box.midY ? $0.box.midY > $1.box.midY : $0.box.minX < $1.box.minX }
        var rows: [[ReadLine]] = []
        for line in sorted {
            if let last = rows.last?.last, abs(last.box.midY - line.box.midY) <= min(last.box.height, line.box.height) / 2 {
                rows[rows.count - 1].append(line)
            } else {
                rows.append([line])
            }
        }
        return rows.map { row in
            row.sorted { $0.box.minX < $1.box.minX }
                .map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
                .joined(separator: "\t")
        }
    }

    /// The lines as one text, cut at `limit` characters with "[cut]"; nil when there's none.
    nonisolated static func joined(_ lines: [String], limit: Int = maxChars) -> String? {
        let text = lines.joined(separator: "\n")
        guard !text.isEmpty else { return nil }
        guard text.count > limit else { return text }
        return String(text.prefix(limit)) + "\n[cut]"
    }

    /// The configured request: accurate, English and Japanese, with language correction.
    nonisolated static func textRequest() -> VNRecognizeTextRequest {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["en-US", "ja-JP"]
        request.usesLanguageCorrection = true
        return request
    }

    /// Vision's lines for the image. Synchronous and slow (most of a second on a full screen): never on the main thread.
    nonisolated static func recognize(_ image: CGImage, request: VNRecognizeTextRequest = textRequest()) throws -> [ReadLine] {
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        return (request.results ?? []).compactMap { observation in
            guard let best = observation.topCandidates(1).first else { return nil }
            return ReadLine(text: best.string, box: observation.boundingBox)
        }
    }

    /// The screen's text in reading order, or nil when none was read, it failed, or it took over `seconds`
    /// (the request is cancelled then and the picture goes without it).
    ///
    /// Vision blocks its thread while it reads, so it runs on a GCD queue, not Swift's small task pool.
    nonisolated static func text(in image: CGImage, seconds: Double = textSeconds) async -> String? {
        let request = RequestBox(textRequest())
        let lines: [ReadLine]? = await withCheckedContinuation { continuation in
            let reply = Reply(continuation)
            DispatchQueue.global(qos: .userInitiated).async { reply.finish(try? recognize(image, request: request.request)) }
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + seconds) {
                request.request.cancel()
                reply.finish(nil)
            }
        }
        return lines.flatMap { joined(ordered($0)) }
    }

    /// Answers once: with the lines, or with nothing when the deadline came first.
    private final class Reply: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<[ReadLine]?, Never>?
        init(_ continuation: CheckedContinuation<[ReadLine]?, Never>) { self.continuation = continuation }

        func finish(_ lines: [ReadLine]?) {
            let waiting = lock.withLock {
                defer { continuation = nil }
                return continuation
            }
            waiting?.resume(returning: lines)
        }
    }

    /// A Vision request handed to the timeout's side, so it can be cancelled.
    private final class RequestBox: @unchecked Sendable {
        let request: VNRecognizeTextRequest
        init(_ request: VNRecognizeTextRequest) { self.request = request }
    }

    /// The first recognition after a new build loads Vision's models, which can take many seconds (well past
    /// `textSeconds`, so that look would go without text). Run once on a small image of one drawn word, in
    /// the background, `after` seconds from now: nothing is captured or read from the screen.
    ///
    /// Vision blocks its thread while it works, so this runs on a GCD queue rather than Swift's small
    /// task pool, and is cancelled after `warmUpLimit`: one launch was seen stuck in it for 40 minutes.
    nonisolated static func warmUp(after seconds: Double) {
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + seconds) {
            guard let sample = warmUpSample() else { return }
            let request = RequestBox(textRequest())
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + warmUpLimit) { request.request.cancel() }
            _ = try? recognize(sample, request: request.request)
        }
    }

    /// How long warming up may take before it's called off.
    nonisolated static let warmUpLimit: Double = 60

    /// One word drawn black on white, for `warmUp`.
    nonisolated private static func warmUpSample() -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: 320, height: 64, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 320, height: 64))
        let word = NSAttributedString(string: "Nefarith", attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Helvetica" as CFString, 36, nil),
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1),
        ])
        context.textPosition = CGPoint(x: 16, y: 18)
        CTLineDraw(CTLineCreateWithAttributedString(word), context)
        return context.makeImage()
    }

    // MARK: Colours

    /// The main colours: the frame sampled to 64 × 64 in sRGB (nearest pixel, so flat colours stay exact),
    /// each pixel put in a bucket by the top 4 bits of each channel, and the biggest buckets' average
    /// colour, with their share. Empty if the image can't be drawn.
    nonisolated static func colors(in image: CGImage, count: Int = colorCount, side: Int = sampleSide) -> [ScreenColor] {
        guard side > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: space,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
              let data = context.data else { return [] }
        context.interpolationQuality = .none
        context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
        let bytes = data.bindMemory(to: UInt8.self, capacity: side * side * 4)
        var buckets: [Int: (count: Int, r: Int, g: Int, b: Int)] = [:]
        for index in 0..<(side * side) {
            let r = Int(bytes[index * 4]), g = Int(bytes[index * 4 + 1]), b = Int(bytes[index * 4 + 2])
            let key = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)
            let sum = buckets[key] ?? (0, 0, 0, 0)
            buckets[key] = (sum.count + 1, sum.r + r, sum.g + g, sum.b + b)
        }
        let total = Double(side * side)
        return buckets.values
            .sorted { $0.count > $1.count }
            .prefix(count)
            .map { bucket in
                let average = { (sum: Int) in Int((Double(sum) / Double(bucket.count)).rounded()) }
                return ScreenColor(hex: hex(average(bucket.r), average(bucket.g), average(bucket.b)), share: Double(bucket.count) / total)
            }
            .filter { $0.share >= minShare }
    }

    nonisolated static func hex(_ r: Int, _ g: Int, _ b: Int) -> String {
        String(format: "#%02X%02X%02X", r, g, b)
    }

    // MARK: Both

    /// The text and the colours of one full-size frame, both off the main thread; the text within `seconds`.
    nonisolated static func read(_ image: CGImage, seconds: Double = textSeconds) async -> (text: String?, colors: [ScreenColor]) {
        async let text = Task.detached(priority: .userInitiated) { await Self.text(in: image, seconds: seconds) }.value
        async let colors = Task.detached(priority: .userInitiated) { Self.colors(in: image) }.value
        return await (text, colors)
    }
}
