import AppKit
import CoreAudio
import Darwin
import Foundation

/// An app other than Music or Spotify that is making sound right now (a browser playing YouTube,
/// Apple TV, VLC, IINA…). Keyed by the app, not the process: a browser's sound comes from a helper
/// (`com.apple.WebKit.GPU`, Chrome's audio service), which macOS counts as the app's own.
struct AudioSource: Hashable, Sendable {
    var appPID: pid_t
    var bundleID: String?
    var name: String
}

/// Which apps are making sound, from Core Audio's process objects (macOS 14.2+, public, no
/// permission). "Making sound" means the app has an output stream running: that's open, not
/// necessarily audible. Spotify keeps its stream for a while after a pause, a page with an idle
/// Web Audio context keeps one for as long as it's open. So what's paused this way is checked after.
enum AudioSources {
    /// One process Core Audio knows, with the app it belongs to.
    struct Process: Equatable, Sendable {
        var pid: pid_t
        /// The app macOS holds responsible for it (itself for an app; the browser for its helpers).
        var appPID: pid_t
        var appBundleID: String?
        var appName: String?
        /// A regular app (in the Dock), not a daemon or agent: system sounds, Siri and the like aren't music.
        var appIsRegular: Bool
        var executable: String
        var output: Bool
        var input: Bool
    }

    /// The apps making sound, and why each other sound was left out. Pure, so it's tested.
    /// `ownPID`: Nefarith (her voice, its page and its WebKit helpers are all its own).
    static func pick(_ processes: [Process], ownPID: pid_t) -> (sources: [AudioSource], leftOut: [String]) {
        let players = Set(MediaApp.allCases.map(\.bundleID))
        // An app using the mic too is in a call or recording: the play/pause key isn't for it.
        let recording = Set(processes.filter(\.input).map(\.appPID))
        var sources: [AudioSource] = []
        var leftOut: [String] = []
        for process in processes where process.output {
            let name = process.appName ?? process.appBundleID ?? process.executable
            if process.pid == ownPID || process.appPID == ownPID { continue }
            // Another Nefarith build (a dev copy, the tests): her voice all the same.
            if process.appBundleID?.hasPrefix("com.nefarith.") == true { continue }
            // The voice server and other scripts: never the owner's music.
            if process.executable.lowercased().hasPrefix("python") { continue }
            if !process.appIsRegular { continue }
            // Music and Spotify are asked and paused through AppleScript (`MediaPlayers`).
            if let id = process.appBundleID, players.contains(id) { continue }
            if sources.contains(where: { $0.appPID == process.appPID }) { continue }
            if recording.contains(process.appPID) {
                if !leftOut.contains(where: { $0.hasPrefix(name) }) { leftOut.append("\(name) is using the mic too (a call?)") }
                continue
            }
            sources.append(AudioSource(appPID: process.appPID, bundleID: process.appBundleID, name: name))
        }
        return (sources, leftOut)
    }

    /// The apps making sound right now.
    @MainActor
    static func now() -> (sources: [AudioSource], leftOut: [String]) {
        pick(processes(), ownPID: getpid())
    }

    /// Apps with a normal window of their own (on screen or not, minimised included). Window owners
    /// need no permission; only titles do.
    @MainActor
    static func appsWithWindows() -> Set<pid_t> {
        guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        return Set(list.compactMap { window in
            guard (window[kCGWindowLayer as String] as? Int) == 0, let pid = window[kCGWindowOwnerPID as String] as? Int else { return nil }
            return pid_t(pid)
        })
    }

    /// Every process Core Audio has an object for that is running sound in or out right now.
    /// `MediaWatch` asks once a second: each property read is a trip to coreaudiod, so a process with
    /// no IO running costs one read and nothing else.
    @MainActor
    static func processes() -> [Process] {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids.compactMap { id in
            let running: UInt32 = value(id, kAudioProcessPropertyIsRunning) ?? 1
            guard running != 0 else { return nil }
            let output: UInt32 = value(id, kAudioProcessPropertyIsRunningOutput) ?? 0
            let input: UInt32 = value(id, kAudioProcessPropertyIsRunningInput) ?? 0
            guard output != 0 || input != 0, let pid: pid_t = value(id, kAudioProcessPropertyPID), pid > 0 else { return nil }
            let appPID = responsible(for: pid)
            let app = NSRunningApplication(processIdentifier: appPID)
            return Process(
                pid: pid, appPID: appPID, appBundleID: app?.bundleIdentifier, appName: app?.localizedName,
                appIsRegular: app?.activationPolicy == .regular, executable: executableName(pid),
                output: output != 0, input: input != 0
            )
        }
    }

    private static func value<T: BitwiseCopyable>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> T? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<T>.size)
        let result = UnsafeMutablePointer<T>.allocate(capacity: 1)
        defer { result.deallocate() }
        guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, result) == noErr else { return nil }
        return result.pointee
    }

    private static func executableName(_ pid: pid_t) -> String {
        var buffer = [CChar](repeating: 0, count: 256)
        let length = proc_name(pid, &buffer, UInt32(buffer.count))
        guard length > 0 else { return "" }
        return String(decoding: buffer.prefix(Int(length)).map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    /// macOS's "responsible process": the app a helper works for (Orion for its WebKit GPU process).
    /// libsystem's `responsibility_get_pid_responsible_for_pid`, not in the public headers, loaded at
    /// run time; without it each process stands for itself (a browser's helper then isn't a regular app
    /// and is left out, never wrongly paused).
    private static let responsibleFunction: (@convention(c) (pid_t) -> pid_t)? = {
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return nil }
        return unsafeBitCast(symbol, to: (@convention(c) (pid_t) -> pid_t).self)
    }()

    /// Whether helpers can be told apart by the app they work for (`responsible(for:)` falls back to the pid itself).
    static var canFindResponsible: Bool { responsibleFunction != nil }

    static func responsible(for pid: pid_t) -> pid_t {
        guard let function = responsibleFunction else { return pid }
        let owner = function(pid)
        return owner > 0 ? owner : pid
    }
}

/// The keyboard's play/pause key, as if the owner pressed it. macOS sends it to the app that last
/// played something (its "now playing" app), so it can reach any player, browsers included, but
/// Nefarith can't choose which: what it did is checked after. Synthetic key events need the
/// Accessibility permission (the same one window control uses); without it nothing is sent.
enum MediaKey {
    static var allowed: Bool { CGPreflightPostEventAccess() }

    /// Presses and lets go of play/pause. False when it couldn't be sent.
    @MainActor
    static func pressPlayPause() -> Bool {
        guard allowed else { return false }
        let play = 16 // NX_KEYTYPE_PLAY
        for down in [true, false] {
            let flags = NSEvent.ModifierFlags(rawValue: down ? 0xA00 : 0xB00)
            let data1 = (play << 16) | ((down ? 0xA : 0xB) << 8)
            guard let event = NSEvent.otherEvent(
                with: .systemDefined, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0,
                context: nil, subtype: 8, data1: data1, data2: -1
            )?.cgEvent else { return false }
            event.post(tap: .cghidEventTap)
        }
        return true
    }
}
