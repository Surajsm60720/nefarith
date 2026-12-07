import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation

/// Phone access and linked devices, as the hub's device routes give them (apps/hub/device-routes.ts,
/// docs/apps/IOS.md). The web counterpart is apps/web/src/phones.ts: keep the words the same.

/// `GET`/`PUT /api/devices/access` (`AccessStatus` in apps/hub/phone-access.ts).
struct PhoneAccessStatus: Decodable, Equatable, Sendable {
    struct Networks: Decodable, Equatable, Sendable {
        var tailnet: Bool
        var lan: Bool
    }

    var tailnet: Bool
    var lan: Bool
    /// Turned on where the hub was started (NEF_PHONE_ACCESS); Settings can't turn these off.
    var forced: Networks
    /// "network" once the phone listener is open; "local" while only this Mac can connect.
    var listening: String
    var port: Int
    var error: String?
    var errorCode: String?

    var isOn: Bool { tailnet || lan }
    var isOpen: Bool { isOn && listening == "network" }
}

struct HubAddress: Decodable, Equatable, Hashable, Sendable {
    /// "tailscale", "lan" or "local".
    var kind: String
    var url: String
}

/// `POST /api/devices/pairing`.
struct PairingOffer: Decodable, Equatable, Sendable {
    var code: String
    var expiresAt: String
    var addresses: [HubAddress]
    var link: String

    var expiry: Date? { PhoneLink.date(expiresAt) }
}

/// One entry of `GET /api/devices` (`DeviceView` in apps/hub/devices.ts).
struct LinkedDevice: Decodable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    /// "ios" or "web".
    var platform: String
    var createdAt: String
    var lastSeenAt: String?
    var lastAddress: String?
}

/// The last `devices` event on /api/events.
struct DevicesChange: Equatable, Sendable {
    var serial = 0
    /// "paired", "renamed", "removed" or "access".
    var kind = ""
}

/// The words and small decisions of Settings › iPhone, kept apart from the view so they're tested.
enum PhoneLink {
    static let noTailscale = "Install Tailscale on this Mac and your iPhone to use Nefarith away from home."
    static let lanNote = "Traffic on your home Wi‑Fi isn't encrypted the way Tailscale is."
    static let forcedNote = "Turned on where the hub was started (NEF_PHONE_ACCESS)."

    enum Tone: Equatable { case ok, warning, busy }

    /// Time left on a code as m:ss, never below 0:00.
    nonisolated static func countdown(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded(.up)))
        return "\(total / 60):" + String(format: "%02d", total % 60)
    }

    /// The 6-digit code in two groups of three.
    nonisolated static func grouped(_ code: String) -> String {
        code.count == 6 ? "\(code.prefix(3)) \(code.suffix(3))" : code
    }

    /// The listener's state in plain words, or nil while phone access is off.
    nonisolated static func status(_ access: PhoneAccessStatus) -> (text: String, tone: Tone)? {
        guard access.isOn else { return nil }
        if let error = access.error {
            if access.errorCode == "EADDRINUSE" {
                return ("Another app is using port \(access.port), so your iPhone can't connect. Quit that app, then turn this off and on.", .warning)
            }
            return ("Your iPhone can't connect: \(error)", .warning)
        }
        if access.listening != "network" { return ("Opening…", .busy) }
        return ("Waiting for your iPhone on port \(access.port).", .ok)
    }

    /// Where the phone will look for this hub, Tailscale first; this Mac's own address left out.
    nonisolated static func phoneAddresses(_ addresses: [HubAddress]) -> [HubAddress] {
        let rank = ["tailscale": 0, "lan": 1]
        return addresses.filter { rank[$0.kind] != nil }.enumerated()
            .sorted { (rank[$0.element.kind]!, $0.offset) < (rank[$1.element.kind]!, $1.offset) }
            .map(\.element)
    }

    nonisolated static func host(_ url: String) -> String {
        var value = url
        if let range = value.range(of: "://") { value = String(value[range.upperBound...]) }
        if value.hasSuffix("/") { value.removeLast() }
        return value
    }

    nonisolated static func kindLabel(_ kind: String) -> String {
        kind == "tailscale" ? "Tailscale" : "Home Wi‑Fi"
    }

    nonisolated static func platformName(_ platform: String) -> String {
        platform == "ios" ? "iPhone app" : "Browser"
    }

    /// When a device was last seen, in words.
    nonisolated static func lastSeen(_ iso: String?, now: Date) -> String {
        guard let iso, let then = date(iso) else { return "Not seen yet" }
        let seconds = max(0, Int(now.timeIntervalSince(then).rounded()))
        if seconds < 60 { return "Seen just now" }
        let minutes = seconds / 60
        if minutes < 60 { return "Seen \(minutes) \(minutes == 1 ? "minute" : "minutes") ago" }
        let hours = minutes / 60
        if hours < 24 { return "Seen \(hours) \(hours == 1 ? "hour" : "hours") ago" }
        let days = hours / 24
        if days == 1 { return "Seen yesterday" }
        if days < 30 { return "Seen \(days) days ago" }
        return "Seen " + then.formatted(date: .abbreviated, time: .omitted)
    }

    /// One line under a device's name: what it is, when it was last seen, and from where.
    nonisolated static func detail(_ device: LinkedDevice, now: Date) -> String {
        let seen = lastSeen(device.lastSeenAt, now: now)
        var parts = [platformName(device.platform), seen.prefix(1).lowercased() + seen.dropFirst()]
        if let address = device.lastAddress, !address.isEmpty { parts.append("from \(address)") }
        return parts.joined(separator: ", ")
    }

    nonisolated static func date(_ iso: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }
}

/// A QR code as a grid of modules (true = dark), from Core Image's `CIQRCodeGenerator`. The grid is
/// trimmed to the code itself, so the view adds its own quiet zone.
struct QRMatrix: Equatable, Sendable {
    let size: Int
    let dark: [Bool]

    subscript(row: Int, column: Int) -> Bool { dark[row * size + column] }

    init?(_ text: String, correction: String = "M") {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = correction
        guard let image = filter.outputImage else { return nil }
        let width = Int(image.extent.width), height = Int(image.extent.height)
        guard width > 0, width == height else { return nil }
        // One byte per pixel, rendered 1:1: each pixel is one module.
        var pixels = [UInt8](repeating: 255, count: width * height)
        let context = CIContext(options: [.useSoftwareRenderer: true])
        context.render(image, toBitmap: &pixels, rowBytes: width, bounds: image.extent, format: .L8, colorSpace: nil)
        // Core Image adds a margin of its own; find the code's edges and keep only those.
        var minX = width, minY = height, maxX = -1, maxY = -1
        for y in 0..<height {
            for x in 0..<width where pixels[y * width + x] < 128 {
                minX = min(minX, x); maxX = max(maxX, x)
                minY = min(minY, y); maxY = max(maxY, y)
            }
        }
        guard maxX >= minX, maxX - minX == maxY - minY else { return nil }
        let size = maxX - minX + 1
        var dark = [Bool](repeating: false, count: size * size)
        for row in 0..<size {
            for column in 0..<size {
                dark[row * size + column] = pixels[(minY + row) * width + minX + column] < 128
            }
        }
        self.size = size
        self.dark = dark
    }

    /// A grayscale image one pixel per module, with `quiet` white modules all round. Drawn with
    /// nearest-neighbour scaling it stays crisp at any size.
    func image(quiet: Int = 4) -> CGImage? {
        let side = size + quiet * 2
        var pixels = [UInt8](repeating: 255, count: side * side)
        for row in 0..<size {
            for column in 0..<size where self[row, column] {
                pixels[(row + quiet) * side + column + quiet] = 0
            }
        }
        guard let provider = CGDataProvider(data: Data(pixels) as CFData) else { return nil }
        return CGImage(
            width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: side,
            space: CGColorSpace(name: CGColorSpace.linearGray) ?? CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}
