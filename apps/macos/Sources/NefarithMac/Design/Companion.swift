import SwiftUI

/// The five companions. Ids, names and accents mirror `apps/hub/agents.ts` and the web
/// fallback in `apps/web/src/cast.ts`; keep all three in step.
enum Companion: String, CaseIterable, Identifiable, Codable, Sendable {
    case nef, yuri, capella, amethyst, sonora

    var id: String { rawValue }

    /// Her default short name, for talking to her. The owner may pick their own
    /// (`OwnerProfile.callName`, Settings › Shortcuts › What you call them); the app shows
    /// `fullName`.
    var shortName: String {
        switch self {
        case .nef: "Nef"
        case .yuri: "Yuri"
        case .capella: "Ellie"
        case .amethyst: "Amy"
        case .sonora: "Sunny"
        }
    }

    /// Her proper name, what the app shows.
    var fullName: String {
        switch self {
        case .nef: "Nefarith"
        case .yuri: "Yuri"
        case .capella: "Capella"
        case .amethyst: "Amethyst"
        case .sonora: "Sonora"
        }
    }

    /// The registry accent (dark, used for chrome on light surfaces).
    var accentHex: UInt32 {
        switch self {
        case .nef: 0x0A5C5C
        case .yuri: 0x5A4A7A
        case .capella: 0x8A3A4A
        case .amethyst: 0x4A3A8A
        case .sonora: 0xC47820
        }
    }

    var accent: Color { Color(hex: accentHex) }

    /// Her colour behind white words on a filled control (a prominent button): the accent, with
    /// Sunny's amber taken darker so white text keeps 4.5:1.
    var controlTint: Color {
        self == .sonora ? Color(hex: 0x9A5A12) : accent
    }

    /// A lighter tone of the accent that reads on the night stage and in dark mode.
    var glow: Color { Color(hex: glowHex) }

    var glowHex: UInt32 {
        switch self {
        case .nef: 0x6FC7C1
        case .yuri: 0xB9A6E3
        case .capella: 0xF0899B
        case .amethyst: 0x9C8CF0
        case .sonora: 0xFFC163
        }
    }

    /// One line on who she is, for pickers and the setup tour.
    var tagline: String {
        switch self {
        case .nef: "Runs the house. Calm, dry, always around."
        case .yuri: "The older sister. Composed and kind."
        case .capella: "Gets things finished. Prickly, secretly sweet."
        case .amethyst: "Quiet, careful, works hard."
        case .sonora: "Bright and quick. First with a draft."
        }
    }

    var initial: String { String(fullName.prefix(1)) }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }
}

extension NSColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(
            srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}
