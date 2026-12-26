import Foundation
import UIKit
internal import NitroModules

/// The JavaScript face of `TalkEngine`. Calls arrive on the JS thread and hop to the main
/// actor once; events go back through each listener's callback.
final class HybridTalk: HybridTalkSpec {
    private var subscriptions: [UUID] = []

    var phase: String {
        // NitroUI runs JavaScript on the main thread.
        if Thread.isMainThread { return MainActor.assumeIsolated { TalkEngine.shared.phase.rawValue } }
        return DispatchQueue.main.sync { MainActor.assumeIsolated { TalkEngine.shared.phase.rawValue } }
    }

    func setHub(hub: HubLink?) throws {
        HubStore.save(hub.map { StoredHub(id: $0.id, name: $0.name, urls: $0.urls, token: $0.token, deviceId: $0.deviceId) })
        HubHTTP.forget()
    }

    func getHub() throws -> HubLink? {
        HubStore.load().map { HubLink(id: $0.id, name: $0.name, urls: $0.urls, token: $0.token, deviceId: $0.deviceId) }
    }

    func setPreferredUrl(url: String) throws {
        HubStore.preferredUrl = url
        HubHTTP.forget()
    }

    func setThread(threadId: String) throws {
        HubStore.threadId = threadId
    }

    func micPermission() throws -> MicPermission {
        switch AudioSessionSetup.permission {
        case .granted: .granted
        case .denied: .denied
        default: .undetermined
        }
    }

    func requestMic() throws -> any Promise<Bool> {
        .async { await AudioSessionSetup.requestPermission() }
    }

    func listen(threadId: String, handsFree: Bool) throws {
        DispatchQueue.main.async { TalkEngine.shared.listen(threadId: threadId, handsFree: handsFree) }
    }

    func finishListening() throws {
        DispatchQueue.main.async { TalkEngine.shared.finishListening() }
    }

    func send(threadId: String, text: String, speak: Bool) throws {
        DispatchQueue.main.async { TalkEngine.shared.send(threadId: threadId, text: text, speak: speak) }
    }

    func stop() throws {
        DispatchQueue.main.async { TalkEngine.shared.stop() }
    }

    func setVoiceRoute(here: Bool, live: Bool, speak: Bool, name: String, seq: Double) throws {
        DispatchQueue.main.async {
            // The engine decides (an event older than this phone's claim doesn't count); the notifications follow it.
            let settled = TalkEngine.shared.setVoiceHere(here, name: name, seq: Int(seq))
            ReminderAlerts.setRoute(here: settled, live: live, speak: speak)
        }
    }

    func sayReminder(threadId: String, messageId: String, agentId: String, line: String, reminderId: Double, dueAt: String, replay: Bool) throws {
        DispatchQueue.main.async {
            let reminder = TalkEngine.HeldReminder(threadId: threadId, messageId: messageId, agentId: agentId, line: line,
                                                   reminderId: Int(reminderId), dueAt: dueAt, at: Date())
            TalkEngine.shared.sayReminder(reminder, replay: replay)
        }
    }

    func syncReminders() throws {
        DispatchQueue.main.async { ReminderAlerts.sync() }
    }

    func shareFile(fileName: String, text: String) throws -> any Promise<Bool> {
        .async { try await ShareSheet.share(fileName: fileName, text: text) }
    }

    func actionButtonLastUsed() throws -> Double {
        UserDefaults.standard.double(forKey: "nef.actionButtonUsedAt") * 1000
    }

    func takePendingLink() throws -> String? {
        let link = try peekPendingLink()
        UserDefaults.standard.removeObject(forKey: "nef.pendingLink")
        UserDefaults.standard.removeObject(forKey: "nef.pendingLinkAt")
        return link
    }

    func peekPendingLink() throws -> String? {
        // A pairing code lasts 10 minutes; an older link is never acted on later (say, after unpairing).
        guard Date().timeIntervalSince1970 - UserDefaults.standard.double(forKey: "nef.pendingLinkAt") < 600 else { return nil }
        return UserDefaults.standard.string(forKey: "nef.pendingLink")
    }

    func appExpiresAt() throws -> Double {
        (AppExpiry.date?.timeIntervalSince1970 ?? 0) * 1000
    }

    func askForExpiryAlerts() throws {
        DispatchQueue.main.async { AppExpiry.refresh(ask: true) }
    }

    // MARK: Talking over her

    func talkOverPrefs() throws -> TalkOverPrefs {
        TalkOverPrefs(on: TalkOverSettings.on, speaker: TalkOverSettings.speaker, bluetooth: TalkOverSettings.bluetooth)
    }

    func setTalkOverPrefs(prefs: TalkOverPrefs) throws {
        TalkOverSettings.on = prefs.on
        TalkOverSettings.speaker = prefs.speaker
        TalkOverSettings.bluetooth = prefs.bluetooth
    }

    func audioRoute() throws -> AudioRoute {
        AudioRouteWatch.current()
    }

    func addOnAudioRouteListener(listener: any Callback<(AudioRoute), Void>) throws -> ListenerSubscription {
        let box = IDBox()
        DispatchQueue.main.async {
            box.id = AudioRouteWatch.add { route in listener.callAndForget(route) }
        }
        return ListenerSubscription(remove: .native {
            DispatchQueue.main.async {
                if let id = box.id { AudioRouteWatch.remove(id) }
            }
        })
    }

    // MARK: Haptics and live words

    func haptic(kind: HapticKind) throws {
        guard let kind = Haptics.Kind(rawValue: kind.stringValue) else { return }
        if Thread.isMainThread { MainActor.assumeIsolated { Haptics.play(kind) } }
        else { DispatchQueue.main.async { Haptics.play(kind) } }
    }

    func copyText(text: String) throws {
        DispatchQueue.main.async { UIPasteboard.general.string = text }
    }

    func readAloud(threadId: String, messageId: String) throws {
        DispatchQueue.main.async { TalkEngine.shared.readAloud(threadId: threadId, messageId: messageId) }
    }

    func reduceMotion() throws -> Bool {
        UIAccessibility.isReduceMotionEnabled
    }

    func faceImage(agentId: String) throws -> ArrayBuffer? {
        guard let path = FaceMaker.path(for: agentId), let data = FileManager.default.contents(atPath: path) else { return nil }
        return try ArrayBuffer.copy(data: data)
    }

    func setLiveWordsLanguage(language: LiveWordsLanguage) throws {
        LiveWords.language = language.stringValue
    }

    func addOnLiveWordsListener(listener: any Callback<(String, Bool), Void>) throws -> ListenerSubscription {
        let box = IDBox()
        DispatchQueue.main.async {
            box.id = TalkEngine.shared.addListener { name, data in
                guard name == "liveWords",
                      let json = (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any],
                      let text = json["text"] as? String else { return }
                listener.callAndForget((text, json["final"] as? Bool ?? false))
            }
        }
        return ListenerSubscription(remove: .native {
            DispatchQueue.main.async {
                if let id = box.id { TalkEngine.shared.removeListener(id) }
            }
        })
    }

    func addOnEventListener(listener: any Callback<(String, String), Void>) throws -> ListenerSubscription {
        let box = IDBox()
        DispatchQueue.main.async {
            box.id = TalkEngine.shared.addListener { name, data in listener.callAndForget((name, data)) }
        }
        return ListenerSubscription(remove: .native {
            DispatchQueue.main.async {
                if let id = box.id { TalkEngine.shared.removeListener(id) }
            }
        })
    }
}
