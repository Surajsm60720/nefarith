import Foundation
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
        let defaults = UserDefaults.standard
        let link = defaults.string(forKey: "nef.pendingLink")
        let at = defaults.double(forKey: "nef.pendingLinkAt")
        defaults.removeObject(forKey: "nef.pendingLink")
        defaults.removeObject(forKey: "nef.pendingLinkAt")
        // A pairing code lasts 10 minutes; an older link is never acted on later (say, after unpairing).
        guard Date().timeIntervalSince1970 - at < 600 else { return nil }
        return link
    }

    // MARK: Voices and the lock

    func recordClip(maxSeconds: Double, onLevel: any Callback<(Double), Void>) throws -> any Promise<RecordedClip> {
        .async {
            let clip = try await ClipRecorder.shared.record(maxSeconds: max(1, min(maxSeconds, 12))) { level in
                onLevel.callAndForget(level)
            }
            return RecordedClip(path: clip.path, seconds: clip.seconds, heard: clip.heard)
        }
    }

    func finishClip() throws {
        DispatchQueue.main.async { ClipRecorder.shared.finish() }
    }

    func cancelClip() throws {
        DispatchQueue.main.async { ClipRecorder.shared.cancel() }
    }

    func postClip(path: String, route: String, method: String, headersJson: String) throws -> any Promise<HubReply> {
        // Only the hub's own routes, never another address.
        guard route.hasPrefix("/api/") else { throw ClipRecorder.Failure.busy }
        let headers = (try? JSONSerialization.jsonObject(with: Data(headersJson.utf8))) as? [String: String] ?? [:]
        return .async {
            let (status, body) = await ClipRecorder.post(path: path, route: route, method: method, headers: headers)
            return HubReply(status: Double(status), body: body)
        }
    }

    func discardClip(path: String) throws {
        ClipRecorder.discard(path: path)
    }

    func setLockState(on: Bool, unlocked: Bool) throws {
        DispatchQueue.main.async {
            let changed = LockMirror.on != on || LockMirror.unlocked != unlocked
            LockMirror.on = on
            LockMirror.unlocked = unlocked
            if changed { ReminderAlerts.lockChanged() }
        }
    }

    func talkOverPrefs() throws -> TalkOverPrefs {
        TalkOverPrefs(on: TalkOverSettings.on, speaker: TalkOverSettings.speaker, bluetooth: TalkOverSettings.bluetooth)
    }

    func setTalkOverPrefs(prefs: TalkOverPrefs) throws {
        TalkOverSettings.on = prefs.on
        TalkOverSettings.speaker = prefs.speaker
        TalkOverSettings.bluetooth = prefs.bluetooth
    }

    func biometry() throws -> String {
        BiometricPasscode.kind()
    }

    func hasBiometricPasscode() throws -> Bool {
        guard let hub = HubStore.load() else { return false }
        return BiometricPasscode.has(account: hub.id)
    }

    func saveBiometricPasscode(passcode: String) throws -> Bool {
        guard let hub = HubStore.load(), passcode.count >= 4, passcode.count <= 8, passcode.allSatisfy(\.isASCII), passcode.allSatisfy(\.isNumber) else { return false }
        return BiometricPasscode.save(passcode, account: hub.id)
    }

    func biometricPasscode(reason: String) throws -> any Promise<String> {
        guard let hub = HubStore.load() else { return .async { "" } }
        let account = hub.id
        return .async { await BiometricPasscode.read(account: account, reason: reason) ?? "" }
    }

    func forgetBiometricPasscode() throws {
        guard let hub = HubStore.load() else { return }
        BiometricPasscode.forget(account: hub.id)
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
