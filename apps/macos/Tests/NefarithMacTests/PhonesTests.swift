import CoreImage
import Foundation
import Testing
@testable import NefarithMac

/// Settings › iPhone: the words it shows, the hub's answers it reads, and the QR code it draws.
struct PhonesTests {
    private func access(tailnet: Bool = true, lan: Bool = false, listening: String = "network", error: String? = nil, code: String? = nil) -> PhoneAccessStatus {
        PhoneAccessStatus(tailnet: tailnet, lan: lan, forced: .init(tailnet: false, lan: false), listening: listening, port: 8787, error: error, errorCode: code)
    }

    @Test func countsDownAsMinutesAndSeconds() {
        #expect(PhoneLink.countdown(600) == "10:00")
        #expect(PhoneLink.countdown(59.2) == "1:00")
        #expect(PhoneLink.countdown(9) == "0:09")
        #expect(PhoneLink.countdown(-3) == "0:00")
        #expect(PhoneLink.grouped("123456") == "123 456")
    }

    @Test func describesTheListener() {
        #expect(PhoneLink.status(access(tailnet: false)) == nil)
        #expect(PhoneLink.status(access())?.text == "Waiting for your iPhone on port 8787.")
        let busy = PhoneLink.status(access(listening: "local", error: "x", code: "EADDRINUSE"))
        #expect(busy?.tone == .warning)
        #expect(busy?.text.contains("Another app is using port 8787") == true)
    }

    @Test func putsTailscaleFirstAndLeavesThisMacOut() {
        let list = PhoneLink.phoneAddresses([
            HubAddress(kind: "lan", url: "http://192.168.1.4:8787"),
            HubAddress(kind: "local", url: "http://127.0.0.1:8787"),
            HubAddress(kind: "tailscale", url: "http://mac.tail1.ts.net:8787"),
            HubAddress(kind: "tailscale", url: "http://100.70.1.2:8787"),
        ])
        #expect(list.map(\.kind) == ["tailscale", "tailscale", "lan"])
        #expect(PhoneLink.host(list[0].url) == "mac.tail1.ts.net:8787")
    }

    @Test func readsLastSeenInWords() {
        let now = PhoneLink.date("2026-12-07T12:00:00Z")!
        #expect(PhoneLink.lastSeen(nil, now: now) == "Not seen yet")
        #expect(PhoneLink.lastSeen("2026-12-07T11:59:30.000Z", now: now) == "Seen just now")
        #expect(PhoneLink.lastSeen("2026-12-07T11:59:00Z", now: now) == "Seen 1 minute ago")
        #expect(PhoneLink.lastSeen("2026-12-07T09:00:00Z", now: now) == "Seen 3 hours ago")
        #expect(PhoneLink.lastSeen("2026-12-06T09:00:00Z", now: now) == "Seen yesterday")
        let device = LinkedDevice(id: "d", name: "Phone", platform: "ios", createdAt: "", lastSeenAt: nil, lastAddress: "100.70.1.9")
        #expect(PhoneLink.detail(device, now: now) == "iPhone app, not seen yet, from 100.70.1.9")
    }

    @Test func decodesTheHubsAnswers() throws {
        let access = try JSONDecoder().decode(PhoneAccessStatus.self, from: Data("""
        {"tailnet":true,"lan":false,"forced":{"tailnet":false,"lan":false},"listening":"network","port":8787,"error":null,"errorCode":null}
        """.utf8))
        #expect(access.isOpen)
        let offer = try JSONDecoder().decode(PairingOffer.self, from: Data("""
        {"code":"123456","secret":"s","expiresAt":"2026-12-07T12:10:00.000Z","hub":{"id":"h","name":"Mac"},"listening":"network",
         "addresses":[{"kind":"tailscale","url":"http://100.70.1.2:8787"}],"link":"nefarith://pair?h=h"}
        """.utf8))
        #expect(offer.expiry == PhoneLink.date("2026-12-07T12:10:00Z"))
    }

    /// The image the pane shows decodes back to the link, the right way up.
    @Test func drawsAQRCodeThatReadsBack() throws {
        let link = "nefarith://pair?h=ed46ee7c-8d59-4cd3-bc1d-c2e5cfde12d0&n=Mac&s=abcdefabcdefabcdefabcdefabcdefab&u=http%3A%2F%2F100.70.1.2%3A8787"
        let matrix = try #require(QRMatrix(link))
        // Finder patterns at the top left, top right and bottom left, none at the bottom right.
        let n = matrix.size
        #expect((0..<7).allSatisfy { matrix[0, $0] && matrix[$0, 0] && matrix[0, n - 1 - $0] && matrix[n - 1, $0] })
        #expect(!(matrix[n - 1, n - 1] && matrix[n - 1, n - 7] && matrix[n - 7, n - 1]))
        let image = try #require(matrix.image(quiet: 4))
        #expect(image.width == n + 8)
        // Scaled up like the view does, then read by Core Image's own detector.
        let big = CIImage(cgImage: image).transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        let detector = try #require(CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]))
        let found = detector.features(in: big).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
        #expect(found == [link])
    }
}
