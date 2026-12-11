public import ActivityKit
public import Foundation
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
        TalkEngine.shared.listen(threadId: thread, handsFree: true)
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
        let state = TalkActivityAttributes.ContentState(phase: "listening", caption: "Listening…", agentId: lastAgent)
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

    /// Mirrors the conversation into the Live Activity: phase changes, her lines, notices.
    private static func follow() {
        guard observer == nil else { return }
        observer = TalkObservers.add { name, data in
            let json = (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any] ?? [:]
            switch name {
            case "phase":
                let phase = json["phase"] as? String ?? "idle"
                if let agent = json["agentId"] as? String, !agent.isEmpty { remember(agent) }
                switch phase {
                case "listening": update(phase: phase, caption: "Listening…")
                case "sending", "thinking": update(phase: "thinking", caption: nil)
                case "speaking": update(phase: phase, caption: nil)
                default: break
                }
            case "heard":
                if let text = json["text"] as? String, !text.isEmpty { update(phase: "thinking", caption: "“\(text)”", words: true) }
            case "agent":
                if let agent = json["id"] as? String { remember(agent) }
            case "clip":
                if let text = json["text"] as? String, !text.isEmpty { update(phase: "speaking", caption: text, words: true) }
            case "notice":
                if let text = json["text"] as? String { update(phase: "trouble", caption: text) }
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

    /// `words`: what was said (theirs or hers). While the lock hides private things, the lock screen
    /// shows only the phase ("Listening", "Speaking"), never the words, and a line kept from before goes.
    private static func update(phase: String, caption: String?, words: Bool = false) {
        guard let activity else { return }
        let current = activity.content.state
        let hide = LockMirror.hidesPrivate && (words || caption == nil)
        let state = TalkActivityAttributes.ContentState(phase: phase, caption: hide ? "" : (caption ?? current.caption), agentId: lastAgent)
        guard state != current else { return }
        Task { await activity.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60))) }
    }

    /// Leaves her last line up briefly, then goes.
    private static func end(caption: String?) {
        guard let ending = activity else { return }
        activity = nil
        let last = LockMirror.hidesPrivate ? "" : ending.content.state.caption
        let state = TalkActivityAttributes.ContentState(phase: "done", caption: caption ?? last, agentId: lastAgent)
        Task { await ending.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(4))) }
    }
}
