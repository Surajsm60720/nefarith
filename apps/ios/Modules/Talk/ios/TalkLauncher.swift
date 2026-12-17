import ActivityKit
public import Foundation
import QuartzCore
import UIKit

/// Talking without the app's screens: the Action button (through the app's intent) starts a
/// hands-free conversation in the last chat, and a Live Activity shows it in the Dynamic Island
/// until the conversation ends. The app's screens follow the same engine when they're open.
///
/// From the background (locked, or in another app) a press goes: the Live Activity first (iOS
/// stops a recording without one), then the conversation's one audio session activation,
/// mixable (`AudioSessionSetup.activateForBackgroundStart`), then the engine, which reuses that
/// session. There is never more than one activity, and it ends, awaited, when the conversation does.
@available(iOS 16.2, *)
@MainActor
public enum TalkLauncher {
    private static var activity: Activity<TalkActivityAttributes>?
    private static var observer: UUID?
    private static var terminateObserver: NSObjectProtocol?
    private static var lastAgent = UserDefaults.standard.string(forKey: "nef.activeAgentId") ?? "nef"
    /// The last ending under way, for a Stop to wait on before its intent returns.
    private static var ending: Task<Void, Never>?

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

    /// The app process started (AppDelegate): an activity left from before it was
    /// last closed would otherwise sit on the Lock Screen for hours. Only the ones up now go, so
    /// an intent that launched the app can start its own right after. Also ends ours when the
    /// app is terminated.
    public static func appLaunched() {
        IslandFaces.sync()
        let stale = Activity<TalkActivityAttributes>.activities
        if !stale.isEmpty {
            TalkDiagnostics.log("ending \(stale.count) live activit\(stale.count == 1 ? "y" : "ies") left from before")
            Task { for old in stale { await old.end(nil, dismissalPolicy: .immediate) } }
        }
        guard terminateObserver == nil else { return }
        terminateObserver = NotificationCenter.default.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { endBeforeExit() }
        }
    }

    /// The app is going away: end every activity before it does (a short wait, off the main thread).
    private static func endBeforeExit() {
        let all = Activity<TalkActivityAttributes>.activities
        guard !all.isEmpty else { return }
        activity = nil
        TalkDiagnostics.log("app closing: ending \(all.count) live activit\(all.count == 1 ? "y" : "ies")")
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            for one in all { await one.end(nil, dismissalPolicy: .immediate) }
            done.signal()
        }
        _ = done.wait(timeout: .now() + 1)
    }

    /// Starts listening now. Returns false when the app has to come to the front to start the
    /// microphone (the log says why); the intent then opens it and calls this again with
    /// `inForeground`, which reuses the same activity.
    @discardableResult
    public static func startFromIntent(inForeground: Bool = false) async throws -> Bool {
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "nef.actionButtonUsedAt")
        let background = !inForeground && !AudioSessionSetup.foreground
        TalkDiagnostics.log("intent start (\(background ? "background" : "in front"))")
        guard let hub = HubStore.load() else { TalkDiagnostics.log("intent: not paired"); throw Failure.notPaired }
        guard let thread = HubStore.threadId else { TalkDiagnostics.log("intent: no chat"); throw Failure.noChat }
        if AudioSessionSetup.permission != .granted { TalkDiagnostics.log("intent: mic not granted"); throw Failure.micDenied }
        // 1. The Live Activity: iOS stops a background recording that has none.
        guard await startActivity(hubName: hub.name) else { throw Failure.noLiveActivity }
        if background {
            // 2. The conversation's one activation, mixable; the engine reuses it.
            if let code = AudioSessionSetup.activateForBackgroundStart() {
                switch BackgroundRefusal.classify(code: code) {
                case .micBusy:
                    TalkDiagnostics.log("intent: mic busy (\(BackgroundRefusal.fourCC(code))), shown in the Dynamic Island")
                    show(trouble: "Mic busy")
                    await finishActivity().value
                    return true
                case .openApp:
                    TalkDiagnostics.log("intent: opening the app: iOS refused the mic from the background (\(BackgroundRefusal.fourCC(code)) \(code))")
                    return false
                }
            }
        }
        // 3. The engine and live words, on the session that's up.
        TalkEngine.shared.listen(threadId: thread, handsFree: true, haptic: .success)
        if TalkEngine.shared.phase == .listening { return true }
        // The engine said why (notice) and ended the activity. From the background the app in
        // front is the one way left.
        if background {
            TalkDiagnostics.log("intent: opening the app: the mic didn't start in the background")
            await ending?.value
            return false
        }
        return true
    }

    /// The Stop button on the Live Activity: the conversation ends, her reply cut off, and the
    /// activity goes now. Waits for the activity to end, so it lands before iOS suspends the app.
    public static func stopFromIntent() async {
        TalkDiagnostics.log("intent stop in phase \(TalkEngine.shared.phase) (activities=\(Activity<TalkActivityAttributes>.activities.count))")
        await stop()
    }

    /// Ends the conversation and every Talk activity, now.
    public static func stop() async {
        let before = ending
        TalkEngine.shared.stop()
        // The engine's `ended` already ended them when this process follows the conversation;
        // a process launched just for the Stop button doesn't, so end them here.
        let task = ending != nil && ending != before ? ending! : finishActivity(dismissal: .now)
        await task.value
    }

    /// Pressing the Action button: starts, sends what you said, or ends the conversation
    /// (`ActionPress`). True when handled; false when the app has to come to the front to listen.
    public static func toggleFromIntent(inForeground: Bool = false) async throws -> Bool {
        let engine = TalkEngine.shared
        let press = ActionPress.decide(phase: engine.phase.rawValue, conversing: engine.conversing)
        TalkDiagnostics.log("intent toggle in phase \(engine.phase): \(press)\(inForeground ? " (in front)" : "")")
        switch press {
        case .start: return try await startFromIntent(inForeground: inForeground)
        case .finishListening:
            engine.finishListening()
            // Nothing said: that ended the conversation; let its activity end before returning.
            if !engine.conversing { await ending?.value }
        case .stop: await stop()
        }
        return true
    }

    /// The one activity: reused when it's up (the intent's second, in-front call), otherwise
    /// every other one ends first, awaited, then a new one starts.
    private static func startActivity(hubName: String) async -> Bool {
        follow()
        let state = TalkActivityAttributes.ContentState(phase: "listening", caption: "", agentId: lastAgent, since: Date())
        shown = state
        if let activity, activity.activityState == .active {
            await activity.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60)))
            return true
        }
        activity = nil
        let all = Activity<TalkActivityAttributes>.activities
        let others = ActivityRule.toEnd(existing: all.map(\.id), keeping: nil)
        for old in all where others.contains(old.id) { await old.end(nil, dismissalPolicy: .immediate) }
        if !others.isEmpty { TalkDiagnostics.log("ended \(others.count) older live activit\(others.count == 1 ? "y" : "ies")") }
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
            TalkDiagnostics.log("live activity started (activities=\(Activity<TalkActivityAttributes>.activities.count))")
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
    /// Her reply has started this turn (a clip played). The engine goes back to thinking between
    /// her sentences while the next clip is made; the activity stays on her reply through those.
    private static var replied = false
    nonisolated static let levelCount = 16

    /// Mirrors the conversation into the Live Activity: phase changes, live words and levels,
    /// her working status, her lines, notices.
    private static func follow() {
        guard observer == nil else { return }
        observer = TalkObservers.add { name, data in
            // Levels come 15 times a second: no JSON parse unless a Live Activity is up.
            guard activity != nil || name == "phase" || name == "agent" || name == "ended" else { return }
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
                    replied = false
                    update(phase: phase, caption: "", status: "")
                case "sending", "thinking":
                    // Between her sentences: keep her reply up, never back to Thinking.
                    guard !replied else { return }
                    levels = []
                    update(phase: "thinking", caption: liveText.isEmpty ? nil : liveText)
                // A connector step stays: her steps read ✓ Thinking ✓ Checking your calendar ● Replying.
                case "speaking": update(phase: phase, caption: nil)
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
                if !replied, let text = json["text"] as? String, !text.isEmpty { update(phase: "thinking", caption: text) }
            case "status":
                // Only a connector step makes the step line; her "Thinking…" and quick tools don't.
                // It can follow her first words ("Checking your calendar now."): then she's on it
                // until her next line plays.
                guard isToolStep(json["tool"] as? String) else { return }
                let label = json["label"] as? String ?? ""
                let japanese = json["labelJa"] as? String ?? ""
                let shown = LiveWords.locale.identifier.hasPrefix("ja") && !japanese.isEmpty ? japanese : label
                if !shown.isEmpty { update(phase: "thinking", caption: nil, status: clamp(shown, to: statusLimit)) }
            case "agent":
                if let agent = json["id"] as? String { remember(agent) }
            case "clip":
                if let text = json["text"] as? String, !text.isEmpty {
                    replied = true
                    update(phase: "speaking", caption: text)
                }
            case "notice":
                if let text = json["text"] as? String { show(trouble: text) }
            case "ended":
                finishActivity()
            default:
                break
            }
        }
    }

    private static func remember(_ agent: String) {
        lastAgent = agent
        UserDefaults.standard.set(agent, forKey: "nef.activeAgentId")
    }

    /// A hub `status` worth a step: a connector ("connector:googlecalendar", "connector_invoke"…),
    /// `list_connectors`, or a look at the screen or camera ("capture:screen"). The hub's
    /// "Thinking…" has no tool; her own quick tools (save_memory, set_reminder) stay quiet too.
    /// The same rule as `isToolStep` in src/components/stage/stageText.ts.
    nonisolated static func isToolStep(_ tool: String?) -> Bool {
        guard let tool else { return false }
        return tool.hasPrefix("connector") || tool.hasPrefix("capture:") || tool == "list_connectors"
    }

    /// What the activity shows now, kept here: `activity.content` lags the updates in flight.
    private static var shown: TalkActivityAttributes.ContentState?

    private static func show(trouble text: String) {
        update(phase: "trouble", caption: text, status: "")
    }

    /// `caption`/`status` nil: keep what's shown. Levels go only with listening. Captions are
    /// clamped (`captionLimit`) so the payload stays far under ActivityKit's 4 KB; the widget
    /// shows at most two lines of it anyway.
    private static func update(phase: String, caption: String?, status: String? = nil) {
        guard let activity else { return }
        let current = shown ?? activity.content.state
        let state = TalkActivityAttributes.ContentState(
            phase: phase,
            caption: caption.map { clamp($0, to: captionLimit, keepingEnd: phase == "listening") } ?? current.caption,
            agentId: lastAgent,
            levels: phase == "listening" ? levels : [],
            status: status ?? current.status,
            since: phase == "listening" ? listeningSince : nil
        )
        guard state != current else { return }
        shown = state
        #if DEBUG
        if let size = try? JSONEncoder().encode(state).count, size > 3000 {
            TalkDiagnostics.log("live activity state is \(size) bytes, near the 4 KB limit")
        }
        #endif
        Task { await activity.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60))) }
    }

    /// Characters, not bytes: 180 Japanese characters are about 540 bytes of UTF-8.
    nonisolated static let captionLimit = 180
    nonisolated static let statusLimit = 60

    /// At most `limit` characters, cut at a space when one is near, with an ellipsis. Live words
    /// keep their end (the newest words); her lines keep their start.
    nonisolated static func clamp(_ text: String, to limit: Int, keepingEnd: Bool = false) -> String {
        guard text.count > limit else { return text }
        if keepingEnd {
            var tail = Substring(text.suffix(limit - 1))
            if let space = tail.firstIndex(of: " "), tail.distance(from: tail.startIndex, to: space) < 24 {
                tail = tail[tail.index(after: space)...]
            }
            return "…" + tail
        }
        var head = Substring(text.prefix(limit - 1))
        if let space = head.lastIndex(of: " "), head.distance(from: space, to: head.endIndex) < 24 {
            head = head[..<space]
        }
        return head + "…"
    }

    #if DEBUG
    /// `-NefTalkActivityDemo <which>` (debug builds): a Live Activity with made-up content, no
    /// hub, mic or chat needed, for screenshots of each phase. `listening`, `thinking`, `tool`,
    /// `longtool`, `replying` (after a connector step), `plain` (a reply with no connector, no
    /// steps) or `japanese` posts that one state and leaves it up (lock the phone
    /// or go Home to see it; Stop on it ends it). `YES` steps through listening → thinking →
    /// "Checking your calendar" → replying, about five seconds each, then a turn with no tool,
    /// for as long as iOS keeps the app running in the background (about 30 s after you leave
    /// it), then ends.
    static func demo(_ which: String) {
        Task {
            for old in Activity<TalkActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
            guard ActivityAuthorizationInfo().areActivitiesEnabled else {
                TalkDiagnostics.log("demo: live activities are off")
                return
            }
            IslandFaces.syncNow()
            let agent = lastAgent
            let since = Date()
            let wave: [Double] = [0.1, 0.3, 0.55, 0.4, 0.7, 0.35, 0.2, 0.5, 0.8, 0.45, 0.3, 0.6, 0.25, 0.4, 0.15, 0.1]
            func state(_ name: String, step: Int = 0) -> TalkActivityAttributes.ContentState {
                let heard = "Am I free Friday night?"
                switch name {
                case "listening":
                    let words = "Am I free Friday night? And remind me to book the table".split(separator: " ")
                    let shown = words.prefix(min(words.count, 3 + step * 2)).joined(separator: " ")
                    let levels = (0..<levelCount).map { wave[($0 + step * 3) % wave.count] }
                    return .init(phase: "listening", caption: shown, agentId: agent, levels: levels, since: since)
                case "thinking":
                    return .init(phase: "thinking", caption: heard, agentId: agent)
                case "tool":
                    return .init(phase: "thinking", caption: heard, agentId: agent, status: "Checking your calendar")
                case "longtool":
                    return .init(phase: "thinking", caption: heard, agentId: agent,
                                 status: clamp("Searching your notes for the restaurant from last month", to: statusLimit))
                case "japanese":
                    return .init(phase: "speaking", caption: clamp("金曜の夜は六時から空いてるよ。四時に歯医者があるけど、それまでには終わるはず。木曜に予約のこと、声かけるね。天気も見ておくよ。", to: captionLimit),
                                 agentId: agent, status: "Checking your calendar")
                case "replying-notool", "plain":
                    return .init(phase: "speaking", caption: "It's a quiet week. Nothing on Friday at all, so the evening is yours.", agentId: agent)
                default:
                    return .init(phase: "speaking", caption: clamp("Friday's free from six. You've got the dentist at four, so you'll be done in time. I'll remind you on Thursday to book the table, and I'll check the weather for you too so you know whether to sit outside.", to: captionLimit),
                                 agentId: agent, status: "Checking your calendar")
                }
            }
            let first = which.lowercased() == "yes" ? state("listening") : state(which.lowercased())
            let demoActivity: Activity<TalkActivityAttributes>
            do {
                demoActivity = try Activity.request(
                    attributes: TalkActivityAttributes(hubName: "Demo"),
                    content: ActivityContent(state: first, staleDate: nil),
                    pushType: nil
                )
            } catch {
                TalkDiagnostics.log("demo: live activity failed: \(error)")
                return
            }
            TalkDiagnostics.log("demo: live activity up (\(which))")
            guard which.lowercased() == "yes" else { return }
            let hold = UIApplication.shared.beginBackgroundTask(withName: "nef.activityDemo")
            let script: [(String, Int, Double)] = [
                ("listening", 1, 1.5), ("listening", 2, 1.5), ("listening", 3, 1.5),
                ("thinking", 0, 4), ("tool", 0, 5), ("replying", 0, 6),
                ("listening", 0, 3), ("thinking", 0, 4), ("replying-notool", 0, 5),
            ]
            for (name, step, seconds) in script {
                try? await Task.sleep(for: .seconds(seconds))
                guard demoActivity.activityState == .active else { break }
                await demoActivity.update(ActivityContent(state: state(name, step: step), staleDate: nil))
            }
            try? await Task.sleep(for: .seconds(5))
            await demoActivity.end(nil, dismissalPolicy: .immediate)
            TalkDiagnostics.log("demo: done")
            if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
        }
    }
    #endif

    /// The conversation ended: every Talk activity goes, at once, or after a few seconds when
    /// it's showing why (`ActivityRule.dismissal`). Held open with a background task so the end
    /// reaches iOS even when the app is about to be suspended.
    @discardableResult
    private static func finishActivity(dismissal: ActivityRule.Dismissal? = nil) -> Task<Void, Never> {
        let all = Activity<TalkActivityAttributes>.activities
        let ours = activity
        activity = nil
        let last = ours == nil ? nil : shown ?? ours?.content.state
        let how = dismissal ?? ActivityRule.dismissal(lastPhase: last?.phase ?? "done")
        levels = []
        liveText = ""
        shown = nil
        guard !all.isEmpty else { return Task {} }
        let final = last.map {
            TalkActivityAttributes.ContentState(phase: how == .afterReading ? "trouble" : "done", caption: $0.caption, agentId: lastAgent)
        }
        let policy: ActivityUIDismissalPolicy = how == .now
            ? .immediate : .after(Date().addingTimeInterval(ActivityRule.readingSeconds))
        let hold = UIApplication.shared.beginBackgroundTask(withName: "nef.endLiveActivity")
        let task = Task {
            for one in all {
                let content = one.id == ours?.id ? final.map { ActivityContent(state: $0, staleDate: nil) } : nil
                await one.end(content, dismissalPolicy: one.id == ours?.id ? policy : .immediate)
            }
            TalkDiagnostics.log("live activity ended \(how == .now ? "now" : "after the notice") (was \(all.count), left \(Activity<TalkActivityAttributes>.activities.filter { $0.activityState == .active }.count))")
            if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
        }
        ending = task
        return task
    }
}
