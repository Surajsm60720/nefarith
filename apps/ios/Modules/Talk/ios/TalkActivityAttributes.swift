public import ActivityKit
public import Foundation

/// The Live Activity for talking from the Action button: the pill in the Dynamic Island and on
/// the Lock Screen, like the Mac's listening pill. The same file is compiled into the widget
/// extension (ios/NefarithWidgets), which draws it; ActivityKit matches the two by type name.
public struct TalkActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        /// listening, sending, thinking, speaking, done or trouble.
        public var phase: String
        /// Her line as it plays, what you said, or a short notice.
        public var caption: String
        public var agentId: String

        public init(phase: String, caption: String, agentId: String) {
            self.phase = phase
            self.caption = caption
            self.agentId = agentId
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
