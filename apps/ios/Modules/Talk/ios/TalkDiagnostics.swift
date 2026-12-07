import Foundation
import TalkCore

/// A small log file of what the voice engine and the Action button did, for checking a real
/// iPhone afterwards: `xcrun devicectl device copy from --device <id> --domain-type appDataContainer
/// --domain-identifier com.nefarith.ios --source Library/Caches/nef-talk.log --destination talk.log`.
/// It keeps the last ~256 KB and holds no audio, tokens or message text.
enum TalkDiagnostics {
    private static let queue = DispatchQueue(label: "nef.talk.log")
    private static let file: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("nef-talk.log")
    private static let stamp: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    /// Sends TalkCore's own lines here too. Called once when the engine starts.
    static func install() {
        TalkLog.write = { line in TalkDiagnostics.log(line) }
    }

    static func log(_ line: String) {
        NSLog("[nef] %@", line)
        let text = "\(stamp.string(from: Date())) \(line)\n"
        queue.async {
            guard let data = text.data(using: .utf8) else { return }
            if let handle = try? FileHandle(forWritingTo: file) {
                defer { try? handle.close() }
                let size = (try? handle.seekToEnd()) ?? 0
                if size > 256_000 {
                    try? handle.truncate(atOffset: 0)
                }
                try? handle.write(contentsOf: data)
            } else {
                try? data.write(to: file)
            }
        }
    }
}
