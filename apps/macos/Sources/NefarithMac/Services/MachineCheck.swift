import Foundation
import Observation

/// One line in the machine check.
struct CheckItem: Identifiable, Sendable, Equatable {
    enum Status: Sendable, Equatable { case checking, ok, warning, failed }

    enum Fix: Sendable, Equatable {
        /// Run a command in the repo (shown to the owner before it runs).
        case command(label: String, executable: String, arguments: [String])
        case link(label: String, url: URL)
        /// Explain what to type; nothing we can safely run for them.
        case hint(String)
    }

    let id: String
    var title: String
    var detail: String
    var status: Status
    var fix: Fix?
    /// A failed blocking item keeps Continue disabled.
    var blocking: Bool
}

/// Hardware and tools Nefarith relies on. Pure parsing lives in `MachineFacts` so it can
/// be tested without a Mac in a particular state.
@MainActor
@Observable
final class MachineCheck {
    private(set) var items: [CheckItem] = []
    private(set) var running = false
    private(set) var fixing: String?

    var canContinue: Bool { !running && !items.contains { $0.blocking && $0.status == .failed } }

    func run(repo: URL?) async {
        running = true
        defer { running = false }
        items = Self.placeholders
        let facts = await MachineFacts.gather(repo: repo)
        items = MachineFacts.evaluate(facts, repo: repo)
    }

    /// Run a fix command, then check again.
    func apply(_ item: CheckItem, repo: URL?) async -> String? {
        guard case let .command(_, executable, arguments) = item.fix, let repo else { return nil }
        fixing = item.id
        defer { fixing = nil }
        let env = await Shell.loginEnvironment()
        let resolved = executable.hasPrefix("/") ? executable : await Shell.which(executable)
        guard let resolved else { return "Couldn't find \(executable) on your PATH." }
        let result = await Shell.run(resolved, arguments, cwd: repo, environment: env, timeout: 900)
        await run(repo: repo)
        return result.ok ? nil : String(result.output.suffix(600))
    }

    private static let placeholders: [CheckItem] = [
        ("chip", "Apple silicon"), ("memory", "Memory"), ("disk", "Free space"),
        ("node", "Node.js"), ("deps", "App packages"), ("theatre", "Stage and chat"),
        ("python", "Python"),
    ].map { CheckItem(id: $0.0, title: $0.1, detail: "Checking…", status: .checking, fix: nil, blocking: false) }
}

struct MachineFacts: Sendable {
    var appleSilicon: Bool
    var chipName: String
    var memoryBytes: UInt64
    var freeBytes: Int64
    var nodeVersion: String?
    var depsInstalled: Bool
    var theatreBuilt: Bool
    var pythonVersion: String?

    static func gather(repo: URL?) async -> MachineFacts {
        let fm = FileManager.default
        var free: Int64 = 0
        if let values = try? (repo ?? fm.homeDirectoryForCurrentUser).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]) {
            free = values.volumeAvailableCapacityForImportantUsage ?? 0
        }
        let env = await Shell.loginEnvironment()
        var node: String?
        if let path = await Shell.which("node") {
            let r = await Shell.run(path, ["-v"], environment: env, timeout: 5)
            if r.ok { node = r.output.trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        var python: String?
        for candidate in ["python3.13", "python3.12", "python3.11", "python3"] {
            guard let path = await Shell.which(candidate) else { continue }
            let r = await Shell.run(path, ["--version"], environment: env, timeout: 5)
            if r.ok, let v = parseVersion(r.output), v >= [3, 11] {
                python = r.output.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "Python ", with: "")
                break
            }
        }
        #if arch(arm64)
        let arm = true
        #else
        let arm = false
        #endif
        return MachineFacts(
            appleSilicon: arm,
            chipName: sysctlString("machdep.cpu.brand_string") ?? (arm ? "Apple silicon" : "Intel"),
            memoryBytes: ProcessInfo.processInfo.physicalMemory,
            freeBytes: free,
            nodeVersion: node,
            depsInstalled: repo.map { fm.fileExists(atPath: $0.appending(path: "node_modules/tsx/dist/cli.mjs").path) } ?? false,
            theatreBuilt: repo.map { fm.fileExists(atPath: $0.appending(path: "dist/web/index.html").path) } ?? false,
            pythonVersion: python
        )
    }

    static func evaluate(_ f: MachineFacts, repo: URL?) -> [CheckItem] {
        let gb = 1_073_741_824.0
        let ram = Double(f.memoryBytes) / gb
        let free = Double(f.freeBytes) / gb
        var items: [CheckItem] = []

        items.append(CheckItem(
            id: "chip", title: "Apple silicon",
            detail: f.appleSilicon ? f.chipName : "Local voices need Apple silicon. You can still use cloud voices.",
            status: f.appleSilicon ? .ok : .warning, fix: nil, blocking: false))

        items.append(CheckItem(
            id: "memory", title: "Memory",
            detail: ram >= 16 ? "\(Int(ram.rounded())) GB" : "\(Int(ram.rounded())) GB. Local voices run best with 16 GB or more.",
            status: ram >= 16 ? .ok : .warning, fix: nil, blocking: false))

        items.append(CheckItem(
            id: "disk", title: "Free space",
            detail: free >= 8 ? String(format: "%.0f GB free", free) : String(format: "%.1f GB free. Voices need about 6 GB with room to spare.", free),
            status: free >= 8 ? .ok : (free >= 3 ? .warning : .failed),
            fix: free < 8 ? .link(label: "Manage Storage…", url: URL(string: "x-apple.systempreferences:com.apple.settings.Storage")!) : nil,
            blocking: false))

        let nodeOK = f.nodeVersion.flatMap(parseVersion).map { $0 >= [24] } ?? false
        items.append(CheckItem(
            id: "node", title: "Node.js",
            detail: nodeOK ? f.nodeVersion! : (f.nodeVersion.map { "\($0) is too old. The hub needs Node 24 or later." } ?? "Not found. The hub needs Node 24 or later."),
            status: nodeOK ? .ok : .failed,
            fix: nodeOK ? nil : .link(label: "Get Node.js", url: URL(string: "https://nodejs.org/en/download")!),
            blocking: true))

        items.append(CheckItem(
            id: "deps", title: "App packages",
            detail: f.depsInstalled ? "Installed" : "Not installed yet.",
            status: f.depsInstalled ? .ok : .failed,
            fix: f.depsInstalled || !nodeOK ? nil : .command(label: "Install", executable: "npm", arguments: ["install"]),
            blocking: true))

        items.append(CheckItem(
            id: "theatre", title: "Stage and chat",
            detail: f.theatreBuilt ? "Built" : "Needs building once.",
            status: f.theatreBuilt ? .ok : .warning,
            fix: f.theatreBuilt || !f.depsInstalled ? nil : .command(label: "Build", executable: "npm", arguments: ["run", "build"]),
            blocking: false))

        items.append(CheckItem(
            id: "python", title: "Python",
            detail: f.pythonVersion ?? "Python 3.11 or later is needed for local voices.",
            status: f.pythonVersion != nil ? .ok : .warning,
            fix: f.pythonVersion != nil ? nil : .hint("In Terminal: brew install python@3.11"),
            blocking: false))

        if repo == nil {
            items.insert(CheckItem(
                id: "repo", title: "Nefarith folder",
                detail: "Couldn't find the Nefarith folder. Choose it in Settings → General.",
                status: .failed, fix: nil, blocking: true), at: 0)
        }
        return items
    }

    /// "v24.1.0" → [24, 1, 0]; "Python 3.11.9" → [3, 11, 9].
    static func parseVersion(_ text: String) -> [Int]? {
        let digits = text.split(whereSeparator: { !$0.isNumber && $0 != "." })
            .first { $0.contains(".") || $0.allSatisfy(\.isNumber) }
        guard let digits else { return nil }
        let parts = digits.split(separator: ".").compactMap { Int($0) }
        return parts.isEmpty ? nil : parts
    }

    private static func sysctlString(_ name: String) -> String? {
        var size = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &buffer, &size, nil, 0) == 0 else { return nil }
        return String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }
}

extension Array where Element == Int {
    /// Lexicographic version compare: [24, 1] >= [24].
    static func >= (lhs: [Int], rhs: [Int]) -> Bool {
        for i in 0..<Swift.max(lhs.count, rhs.count) {
            let a = i < lhs.count ? lhs[i] : 0
            let b = i < rhs.count ? rhs[i] : 0
            if a != b { return a > b }
        }
        return true
    }
}
