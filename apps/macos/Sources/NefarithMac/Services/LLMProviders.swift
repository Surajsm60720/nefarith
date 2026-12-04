import Foundation
import Observation

/// Chat model providers the owner can set up. The hub chats through Anthropic or any
/// OpenAI-compatible server (apps/hub/openai-compat.ts); the active one is the hub's shared
/// `chat` setting, so every surface uses the same backend.
enum LLMProvider: String, CaseIterable, Identifiable, Codable, Sendable {
    case anthropic, openai, openrouter, gemini, ollama, lmstudio, custom

    var id: String { rawValue }

    var title: String {
        switch self {
        case .anthropic: "Anthropic"
        case .openai: "OpenAI"
        case .openrouter: "OpenRouter"
        case .gemini: "Google Gemini"
        case .ollama: "Ollama"
        case .lmstudio: "LM Studio"
        case .custom: "Other (OpenAI-compatible)"
        }
    }

    var summary: String {
        switch self {
        case .anthropic: "Claude. What the companions are tuned on."
        case .openai: "GPT models with your OpenAI key."
        case .openrouter: "Many models through one key."
        case .gemini: "Gemini models with your Google AI key."
        case .ollama: "Models running on this Mac."
        case .lmstudio: "Models running on this Mac."
        case .custom: "Any server that speaks the OpenAI API."
        }
    }

    var isLocal: Bool { self == .ollama || self == .lmstudio }
    /// Shows a key field. A custom server may or may not want one.
    var takesKey: Bool { !isLocal }
    var needsKey: Bool { takesKey && self != .custom }
    /// Every provider here can chat: Anthropic natively, the rest over the OpenAI API.
    var hubSupported: Bool { true }
    /// Tuned on Claude: anything else may sound less like them.
    var tunedFor: Bool { self == .anthropic }
    /// Only these take a server address in the hub's setting; the named clouds always use their own.
    var hubAddressable: Bool { self == .ollama || self == .lmstudio || self == .custom }

    /// The environment variable the hub reads this provider's key from (apps/hub/chat-backend.ts).
    var hubKeyEnv: String? {
        switch self {
        case .anthropic: "ANTHROPIC_API_KEY"
        case .openai: "OPENAI_API_KEY"
        case .openrouter: "OPENROUTER_API_KEY"
        case .gemini: "GEMINI_API_KEY"
        case .custom: "NEF_CUSTOM_LLM_KEY"
        case .ollama, .lmstudio: nil
        }
    }

    var defaultBaseURL: String {
        switch self {
        case .anthropic: "https://api.anthropic.com"
        case .openai: "https://api.openai.com/v1"
        case .openrouter: "https://openrouter.ai/api/v1"
        case .gemini: "https://generativelanguage.googleapis.com/v1beta"
        case .ollama: "http://127.0.0.1:11434"
        case .lmstudio: "http://127.0.0.1:1234/v1"
        case .custom: ""
        }
    }

    var defaultFastModel: String {
        switch self {
        case .anthropic: "claude-haiku-5-5"
        default: ""
        }
    }

    var defaultDeepModel: String {
        switch self {
        case .anthropic: "claude-sonnet-5-5"
        default: ""
        }
    }

    var keyPlaceholder: String {
        switch self {
        case .anthropic: "sk-ant-…"
        case .openai: "sk-…"
        case .openrouter: "sk-or-…"
        case .gemini: "AIza…"
        default: "Key"
        }
    }

    var keyHelpURL: URL? {
        switch self {
        case .anthropic: URL(string: "https://console.anthropic.com/settings/keys")
        case .openai: URL(string: "https://platform.openai.com/api-keys")
        case .openrouter: URL(string: "https://openrouter.ai/keys")
        case .gemini: URL(string: "https://aistudio.google.com/apikey")
        case .ollama: URL(string: "https://ollama.com/download")
        case .lmstudio: URL(string: "https://lmstudio.ai")
        case .custom: nil
        }
    }

    var keychainAccount: String { "llm.\(rawValue)" }
}

struct ProviderSettings: Codable, Equatable, Sendable {
    var baseURL: String = ""
    var fastModel: String = ""
    var deepModel: String = ""
}

enum ConnectionResult: Equatable, Sendable {
    case untested, testing
    case ok(models: [String])
    case failed(String)
}

/// The hub's `chat` setting (`PATCH /api/settings`, apps/hub/settings.ts). Never a key.
struct ChatChoice: Codable, Equatable, Sendable {
    var provider: String
    var model: String?
    var deepModel: String?
    var baseUrl: String?
}

/// The brain configuration: which provider chats, each provider's address and models, and
/// whether its key is in the keychain. Keys themselves are only read when testing or
/// starting the hub.
@MainActor
@Observable
final class LLMConfig {
    var active: LLMProvider { didSet { save() } }
    var settings: [LLMProvider: ProviderSettings] { didSet { save() } }
    private(set) var results: [LLMProvider: ConnectionResult] = [:]
    private(set) var keyStored: [LLMProvider: Bool] = [:]
    /// Where an Anthropic key comes from when none is saved here.
    private(set) var inheritedAnthropic: InheritedKey = .none

    enum InheritedKey: Equatable { case none, shell, dotenv }
    /// The key was just moved here from the shell or .env (this launch), for a one-line note.
    private(set) var importedAnthropic = false

    private let defaults = UserDefaults.standard

    init() {
        active = defaults.string(forKey: "llm.active").flatMap(LLMProvider.init(rawValue:)) ?? .anthropic
        if let data = defaults.data(forKey: "llm.settings"),
           let decoded = try? JSONDecoder().decode([LLMProvider: ProviderSettings].self, from: data) {
            settings = decoded
        } else {
            settings = [:]
        }
        for p in LLMProvider.allCases { keyStored[p] = Keychain.read(p.keychainAccount) != nil }
    }

    func value(_ p: LLMProvider) -> ProviderSettings {
        var s = settings[p] ?? ProviderSettings()
        if s.baseURL.isEmpty { s.baseURL = p.defaultBaseURL }
        if s.fastModel.isEmpty { s.fastModel = p.defaultFastModel }
        if s.deepModel.isEmpty { s.deepModel = p.defaultDeepModel }
        return s
    }

    func update(_ p: LLMProvider, _ change: (inout ProviderSettings) -> Void) {
        var s = settings[p] ?? ProviderSettings()
        change(&s)
        settings[p] = s
        results[p] = .untested
    }

    func saveKey(_ key: String, for p: LLMProvider) {
        Keychain.write(key, for: p.keychainAccount)
        keyStored[p] = Keychain.read(p.keychainAccount) != nil
        results[p] = .untested
    }

    func removeKey(for p: LLMProvider) {
        Keychain.delete(p.keychainAccount)
        keyStored[p] = false
        results[p] = .untested
    }

    func result(_ p: LLMProvider) -> ConnectionResult { results[p] ?? .untested }

    /// A provider counts as ready when its last test passed.
    var hasWorkingChat: Bool {
        if case .ok = result(active) { return true }
        return false
    }

    /// Notice keys that already reach the hub without this app: the shell or the repo's .env.
    /// The first time one is found and none is saved here, it moves into the keychain (and a
    /// gateway address into the Gateway field), so Settings shows the setup that's really in use.
    /// Once only: a key the owner later removes here isn't brought back. The .env file is left as it is.
    func detectInherited(repo: URL?) async {
        let env = await Shell.loginEnvironment()
        let importedFlag = "llm.importedInheritedAnthropic"
        if !defaults.bool(forKey: importedFlag), Keychain.read(LLMProvider.anthropic.keychainAccount) == nil {
            let dot = repo.flatMap { DotEnv.read($0.appending(path: ".env")) } ?? [:]
            if let key = env["ANTHROPIC_API_KEY"].nonEmpty ?? dot["ANTHROPIC_API_KEY"].nonEmpty {
                saveKey(key, for: .anthropic)
                let gateway = env["NEF_ANTHROPIC_BASE_URL"].nonEmpty ?? dot["NEF_ANTHROPIC_BASE_URL"].nonEmpty
                    ?? env["ANTHROPIC_BASE_URL"].nonEmpty ?? dot["ANTHROPIC_BASE_URL"].nonEmpty
                if let gateway, settings[.anthropic]?.baseURL.isEmpty ?? true {
                    update(.anthropic) { $0.baseURL = gateway }
                }
                defaults.set(true, forKey: importedFlag)
                importedAnthropic = true
            }
        }
        if let key = env["ANTHROPIC_API_KEY"], !key.isEmpty { inheritedAnthropic = .shell; return }
        if let repo, let dot = DotEnv.read(repo.appending(path: ".env")), let key = dot["ANTHROPIC_API_KEY"], !key.isEmpty {
            inheritedAnthropic = .dotenv
            return
        }
        inheritedAnthropic = .none
    }

    func test(_ p: LLMProvider, repo: URL?) async {
        results[p] = .testing
        let s = value(p)
        var key = Keychain.read(p.keychainAccount)
        var base = s.baseURL
        if p == .anthropic {
            let env = await Shell.loginEnvironment()
            let dot = repo.flatMap { DotEnv.read($0.appending(path: ".env")) } ?? [:]
            if key == nil { key = env["ANTHROPIC_API_KEY"].nonEmpty ?? dot["ANTHROPIC_API_KEY"].nonEmpty }
            // An owner-set address wins; otherwise the same fallbacks the hub uses.
            if settings[p]?.baseURL.isEmpty ?? true {
                base = env["NEF_ANTHROPIC_BASE_URL"].nonEmpty ?? dot["NEF_ANTHROPIC_BASE_URL"].nonEmpty
                    ?? env["ANTHROPIC_BASE_URL"].nonEmpty ?? dot["ANTHROPIC_BASE_URL"].nonEmpty ?? base
            }
        }
        results[p] = await ProviderProbe.test(p, baseURL: base, key: key)
    }

    /// Environment the hub gets from this app: only what the owner set here, so a working
    /// shell or .env setup is never overridden by an empty field.
    func hubEnvironment() -> [String: String] {
        var env: [String: String] = [:]
        // Every saved key, so switching provider on any surface works without a restart.
        for p in LLMProvider.allCases {
            if let name = p.hubKeyEnv, let key = Keychain.read(p.keychainAccount) { env[name] = key }
        }
        // The custom key is only ever sent to the address saved here on the Mac (the hub checks it),
        // so a setting changed from another device can't redirect the key.
        if let s = settings[.custom], !s.baseURL.isEmpty { env["NEF_CUSTOM_LLM_BASE_URL"] = s.baseURL }
        if let s = settings[.anthropic] {
            if !s.baseURL.isEmpty { env["NEF_ANTHROPIC_BASE_URL"] = s.baseURL }
            if !s.fastModel.isEmpty { env["NEF_MODEL_FAST"] = s.fastModel }
            if !s.deepModel.isEmpty { env["NEF_MODEL_DEEP"] = s.deepModel }
        }
        return env
    }

    /// What "Use for Chat" sends the hub for `p`, or why it can't yet.
    func hubChoice(_ p: LLMProvider) -> Result<ChatChoice, ChoiceProblem> {
        // Anthropic's models and gateway still reach the hub as environment, as before.
        if p == .anthropic { return .success(ChatChoice(provider: p.rawValue)) }
        let s = value(p)
        let model = s.fastModel.trimmingCharacters(in: .whitespaces)
        guard !model.isEmpty else { return .failure(.needsModel) }
        let deep = s.deepModel.trimmingCharacters(in: .whitespaces)
        var choice = ChatChoice(provider: p.rawValue, model: model, deepModel: deep.isEmpty || deep == model ? nil : deep)
        if p.hubAddressable {
            let owned = (settings[p]?.baseURL ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
            if !owned.isEmpty { choice.baseUrl = owned }
            if p == .custom && owned.isEmpty { return .failure(.needsAddress) }
        }
        return .success(choice)
    }

    enum ChoiceProblem: Error, Equatable {
        case needsModel, needsAddress
        var message: String {
            switch self {
            case .needsModel: "Choose a model first."
            case .needsAddress: "Add the server address first."
            }
        }
    }

    /// A chat choice made on another surface: make it this Mac's too. Returns false when it
    /// names a provider this app doesn't know.
    @discardableResult
    func adopt(_ choice: ChatChoice) -> Bool {
        guard let p = LLMProvider(rawValue: choice.provider) else { return false }
        if p != .anthropic, case .success(let mine) = hubChoice(p), mine == choice {
            if active != p { active = p }
            return true
        }
        if p != .anthropic {
            var s = settings[p] ?? ProviderSettings()
            if let model = choice.model { s.fastModel = model }
            s.deepModel = choice.deepModel ?? ""
            if p.hubAddressable { s.baseURL = choice.baseUrl ?? "" }
            if settings[p] != s { settings[p] = s }
        }
        if active != p { active = p }
        return true
    }

    private func save() {
        defaults.set(active.rawValue, forKey: "llm.active")
        defaults.set(try? JSONEncoder().encode(settings), forKey: "llm.settings")
    }
}

enum ProviderProbe {
    /// One cheap authenticated read per provider: list models.
    static func test(_ p: LLMProvider, baseURL: String, key: String?) async -> ConnectionResult {
        if p.needsKey && (key ?? "").isEmpty { return .failed("Add a key first.") }
        let base = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        guard !base.isEmpty else { return .failed("Add the server address first.") }
        let path: String = switch p {
        case .anthropic: "/v1/models?limit=20"
        case .ollama: "/api/tags"
        default: "/models"
        }
        guard let url = URL(string: base + path) else { return .failed("That address isn't a valid URL.") }
        var request = URLRequest(url: url, timeoutInterval: 10)
        switch p {
        case .anthropic:
            request.setValue(key, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case .gemini:
            request.setValue(key, forHTTPHeaderField: "x-goog-api-key")
        default:
            if let key, !key.isEmpty { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            switch status {
            case 200..<300: return .ok(models: modelIDs(data))
            case 401, 403: return .failed("The key wasn't accepted. Check it and try again.")
            case 404: return .failed("Nothing answered at that address. Check the URL.")
            case 429: return .failed("The provider is rate-limiting this key. Try again in a minute.")
            default: return .failed("The provider answered with an error (\(status)).")
            }
        } catch let error as URLError where error.code == .cannotConnectToHost {
            return .failed(p.isLocal ? "\(p.title) isn't running. Open it and try again." : "Couldn't connect to \(url.host() ?? "the server").")
        } catch let error as URLError where error.code == .notConnectedToInternet {
            return .failed("You're offline.")
        } catch let error as URLError where error.code == .timedOut {
            return .failed("The server took too long to answer.")
        } catch {
            return .failed("Couldn't connect: \(error.localizedDescription)")
        }
    }

    /// Model ids from either shape: OpenAI/Anthropic `{data:[{id}]}`, Ollama `{models:[{name}]}`,
    /// Gemini `{models:[{name:"models/…"}]}`.
    static func modelIDs(_ data: Data) -> [String] {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        if let list = json["data"] as? [[String: Any]] { return list.compactMap { $0["id"] as? String } }
        if let list = json["models"] as? [[String: Any]] {
            return list.compactMap { ($0["name"] as? String)?.replacingOccurrences(of: "models/", with: "") }
        }
        return []
    }
}

/// Minimal .env reader: KEY=VALUE lines, # comments, optional quotes.
enum DotEnv {
    static func read(_ url: URL) -> [String: String]? {
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return parse(text)
    }

    static func parse(_ text: String) -> [String: String] {
        var out: [String: String] = [:]
        for raw in text.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.hasPrefix("#"), let eq = line.firstIndex(of: "=") else { continue }
            let key = line[..<eq].trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "export ", with: "")
            var value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
            if value.count >= 2, let f = value.first, f == "\"" || f == "'", value.last == f {
                value = String(value.dropFirst().dropLast())
            } else if let hash = value.range(of: " #") {
                value = value[..<hash.lowerBound].trimmingCharacters(in: .whitespaces)
            }
            out[key] = value
        }
        return out
    }
}

extension Optional where Wrapped == String {
    /// nil for nil or an empty string.
    var nonEmpty: String? {
        guard let s = self?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        return s
    }
}
