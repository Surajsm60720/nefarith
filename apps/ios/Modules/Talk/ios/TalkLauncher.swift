public import ActivityKit
public import Foundation
import QuartzCore
import UIKit

/// Talking without the app's screens: the Action button (through the app's intent) starts a
/// hands-free conversation in the last chat, and a Live Activity shows it in the Dynamic Island
/// until the conversation ends. The app's screens follow the same engine when they're open.
@available(iOS 16.2, *)
@MainActor
public enum TalkLauncher {
    private static var activity: Activity<TalkActivityAttributes>?
    private static var observer: UUID?
    private static var lastAgent = UserDefaults.standard.string(forKey: "nef.activeAgentId") ?? "nef"

    public enum Failure: Error, LocalizedError {
        case notPaired
        case noChat
        case micDenied
        case noLiveActivity

        public var errorDescription: String? {
            switch self {
            case .notPaired: "Open Nefarith and pair it with your Mac first."
            case .noChat: "Open Nefarith once so it knows which chat to use."
            case .micDenied: "Allow the microphone for Nefarith in Settings."
            case .noLiveActivity: "Turn on Live Activities for Nefarith in Settings › Nefarith."
            }
        }
    }

    /// Starts listening now. iOS requires the Live Activity to start inside the intent. Returns false
    /// when iOS won't let the microphone start in the background: the intent then opens the app
    /// and calls this again in the foreground.
    @discardableResult
    public static func startFromIntent(inForeground: Bool = false) throws -> Bool {
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "nef.actionButtonUsedAt")
        TalkDiagnostics.log("intent start")
        guard let hub = HubStore.load() else { TalkDiagnostics.log("intent: not paired"); throw Failure.notPaired }
        guard let thread = HubStore.threadId else { TalkDiagnostics.log("intent: no chat"); throw Failure.noChat }
        if AudioSessionSetup.permission != .granted { TalkDiagnostics.log("intent: mic not granted"); throw Failure.micDenied }
        // iOS stops a background recording that has no Live Activity, so without one there's no point listening.
        guard startActivity(hubName: hub.name) else { throw Failure.noLiveActivity }
        if !inForeground, UIApplication.shared.applicationState != .active {
            guard AudioSessionSetup.activateForBackgroundStart() else {
                TalkDiagnostics.log("intent: background mic refused, continuing in the foreground")
                return false
            }
        }
        TalkEngine.shared.listen(threadId: thread, handsFree: true, haptic: .success)
        return TalkEngine.shared.phase == .listening
    }

    /// The Stop button on the Live Activity, or pressing the Action button again.
    public static func stop() {
        TalkEngine.shared.stop()
        end(caption: "")
    }

    /// Pressing the Action button while she's listening sends what you said; otherwise starts.
    /// True when handled; false when the app has to come to the front to listen.
    public static func toggleFromIntent(inForeground: Bool = false) throws -> Bool {
        TalkDiagnostics.log("intent toggle in phase \(TalkEngine.shared.phase)")
        switch TalkEngine.shared.phase {
        case .listening: TalkEngine.shared.finishListening()
        // Idle in the short pause between hands-free turns still means a conversation: end it.
        case .idle where TalkEngine.shared.conversing: stop()
        case .idle: return try startFromIntent(inForeground: inForeground)
        default: stop()
        }
        return true
    }

    @discardableResult
    private static func startActivity(hubName: String) -> Bool {
        follow()
        let state = TalkActivityAttributes.ContentState(phase: "listening", caption: "", agentId: lastAgent, since: Date())
        if let activity {
            Task { await activity.update(ActivityContent(state: state, staleDate: nil)) }
            return true
        }
        // One left from before the app was last closed would otherwise sit on the Lock Screen for hours.
        for stale in Activity<TalkActivityAttributes>.activities {
            Task { await stale.end(nil, dismissalPolicy: .immediate) }
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            TalkDiagnostics.log("live activities are off")
            return false
        }
        do {
            activity = try Activity.request(
                attributes: TalkActivityAttributes(hubName: hubName),
                content: ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60)),
                pushType: nil
            )
            TalkDiagnostics.log("live activity started")
            return true
        } catch {
            TalkDiagnostics.log("live activity failed: \(error)")
            return false
        }
    }

    /// Mic levels since the last push (the engine sends 15 a second while listening), the last
    /// 16 kept, and when the last level push went: pushes ride on the level events, about once a
    /// second, so nothing ticks when nobody is talking.
    private static var levels: [Double] = []
    private static var pushedAt: CFTimeInterval = 0
    private static var liveText = ""
    private static var listeningSince: Date?
    static let levelCount = 16

    /// Mirrors the conversation into the Live Activity: phase changes, live words and levels,
    /// her working status, her lines, notices.
    private static func follow() {
        guard observer == nil else { return }
        observer = TalkObservers.add { name, data in
            // Levels come 15 times a second: no JSON parse unless a Live Activity is up.
            guard activity != nil || name == "phase" || name == "agent" else { return }
            let json = (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any] ?? [:]
            switch name {
            case "phase":
                let phase = json["phase"] as? String ?? "idle"
                if let agent = json["agentId"] as? String, !agent.isEmpty { remember(agent) }
                switch phase {
                case "listening":
                    levels = []
                    liveText = ""
                    listeningSince = Date()
                    pushedAt = CACurrentMediaTime()
                    update(phase: phase, caption: "", status: "")
                case "sending", "thinking":
                    levels = []
                    update(phase: "thinking", caption: liveText.isEmpty ? nil : liveText)
                case "speaking": update(phase: phase, caption: nil, status: "")
                default: break
                }
            case "level":
                guard let level = json["level"] as? Double else { return }
                levels.append((min(1, max(0, level)) * 100).rounded() / 100)
                if levels.count > levelCount { levels.removeFirst(levels.count - levelCount) }
                let now = CACurrentMediaTime()
                // ActivityKit throttles faster updates.
                guard now - pushedAt >= 1 else { return }
                pushedAt = now
                update(phase: "listening", caption: liveText)
            case "liveWords":
                // Shown with the next level push, not on its own.
                liveText = json["text"] as? String ?? ""
            case "heard":
                if let text = json["text"] as? String, !text.isEmpty { update(phase: "thinking", caption: text) }
            case "status":
                let label = json["label"] as? String ?? ""
                let japanese = json["labelJa"] as? String ?? ""
                let shown = LiveWords.locale.identifier.hasPrefix("ja") && !japanese.isEmpty ? japanese : label
                if !shown.isEmpty { update(phase: "thinking", caption: nil, status: shown) }
            case "agent":
                if let agent = json["id"] as? String { remember(agent) }
            case "clip":
                if let text = json["text"] as? String, !text.isEmpty { update(phase: "speaking", caption: text, status: "") }
            case "notice":
                if let text = json["text"] as? String { update(phase: "trouble", caption: text, status: "") }
            case "ended":
                end(caption: nil)
            default:
                break
            }
        }
    }

    private static func remember(_ agent: String) {
        lastAgent = agent
        UserDefaults.standard.set(agent, forKey: "nef.activeAgentId")
    }

    /// `caption`/`status` nil: keep what's shown. Levels go only with listening.
    private static func update(phase: String, caption: String?, status: String? = nil) {
        guard let activity else { return }
        let current = activity.content.state
        let state = TalkActivityAttributes.ContentState(
            phase: phase,
            caption: caption ?? current.caption,
            agentId: lastAgent,
            levels: phase == "listening" ? levels : [],
            status: status ?? current.status,
            since: phase == "listening" ? listeningSince : nil
        )
        guard state != current else { return }
        Task { await activity.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60))) }
    }

    /// Leaves her last line up briefly, then goes.
    private static func end(caption: String?) {
        guard let ending = activity else { return }
        activity = nil
        let state = TalkActivityAttributes.ContentState(phase: "done", caption: caption ?? ending.content.state.caption, agentId: lastAgent)
        levels = []
        liveText = ""
        Task { await ending.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(4))) }
    }
}
