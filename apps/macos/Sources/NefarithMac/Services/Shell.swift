import Foundation

/// Running tools the way the owner's Terminal would. An app opened from Finder gets a bare
/// PATH and none of the shell's exports (Node from a version manager, a gateway's
/// ANTHROPIC_BASE_URL), so the environment comes from one login-shell read, cached.
enum Shell {
    struct Result: Sendable {
        var status: Int32
        var output: String
        var ok: Bool { status == 0 }
    }

    /// The owner's login-shell environment, read once.
    static func loginEnvironment() async -> [String: String] {
        if let cached = await Cache.shared.environment { return cached }
        let marker = "__NEFARITH_ENV__"
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        // -i -l: the same files Terminal reads, so exports in .zshrc count too.
        let result = await run(shell, ["-ilc", "printf '\(marker)'; env -0"], environment: ProcessInfo.processInfo.environment, timeout: 8)
        var env = ProcessInfo.processInfo.environment
        if let range = result.output.range(of: marker) {
            for entry in result.output[range.upperBound...].split(separator: "\0") {
                guard let eq = entry.firstIndex(of: "=") else { continue }
                env[String(entry[..<eq])] = String(entry[entry.index(after: eq)...])
            }
        }
        await Cache.shared.set(env)
        return env
    }

    /// The absolute path of a tool on the owner's PATH, or nil.
    static func which(_ tool: String) async -> String? {
        let env = await loginEnvironment()
        for dir in (env["PATH"] ?? "").split(separator: ":") {
            let path = "\(dir)/\(tool)"
            if FileManager.default.isExecutableFile(atPath: path) { return path }
        }
        return nil
    }

    /// Run a program to completion and collect stdout and stderr together.
    static func run(
        _ executable: String,
        _ arguments: [String],
        cwd: URL? = nil,
        environment: [String: String]? = nil,
        timeout: TimeInterval = 30
    ) async -> Result {
        await withCheckedContinuation { continuation in
            let process = Process()
            process.executableURL = URL(fileURLWithPath: executable)
            process.arguments = arguments
            if let cwd { process.currentDirectoryURL = cwd }
            if let environment { process.environment = environment }
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            process.standardInput = FileHandle.nullDevice
            let collector = OutputCollector()
            pipe.fileHandleForReading.readabilityHandler = { handle in
                let data = handle.availableData
                if !data.isEmpty { collector.append(data) }
            }
            process.terminationHandler = { p in
                pipe.fileHandleForReading.readabilityHandler = nil
                collector.append(pipe.fileHandleForReading.readDataToEndOfFile())
                continuation.resume(returning: Result(status: p.terminationStatus, output: collector.string))
            }
            do {
                try process.run()
            } catch {
                continuation.resume(returning: Result(status: -1, output: error.localizedDescription))
                return
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                if process.isRunning { process.terminate() }
            }
        }
    }

    private actor Cache {
        static let shared = Cache()
        var environment: [String: String]?
        func set(_ env: [String: String]) { environment = env }
    }
}

/// Thread-safe byte buffer for process output.
final class OutputCollector: @unchecked Sendable {
    private var data = Data()
    private let lock = NSLock()
    func append(_ chunk: Data) { lock.lock(); data.append(chunk); lock.unlock() }
    var string: String { lock.lock(); defer { lock.unlock() }; return String(decoding: data, as: UTF8.self) }
}

/// Where the Nefarith checkout is: the folder the owner picked in Settings, else the checkout the
/// app is inside (apps/macos/build/Nefarith.app, or `swift run`), else the one it found there last
/// time (kept in preferences, so a copy moved to /Applications still finds it). Nothing about the
/// owner's folders is written into the app itself.
enum Repo {
    static let foundKey = "repo.lastFound"

    @MainActor
    static func root(_ prefs: Preferences, defaults: UserDefaults = .standard) -> URL? {
        if let url = checkout(at: prefs.repoPath) { return url }
        var dir = Bundle.main.bundleURL.deletingLastPathComponent()
        for _ in 0..<8 {
            if isCheckout(dir) {
                if defaults.string(forKey: foundKey) != dir.path { defaults.set(dir.path, forKey: foundKey) }
                return dir
            }
            let up = dir.deletingLastPathComponent()
            if up == dir { break }
            dir = up
        }
        return checkout(at: defaults.string(forKey: foundKey) ?? "")
    }

    private static func checkout(at path: String) -> URL? {
        guard !path.isEmpty else { return nil }
        let url = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
        return isCheckout(url) ? url : nil
    }

    static func isCheckout(_ url: URL) -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: url.appending(path: "apps/hub/index.ts").path)
            && fm.fileExists(atPath: url.appending(path: "package.json").path)
    }
}
