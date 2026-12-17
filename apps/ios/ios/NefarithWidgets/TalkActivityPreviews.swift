#if DEBUG
import ActivityKit
import SwiftUI
import WidgetKit

/// The Live Activity in every phase, for Xcode's canvas: Lock Screen, island expanded, compact
/// and minimal. Each preview steps through listening, thinking, a tool step (short and long
/// labels), and replying with a long English and a long Japanese line, so truncation shows.
private extension TalkActivityAttributes {
    static let preview = TalkActivityAttributes(hubName: "Studio Mac")
}

private extension TalkActivityAttributes.ContentState {
    static let listening = Self(
        phase: "listening",
        caption: "Remind me to call Mum at eight and also check whether I'm free on Friday night",
        agentId: "nef",
        levels: [0.1, 0.3, 0.55, 0.4, 0.7, 0.35, 0.2, 0.5, 0.8, 0.45, 0.3, 0.6, 0.25, 0.4, 0.15, 0.1],
        since: Date().addingTimeInterval(-4)
    )
    static let thinking = Self(phase: "thinking", caption: "Am I free Friday night?", agentId: "nef")
    static let tool = Self(phase: "thinking", caption: "Am I free Friday night?", agentId: "nef", status: "Checking your calendar")
    static let longTool = Self(
        phase: "thinking",
        caption: "Find the note about the restaurant we liked and whether Friday works",
        agentId: "sonora",
        status: "Searching your notes for the restaurant from last month"
    )
    static let replying = Self(
        phase: "speaking",
        caption: "Friday's free from six. You've got the dentist at four, so you'll be done in time. I'll remind you on Thursday to book the table, and I'll check the weather too.",
        agentId: "nef",
        status: "Checking your calendar"
    )
    static let replyingJa = Self(
        phase: "speaking",
        caption: "金曜の夜は六時から空いてるよ。四時に歯医者があるけど、それまでには終わるはず。木曜に予約のこと、声かけるね。天気も見ておくよ。",
        agentId: "yuri"
    )
}

#Preview("Lock Screen", as: .content, using: TalkActivityAttributes.preview) {
    TalkLiveActivity()
} contentStates: {
    TalkActivityAttributes.ContentState.listening
    TalkActivityAttributes.ContentState.thinking
    TalkActivityAttributes.ContentState.tool
    TalkActivityAttributes.ContentState.longTool
    TalkActivityAttributes.ContentState.replying
    TalkActivityAttributes.ContentState.replyingJa
}

#Preview("Island expanded", as: .dynamicIsland(.expanded), using: TalkActivityAttributes.preview) {
    TalkLiveActivity()
} contentStates: {
    TalkActivityAttributes.ContentState.listening
    TalkActivityAttributes.ContentState.thinking
    TalkActivityAttributes.ContentState.tool
    TalkActivityAttributes.ContentState.longTool
    TalkActivityAttributes.ContentState.replying
    TalkActivityAttributes.ContentState.replyingJa
}

#Preview("Island compact", as: .dynamicIsland(.compact), using: TalkActivityAttributes.preview) {
    TalkLiveActivity()
} contentStates: {
    TalkActivityAttributes.ContentState.listening
    TalkActivityAttributes.ContentState.thinking
    TalkActivityAttributes.ContentState.tool
    TalkActivityAttributes.ContentState.replying
}

#Preview("Island minimal", as: .dynamicIsland(.minimal), using: TalkActivityAttributes.preview) {
    TalkLiveActivity()
} contentStates: {
    TalkActivityAttributes.ContentState.listening
    TalkActivityAttributes.ContentState.thinking
    TalkActivityAttributes.ContentState.tool
    TalkActivityAttributes.ContentState.replying
}
#endif
