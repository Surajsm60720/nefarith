import Foundation

/// A long-running child (the hub, the voice server, an installer step). Output goes to a
/// log file under ~/Library/Logs/Nefarith and, line by line, to an optional callback.
final class ManagedProcess: @unchecked Sendable {
    let name: String
    private let process = Process()
    private let lock = NSLock()
    private var buffer = Data()
    private let log: FileHandle?
    private let onLine: (@Sendable (String) -> Void)?

    init(
        name: String,
        executable: String,
        arguments: [String],
        cwd: URL,
        environment: [String: String],
        onLine: (@Sendable (String) -> Void)? = nil
    ) {
        self.name = name
        self.onLine = onLine
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.currentDirectoryURL = cwd
        process.environment = environment
        process.standardInput = FileHandle.nullDevice
        log = Self.openLog(name)
    }

    var isRunning: Bool { process.isRunning }
    var pid: Int32 { process.processIdentifier }

    static var logsDirectory: URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/Nefarith")
    }

    func start(onExit: @escaping @Sendable (Int32) -> Void) throws {
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self, !data.isEmpty else { return }
            self.log?.write(data)
            self.split(data)
        }
        process.terminationHandler = { p in
            pipe.fileHandleForReading.readabilityHandler = nil
            onExit(p.terminationStatus)
        }
        let stamp = "\n--- \(Date().formatted(.iso8601)) start \(name) ---\n"
        log?.write(Data(stamp.utf8))
        // The child starts with umask 077, so what the hub and the voice server write (the database,
        // saved speech, model caches) is the owner's alone. Set only around the spawn, which copies it.
        let previous = umask(0o077)
        defer { umask(previous) }
        try process.run()
    }

    /// Wait until it has finished, for installer steps.
    func waitUntilExit() async -> Int32 {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async { [process] in
                process.waitUntilExit()
                continuation.resume(returning: process.terminationStatus)
            }
        }
    }

    /// SIGTERM, then SIGKILL if it hasn't gone after a grace period.
    func stop(grace: TimeInterval = 4) {
        guard process.isRunning else { return }
        process.terminate()
        let pid = process.processIdentifier
        DispatchQueue.global().asyncAfter(deadline: .now() + grace) { [process] in
            if process.isRunning { kill(pid, SIGKILL) }
        }
    }

    private func split(_ data: Data) {
        guard let onLine else { return }
        lock.lock()
        buffer.append(data)
        var lines: [String] = []
        // pip and the voice server redraw progress with \r; treat it as a line end too.
        while let idx = buffer.firstIndex(where: { $0 == 0x0A || $0 == 0x0D }) {
            let line = String(decoding: buffer[buffer.startIndex..<idx], as: UTF8.self)
            buffer.removeSubrange(buffer.startIndex...idx)
            if !line.trimmingCharacters(in: .whitespaces).isEmpty { lines.append(line) }
        }
        lock.unlock()
        lines.forEach(onLine)
    }

    /// One line of the app's own in this process's log (e.g. how it was started).
    func note(_ line: String) {
        lock.lock()
        defer { lock.unlock() }
        log?.write(Data("[app] \(line)\n".utf8))
    }

    private static func openLog(_ name: String) -> FileHandle? {
        let dir = logsDirectory
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appending(path: "\(name).log")
        // Keep logs small: start fresh past 5 MB.
        if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 5_000_000 {
            try? FileManager.default.removeItem(at: url)
        }
        if !FileManager.default.fileExists(atPath: url.path) {
            FileManager.default.createFile(atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        // A log can quote what was said: the owner's only.
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        let handle = try? FileHandle(forWritingTo: url)
        _ = try? handle?.seekToEnd()
        return handle
    }
}
