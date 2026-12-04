import Foundation
import Observation

/// The local speech models, as the voice server (`services/voice/serve.py`) loads them.
/// Weights live in `tmp/kokoro/hf-home/hub`, which is gitignored.
enum VoiceModel: String, CaseIterable, Identifiable, Sendable {
    case kokoro, qwenTTS, qwenASR

    var id: String { rawValue }

    var repoID: String {
        switch self {
        case .kokoro: "mlx-community/Kokoro-82M-bf16"
        case .qwenTTS: "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-6bit"
        case .qwenASR: "mlx-community/Qwen3-ASR-0.6B-8bit"
        }
    }

    var title: String {
        switch self {
        case .kokoro: "Kokoro voices"
        case .qwenTTS: "Expressive voices (Qwen3-TTS)"
        case .qwenASR: "Speech recognition (Qwen3-ASR)"
        }
    }

    var role: String {
        switch self {
        case .kokoro: "Each companion's preset voice in English and Japanese. Always installed as the fallback."
        case .qwenTTS: "Voices designed from each companion's description, with moods."
        case .qwenASR: "Turns what you say into text, on this Mac."
        }
    }

    /// Approximate download, for the progress bar and disk estimate.
    var approxBytes: Int64 {
        switch self {
        case .kokoro: 340_000_000
        case .qwenTTS: 2_500_000_000
        case .qwenASR: 970_000_000
        }
    }

    func cacheFolder(_ repo: URL) -> URL {
        let name = "models--" + repoID.replacingOccurrences(of: "/", with: "--")
        return repo.appending(path: "tmp/kokoro/hf-home/hub/\(name)")
    }
}

/// Installs the voice environment and pulls the chosen models with visible progress.
/// pip has no byte progress, so that phase shows its current step; weights show bytes.
/// Nothing here ever deletes weights.
@MainActor
@Observable
final class VoiceInstaller {
    enum Phase: Equatable {
        case idle
        case creatingEnvironment
        case installingPackages(String)
        case dictionary
        case downloading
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
    private(set) var installed: [VoiceModel: Bool] = [:]
    private(set) var bytes: [VoiceModel: Int64] = [:]
    private(set) var environmentReady = false
    private var current: ManagedProcess?
    private var cancelled = false

    func refresh(repo: URL?) {
        guard let repo else { return }
        environmentReady = FileManager.default.isExecutableFile(atPath: repo.appending(path: "tmp/kokoro/venv/bin/python").path)
        for m in VoiceModel.allCases {
            let size = Self.folderSize(m.cacheFolder(repo))
            bytes[m] = size
            installed[m] = Self.isComplete(m, repo: repo, size: size)
        }
    }

    func isInstalled(_ m: VoiceModel) -> Bool { installed[m] ?? false }

    func progress(_ m: VoiceModel) -> Double {
        if isInstalled(m) { return 1 }
        return min(0.99, Double(bytes[m] ?? 0) / Double(m.approxBytes))
    }

    func missing(for pack: VoicePack) -> [VoiceModel] { pack.models.filter { !isInstalled($0) } }

    func downloadBytes(for pack: VoicePack) -> Int64 {
        missing(for: pack).reduce(0) { $0 + max(0, $1.approxBytes - (bytes[$1] ?? 0)) }
    }

    /// Set up the venv if needed, then start the voice server, which downloads whatever
    /// the pack needs on first load. `startVoice` is the supervisor's start.
    func install(pack: VoicePack, repo: URL?, startVoice: @escaping () async -> Void) async {
        guard let repo else { phase = .failed("Couldn't find the Nefarith folder."); return }
        cancelled = false
        let env = await Shell.loginEnvironment()
        let venv = repo.appending(path: "tmp/kokoro/venv")
        let python = venv.appending(path: "bin/python")
        try? FileManager.default.createDirectory(at: repo.appending(path: "tmp/kokoro"), withIntermediateDirectories: true)

        if !FileManager.default.isExecutableFile(atPath: python.path) {
            phase = .creatingEnvironment
            var system: String?
            for c in ["python3.13", "python3.12", "python3.11"] { if system == nil { system = await Shell.which(c) } }
            guard let system else { phase = .failed("Python 3.11 or later isn't installed. In Terminal: brew install python@3.11"); return }
            guard await step(system, ["-m", "venv", venv.path], repo: repo, env: env) else { return }
        }

        phase = .installingPackages("Getting ready…")
        guard await step(python.path, ["-m", "pip", "install", "-U", "pip"], repo: repo, env: env) else { return }
        guard await step(python.path, ["-m", "pip", "install", "-r", "services/voice/requirements.txt"], repo: repo, env: env, parse: Self.pipStatus) else { return }

        let hasDict = await Shell.run(python.path, ["-c", "import unidic,os,sys; sys.exit(0 if os.path.exists(os.path.join(unidic.DICDIR,'mecabrc')) else 1)"], cwd: repo, environment: env, timeout: 30)
        if !hasDict.ok {
            phase = .dictionary
            guard await step(python.path, ["-m", "unidic", "download"], repo: repo, env: env) else { return }
        }
        environmentReady = true
        if cancelled { phase = .idle; return }

        phase = .downloading
        await startVoice()
        // Watch the cache grow until each model in the pack is complete.
        while !cancelled {
            refresh(repo: repo)
            if missing(for: pack).isEmpty { phase = .done; return }
            try? await Task.sleep(for: .seconds(1))
        }
        phase = .idle
    }

    func cancel() {
        cancelled = true
        current?.stop()
    }

    private func step(_ exe: String, _ args: [String], repo: URL, env: [String: String], parse: (@Sendable (String) -> String?)? = nil) async -> Bool {
        let p = ManagedProcess(name: "voice-install", executable: exe, arguments: args, cwd: repo, environment: env) { [weak self] line in
            guard let status = parse?(line) else { return }
            Task { @MainActor in self?.phase = .installingPackages(status) }
        }
        current = p
        do {
            try p.start { _ in }
        } catch {
            phase = .failed("Couldn't run \(URL(fileURLWithPath: exe).lastPathComponent): \(error.localizedDescription)")
            return false
        }
        let status = await p.waitUntilExit()
        current = nil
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

    /// Bytes on disk for one model: finished files (snapshots are symlinks into a blob store,
    /// which may itself link elsewhere, so each is resolved) plus blobs still downloading.
    nonisolated static func folderSize(_ url: URL) -> Int64 {
        let fm = FileManager.default
        var total: Int64 = 0
        var seen = Set<String>()
        if let e = fm.enumerator(at: url.appending(path: "snapshots"), includingPropertiesForKeys: nil) {
            for case let file as URL in e {
                let real = file.resolvingSymlinksInPath()
                guard seen.insert(real.path).inserted,
                      let attrs = try? fm.attributesOfItem(atPath: real.path),
                      attrs[.type] as? FileAttributeType == .typeRegular else { continue }
                total += (attrs[.size] as? Int64) ?? 0
            }
        }
        if let blobs = try? fm.contentsOfDirectory(at: url.appending(path: "blobs"), includingPropertiesForKeys: [.fileSizeKey]) {
            for blob in blobs where blob.lastPathComponent.hasSuffix(".incomplete") {
                total += Int64((try? blob.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
            }
        }
        return total
    }

    /// Downloaded and not mid-transfer: a snapshot exists and no `.incomplete` blobs remain.
    nonisolated static func isComplete(_ m: VoiceModel, repo: URL, size: Int64) -> Bool {
        let folder = m.cacheFolder(repo)
        let fm = FileManager.default
        guard let snaps = try? fm.contentsOfDirectory(atPath: folder.appending(path: "snapshots").path), !snaps.isEmpty else { return false }
        if let blobs = try? fm.contentsOfDirectory(atPath: folder.appending(path: "blobs").path),
           blobs.contains(where: { $0.hasSuffix(".incomplete") }) { return false }
        return size > m.approxBytes / 3
    }
}
