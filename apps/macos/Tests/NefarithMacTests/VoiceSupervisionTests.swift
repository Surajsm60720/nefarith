import Foundation
import Testing
@testable import NefarithMac

/// The hub and voice server started again after they stop on their own, their logs reopened when
/// moved away, and what Settings › Voice says about each companion's pitch.
struct VoiceSupervisionTests {
    @Test func restartsBackOffAndGiveUpAfterTheCap() {
        var policy = RestartPolicy()
        let start = Date(timeIntervalSince1970: 1_000_000)
        let waits = (0..<5).map { policy.next(at: start.addingTimeInterval(Double($0))) }
        #expect(waits == [1, 3, 10, 30, 60])
        #expect(policy.attempts == 5)
        // A sixth stop within ten minutes: not started again.
        #expect(policy.next(at: start.addingTimeInterval(10)) == nil)
        // Ten minutes after the first ones, it gets its full set again.
        #expect(policy.next(at: start.addingTimeInterval(700)) == 1)
        policy.reset()
        #expect(policy.attempts == 0)
    }

    @Test func aLogMovedAwayOrDeletedIsOpenedAgainAtItsPath() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "nef-logs-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let log = LogFile(directory: dir, name: "voice")
        log.write(Data("one\n".utf8))
        // The owner drags the whole folder to the Trash.
        let moved = dir.deletingLastPathComponent().appending(path: "\(dir.lastPathComponent)-trashed")
        defer { try? FileManager.default.removeItem(at: moved) }
        try FileManager.default.moveItem(at: dir, to: moved)
        log.write(Data("two\n".utf8))
        #expect(try String(contentsOf: moved.appending(path: "voice.log"), encoding: .utf8) == "one\n")
        #expect(try String(contentsOf: log.url, encoding: .utf8) == "two\n")
        // Deleted outright.
        try FileManager.default.removeItem(at: log.url)
        log.write(Data("three\n".utf8))
        #expect(try String(contentsOf: log.url, encoding: .utf8) == "three\n")
        let mode = try FileManager.default.attributesOfItem(atPath: log.url.path)[.posixPermissions] as? Int
        #expect(mode == 0o600)
    }

    @Test func aBigLogIsKeptAsTheOneBeforeOnceALaunchNotOnEveryRestart() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appending(path: "nef-logs-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: dir) }
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appending(path: "hub.log")
        try Data(repeating: 65, count: 5_000_001).write(to: url)
        let first = LogFile(directory: dir, name: "hub")
        first.write(Data("fresh\n".utf8))
        #expect(try String(contentsOf: url, encoding: .utf8) == "fresh\n")
        let older = dir.appending(path: "hub.1.log")
        #expect((try fm.attributesOfItem(atPath: older.path)[.size] as? Int) == 5_000_001)
        // The hub started again this launch, its log over 5 MB again: it carries on in the same file.
        try Data(repeating: 66, count: 5_000_001).write(to: url)
        let again = LogFile(directory: dir, name: "hub")
        again.write(Data("after a restart\n".utf8))
        #expect((try fm.attributesOfItem(atPath: url.path)[.size] as? Int) == 5_000_001 + 16)
        #expect((try fm.attributesOfItem(atPath: older.path)[.size] as? Int) == 5_000_001)
    }

    @Test func eachCompanionsRowSaysSteadyOrDriftingInPlainWords() {
        typealias C = VoiceCheck.Count
        let never = VoiceCheck.summary(checked: nil, live: nil)
        #expect(never.text == "Not checked" && never.drifting.isEmpty)

        let steady = VoiceCheck.summary(checked: ["en": C(off: 0, of: 4), "ja": C(off: 0, of: 4)], live: nil)
        #expect(steady.text == "Steady" && steady.tone == .ok)

        let japanese = VoiceCheck.summary(checked: ["en": C(off: 0, of: 4), "ja": C(off: 2, of: 4)], live: nil)
        #expect(japanese.text == "Drifting (2 of 8 lines in Japanese)")
        #expect(japanese.drifting == ["ja"])

        // Live replies: three of the last twenty is drifting; one is noted but not drifting.
        let live = VoiceCheck.summary(checked: nil, live: ["en": C(off: 3, of: 20)])
        #expect(live.text == "Drifting" && live.drifting == ["en"])
        #expect(live.detail == "Drifted in 3 of the last 20 lines")
        let once = VoiceCheck.summary(checked: nil, live: ["en": C(off: 1, of: 20)])
        #expect(once.text == "Steady so far" && once.drifting.isEmpty)
        #expect(once.detail == "Drifted in 1 of the last 20 lines")
    }

    @Test func checksTheReplyLanguageOrBoth() {
        #expect(VoiceCheck.languages(for: .en) == ["en"])
        #expect(VoiceCheck.languages(for: .jp) == ["ja"])
        #expect(VoiceCheck.languages(for: nil) == ["en", "ja"])
    }
}
