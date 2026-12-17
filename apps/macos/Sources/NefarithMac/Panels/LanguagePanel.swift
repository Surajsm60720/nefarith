import SwiftUI

/// The language replies come in, and the time zone reminders use. Used by setup
/// (Language) and Settings › General.
struct LanguagePanel: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        // No stack of its own: the two cards join the stack or column they're in.
        Group {
            SettingsCard(title: "Replies in", footer: "The EN/JP switch above a chat still changes that chat.") {
                ChoiceRows(
                    options: ReplyLanguage.allCases,
                    selection: Binding(
                        get: { model.prefs.replyLanguage ?? .auto },
                        set: { SharedSettings.setReplyLanguage($0, model: model) }),
                    title: \.title,
                    detail: \.detail)
            }

            SettingsCard(title: "Time zone", footer: "Reminders and the time of day follow your Mac. Change it in System Settings › General › Date & Time.") {
                CardRow(divider: false) {
                    HStack(spacing: Theme.Space.m) {
                        RowBadge(symbol: "clock")
                        Text(zoneName)
                    }
                } trailing: {
                    Text(zoneDetail)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }
        }
    }

    private var zone: TimeZone { .autoupdatingCurrent }

    private var zoneName: String {
        zone.localizedName(for: .generic, locale: .current) ?? zone.identifier
    }

    /// "Asia/Kolkata · GMT+5:30".
    private var zoneDetail: String {
        let seconds = zone.secondsFromGMT()
        let sign = seconds < 0 ? "-" : "+"
        let hours = abs(seconds) / 3600
        let minutes = abs(seconds) % 3600 / 60
        let offset = minutes == 0 ? "GMT\(sign)\(hours)" : String(format: "GMT\(sign)%d:%02d", hours, minutes)
        return "\(zone.identifier) · \(offset)"
    }
}
