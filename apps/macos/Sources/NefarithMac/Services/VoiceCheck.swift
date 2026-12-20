import Foundation
import Observation

/// How each companion's voice is holding up, for Settings › Voice (the hub's apps/hub/voice-watch.ts,
/// measured by services/voice/voice_watch.py with the same judge as tools/checks/voice-steady.py):
/// a short check on demand, the live count of replies that went out off her pitch, and Recalibrate.
@MainActor
@Observable
final class VoiceCheck {
    /// Lines off of lines judged, for one language.
    struct Count: Equatable, Sendable, Decodable {
        var off: Int
        var of: Int
    }

    struct Drift: Decodable, Equatable, Sendable {
        var agent: String
        var lang: String
        var off: Int
        var of: Int
    }

    enum Phase: Equatable {
        case idle
        case checking
        case recalibrating
        case failed(String)
    }

    /// The last check's counts per companion and language ("en", "ja").
    private(set) var checked: [Companion: [String: Count]] = [:]
    /// Live replies per companion and language (the last 20 each).
    private(set) var live: [Companion: [String: Count]] = [:]
    private(set) var phase: [Companion: Phase] = [:]
    private(set) var running = false
    private var task: Task<Void, Never>?

    /// The languages to check: the reply language when one is chosen, else both.
    nonisolated static func languages(for reply: ReplyLanguage?) -> [String] {
        switch reply {
        case .en: ["en"]
        case .jp: ["ja"]
        case .auto, nil: ["en", "ja"]
        }
    }

    func refreshLive() async {
        struct Answer: Decodable { var available: Bool; var voices: [Drift] }
        guard let (data, response) = try? await URLSession.shared.data(for: .hub("api/voice/drift", timeout: 4)),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let answer = try? JSONDecoder().decode(Answer.self, from: data), answer.available else { return }
        var next: [Companion: [String: Count]] = [:]
        for entry in answer.voices {
            guard let c = Companion(rawValue: entry.agent) else { continue }
            next[c, default: [:]][entry.lang] = Count(off: entry.off, of: entry.of)
        }
        live = next
    }

    /// Checks every companion in `langs`, English first for all of them, so the server swaps its speech model once.
    func checkAll(langs: [String]) {
        guard !running else { return }
        running = true
        task = Task {
            defer { running = false }
            for c in Companion.allCases { phase[c] = .checking; checked[c] = nil }
            for lang in langs {
                for c in Companion.allCases where phase[c] == .checking {
                    if Task.isCancelled { return }
                    do {
                        let count: Count = try await post("api/voice/check", c, lang)
                        checked[c, default: [:]][lang] = count
                    } catch {
                        phase[c] = .failed(error.localizedDescription)
                    }
                }
            }
            for c in Companion.allCases where phase[c] == .checking { phase[c] = .idle }
            await refreshLive()
        }
    }

    /// Measures her again in each language she drifts in; her live count starts over.
    func recalibrate(_ c: Companion, langs: [String]) {
        guard !running else { return }
        running = true
        phase[c] = .recalibrating
        task = Task {
            defer { running = false }
            do {
                for lang in langs {
                    let _: Remeasured = try await post("api/voice/recalibrate", c, lang)
                }
                phase[c] = .idle
                checked[c] = nil
            } catch {
                phase[c] = .failed(error.localizedDescription)
            }
            await refreshLive()
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
        running = false
        for c in Companion.allCases where phase[c] == .checking || phase[c] == .recalibrating { phase[c] = .idle }
    }

    private func post<T: Decodable>(_ path: String, _ c: Companion, _ lang: String) async throws -> T {
        // A check speaks four lines and may wait for her baseline to be measured first.
        var request = URLRequest.hub(path, timeout: 480, method: "POST")
        request.json(["agent": c.rawValue, "lang": lang])
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            let why = (try? JSONDecoder().decode(HubFailure.self, from: data))?.error
            throw VoiceCheckError(message: status == 503 && why == nil ? "Voices aren't running." : why ?? "The voice server couldn't check her.")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    // MARK: What the row says

    /// One companion's row: what it says, how it looks, and the languages to recalibrate (none: steady).
    struct Summary: Equatable {
        var text: String
        var tone: StatusLabel.Tone
        var detail: String?
        var drifting: [String]
    }

    /// Live replies count as drifting from this share on, and only with at least `minLive` off.
    nonisolated static let liveShare = 0.15
    nonisolated static let minLive = 2

    nonisolated static func summary(checked: [String: Count]?, live: [String: Count]?) -> Summary {
        func name(_ lang: String) -> String { lang == "ja" ? "Japanese" : "English" }
        let checkedOff = (checked ?? [:]).filter { $0.value.off > 0 }
        let liveOff = (live ?? [:]).filter { $0.value.off >= minLive && Double($0.value.off) >= liveShare * Double(max(1, $0.value.of)) }
        let drifting = Set(checkedOff.keys).union(liveOff.keys).sorted()
        // The live count, in her words-on-a-page: the worst language.
        let liveLine = (live ?? [:]).filter { $0.value.off > 0 }.max { $0.value.off < $1.value.off }.map { lang, count in
            "Drifted in \(count.off) of the last \(count.of) lines" + ((live?.count ?? 0) > 1 ? " in \(name(lang))" : "")
        }
        if let checked, !checked.isEmpty {
            let off = checked.values.reduce(0) { $0 + $1.off }
            let of = checked.values.reduce(0) { $0 + $1.of }
            if off == 0 {
                return Summary(text: "Steady", tone: .ok, detail: liveLine, drifting: drifting)
            }
            let only = checkedOff.count == 1 && checked.count > 1 ? " in \(name(checkedOff.keys.first!))" : ""
            return Summary(text: "Drifting (\(off) of \(of) lines\(only))", tone: .warning, detail: liveLine, drifting: drifting)
        }
        if !liveOff.isEmpty {
            return Summary(text: "Drifting", tone: .warning, detail: liveLine, drifting: drifting)
        }
        return Summary(text: live?.isEmpty == false ? "Steady so far" : "Not checked", tone: live?.isEmpty == false ? .ok : .neutral, detail: liveLine, drifting: drifting)
    }
}

private struct HubFailure: Decodable { var error: String? }
private struct Remeasured: Decodable { var hz: Double }

struct VoiceCheckError: LocalizedError {
    var message: String
    var errorDescription: String? { message }
}
