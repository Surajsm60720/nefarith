import Foundation
import Observation

/// The local speech models. The real list (repos, pinned revisions, exact file sizes) is
/// `services/voice/models.py`, which the voice server, the hub and `npm run voices` read too;
/// this enum is only what the panel shows before there's a Python to ask.
enum VoiceModel: String, CaseIterable, Identifiable, Sendable {
    case qwenDesign = "qwen-design"
    case qwenClone = "qwen-clone"
    case irodori = "irodori"
    case qwenASR = "qwen-asr"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .qwenDesign: "Voice design (Qwen3-TTS)"
        case .qwenClone: "English voices (Qwen3-TTS)"
        case .irodori: "Japanese voices (Irodori-TTS)"
        case .qwenASR: "Speech recognition (Qwen3-ASR)"
        }
    }

    var role: String {
        switch self {
        case .qwenDesign: "Designs each companion's voice from her description. Needed only when a voice has to be made."
        case .qwenClone: "Speaks every English reply in her designed voice, with moods."
        case .irodori: "Speaks every Japanese reply, in each companion's Japanese voice."
        case .qwenASR: "Turns what you say into text, on this Mac."
        }
    }

    /// The pinned download's size (services/voice/models.lock.json).
    var approxBytes: Int64 {
        switch self {
        case .qwenDesign: 2_696_097_224
        case .qwenClone: 1_711_326_079
        case .irodori: 1_466_863_177
        case .qwenASR: 1_010_771_234
        }
    }
}

// MARK: - What the CLI says

/// One row of `models.py status --json`: one model.
struct VoiceItem: Decodable, Identifiable, Equatable, Sendable {
    struct Check: Decodable, Equatable, Sendable {
        var ok: Bool
        var at: String?
        var loaded: Bool?
        var seconds: Double?
        var reason: String?
    }

    var key: String
    var kind: String
    var title: String
    var role: String
    var repo: String?
    var state: String
    var reason: String?
    var bytesDone: Int64
    var bytesTotal: Int64
    var check: Check?

    var id: String { key }
    var isModel: Bool { kind == "model" }
}

struct VoiceReferences: Decodable, Equatable, Sendable {
    var path: String
    var exact: Bool
    var present: Int
    var expected: Int
    var missing: [String]
}

struct VoiceStatus: Decodable, Equatable, Sendable {
    var root: String
    var hubCache: String
    var diskFree: Int64?
    var items: [VoiceItem]
    var references: VoiceReferences

    /// The JSON object in the CLI's output (it's the last line starting with "{").
    static func parse(_ output: String) -> VoiceStatus? {
        for line in output.split(whereSeparator: \.isNewline).reversed() where line.hasPrefix("{") {
            if let status = try? JSONDecoder().decode(VoiceStatus.self, from: Data(line.utf8)) { return status }
        }
        return nil
    }

    /// What to show before the voice environment exists: everything missing, at its known size.
    static func fallback(repo: URL) -> VoiceStatus {
        let root = repo.appending(path: "tmp/kokoro")
        let items = VoiceModel.allCases.map {
            VoiceItem(key: $0.rawValue, kind: "model", title: $0.title, role: $0.role, repo: nil, state: "missing", reason: nil,
                      bytesDone: 0, bytesTotal: $0.approxBytes, check: nil)
        }
        return VoiceStatus(root: root.path, hubCache: root.appending(path: "hf-home/hub").path, diskFree: nil, items: items,
                           references: VoiceReferences(path: repo.appending(path: "tmp/voices").path, exact: false, present: 0, expected: 5, missing: []))
    }
}

/// One model's result from `verify` (or the check at the end of `download`).
struct VoiceCheckResult: Decodable, Equatable, Sendable {
    struct Load: Decodable, Equatable, Sendable {
        var ok: Bool
        var seconds: Double
        var detail: String
    }

    var key: String
    var ok: Bool
    var state: String
    var reason: String?
    var note: String?
    var load: Load?
}

/// A line of `models.py download --json` / `verify --json`.
enum VoiceCLIEvent: Equatable, Sendable {
    struct Progress: Equatable, Sendable {
        var key: String
        var phase: String
        var done: Int64
        var total: Int64
        var reason: String?

        var fraction: Double { total > 0 ? min(1, Double(done) / Double(total)) : 0 }
        var isActive: Bool { !["done", "failed", "downloaded"].contains(phase) }
    }

    case progress(Progress)
    case result(ok: Bool, items: [VoiceCheckResult])

    private struct Raw: Decodable {
        var event: String
        var model: String?
        var phase: String?
        var bytesDone: Int64?
        var bytesTotal: Int64?
        var reason: String?
        var ok: Bool?
        var items: [VoiceCheckResult]?
    }

    static func parse(_ line: String) -> VoiceCLIEvent? {
        guard line.hasPrefix("{"), let raw = try? JSONDecoder().decode(Raw.self, from: Data(line.utf8)) else { return nil }
        switch raw.event {
        case "progress":
            guard let key = raw.model, let phase = raw.phase else { return nil }
            return .progress(Progress(key: key, phase: phase, done: raw.bytesDone ?? 0, total: raw.bytesTotal ?? 0, reason: raw.reason))
        case "result":
            return .result(ok: raw.ok ?? false, items: raw.items ?? [])
        default:
            return nil
        }
    }
}

// MARK: - What a row shows

enum VoiceRowState: Equatable, Sendable {
    case downloading(done: Int64, total: Int64, phase: String)
    case checking
    case checked
    case installed
    case partial(done: Int64, total: Int64)
    case missing(total: Int64)
    case different(String)
    case failed(String)

    /// Live work first, then this session's check, then what's on disk.
    static func of(_ item: VoiceItem, progress: VoiceCLIEvent.Progress?, checking: Bool, lastCheck: VoiceCheckResult?) -> VoiceRowState {
        if let progress, progress.isActive { return .downloading(done: progress.done, total: progress.total, phase: progress.phase) }
        if checking && item.state == "installed" { return .checking }
        if let lastCheck, !lastCheck.ok { return .failed(lastCheck.reason ?? "The check didn't pass.") }
        switch item.state {
        case "installed":
            if let check = item.check { return check.ok ? .checked : .failed(check.reason ?? "The check didn't pass.") }
            return .installed
        case "partial": return .partial(done: item.bytesDone, total: item.bytesTotal)
        case "different": return .different(item.reason ?? "A different version is downloaded.")
        default: return .missing(total: item.bytesTotal)
        }
    }

    /// The button the row offers, if any.
    var action: String? {
        switch self {
        case .partial: "Resume"
        case .missing: "Download"
        case .different, .failed: "Repair"
        default: nil
        }
    }

    var isReady: Bool { self == .checked || self == .installed }
}

// MARK: - Installer

/// Sets up the voice environment and downloads, checks and repairs the models through the
/// voice CLI (`services/voice/models.py`), with byte progress per model.
/// Saved voice references (`tmp/voices`) are never touched: they aren't models.
@MainActor
@Observable
final class VoiceInstaller {
    enum Phase: Equatable {
        case idle
        case creatingEnvironment
        case installingPackages(String)
        case downloading
        case checking
        case done
        case failed(String)

        var isBusy: Bool {
            switch self {
            case .idle, .done, .failed: false
            default: true
            }
        }
    }

    private(set) var phase: Phase = .idle
    private(set) var status: VoiceStatus?
    private(set) var progress: [String: VoiceCLIEvent.Progress] = [:]
    private(set) var lastCheck: [String: VoiceCheckResult] = [:]
    private(set) var environmentReady = false
    /// The model being downloaded now, for the status line.
    private(set) var current: String?
    private var process: ManagedProcess?
    private var cancelled = false
    /// Models already given the automatic file check this session (tried once each).
    private var autoChecked: Set<String> = []

    nonisolated static func python(_ repo: URL) -> URL { repo.appending(path: "tmp/kokoro/venv/bin/python") }
    nonisolated static func script(_ repo: URL) -> String { repo.appending(path: "services/voice/models.py").path }

    // MARK: Reading

    func refresh(repo: URL?) async {
        guard let repo else { return }
        let venv = Self.python(repo)
        environmentReady = FileManager.default.isExecutableFile(atPath: venv.path)
        // status needs only the standard library, so any Python 3 can answer before the venv exists.
        var exe = environmentReady ? venv.path : nil
        if exe == nil {
            for name in ["python3.13", "python3.12", "python3.11", "python3"] where exe == nil { exe = await Shell.which(name) }
        }
        guard let exe else {
            status = status ?? VoiceStatus.fallback(repo: repo)
            return
        }
        var env = await Shell.loginEnvironment()
        // `--hub` asks the hub for the voice designs: a hub this app started wants its launch secret.
        env["NEF_LOCAL_TOKEN"] = LaunchSecrets.local
        let result = await Shell.run(exe, ["-I", Self.script(repo), "status", "--json", "--hub", Services.hubURL.absoluteString],
                                     cwd: repo, environment: env, timeout: 20)
        status = VoiceStatus.parse(result.output) ?? status ?? VoiceStatus.fallback(repo: repo)
        await checkUnchecked(repo: repo, exe: exe, env: env)
    }

    /// A model the voice server fetched itself (Irodori does, on first Japanese reply) is on
    /// disk with no check on record, so its row had no green tick. Check its files once,
    /// offline and without loading it, so it shows the same as the others.
    private func checkUnchecked(repo: URL, exe: String, env: [String: String]) async {
        guard environmentReady, !phase.isBusy else { return }
        let keys = items.filter { $0.state == "installed" && $0.check == nil && !autoChecked.contains($0.key) }.map(\.key)
        guard !keys.isEmpty else { return }
        autoChecked.formUnion(keys)
        var args = ["-I", Self.script(repo), "verify", "--json", "--offline"]
        keys.forEach { args += ["--model", $0] }
        _ = await Shell.run(exe, args, cwd: repo, environment: env, timeout: 60)
        let again = await Shell.run(exe, ["-I", Self.script(repo), "status", "--json", "--hub", Services.hubURL.absoluteString],
                                    cwd: repo, environment: env, timeout: 20)
        if let fresh = VoiceStatus.parse(again.output) { status = fresh }
    }

    /// Every model the voices need (one set: English, Japanese and speech recognition).
    var items: [VoiceItem] { status?.items ?? [] }

    func rowState(_ item: VoiceItem) -> VoiceRowState {
        VoiceRowState.of(item, progress: progress[item.key], checking: phase == .checking, lastCheck: lastCheck[item.key])
    }

    var isReady: Bool {
        !items.isEmpty && environmentReady && items.allSatisfy { rowState($0).isReady }
    }

    /// Bytes still to fetch.
    var downloadBytes: Int64 {
        items.filter { !rowState($0).isReady }.reduce(0) { $0 + max(0, $1.bytesTotal - $1.bytesDone) }
    }

    // MARK: Doing

    /// Set up the environment if needed, then download (or resume, or repair) every model,
    /// or only `keys`. Restarts the voice server when anything changed.
    func install(keys: [String]? = nil, repo: URL?, restartVoice: @escaping () async -> Void) async {
        guard let repo else { phase = .failed("Couldn't find the Nefarith folder."); return }
        cancelled = false
        lastCheck = [:]
        let env = await Shell.loginEnvironment()
        guard await prepareEnvironment(repo: repo, env: env) else { return }
        let before = items.map(\.state)

        phase = .downloading
        progress = [:]
        var args = ["-I", Self.script(repo), "download", "--json"]
        keys?.forEach { args += ["--model", $0] }
        let outcome = await runCLI(args, repo: repo, env: env)
        current = nil
        if cancelled { phase = .idle; await refresh(repo: repo); return }
        await refresh(repo: repo)
        progress = [:]
        if items.map(\.state) != before { await restartVoice() }

        if let (ok, results) = outcome {
            for r in results where !r.ok { lastCheck[r.key] = r }
            phase = ok ? .done : .failed(results.first { !$0.ok }?.reason ?? "Some voice files didn't download.")
        } else {
            phase = .failed("The download stopped with an error. The voice-install log has the details.")
        }
    }

    /// Check every file and load each model once (verify --load).
    func check(repo: URL?) async {
        guard let repo, environmentReady else { return }
        cancelled = false
        phase = .checking
        let env = await Shell.loginEnvironment()
        let outcome = await runCLI(["-I", Self.script(repo), "verify", "--json", "--load"], repo: repo, env: env)
        if cancelled { phase = .idle; return }
        lastCheck = Dictionary((outcome?.items ?? []).map { ($0.key, $0) }, uniquingKeysWith: { $1 })
        await refresh(repo: repo)
        if let outcome {
            phase = outcome.ok ? .done : .failed(outcome.items.first { !$0.ok }.map { "\(title(of: $0.key)): \($0.reason ?? "check failed")" } ?? "A check failed.")
        } else {
            phase = .failed("The check stopped with an error. The voice-install log has the details.")
        }
    }

    func cancel() {
        cancelled = true
        process?.stop()
    }

    func title(of key: String) -> String {
        status?.items.first { $0.key == key }?.title ?? key
    }

    // MARK: Steps

    private func prepareEnvironment(repo: URL, env: [String: String]) async -> Bool {
        let venv = repo.appending(path: "tmp/kokoro/venv")
        let python = Self.python(repo)
        try? FileManager.default.createDirectory(at: repo.appending(path: "tmp/kokoro"), withIntermediateDirectories: true)

        if !FileManager.default.isExecutableFile(atPath: python.path) {
            phase = .creatingEnvironment
            // 3.11 first: it's what the locked package versions were made with.
            var system: String?
            for c in ["python3.11", "python3.12", "python3.13"] where system == nil { system = await Shell.which(c) }
            guard let system else { phase = .failed("Python 3.11 or later isn't installed. In Terminal: brew install python@3.11"); return false }
            guard await step(system, ["-m", "venv", venv.path], repo: repo, env: env) else { return false }
        }

        // Exact package versions (requirements.lock), so a new install sounds the same.
        // Skipped when this venv already has the current lock.
        let lock = repo.appending(path: "services/voice/requirements.lock")
        let stamp = venv.appending(path: "nefarith-requirements.lock")
        if (try? Data(contentsOf: lock)) != (try? Data(contentsOf: stamp)) {
            phase = .installingPackages("Getting ready…")
            guard await step(python.path, ["-m", "pip", "install", "-U", "pip"], repo: repo, env: env) else { return false }
            guard await step(python.path, ["-m", "pip", "install", "-r", lock.path], repo: repo, env: env, parse: Self.pipStatus) else { return false }
            try? FileManager.default.removeItem(at: stamp)
            try? FileManager.default.copyItem(at: lock, to: stamp)
        }
        environmentReady = true
        return !cancelled
    }

    /// Run the CLI, following its JSON lines. Returns the final result, or nil if it failed to run.
    private func runCLI(_ args: [String], repo: URL, env: [String: String]) async -> (ok: Bool, items: [VoiceCheckResult])? {
        let python = Self.python(repo).path
        let box = ResultBox()
        let p = ManagedProcess(name: "voice-install", executable: python, arguments: args, cwd: repo, environment: env) { [weak self] line in
            guard let event = VoiceCLIEvent.parse(line) else { return }
            switch event {
            case .progress(let progress):
                Task { @MainActor in
                    self?.progress[progress.key] = progress
                    if progress.isActive { self?.current = progress.key }
                }
            case .result(let ok, let items):
                box.set((ok, items))
            }
        }
        process = p
        do {
            try p.start { _ in }
        } catch {
            process = nil
            return nil
        }
        let status = await p.waitUntilExit()
        process = nil
        // Let queued progress updates land before the caller reads state.
        await Task.yield()
        let result = box.get()
        if result == nil && status != 0 { return nil }
        return result
    }

    private func step(_ exe: String, _ args: [String], repo: URL, env: [String: String], parse: (@Sendable (String) -> String?)? = nil) async -> Bool {
        let p = ManagedProcess(name: "voice-install", executable: exe, arguments: args, cwd: repo, environment: env) { [weak self] line in
            guard let status = parse?(line) else { return }
            Task { @MainActor in self?.phase = .installingPackages(status) }
        }
        process = p
        do {
            try p.start { _ in }
        } catch {
            phase = .failed("Couldn't run \(URL(fileURLWithPath: exe).lastPathComponent): \(error.localizedDescription)")
            return false
        }
        let status = await p.waitUntilExit()
        process = nil
        if cancelled { phase = .idle; return false }
        if status != 0 {
            phase = .failed("Setting up voices stopped with an error. The voice-install log has the details.")
            return false
        }
        return true
    }

    /// pip's lines, shortened to something worth showing.
    nonisolated static func pipStatus(_ line: String) -> String? {
        if line.hasPrefix("Collecting ") {
            let pkg = line.dropFirst("Collecting ".count).split(separator: " ").first.map(String.init) ?? ""
            return "Getting \(pkg.split(whereSeparator: { "<>=[;".contains($0) }).first ?? "")"
        }
        if line.hasPrefix("Installing collected packages") { return "Installing packages…" }
        if line.hasPrefix("Successfully installed") { return "Packages installed" }
        return nil
    }
}

/// The CLI's final result, written from the output reader's thread.
private final class ResultBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: (ok: Bool, items: [VoiceCheckResult])?
    func set(_ v: (ok: Bool, items: [VoiceCheckResult])) { lock.lock(); value = v; lock.unlock() }
    func get() -> (ok: Bool, items: [VoiceCheckResult])? { lock.lock(); defer { lock.unlock() }; return value }
}
