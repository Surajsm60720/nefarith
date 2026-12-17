public import ActivityKit
public import Foundation

/// The Live Activity for talking from the Action button: the pill in the Dynamic Island and on
/// the Lock Screen, like the Mac's listening pill. The same file is compiled into the widget
/// extension (ios/NefarithWidgets), which draws it; ActivityKit matches the two by type name.
public struct TalkActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        /// listening, sending, thinking, speaking, done or trouble.
        public var phase: String
        /// Her line as it plays, what you said (live words while listening), or a short notice.
        /// The app clamps it to 180 characters before pushing, so the payload stays well under
        /// ActivityKit's 4 KB.
        public var caption: String
        public var agentId: String
        /// While listening: the last ~16 mic levels (0...1, oldest first), pushed about once a
        /// second; the widget draws the ribbons from them and iOS animates between pushes.
        public var levels: [Double]
        /// The hub's `status` label for this turn's tool step ("Checking your calendar"), kept
        /// while she replies so her steps read Thinking ✓ → Checking your calendar ✓ → Replying.
        /// Empty when the turn used no tool. Cleared when you next talk.
        public var status: String
        /// When this listen began, for the timer.
        public var since: Date?

        public init(phase: String, caption: String, agentId: String, levels: [Double] = [], status: String = "", since: Date? = nil) {
            self.phase = phase
            self.caption = caption
            self.agentId = agentId
            self.levels = levels
            self.status = status
            self.since = since
        }
    }

    public var hubName: String

    public init(hubName: String) {
        self.hubName = hubName
    }
}

/// Her full name and glow (docs/apps/DESIGN-SYSTEM.md), for native surfaces that can't ask the hub.
public enum CastLook {
    public static func name(_ id: String) -> String {
        switch id {
        case "yuri": "Yuri"
        case "capella": "Capella"
        case "amethyst": "Amethyst"
        case "sonora": "Sonora"
        default: "Nefarith"
        }
    }

    /// 0xRRGGBB
    public static func glow(_ id: String) -> UInt32 {
        switch id {
        case "yuri": 0xB9A6E3
        case "capella": 0xF0899B
        case "amethyst": 0x9C8CF0
        case "sonora": 0xFFC163
        default: 0x6FC7C1
        }
    }
}

/// Her face for the Live Activity: a 120 × 120 PNG the app writes into the App Group it shares
/// with the widget extension (`IslandFaces` in the app), made on this phone from the hub's model
/// files, never shipped. The widget draws it on her colour disc, or the disc alone while there's
/// none (not made yet, or a build signed without the group).
public enum IslandFace {
    public static let appGroup = "group.com.nefarith.ios"
    public static let side = 120

    /// Where her face is (or would be); nil without the group or for an id that isn't a plain name.
    public static func url(for agentId: String) -> URL? {
        guard !agentId.isEmpty, agentId.count <= 40,
              agentId.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }),
              let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else { return nil }
        return base.appendingPathComponent("Faces", isDirectory: true).appendingPathComponent("\(agentId).png")
    }
}
