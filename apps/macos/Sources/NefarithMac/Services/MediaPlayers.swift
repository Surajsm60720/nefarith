import AppKit
import Foundation

/// The two players Nefarith can see and control by name. Browsers can't be: MediaRemote, which knows
/// about every app's audio, is closed to apps like this one since macOS 15.4. While she talks, other
/// apps making sound are paused with the play/pause key instead (`AudioSources`, `MediaKey`).
enum MediaApp: String, CaseIterable, Sendable {
    case music, spotify

    var bundleID: String { self == .music ? "com.apple.Music" : "com.spotify.client" }
    var title: String { self == .music ? "Music" : "Spotify" }
    /// Each app's own broadcast when a track starts, pauses or changes. No permission needed to hear it.
    var notification: String { self == .music ? "com.apple.Music.playerInfo" : "com.spotify.client.PlaybackStateChanged" }
    /// Open, as Launch Services or the workspace's list sees it (either; one can lag the other).
    var isRunning: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty
            || NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == bundleID }
    }
}

enum PlayerState: String, Sendable { case playing, paused, stopped }

extension Result {
    var isSuccess: Bool { if case .success = self { true } else { false } }
}

/// One player's state, as it last said.
struct Track: Equatable, Sendable {
    var app: MediaApp
    var state: PlayerState
    var title: String?
    var artist: String?

    /// From a player's broadcast (`Player State`, `Name`, `Artist`); nil if it isn't one.
    init?(app: MediaApp, info: [AnyHashable: Any]) {
        guard let raw = (info["Player State"] as? String)?.lowercased(), let state = PlayerState(rawValue: raw) else { return nil }
        self.app = app
        self.state = state
        title = (info["Name"] as? String).flatMap { $0.isEmpty ? nil : String($0.prefix(200)) }
        artist = (info["Artist"] as? String).flatMap { $0.isEmpty ? nil : String($0.prefix(200)) }
    }

    init(app: MediaApp, state: PlayerState, title: String? = nil, artist: String? = nil) {
        self.app = app
        self.state = state
        self.title = title
        self.artist = artist
    }

    /// The same state with the name and artist filled in from `heard` (the player's broadcast) where
    /// AppleScript gave none: it can't always name a streamed track.
    func filling(from heard: Track?) -> Track {
        guard let heard, heard.app == app, title == nil else { return self }
        return Track(app: app, state: state, title: heard.title, artist: artist ?? heard.artist)
    }

    /// "Spotify: “Blue” by Joni Mitchell, playing".
    var words: String {
        let what = title.map { "“\($0)”\(artist.map { " by \($0)" } ?? "")" } ?? "a track"
        return "\(app.title): \(what), \(state.rawValue)"
    }
}

/// The host → page `nowPlaying` message (docs/apps/ARCHITECTURE.md): she moves to the music.
struct NowPlaying: Equatable, Sendable {
    var playing: Bool
    var title: String?
    var artist: String?
    var app: String?

    static let silent = NowPlaying(playing: false)

    init(playing: Bool, title: String? = nil, artist: String? = nil, app: String? = nil) {
        self.playing = playing
        self.title = title
        self.artist = artist
        self.app = app
    }

    /// The playing one of these, if any (Spotify and Music both playing is rare; the first wins).
    init(_ tracks: [Track]) {
        if let track = tracks.first(where: { $0.state == .playing }) {
            self.init(playing: true, title: track.title, artist: track.artist, app: track.app.title)
        } else {
            self.init(playing: false)
        }
    }

    var json: String {
        var body: [String: Any] = ["type": "nowPlaying", "playing": playing]
        if let title { body["title"] = title }
        if let artist { body["artist"] = artist }
        if let app { body["app"] = app }
        return (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? #"{"type":"nowPlaying","playing":false}"#
    }
}

/// Music and Spotify through AppleScript. macOS asks the owner once per app ("Nefarith wants to
/// control Spotify"); until then, or if they said no, nothing is sent and she says why.
enum MediaPlayers {
    enum Failure: Error, Equatable {
        /// The owner said no, or hasn't been asked and `ask` was false.
        case notAllowed(asked: Bool)
        case notRunning
        case failed(String)
    }

    /// Whether Nefarith may send Apple Events to the app. `ask`: show macOS's prompt if it hasn't been
    /// answered (blocks until it is, so never on the main thread).
    nonisolated static func permission(_ app: MediaApp, ask: Bool) -> Result<Void, Failure> {
        let target = NSAppleEventDescriptor(bundleIdentifier: app.bundleID)
        guard let desc = target.aeDesc else { return .failure(.failed("no target")) }
        let status = AEDeterminePermissionToAutomateTarget(desc, typeWildCard, typeWildCard, ask)
        switch status {
        case noErr: return .success(())
        case OSStatus(procNotFound): return .failure(.notRunning)
        case OSStatus(errAEEventWouldRequireUserConsent): return .failure(.notAllowed(asked: false))
        case OSStatus(errAEEventNotPermitted): return .failure(.notAllowed(asked: true))
        default: return .failure(.failed("Apple Events said \(status)"))
        }
    }

    /// The app's state now. Never launches it: a player that isn't open is `notRunning`.
    /// `assumeRunning`: the caller has its own word that it's open; Apple Events still check first
    /// (`permission` says `notRunning` for an app that isn't), so nothing is launched.
    static func state(_ app: MediaApp, ask: Bool, assumeRunning: Bool = false) async -> Result<Track, Failure> {
        guard assumeRunning || app.isRunning else { return .failure(.notRunning) }
        let script = """
        tell application id "\(app.bundleID)"
            set s to player state as text
            if s is "stopped" then return s
            try
                return s & linefeed & (name of current track) & linefeed & (artist of current track)
            on error
                return s
            end try
        end tell
        """
        return await run(script, app, ask: ask).flatMap { output in
            let lines = output.components(separatedBy: "\n")
            guard let state = PlayerState(rawValue: lines.first?.trimmingCharacters(in: .whitespaces).lowercased() ?? "") else {
                return .failure(.failed("an answer Nefarith didn't understand"))
            }
            let field = { (index: Int) -> String? in lines.count > index && !lines[index].isEmpty ? String(lines[index].prefix(200)) : nil }
            return .success(Track(app: app, state: state, title: field(1), artist: field(2)))
        }
    }

    /// The player's own volume, 0...1 (`sound volume`, 0–100 in both apps). Not the Mac's: lowering
    /// that would lower her voice too.
    static func soundVolume(_ app: MediaApp) async -> Double? {
        guard app.isRunning, case .success(let output) = await run("tell application id \"\(app.bundleID)\" to return sound volume", app, ask: false),
              let value = Double(output.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        return min(1, max(0, value / 100))
    }

    static func setSoundVolume(_ app: MediaApp, _ value: Double) async -> Result<Void, Failure> {
        guard app.isRunning else { return .failure(.notRunning) }
        let percent = Int((min(1, max(0, value)) * 100).rounded())
        return await run("tell application id \"\(app.bundleID)\" to set sound volume to \(percent)", app, ask: true).map { _ in () }
    }

    /// play, pause, next track, previous track: the same words in both apps.
    /// Quits the app (a normal quit). Only for a player Nefarith's own key press opened.
    static func quit(_ app: MediaApp) async -> Result<Void, Failure> {
        guard app.isRunning else { return .failure(.notRunning) }
        return await run("tell application id \"\(app.bundleID)\" to quit", app, ask: false).map { _ in () }
    }

    static func send(_ verb: String, to app: MediaApp, assumeRunning: Bool = false) async -> Result<Void, Failure> {
        guard ["play", "pause", "next track", "previous track"].contains(verb) else { return .failure(.failed("not a player command")) }
        guard assumeRunning || app.isRunning else { return .failure(.notRunning) }
        return await run("tell application id \"\(app.bundleID)\" to \(verb)", app, ask: true).map { _ in () }
    }

    private static let queue = DispatchQueue(label: "nefarith.media-players")

    /// Checks permission first (so a missing one never sends the event), then runs the script off the main thread.
    private static func run(_ source: String, _ app: MediaApp, ask: Bool) async -> Result<String, Failure> {
        await withCheckedContinuation { (done: CheckedContinuation<Result<String, Failure>, Never>) in
            queue.async {
                if case .failure(let failure) = permission(app, ask: ask) { return done.resume(returning: .failure(failure)) }
                var error: NSDictionary?
                let result = NSAppleScript(source: source)?.executeAndReturnError(&error)
                if let error {
                    let number = (error[NSAppleScript.errorNumber] as? NSNumber)?.intValue ?? 0
                    if number == Int(errAEEventNotPermitted) { return done.resume(returning: .failure(.notAllowed(asked: true))) }
                    if number == Int(procNotFound) || number == -609 { return done.resume(returning: .failure(.notRunning)) }
                    return done.resume(returning: .failure(.failed((error[NSAppleScript.errorMessage] as? String).map { String($0.prefix(120)) } ?? "AppleScript error \(number)")))
                }
                done.resume(returning: .success(result?.stringValue ?? ""))
            }
        }
    }
}
