import Foundation

/// A long-running child (the hub, the voice server, an installer step). Output goes to a
/// log file under ~/Library/Logs/Nefarith and, line by line, to an optional callback.
final class ManagedProcess: @unchecked Sendable {
    let name: String
    private let process = Process()
    private let lock = NSLock()
    private var buffer = Data()
    private let log: LogFile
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
        log = LogFile(directory: Self.logsDirectory, name: name)
    }

    var isRunning: Bool { process.isRunning }
    var pid: Int32 { process.processIdentifier }
    let started = Date()

    /// How it ended, for its log: "exit 1", or "signal 9" when something killed it.
    var exitDescription: String {
        guard !process.isRunning else { return "running" }
        let status = process.terminationStatus
        return process.terminationReason == .uncaughtSignal ? "signal \(status)" : "exit \(status)"
    }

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
            self.log.write(data)
            self.split(data)
        }
        process.terminationHandler = { p in
            pipe.fileHandleForReading.readabilityHandler = nil
            onExit(p.terminationStatus)
        }
        let stamp = "\n--- \(Date().formatted(.iso8601)) start \(name) ---\n"
        log.write(Data(stamp.utf8))
        // No umask here: the hub keeps its data folder 0700 and its database 0600 itself (apps/hub/file-modes.ts),
        // and the voice server its token 0600, while files the owner asked for keep their usual modes.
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
        log.write(Data("[app] \(line)\n".utf8))
    }
}

/// One process's log file under ~/Library/Logs/Nefarith. Before each write it checks that the file it holds open is
/// still the one at its path: a log moved away (the folder dragged to the Trash), deleted or replaced is opened
/// again at its path, so the next line lands where the owner looks, not in a file nobody can see.
final class LogFile: @unchecked Sendable {
    let url: URL
    private let directory: URL
    private let lock = NSLock()
    private var handle: FileHandle?
    /// Logs already looked at this launch: a process started again (a restart) keeps writing to its log.
    nonisolated(unsafe) private static var seen = Set<String>()
    private static let seenLock = NSLock()

    init(directory: URL, name: String) {
        self.directory = directory
        url = directory.appending(path: "\(name).log")
        Self.seenLock.lock()
        let first = Self.seen.insert(url.path).inserted
        Self.seenLock.unlock()
        handle = open(trim: first)
    }

    func write(_ data: Data) {
        lock.lock()
        defer { lock.unlock() }
        if let current = handle, !Self.isSameFile(current.fileDescriptor, url.path) {
            try? current.close()
            handle = nil
        }
        if handle == nil { handle = open(trim: false) }
        // `try write(contentsOf:)` throws where `write(_:)` would raise: a full disk mustn't take the app down.
        try? handle?.write(contentsOf: data)
    }

    /// Is the open file `fd` the one at `path` now? False when the path is gone or names another file, or the
    /// open file was unlinked.
    static func isSameFile(_ fd: Int32, _ path: String) -> Bool {
        var open = stat(), named = stat()
        guard fstat(fd, &open) == 0, open.st_nlink > 0, stat(path, &named) == 0 else { return false }
        return open.st_dev == named.st_dev && open.st_ino == named.st_ino
    }

    private func open(trim: Bool) -> FileHandle? {
        let fm = FileManager.default
        try? fm.createDirectory(at: directory, withIntermediateDirectories: true)
        // Keep logs small: past 5 MB, the first time this launch, it becomes <name>.1.log (the one before goes)
        // and a fresh one starts, so what led up to a crash is still there to read.
        if trim, let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 5_000_000 {
            let older = url.deletingPathExtension().appendingPathExtension("1.log")
            try? fm.removeItem(at: older)
            try? fm.moveItem(at: url, to: older)
        }
        if !fm.fileExists(atPath: url.path) {
            fm.createFile(atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        // A log can quote what was said: the owner's only.
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        let handle = try? FileHandle(forWritingTo: url)
        _ = try? handle?.seekToEnd()
        return handle
    }
}
