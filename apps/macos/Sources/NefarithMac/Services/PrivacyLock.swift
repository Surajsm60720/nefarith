import AVFoundation
import Foundation
import LocalAuthentication
import Observation
import TalkCore
import WebKit

/// "Lock memories and reminders" on this Mac: the hub's lock as the Mac app's session sees it,
/// the ways to unlock it (passcode, Touch ID, saying a phrase), and the stage page kept in step
/// (every unlock from here hands back a cookie for the page's own session; locking clears it).
///
/// A privacy screen against people in the room, not against software on this Mac: the hub's
/// database is plain SQLite and local calls are trusted. See docs/apps/ARCHITECTURE.md,
/// "Knowing your voice, the lock, and interrupting".
@MainActor
@Observable
final class PrivacyLock {
    private(set) var state: LockState = .off
    /// The hub answered at least once.
    private(set) var loaded = false
    /// Voices the hub knows, with the lock; nil until loaded.
    private(set) var voices: VoiceIDStatus?
    /// Bumped after every change, so screens that hit a 423 can try again.
    private(set) var revision = 0

    /// Shows the unlock window (`passcodeOnly` when the hub asked for the passcode itself); calls
    /// back with whether it unlocked. Set by the app delegate.
    var showUnlock: (_ reason: String?, _ passcodeOnly: Bool, _ done: @escaping @MainActor (Bool) -> Void) -> Void = { _, _, done in done(false) }
    /// The app's lock, for calls made away from any view (`LockGate`).
    nonisolated(unsafe) static weak var current: PrivacyLock?

    /// Opens the unlock window.
    func presentUnlock(_ reason: String?) {
        showUnlock(reason, false) { _ in }
    }

    /// Opens the unlock window and waits: true once unlocked (with the passcode, when asked for it).
    func requestUnlock(reason: String?, passcodeOnly: Bool) async -> Bool {
        await withCheckedContinuation { continuation in
            showUnlock(reason, passcodeOnly) { continuation.resume(returning: $0) }
        }
    }
    /// The lock changed (the stage hears it); set by the app delegate.
    var onChange: (LockState) -> Void = { _ in }

    private let cookies: any StageCookieStoring
    private var expiry: Task<Void, Never>?

    init(cookies: any StageCookieStoring = WebKitCookieStore()) {
        self.cookies = cookies
    }

    /// Private things are hidden right now.
    var hidesPrivate: Bool { state.hidesPrivate }

    /// Touch ID is set up on this Mac.
    var touchIDAvailable: Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }

    // MARK: Reading

    /// Showing a given state without asking the hub (screenshots).
    private(set) var previewing = false

    func preview(state: LockState, voices: VoiceIDStatus?) {
        previewing = true
        self.state = state
        self.voices = voices
        loaded = true
    }

    func refresh() async {
        guard !previewing else { return }
        guard let next = try? await LockAPI.lock() else { return }
        apply(next)
    }

    func refreshVoices() async {
        guard !previewing else { return }
        guard let status = try? await LockAPI.voiceID() else { return }
        voices = status
        apply(status.lock)
    }

    /// A private route answered 423: the lock is on and this Mac isn't unlocked.
    func sawLocked() {
        var next = state
        next.on = true
        next.unlocked = false
        next.hasPasscode = true
        apply(next)
        Task { await refresh() }
    }

    private func apply(_ next: LockState) {
        let was = state
        state = next
        loaded = true
        if was.unlocked && !next.unlocked {
            // Locked here (idle, or by hand): the stage page's session goes with it.
            Task { await cookies.clear(name: StageCookieSync.name) }
        }
        if was != next {
            revision &+= 1
            onChange(next)
        }
        scheduleExpiry()
    }

    private func applyAnswer(_ answer: LockAnswer) async {
        if let cookie = answer.stageCookie, let made = StageCookieSync.cookie(cookie, for: Services.hubURL) {
            await cookies.set(made)
        }
        apply(answer.lock)
    }

    /// Looks again when the unlock runs out, so the Mac's screens lock with the hub.
    private func scheduleExpiry() {
        expiry?.cancel()
        guard state.on, state.unlocked, let until = state.until.flatMap(Self.date) else { return }
        let wait = max(1, until.timeIntervalSinceNow + 1)
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            await self?.refresh()
        }
    }

    nonisolated static func date(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    // MARK: Unlocking

    func unlock(passcode: String) async throws {
        await applyAnswer(try await LockAPI.unlock(passcode: passcode))
    }

    /// Touch ID on this Mac, then the hub hears `{biometric: true}`.
    func unlockWithTouchID() async throws {
        let context = LAContext()
        context.localizedFallbackTitle = ""
        do {
            let ok = try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "unlock your memories and reminders")
            guard ok else { throw HubRefusal(status: -1, message: "Touch ID didn't unlock it.") }
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel, .userFallback].contains(error.code) {
            throw CancellationError()
        } catch is HubRefusal {
            throw HubRefusal(status: -1, message: "Touch ID didn't unlock it.")
        } catch let error as LAError {
            throw HubRefusal(status: -1, message: error.code == .biometryLockout ? "Touch ID is locked. Use your passcode." : "Touch ID didn't unlock it.")
        }
        await applyAnswer(try await LockAPI.unlockBiometric())
    }

    func unlock(phraseWAV: Data) async throws {
        await applyAnswer(try await LockAPI.unlock(phraseWAV: phraseWAV))
    }

    func lockNow() async {
        if let next = try? await LockAPI.lockNow() {
            apply(next)
        }
        await cookies.clear(name: StageCookieSync.name)
    }

    // MARK: Settings

    /// Sets the first passcode (no `current`), or changes it.
    func setPasscode(_ passcode: String, current: String?) async throws {
        await applyAnswer(try await LockAPI.setPasscode(passcode, current: current))
    }

    func setOn(_ on: Bool, passcode: String? = nil) async throws {
        apply(try await LockAPI.settings(on: on, passcode: passcode))
    }

    func setIdleMinutes(_ minutes: Int) async throws {
        apply(try await LockAPI.settings(idleMinutes: min(240, max(1, minutes))))
    }

    /// "Forgot passcode", once the owner confirmed: no passcode, the lock off; voices stay.
    func resetPasscode() async throws {
        apply(try await LockAPI.resetPasscode())
        await cookies.clear(name: StageCookieSync.name)
    }

    // MARK: Voices

    func voicesChanged() async {
        await refreshVoices()
    }
}

/// What the stage page hears when the lock changes on this Mac: `{"type":"lock", on, unlocked}`.
/// The cookie already carries the unlock; this tells the page to look again.
enum LockBridge {
    nonisolated static func json(_ state: LockState) -> String {
        let body: [String: Any] = ["type": "lock", "on": state.on, "unlocked": state.unlocked]
        return (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? #"{"type":"lock"}"#
    }
}

// MARK: - The stage's cookie

/// Where the stage's unlock cookie goes: the theatre's WebKit cookie store.
@MainActor
protocol StageCookieStoring: AnyObject {
    func set(_ cookie: HTTPCookie) async
    func clear(name: String) async
}

/// The stage page runs in the default WebKit data store (TheatreWindowController uses the
/// default configuration), so the cookie is set there even before the window exists.
@MainActor
final class WebKitCookieStore: StageCookieStoring {
    func set(_ cookie: HTTPCookie) async {
        await WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie)
    }

    func clear(name: String) async {
        let store = WKWebsiteDataStore.default().httpCookieStore
        let host = Services.hubURL.host() ?? "127.0.0.1"
        for cookie in await store.allCookies() where StageCookieSync.matches(cookie, name: name, host: host) {
            await store.deleteCookie(cookie)
        }
    }
}

enum StageCookieSync {
    nonisolated static let name = "nef_unlock"

    /// The hub's `stageCookie` as the cookie the hub itself would set: HttpOnly, SameSite=Strict,
    /// Path=/, no expiry (a session cookie), for the hub's host. Cookies don't keep ports apart,
    /// so the page from Vite on 5173 gets it too.
    nonisolated static func cookie(_ given: StageCookie, for hub: URL) -> HTTPCookie? {
        guard given.name == name, !given.value.isEmpty, let host = hub.host() else { return nil }
        let properties: [HTTPCookiePropertyKey: Any] = [
            .name: given.name,
            .value: given.value,
            .domain: host,
            .path: "/",
            .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict.rawValue,
            HTTPCookiePropertyKey("HttpOnly"): "TRUE",
        ]
        return HTTPCookie(properties: properties)
    }

    nonisolated static func matches(_ cookie: HTTPCookie, name: String, host: String) -> Bool {
        cookie.name == name && cookie.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")) == host
    }
}

// MARK: - Recording a line

/// Records one short line from the default mic, at 16 kHz mono, with a live level: for setting up
/// a voice and for saying the unlock words. Stops at `seconds`, or soon after the speaker stops
/// once they've said enough. Nothing is kept on this Mac; the clip goes to the hub.
@MainActor
@Observable
final class LineRecorder {
    enum State: Equatable { case idle, recording, done }

    private(set) var state: State = .idle
    /// 0...1, like the pill's meter.
    private(set) var level: Double = 0
    /// Seconds recorded so far.
    private(set) var elapsed: Double = 0
    private(set) var limit: Double = 4

    private var capture: MicCapture?
    private var finish: CheckedContinuation<[Float], Never>?
    private var samples: [Float] = []
    private var vad = VoiceActivity()
    private var stopOnSilence = false
    private var minSeconds = 0.0

    struct MicDenied: Error, LocalizedError {
        var errorDescription: String? { "Allow the microphone in System Settings › Privacy & Security." }
    }

    /// Records up to `seconds`. With `stopOnSilence`, stops 0.8 s after speech ends once at least
    /// `minSeconds` are in. Returns the samples (16 kHz mono).
    func record(seconds: Double, stopOnSilence: Bool = true, minSeconds: Double = 1.5) async throws -> [Float] {
        stop()
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw MicDenied() }
        default: throw MicDenied()
        }
        limit = seconds
        self.stopOnSilence = stopOnSilence
        self.minSeconds = minSeconds
        samples = []
        samples.reserveCapacity(Int(seconds) * WAV.sampleRate + WAV.sampleRate)
        vad = VoiceActivity()
        vad.waitMs = seconds * 1000
        elapsed = 0
        level = 0
        let (stream, continuation) = AsyncStream<[Float]>.makeStream(bufferingPolicy: .unbounded)
        let mic = MicCapture()
        try mic.start(continuation)
        capture = mic
        state = .recording
        let pump = Task { [weak self] in
            for await chunk in stream {
                guard let self, self.state == .recording else { return }
                self.take(chunk)
            }
        }
        let result = await withCheckedContinuation { finish = $0 }
        pump.cancel()
        return result
    }

    /// Ends the recording now, keeping what's in.
    func stop() {
        capture?.stop()
        capture = nil
        guard state == .recording else { return }
        state = .done
        level = 0
        let done = finish
        finish = nil
        done?.resume(returning: samples)
    }

    private func take(_ chunk: [Float]) {
        samples.append(contentsOf: chunk)
        let rms = chunk.withUnsafeBufferPointer(WAV.rms)
        level = level * 0.5 + min(1, Double(rms) * 9) * 0.5
        elapsed = Double(samples.count) / Double(WAV.sampleRate)
        let event = vad.push(level: rms, ms: Double(chunk.count) * 1000 / Double(WAV.sampleRate))
        if elapsed >= limit || (stopOnSilence && event == .end && elapsed >= minSeconds) {
            stop()
        }
    }

    /// The clip as the hub wants it.
    nonisolated static func wav(_ samples: [Float]) -> Data {
        WAV.encode(samples.withUnsafeBufferPointer(WAV.int16))
    }
}
