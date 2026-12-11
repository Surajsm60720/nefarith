import Foundation

/// Every native call to the hub goes out as the Mac app: `x-nef-client: macos` and no Origin
/// (URLSession adds none). The hub keys the lock's Mac session on it (docs/apps/ARCHITECTURE.md,
/// "Knowing your voice, the lock, and interrupting"); without it a call counts as an anonymous
/// local caller, which is never unlocked.
extension URLRequest {
    nonisolated static let nativeClientHeader = "x-nef-client"
    nonisolated static let nativeClientValue = "macos"

    /// A request to the hub at `path`, marked as the Mac app.
    nonisolated static func hub(_ path: String, timeout: TimeInterval = 5, method: String = "GET", query: [URLQueryItem] = []) -> URLRequest {
        let url = Services.hubURL.appending(path: path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query), timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue(nativeClientValue, forHTTPHeaderField: nativeClientHeader)
        return request
    }

    /// A JSON body.
    nonisolated mutating func json(_ body: [String: Any]) {
        setValue("application/json", forHTTPHeaderField: "Content-Type")
        httpBody = try? JSONSerialization.data(withJSONObject: body)
    }
}

// MARK: - Refusals

/// What the hub said no with, for the lock and voice routes: the status and its `reason`.
struct HubRefusal: Error, Equatable, LocalizedError {
    var status: Int
    var reason: String?
    var message: String?
    var triesLeft: Int?
    var retryAfter: Int?
    var note: String?

    /// 423: the lock is on and this session isn't unlocked (`locked`, `unlock-needed`, `passcode-needed`).
    var isLocked: Bool { status == 423 }

    var errorDescription: String? { HubRefusal.text(self) }

    /// A short line for the owner, from their side.
    static func text(_ r: HubRefusal) -> String {
        switch (r.status, r.reason) {
        case (0, _): return "Can't reach the hub."
        case (423, "passcode-needed"?): return "Enter your passcode first."
        case (423, _): return "Unlock first."
        case (401, "wrong"?):
            if let left = r.triesLeft, left > 0, left <= 3 { return "That passcode isn't right. \(left) \(left == 1 ? "try" : "tries") left." }
            return "That passcode isn't right."
        case (401, "not-heard"?): return "That didn't match the words. Try again with new ones."
        case (401, "not-owner"?), (401, "unsure"?): return "That didn't sound like you. Use your passcode."
        case (409, "no-phrase"?): return "Those words ran out. Ask for new ones."
        case (409, "no-voice"?): return "Record your voice first."
        case (409, "no-passcode"?): return "Set a passcode first."
        case (409, "owner-exists"?): return "Your voice is already set up."
        case (422, _): return r.note ?? "That was too short. Say the whole line."
        case (429, _): return Self.waitText(seconds: r.retryAfter ?? 60)
        case (503, "loading"?): return "Voices are still starting. Try again in a moment."
        case (503, _), (502, _): return "The voice server isn't running."
        case (404, _): return r.message ?? "That isn't there anymore."
        default: return r.message ?? "That didn't work (\(r.status))."
        }
    }

    /// "Too many tries. Try again in 5 minutes."
    static func waitText(seconds: Int) -> String {
        let minutes = max(1, Int((Double(seconds) / 60).rounded(.up)))
        return "Too many tries. Try again in \(minutes) minute\(minutes == 1 ? "" : "s")."
    }

    /// Reads an error answer's JSON body.
    static func from(status: Int, data: Data, retryAfterHeader: String? = nil) -> HubRefusal {
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let quality = json["quality"] as? [String: Any]
        let retry = (json["retryAfter"] as? NSNumber)?.intValue ?? retryAfterHeader.flatMap { Int($0) }
        let error = json["error"] as? String
        return HubRefusal(
            status: status,
            reason: json["reason"] as? String,
            message: (json["message"] as? String) ?? (error == "locked" ? nil : error),
            triesLeft: (json["triesLeft"] as? NSNumber)?.intValue,
            retryAfter: retry,
            note: quality?["note"] as? String)
    }
}

/// Sends a request and returns the body of a 2xx answer, or throws `HubRefusal`.
enum HubCall {
    nonisolated static func send(_ request: URLRequest, session: URLSession = .shared) async throws -> (Data, HTTPURLResponse) {
        let data: Data, response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw HubRefusal(status: 0)
        }
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        guard (200..<300).contains(status), let http else {
            throw HubRefusal.from(status: status, data: data, retryAfterHeader: http?.value(forHTTPHeaderField: "retry-after"))
        }
        return (data, http)
    }

    nonisolated static func decode<T: Decodable>(_ type: T.Type, _ request: URLRequest) async throws -> T {
        let (data, _) = try await send(request)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw HubRefusal(status: 200, message: "The hub's answer didn't make sense.")
        }
    }
}

// MARK: - Asking to unlock, then trying again

/// Owner changes the hub refuses while locked (423): connectors, phones, folders, the chat backend
/// and other settings. The owner is asked to unlock (for the passcode itself when the hub says
/// `passcode-needed`: wider access needs it fresh, even unlocked) and the call goes again, once.
enum LockGate {
    /// Sends `request`; on a 423, asks and sends it again. Returns the last answer either way.
    nonisolated static func data(for request: URLRequest, reason: String) async throws -> (Data, URLResponse) {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 423 else { return (data, response) }
        let refusal = HubRefusal.from(status: 423, data: data)
        let passcodeOnly = refusal.reason == "passcode-needed"
        let unlocked = await MainActor.run { () -> PrivacyLock? in
            let lock = PrivacyLock.current
            if !passcodeOnly { lock?.sawLocked() }
            return lock
        }
        guard let lock = unlocked, await lock.requestUnlock(reason: passcodeOnly ? "Enter your passcode to \(reason)." : "Unlock to \(reason).", passcodeOnly: passcodeOnly) else {
            return (data, response)
        }
        return try await URLSession.shared.data(for: request)
    }
}

// MARK: - The lock and voices

/// The lock as the asking session sees it (`GET /api/lock`).
struct LockState: Decodable, Equatable, Sendable {
    var on: Bool
    var unlocked: Bool
    var until: String?
    var hasPasscode: Bool
    var idleMinutes: Int

    static let off = LockState(on: false, unlocked: false, until: nil, hasPasscode: false, idleMinutes: 10)

    /// Private things are hidden from this Mac right now.
    var hidesPrivate: Bool { on && !unlocked }
}

/// The unlock cookie the stage page needs (`stageCookie`).
struct StageCookie: Decodable, Equatable, Sendable {
    var name: String
    var value: String
}

struct LockAnswer: Decodable, Sendable {
    var lock: LockState
    var stageCookie: StageCookie?
}

/// One voice the hub knows (`GET /api/voice-id` profiles).
struct VoiceProfile: Decodable, Equatable, Identifiable, Sendable {
    var id: Int
    var name: String
    var role: String
    var samples: [String: Int]
    var updated: String?

    var isOwner: Bool { role == "owner" }
    var totalSamples: Int { samples.values.reduce(0, +) }
    func count(_ kind: String) -> Int { samples[kind] ?? 0 }
}

struct VoiceIDStatus: Decodable, Equatable, Sendable {
    struct Model: Decodable, Equatable, Sendable {
        var status: String
        var ready: Bool
    }
    var enabled: Bool
    var model: Model
    var profiles: [VoiceProfile]
    var lock: LockState

    var owner: VoiceProfile? { profiles.first(where: \.isOwner) }
    var guests: [VoiceProfile] { profiles.filter { !$0.isOwner } }
}

/// The words to say for a voice unlock (`GET /api/lock/phrase`).
struct UnlockPhrase: Decodable, Equatable, Sendable {
    var phrase: String
    var lang: String
    /// The romaji under Japanese words (only when Japanese was asked for).
    var reading: String?
    var expiresAt: String?
}

/// What a recording for a voice came to (`POST /api/voice-id/samples`).
struct SampleAnswer: Decodable, Equatable, Sendable {
    struct Quality: Decodable, Equatable, Sendable {
        var speechSeconds: Double
        var ok: Bool
        var note: String?
    }
    var profileId: Int
    var samples: [String: Int]
    var quality: Quality
}

/// Who a recording is for (`x-nef-profile`).
enum VoiceTarget: Equatable, Sendable {
    case profile(Int)
    case newOwner
    case newGuest(String)

    var header: String {
        switch self {
        case .profile(let id): String(id)
        case .newOwner: "new-owner"
        case .newGuest(let name): "new-guest:" + HeaderText.encode(String(name.prefix(64)))
        }
    }
}

/// The lock and voice routes (apps/hub/voice-lock-routes.ts).
enum LockAPI {
    nonisolated static func lock() async throws -> LockState {
        struct Answer: Decodable { var lock: LockState }
        return try await HubCall.decode(Answer.self, .hub("api/lock")).lock
    }

    nonisolated static func voiceID() async throws -> VoiceIDStatus {
        try await HubCall.decode(VoiceIDStatus.self, .hub("api/voice-id", timeout: 8))
    }

    nonisolated static func unlock(passcode: String) async throws -> LockAnswer {
        var request = URLRequest.hub("api/lock/unlock", method: "POST")
        request.json(["passcode": passcode])
        return try await HubCall.decode(LockAnswer.self, request)
    }

    /// After the Mac's own Touch ID check.
    nonisolated static func unlockBiometric() async throws -> LockAnswer {
        var request = URLRequest.hub("api/lock/unlock", method: "POST")
        request.json(["biometric": true])
        return try await HubCall.decode(LockAnswer.self, request)
    }

    /// The phrase, said: a 16 kHz mono WAV.
    nonisolated static func unlock(phraseWAV: Data) async throws -> LockAnswer {
        var request = URLRequest.hub("api/lock/unlock", timeout: 30, method: "POST")
        request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        request.httpBody = phraseWAV
        return try await HubCall.decode(LockAnswer.self, request)
    }

    nonisolated static func phrase(lang: String? = nil) async throws -> UnlockPhrase {
        try await HubCall.decode(UnlockPhrase.self, .hub("api/lock/phrase", query: lang.map { [URLQueryItem(name: "lang", value: $0)] } ?? []))
    }

    nonisolated static func lockNow() async throws -> LockState {
        struct Answer: Decodable { var lock: LockState }
        return try await HubCall.decode(Answer.self, .hub("api/lock/lock", method: "POST")).lock
    }

    nonisolated static func setPasscode(_ passcode: String, current: String?) async throws -> LockAnswer {
        var request = URLRequest.hub("api/lock/passcode", method: "POST")
        var body: [String: Any] = ["passcode": passcode]
        if let current { body["current"] = current }
        request.json(body)
        return try await HubCall.decode(LockAnswer.self, request)
    }

    nonisolated static func settings(on: Bool? = nil, idleMinutes: Int? = nil, passcode: String? = nil) async throws -> LockState {
        struct Answer: Decodable { var lock: LockState }
        var request = URLRequest.hub("api/lock/settings", method: "PATCH")
        var body: [String: Any] = [:]
        if let on { body["on"] = on }
        if let idleMinutes { body["idleMinutes"] = idleMinutes }
        if let passcode { body["passcode"] = passcode }
        request.json(body)
        return try await HubCall.decode(Answer.self, request).lock
    }

    /// "Forgot passcode", after the owner confirmed on this Mac.
    nonisolated static func resetPasscode() async throws -> LockState {
        struct Answer: Decodable { var lock: LockState }
        return try await HubCall.decode(Answer.self, .hub("api/lock/reset-passcode", method: "POST")).lock
    }

    nonisolated static func addSample(_ wav: Data, to target: VoiceTarget, ownerName: String? = nil) async throws -> SampleAnswer {
        var request = URLRequest.hub("api/voice-id/samples", timeout: 30, method: "POST")
        request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        request.setValue(target.header, forHTTPHeaderField: "x-nef-profile")
        request.setValue("mac", forHTTPHeaderField: "x-nef-device-kind")
        if let ownerName, !ownerName.isEmpty { request.setValue(HeaderText.encode(String(ownerName.prefix(64))), forHTTPHeaderField: "x-nef-name") }
        request.httpBody = wav
        return try await HubCall.decode(SampleAnswer.self, request)
    }

    nonisolated static func rename(_ id: Int, to name: String) async throws {
        var request = URLRequest.hub("api/voice-id/profiles/\(id)", method: "PATCH")
        request.json(["name": name])
        _ = try await HubCall.send(request)
    }

    nonisolated static func delete(_ id: Int) async throws {
        _ = try await HubCall.send(.hub("api/voice-id/profiles/\(id)", method: "DELETE"))
    }

    nonisolated static func deleteAll() async throws {
        _ = try await HubCall.send(.hub("api/voice-id", method: "DELETE"))
    }
}

/// Header values the hub reads with `decodeURIComponent`.
enum HeaderText {
    /// The characters `encodeURIComponent` leaves alone.
    nonisolated static let unreserved: CharacterSet = {
        var set = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
        set.insert(charactersIn: "-_.!~*'()")
        return set
    }()

    nonisolated static func encode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }

    nonisolated static func decode(_ text: String?) -> String? {
        guard let text else { return nil }
        return text.removingPercentEncoding ?? text
    }
}
