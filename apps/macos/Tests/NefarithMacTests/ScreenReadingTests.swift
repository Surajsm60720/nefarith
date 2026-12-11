import AppKit
import CoreGraphics
import CoreText
import Foundation
import Testing
@testable import NefarithMac

// Text, colours and data from the screen (ScreenReading.swift): the colour buckets, the reading order,
// the cut, the reply's shape, and Apple Vision reading real drawn text. No screen is captured.

@Suite struct ScreenReadingTests {
    /// An sRGB image painted by `paint`.
    private func image(width: Int, height: Int, _ paint: (CGContext) -> Void) throws -> CGImage {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        paint(context)
        return try #require(context.makeImage())
    }

    private func fill(_ context: CGContext, _ r: Int, _ g: Int, _ b: Int, _ rect: CGRect) {
        context.setFillColor(CGColor(srgbRed: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: 1))
        context.fill(rect)
    }

    @Test func findsTheMainColoursWithTheirShare() throws {
        // Three quarters dark grey, a quarter blue, in bands across the whole height.
        let picture = try image(width: 400, height: 200) { context in
            fill(context, 0x1E, 0x1E, 0x1E, CGRect(x: 0, y: 0, width: 300, height: 200))
            fill(context, 0x33, 0x66, 0xCC, CGRect(x: 300, y: 0, width: 100, height: 200))
        }
        let colors = ScreenReading.colors(in: picture)
        #expect(colors.count == 2)
        #expect(colors.first?.hex == "#1E1E1E")
        #expect(colors.last?.hex == "#3366CC")
        #expect(abs((colors.first?.share ?? 0) - 0.75) < 0.02)
        #expect(abs((colors.last?.share ?? 0) - 0.25) < 0.02)
    }

    @Test func keepsAtMostSixColoursAndDropsSpecks() throws {
        // Eight equal vertical bands of clearly different colours.
        let bands = [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0), (0, 255, 255), (255, 0, 255), (255, 255, 255), (0, 0, 0)]
        let picture = try image(width: 512, height: 64) { context in
            for (index, band) in bands.enumerated() { fill(context, band.0, band.1, band.2, CGRect(x: index * 64, y: 0, width: 64, height: 64)) }
        }
        let colors = ScreenReading.colors(in: picture)
        #expect(colors.count == 6)
        #expect(colors.allSatisfy { $0.hex.count == 7 && $0.hex.hasPrefix("#") })
        // One pixel of red in a white screen isn't a main colour.
        let speck = try image(width: 640, height: 640) { context in
            fill(context, 255, 255, 255, CGRect(x: 0, y: 0, width: 640, height: 640))
            fill(context, 255, 0, 0, CGRect(x: 3, y: 3, width: 1, height: 1))
        }
        #expect(ScreenReading.colors(in: speck).map(\.hex) == ["#FFFFFF"])
    }

    @Test func readsLinesTopToBottomThenLeftToRight() {
        // Vision's boxes: origin at the bottom left, so a higher midY is higher on the screen.
        let lines = [
            ReadLine(text: "Total", box: CGRect(x: 0.1, y: 0.10, width: 0.2, height: 0.04)),
            ReadLine(text: "42.00", box: CGRect(x: 0.6, y: 0.105, width: 0.1, height: 0.04)),
            ReadLine(text: "Invoice", box: CGRect(x: 0.1, y: 0.80, width: 0.3, height: 0.05)),
            ReadLine(text: "Name", box: CGRect(x: 0.1, y: 0.50, width: 0.1, height: 0.04)),
            ReadLine(text: "Price", box: CGRect(x: 0.6, y: 0.49, width: 0.1, height: 0.04)),
            ReadLine(text: "  ", box: CGRect(x: 0.4, y: 0.3, width: 0.1, height: 0.04)),
        ]
        #expect(ScreenReading.ordered(lines) == ["Invoice", "Name\tPrice", "Total\t42.00"])
        #expect(ScreenReading.ordered([]) == [])
    }

    @Test func cutsLongTextAndSaysSo() {
        #expect(ScreenReading.joined([]) == nil)
        #expect(ScreenReading.joined(["a", "b"]) == "a\nb")
        let long = ScreenReading.joined([String(repeating: "x", count: 50)], limit: 20)
        #expect(long == String(repeating: "x", count: 20) + "\n[cut]")
    }

    @Test func sendsTextAndColoursOnlyWhenThereAreSome() throws {
        let id = "6f1c2e7a-0b9e-4d5e-9a3b-2f4c1d0e8a77"
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0])
        let plain = try #require(CaptureReply.image(id, jpeg: jpeg, width: 100, height: 50)["data"] as? [String: Any])
        #expect(plain["text"] == nil && plain["colors"] == nil)
        let read = try #require(CaptureReply.image(id, jpeg: jpeg, width: 100, height: 50, text: "Hello", colors: [ScreenColor(hex: "#1E1E1E", share: 0.123456)])["data"] as? [String: Any])
        #expect(read["text"] as? String == "Hello")
        let colors = try #require(read["colors"] as? [[String: Any]])
        #expect(colors.first?["hex"] as? String == "#1E1E1E")
        #expect(colors.first?["share"] as? Double == 0.123)
        #expect(JSONSerialization.isValidJSONObject(read))
    }

    @Test func readsRealDrawnTextWithVision() async throws {
        let words = "Hello Nefarith 123"
        let picture = try image(width: 1200, height: 240) { context in
            fill(context, 255, 255, 255, CGRect(x: 0, y: 0, width: 1200, height: 240))
            let font = CTFontCreateWithName("Helvetica" as CFString, 72, nil)
            let attributed = NSAttributedString(string: words, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1),
            ])
            context.textPosition = CGPoint(x: 60, y: 90)
            CTLineDraw(CTLineCreateWithAttributedString(attributed), context)
        }
        // Generous time: the first Vision run in a new build loads its models (15 s here once).
        let text = try #require(await ScreenReading.text(in: picture, seconds: 60))
        #expect(text.contains(words), "read: \(text)")
    }
}
