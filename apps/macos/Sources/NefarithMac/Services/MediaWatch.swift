import AppKit
import Foundation

/// The two players Nefarith can see and control. Browsers can't be: MediaRemote, which knows about
/// every app's audio, is closed to apps like this one since macOS 15.4.
enum MediaApp: String, CaseIterable, Sendable {
    case music, spotify

    var bundleID: String { self == .music ? "com.apple.Music" : "com.spotify.client" }
    var title: String { self == .music ? "Music" : "Spotify" }
    /// Each app's own broadcast when a track starts, pauses or changes. No permission needed to hear it.
    var notification: String { self == .music ? "com.apple.Music.playerInfo" : "com.spotify.client.PlaybackStateChanged" }
    var isRunning: Bool { !NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty }
}

enum PlayerState: String, Sendable { case playing, paused, stopped }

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
    static func state(_ app: MediaApp, ask: Bool) async -> Result<Track, Failure> {
        guard app.isRunning else { return .failure(.notRunning) }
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
    static func send(_ verb: String, to app: MediaApp) async -> Result<Void, Failure> {
        guard ["play", "pause", "next track", "previous track"].contains(verb) else { return .failure(.failed("not a player command")) }
        guard app.isRunning else { return .failure(.notRunning) }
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

/// Pausing the music while she talks, and putting it back after (owner's plan): only what Nefarith
/// paused, and not if the owner paused, played or changed anything meanwhile. Pure, so it's tested.
struct TalkPause: Equatable {
    enum Mode: String, CaseIterable, Sendable {
        /// Pause Music or Spotify, play it again after.
        case pause
        /// Lower the player's own volume while she talks (not the Mac's: hers would drop too), put it back after.
        case duck
        case off
    }

    /// What to do now.
    enum Step: Equatable {
        case none
        case pause(MediaApp)
        case resume(MediaApp)
        case duck(MediaApp, to: Double)
        case restoreVolume(MediaApp, Double)
    }

    /// How low ducking goes: this share of the volume it found.
    static let duckShare = 0.3

    private(set) var paused: Track?
    private(set) var ducked: (app: MediaApp, from: Double, to: Double)?
    /// Something changed that wasn't us: leave it as the owner has it.
    private(set) var ownerTouched = false

    static func == (a: TalkPause, b: TalkPause) -> Bool {
        a.paused == b.paused && a.ownerTouched == b.ownerTouched && a.ducked?.app == b.ducked?.app && a.ducked?.from == b.ducked?.from && a.ducked?.to == b.ducked?.to
    }

    init() {}

    /// Her voice started. `playing`: what's playing now; `volume`: that player's own volume.
    mutating func voiceStarted(mode: Mode, playing: Track?, volume: Double?) -> Step {
        // Already paused or ducked for this talk (a second reply, or a voice after a pause in hands-free).
        if paused != nil || ducked != nil { return .none }
        ownerTouched = false
        switch mode {
        case .off: return .none
        case .pause:
            guard let playing, playing.state == .playing else { return .none }
            paused = playing
            return .pause(playing.app)
        case .duck:
            guard let playing, playing.state == .playing, let volume, volume > 0.1 else { return .none }
            let to = max(0.05, (volume * Self.duckShare * 100).rounded() / 100)
            ducked = (playing.app, volume, to)
            return .duck(playing.app, to: to)
        }
    }

    /// A player said something while she talked. Our own pause comes back as "paused" for the same
    /// track; anything else (playing again, another track, the other app) was the owner.
    mutating func playerSaid(_ track: Track) {
        guard let paused else { return }
        if track.app != paused.app { return ownerTouched = track.state == .playing ? true : ownerTouched }
        if track.state == .playing || track.title != paused.title { ownerTouched = true }
    }

    /// The owner asked for a music or volume change themselves (a command, or her tool).
    mutating func ownerActed() {
        if paused != nil || ducked != nil { ownerTouched = true }
    }

    /// The talk is over. `current`: the paused app's state now; `volume`: the ducked player's volume now.
    mutating func voiceEnded(current: Track?, volume: Double?) -> Step {
        defer { self = TalkPause() }
        if let paused {
            guard !ownerTouched, let current, current.app == paused.app, current.state == .paused, current.title == paused.title else { return .none }
            return .resume(paused.app)
        }
        if let ducked {
            // Changed meanwhile (the owner turned it up, or the device changed): left alone.
            guard !ownerTouched, let volume, abs(volume - ducked.to) < 0.02 else { return .none }
            return .restoreVolume(ducked.app, ducked.from)
        }
        return .none
    }
}

/// What's playing in Music and Spotify, from their own broadcasts (no permission needed), sent to the
/// page as `nowPlaying` so she moves to it; the media ops of `control_system`; and the music paused
/// (or the volume lowered) while she talks. Everything here stops with "Sound, screen and music" off.
@MainActor
final class MediaWatch {
    private let model: AppModel
    private var tracks: [MediaApp: Track] = [:]
    /// The player last heard from, for "play" with nothing playing.
    private var lastApp: MediaApp?
    private var talk = TalkPause()
    private var endTalk: Task<Void, Never>?
    private var wasSpeaking = false
    private var sent: NowPlaying?
    private var observers: [NSObjectProtocol] = []
    /// The owner asked for a music or volume change this moment: her voice right after it doesn't pause
    /// or lower anything ("play the music" shouldn't stop again while she says "playing it").
    private var leaveAloneUntil = Date.distantPast
    /// Sends the page a message (the theatre's `nowPlaying`), only once it's ready.
    var sendToPage: ((NowPlaying) -> Void)?

    init(model: AppModel) {
        self.model = model
    }

    private var on: Bool { model.prefs.systemControls && !model.prefs.systemControlsHubOff }

    func start() {
        let center = DistributedNotificationCenter.default()
        for app in MediaApp.allCases {
            observers.append(center.addObserver(forName: Notification.Name(app.notification), object: nil, queue: .main) { [weak self] note in
                guard let track = Track(app: app, info: note.userInfo ?? [:]) else { return }
                MainActor.assumeIsolated { self?.heard(track) }
            })
        }
        // A player that quits says nothing more: forget it.
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            let id = (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.bundleIdentifier
            MainActor.assumeIsolated {
                guard let self, let app = MediaApp.allCases.first(where: { $0.bundleID == id }) else { return }
                self.tracks[app] = nil
                self.publish()
            }
        })
        observePresence()
        observeSwitch()
        Task { await self.probe() }
    }

    /// The page just loaded: it hears the state as it is now.
    func pageReady() {
        sent = nil
        publish()
    }

    /// At launch a player may already be playing: ask the ones that are open, only where the owner
    /// already allowed it (no prompt the owner didn't ask for).
    private func probe() async {
        guard on else { return }
        for app in MediaApp.allCases where app.isRunning && tracks[app] == nil {
            let allowed = await Task.detached { MediaPlayers.permission(app, ask: false) }.value
            guard case .success = allowed, case .success(let track) = await MediaPlayers.state(app, ask: false) else { continue }
            if tracks[app] == nil { tracks[app] = track }
        }
        publish()
    }

    private func heard(_ track: Track) {
        tracks[track.app] = track
        lastApp = track.app
        talk.playerSaid(track)
        publish()
    }

    /// The page's `nowPlaying`, when it changed. Off: silent once, then nothing. The hub hears whether
    /// music plays too, so a bare "next one" reads as a command only then (apps/hub/system-controls.ts).
    private func publish() {
        let now = on ? NowPlaying(MediaApp.allCases.compactMap { tracks[$0] }) : .silent
        if now.playing != sentToHub {
            sentToHub = now.playing
            Task.detached { await Self.tellHub(playing: now.playing) }
        }
        guard now != sent, model.theatreReady else { return }
        sent = now
        sendToPage?(now)
    }
    private var sentToHub: Bool?

    /// `POST /api/mac/now-playing`. Best effort; sent again on the next change.
    nonisolated private static func tellHub(playing: Bool) async {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/mac/now-playing"), timeoutInterval: 4)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["playing": playing])
        _ = try? await URLSession.shared.data(for: request)
    }

    private func observeSwitch() {
        withObservationTracking {
            _ = model.prefs.systemControls
            _ = model.prefs.systemControlsHubOff
            _ = model.theatreReady
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.publish()
                self?.observeSwitch()
            }
        }
    }

    // MARK: Her voice

    private func observePresence() {
        withObservationTracking {
            _ = model.presence
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.presenceChanged()
                self?.observePresence()
            }
        }
    }

    /// Her voice starts on `speaking`; the talk is over once she's been idle a moment (hands-free
    /// listening in between keeps it paused, so the mic doesn't hear the music).
    private func presenceChanged() {
        let speaking = model.presence == .speaking
        defer { wasSpeaking = speaking }
        if speaking {
            endTalk?.cancel()
            endTalk = nil
            if !wasSpeaking { voiceStarted() }
        } else if model.presence == .idle, endTalk == nil {
            endTalk = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                guard !Task.isCancelled, let self, self.model.presence == .idle else { return }
                self.endTalk = nil
                await self.voiceEnded()
            }
        }
    }

    /// A music or volume change they asked for (a command, or her tool): what's paused for her voice now
    /// stays as they left it, and the next reply leaves the music alone.
    func ownerActed() {
        talk.ownerActed()
        leaveAloneUntil = Date.now.addingTimeInterval(30)
    }

    /// Each start and end of her voice: a check that lands late (after she's finished) is dropped.
    private var talkGeneration = 0

    private func voiceStarted() {
        talkGeneration += 1
        let generation = talkGeneration
        let mode = on && Date.now >= leaveAloneUntil ? model.prefs.whileTalking : .off
        guard mode != .off, let heard = MediaApp.allCases.compactMap({ tracks[$0] }).first(where: { $0.state == .playing && $0.app.isRunning }) else { return }
        Task {
            // Asked fresh: what the broadcasts said may be stale (or not from the player at all). Only a
            // player that says itself it's playing now is paused, so only that is played again after.
            guard case .success(let fresh) = await MediaPlayers.state(heard.app, ask: true), fresh.state == .playing else { return }
            let volume = mode == .duck ? await MediaPlayers.soundVolume(fresh.app) : nil
            guard generation == self.talkGeneration else { return }
            let step = self.talk.voiceStarted(mode: mode, playing: fresh, volume: volume)
            // It didn't take (no permission, the app quit): nothing to put back after.
            if await !self.carryOut(step), generation == self.talkGeneration { self.talk = TalkPause() }
        }
    }

    private func voiceEnded() async {
        talkGeneration += 1
        var current: Track?
        if let paused = talk.paused {
            // What it says now, not what we last heard: the owner may have quit it.
            current = paused.app.isRunning ? (tracks[paused.app] ?? paused) : nil
            if let latest = try? await MediaPlayers.state(paused.app, ask: false).get() { current = latest }
        }
        let volume: Double? = if let app = talk.ducked?.app { await MediaPlayers.soundVolume(app) } else { nil }
        let step = talk.voiceEnded(current: current, volume: volume)
        await carryOut(step)
    }

    /// Carries out a step; false when it didn't happen.
    @discardableResult
    private func carryOut(_ step: TalkPause.Step) async -> Bool {
        let result: Result<Void, MediaPlayers.Failure>
        switch step {
        case .none: return true
        case .pause(let app):
            result = await MediaPlayers.send("pause", to: app)
            NativeTalk.log("while she talks: paused \(app.title)\(Self.why(result))")
        case .resume(let app):
            result = await MediaPlayers.send("play", to: app)
            NativeTalk.log("after she talked: played \(app.title) again\(Self.why(result))")
        case .duck(let app, let level):
            result = await MediaPlayers.setSoundVolume(app, level)
            NativeTalk.log("while she talks: \(app.title) down to \(SystemLevels.percent(level))\(Self.why(result))")
        case .restoreVolume(let app, let level):
            result = await MediaPlayers.setSoundVolume(app, level)
            NativeTalk.log("after she talked: \(app.title) back to \(SystemLevels.percent(level))\(Self.why(result))")
        }
        if case .failure = result { return false }
        return true
    }

    nonisolated private static func why(_ result: Result<Void, MediaPlayers.Failure>) -> String {
        if case .failure(let failure) = result { return " (didn't: \(failure))" }
        return ""
    }

    // MARK: Her tool

    /// now_playing, play, pause, next, previous, for the hub (`SystemControls.perform`).
    func perform(_ op: SystemCommand.Op) async -> SystemOutcome {
        if op != .nowPlaying { ownerActed() }
        let running = MediaApp.allCases.filter(\.isRunning)
        guard !running.isEmpty else {
            return op == .nowPlaying
                ? .done("nothing is playing in Music or Spotify (neither is open; music or video in a browser can't be seen)")
                : SystemOutcome(status: "not_found", detail: "neither Music nor Spotify is open")
        }
        // What's playing: what the players last said, asked fresh when there's nothing to go on.
        var known: [Track] = []
        var needsAllowing: MediaApp?
        for app in running {
            if let track = tracks[app] {
                known.append(track)
                continue
            }
            switch await MediaPlayers.state(app, ask: true) {
            case .success(let track):
                tracks[app] = track
                known.append(track)
            case .failure(.notAllowed):
                needsAllowing = app
            case .failure:
                continue
            }
        }
        publish()
        let playing = known.first { $0.state == .playing }
        if op == .nowPlaying {
            if let playing { return .done(playing.words) }
            if let needsAllowing { return Self.notAllowed(needsAllowing) }
            if let paused = known.first(where: { $0.state == .paused }) { return .done("nothing is playing; \(paused.words)") }
            return .done("nothing is playing in Music or Spotify (music or video in a browser can't be seen)")
        }
        if let playing, op == .play { return .done("\(playing.words) already") }
        // Which player: the one playing; for play, next or previous with nothing playing, one with a track
        // paused (the one last heard from first). Never an idle player: play doesn't start one from nothing.
        let paused = known.filter { $0.state == .paused }
        let target = playing?.app ?? (op == .pause ? nil : (paused.first { $0.app == lastApp } ?? paused.first)?.app)
        guard let target else {
            if let needsAllowing { return Self.notAllowed(needsAllowing) }
            return SystemOutcome(status: "not_found", detail: op == .pause ? "nothing is playing in Music or Spotify" : "nothing is playing or paused in Music or Spotify")
        }
        let verb = switch op {
        case .play: "play"
        case .pause: "pause"
        case .next: "next track"
        default: "previous track"
        }
        switch await MediaPlayers.send(verb, to: target) {
        case .success:
            lastApp = target
            // The app's own broadcast follows; ask it now so the answer names the track.
            try? await Task.sleep(for: .milliseconds(400))
            if let track = try? await MediaPlayers.state(target, ask: false).get() {
                tracks[target] = track
                publish()
                return .done(track.words)
            }
            return .done(target.title)
        case .failure(.notAllowed):
            return Self.notAllowed(target)
        case .failure(.notRunning):
            return SystemOutcome(status: "not_found", detail: "\(target.title) isn't open")
        case .failure(.failed(let why)):
            return SystemOutcome(status: "failed", detail: "\(target.title): \(why)")
        }
    }

    nonisolated static func notAllowed(_ app: MediaApp) -> SystemOutcome {
        SystemOutcome(status: "needs_permission", detail: "macOS hasn't let Nefarith control \(app.title); they can allow it in System Settings › Privacy & Security › Automation › Nefarith")
    }
}
