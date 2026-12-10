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

/// What's playing in Music and Spotify, from their own broadcasts (no permission needed), sent to the
/// page as `nowPlaying` so she moves to it; the media ops of `control_system`; and whatever is
/// playing paused (or Music's or Spotify's volume lowered) while she talks. Everything here stops with "Sound, screen and music" off.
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
        observeFront()
        observePresence()
        observeSwitch()
        runSampler()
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
        // While the play/pause key is being checked, a player starting or stopping is the key's doing
        // (undone there), not the owner's.
        if !pressingKey { talk.playerSaid(track, at: .now) }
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
            _ = model.prefs.whileTalking
            _ = model.theatreReady
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.publish()
                self?.runSampler()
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

    /// Her voice starts on `speaking`, and every start checks afresh what's playing. The talk is over
    /// once she's been idle 1.5 s; hands-free listening or thinking in between keeps things paused (so
    /// the mic doesn't hear the music), and cancels a pending end so the next idle starts its own.
    private func presenceChanged() {
        let presence = model.presence
        let speaking = presence == .speaking
        defer { wasSpeaking = speaking }
        if presence != .idle {
            endTalk?.cancel()
            endTalk = nil
        }
        if speaking, !wasSpeaking { voiceStarted() }
        if presence == .idle, endTalk == nil {
            endTalk = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                guard !Task.isCancelled, let self, self.model.presence == .idle else { return }
                self.endTalk = nil
                self.voiceEnded()
            }
        }
    }

    /// A music or volume change they asked for (a command, or her tool): what's paused for her voice now
    /// stays as they left it, and the reply that follows leaves the music alone.
    func ownerActed() {
        talk.ownerActed()
        leaveAloneUntil = Date.now.addingTimeInterval(30)
    }

    /// When each app was last in front (`KeyEvidence.frontAgo`): a browser's sound counts only if the
    /// owner had it in front lately.
    private var lastInFront: [pid_t: Date] = [:]
    private var frontPID: pid_t?

    private func observeFront() {
        frontPID = NSWorkspace.shared.frontmostApplication?.processIdentifier
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            let pid = (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier
            MainActor.assumeIsolated {
                guard let self else { return }
                if let previous = self.frontPID { self.lastInFront[previous] = .now }
                self.frontPID = pid
            }
        })
    }

    /// Seconds since `pid` was in front; 0 in front now; nil not seen in front.
    private func frontAgo(_ pid: pid_t) -> TimeInterval? {
        if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid { return 0 }
        return lastInFront[pid].map { Date.now.timeIntervalSince($0) }
    }

    /// Apps the play/pause key didn't stop (an idle page's stream, an app that isn't macOS's "now
    /// playing" one): not pressed for again until their sound stops on its own.
    private var keyIgnored: Set<pid_t> = []
    /// Apps whose press opened a player instead: never pressed for again while Nefarith runs.
    private var keyUnreachable: Set<pid_t> = []
    /// How long each other app's sound has run without a break, from `sampleSound` (once a second).
    private var heardSince: [pid_t: (since: Date, samples: Int)] = [:]
    private var sampler: Timer?
    /// A play/pause press is being checked (`pressKey`).
    private var pressingKey = false
    /// Starts and ends run one after another, in order: an end never overtakes the pause it undoes.
    private var work: Task<Void, Never>?

    private func enqueue(_ job: @escaping @MainActor () async -> Void) {
        let previous = work
        work = Task { @MainActor in
            await previous?.value
            await job()
        }
    }

    /// Samples which other apps make sound once a second while pausing is on, so a press needs steady
    /// sound behind it (`KeyEvidence`), not a stream that just opened.
    private func runSampler() {
        let wanted = on && model.prefs.whileTalking != .off
        if wanted, sampler == nil {
            sampler = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.noteSound(AudioSources.now().sources) }
            }
        } else if !wanted {
            sampler?.invalidate()
            sampler = nil
            heardSince = [:]
        }
    }

    private func noteSound(_ sources: [AudioSource]) {
        let now = Date.now
        var next: [pid_t: (since: Date, samples: Int)] = [:]
        for source in sources {
            let heard = heardSince[source.appPID]
            next[source.appPID] = (heard?.since ?? now, (heard?.samples ?? 0) + 1)
        }
        heardSince = next
    }

    private func voiceStarted() {
        let leaveAlone = Date.now < leaveAloneUntil
        enqueue { [weak self] in await self?.pauseForHerVoice(leaveAlone: leaveAlone) }
    }

    private func voiceEnded() {
        leaveAloneUntil = .distantPast
        enqueue { [weak self] in await self?.putBackAfterHerVoice() }
    }

    private func pauseForHerVoice(leaveAlone: Bool) async {
        guard on else { return }
        if leaveAlone { return NativeTalk.log("while she talks: skipped (you just asked for a music or volume change)") }
        let mode = model.prefs.whileTalking
        guard mode != .off else { return NativeTalk.log("while she talks: skipped (set to leave it)") }
        let players = await playersNow(askIfPlaying: true)
        var volumes: [MediaApp: Double] = [:]
        if mode == .duck {
            for track in players.values where track.state == .playing { volumes[track.app] = await MediaPlayers.soundVolume(track.app) }
        }
        let found = AudioSources.now()
        keyIgnored.formIntersection(found.sources.map(\.appPID))
        noteSound(found.sources)
        let windowed = AudioSources.appsWithWindows()
        let evidence = Dictionary(uniqueKeysWithValues: found.sources.map { source in
            let heard = heardSince[source.appPID]
            return (source.appPID, KeyEvidence(
                soundFor: heard.map { Date.now.timeIntervalSince($0.since) } ?? 0, samples: heard?.samples ?? 0, hasWindow: windowed.contains(source.appPID),
                isBrowser: KeyPolicy.isBrowser(source.bundleID), frontAgo: frontAgo(source.appPID)
            ))
        })
        for line in found.leftOut { NativeTalk.log("while she talks: skipped (\(line))") }
        let steps = talk.voiceStarted(mode: mode, players: MediaApp.allCases.compactMap { players[$0] }, volumes: volumes, others: found.sources, evidence: evidence, keyIgnored: keyIgnored, unreachable: keyUnreachable)
        for step in steps where await !carryOut(step, after: false) { talk.didntTake(step) }
    }

    private func putBackAfterHerVoice() async {
        guard !talk.held.isEmpty else { return }
        let players = await playersNow(askIfPlaying: false)
        var volumes: [MediaApp: Double] = [:]
        for held in talk.held {
            if case .ducked(let app, _, _) = held.hold { volumes[app] = await MediaPlayers.soundVolume(app) }
        }
        let others = AudioSources.now().sources
        let steps = talk.voiceEnded(players: players, volumes: volumes, others: others, running: { NSRunningApplication(processIdentifier: $0) != nil })
        for step in steps { await carryOut(step, after: true) }
    }

    /// Music and Spotify as they say now (the broadcasts may be stale, or not from the player at all).
    /// Only a player heard playing may show macOS's prompt; one the owner hasn't allowed is logged.
    private func playersNow(askIfPlaying: Bool) async -> [MediaApp: Track] {
        var result: [MediaApp: Track] = [:]
        for app in MediaApp.allCases where app.isRunning {
            let heardPlaying = tracks[app]?.state == .playing
            switch await MediaPlayers.state(app, ask: askIfPlaying && heardPlaying) {
            case .success(let fresh):
                let track = fresh.filling(from: tracks[app])
                result[app] = track
                tracks[app] = track
            case .failure(.notAllowed):
                if heardPlaying { NativeTalk.log("while she talks: skipped \(app.title) (macOS hasn't let Nefarith control it: Privacy & Security › Automation)") }
            case .failure:
                continue
            }
        }
        publish()
        return result
    }

    /// Carries out a step and logs it; false when it didn't happen.
    private func carryOut(_ step: TalkPause.Step, after: Bool) async -> Bool {
        let when = after ? "after she talked" : "while she talks"
        let result: Result<Void, MediaPlayers.Failure>
        switch step {
        case .skip(let why):
            NativeTalk.log("\(when): skipped (\(why))")
            return true
        case .pause(let app):
            talk.weActed(on: app, at: .now)
            result = await MediaPlayers.send("pause", to: app)
            talk.weActed(on: app, at: .now)
            if case .success = result, let track = tracks[app] { tracks[app] = Track(app: app, state: .paused, title: track.title, artist: track.artist) }
            NativeTalk.log("while she talks: paused \(app.title)\(Self.why(result))")
        case .resume(let app):
            talk.weActed(on: app, at: .now)
            result = await MediaPlayers.send("play", to: app)
            NativeTalk.log("after she talked: played \(app.title) again\(Self.why(result))")
        case .duck(let app, let level):
            talk.weActed(on: app, at: .now)
            result = await MediaPlayers.setSoundVolume(app, level)
            NativeTalk.log("while she talks: \(app.title) down to \(SystemLevels.percent(level))\(Self.why(result))")
        case .restoreVolume(let app, let level):
            result = await MediaPlayers.setSoundVolume(app, level)
            NativeTalk.log("after she talked: \(app.title) back to \(SystemLevels.percent(level))\(Self.why(result))")
        case .pressKey(let source, let instead):
            return await pressKey(for: source, pausing: true, note: instead ? " (Lower volume can't reach one app's volume: paused instead)" : "")
        case .pressKeyAgain(let source):
            return await pressKey(for: source, pausing: false, note: "")
        }
        if case .failure = result { return false }
        return true
    }

    /// Presses play/pause for another app and checks within 1.5 s that it did what was meant: its sound
    /// stopped (or, playing again, started) and nothing else started. Otherwise it's pressed once more to
    /// undo whatever it did, unless it opened an app (pressing again would play that): then a player it
    /// opened is paused if it started, and nothing more is pressed.
    private func pressKey(for source: AudioSource, pausing: Bool, note: String) async -> Bool {
        let when = pausing ? "while she talks" : "after she talked"
        guard MediaKey.allowed else {
            NativeTalk.log("\(when): skipped \(source.name) (the play/pause key needs Accessibility: Privacy & Security › Accessibility)")
            return false
        }
        let before = Set(AudioSources.now().sources.map(\.appPID))
        let appsBefore = Set(NSWorkspace.shared.runningApplications.map(\.processIdentifier))
        let playersBefore = Set(MediaApp.allCases.filter { tracks[$0]?.state == .playing })
        pressingKey = true
        // Whatever a player says just after a press (or its undo) is the key's doing, not the owner's.
        talk.weActed(on: nil, at: .now)
        defer {
            pressingKey = false
            talk.weActed(on: nil, at: .now)
        }
        guard MediaKey.pressPlayPause() else {
            NativeTalk.log("\(when): skipped \(source.name) (the play/pause key couldn't be sent)")
            return false
        }
        var started: [String] = []
        for _ in 0..<15 {
            try? await Task.sleep(for: .milliseconds(100))
            let now = AudioSources.now().sources
            started = now.filter { !before.contains($0.appPID) && $0.appPID != source.appPID }.map(\.name)
                + MediaApp.allCases.filter { tracks[$0]?.state == .playing && !playersBefore.contains($0) }.map(\.title)
            let worked = now.contains { $0.appPID == source.appPID } != pausing
            if worked, started.isEmpty {
                NativeTalk.log(pausing ? "while she talks: paused \(source.name) with the play/pause key\(note)" : "after she talked: played \(source.name) again with the play/pause key")
                return true
            }
            if !started.isEmpty { break }
        }
        if pausing { keyIgnored.insert(source.appPID) }
        let launched = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !appsBefore.contains($0.processIdentifier) }
        if !launched.isEmpty {
            // It went to a player macOS opened for it: pressing again would play that. Never again for this app.
            keyUnreachable.insert(source.appPID)
            let names = launched.compactMap(\.localizedName).joined(separator: ", ")
            NativeTalk.log("\(when): the play/pause key didn't reach \(source.name) and opened \(names); not pressed again, and not for \(source.name) again")
            await quitOpened(launched)
            return false
        }
        _ = MediaKey.pressPlayPause()
        let what = started.isEmpty ? "" : "; \(started.joined(separator: ", ")) started instead"
        NativeTalk.log("\(when): the play/pause key didn't \(pausing ? "stop" : "start") \(source.name)\(what); pressed again to undo")
        return false
    }

    /// Music or Spotify that our press opened (it wasn't running just before): quit at once, so her
    /// talking never leaves a player open, let alone playing. Only an app the press opened.
    private func quitOpened(_ apps: [NSRunningApplication]) async {
        for player in MediaApp.allCases {
            guard let app = apps.first(where: { $0.bundleIdentifier == player.bundleID }) else { continue }
            let result = await MediaPlayers.quit(player)
            if case .failure = result { app.terminate() }
            NativeTalk.log("while she talks: quit \(player.title), which the play/pause key opened\(Self.why(result))\(result.isSuccess ? "" : "; asked it to quit instead")")
            tracks[player] = nil
        }
        publish()
    }

    nonisolated private static func why(_ result: Result<Void, MediaPlayers.Failure>) -> String {
        if case .failure(let failure) = result { return " (didn't: \(failure))" }
        return ""
    }

    // MARK: Her tool

    /// now_playing, play, pause, next, previous, for the hub (`SystemControls.perform`).
    func perform(_ op: SystemCommand.Op) async -> SystemOutcome {
        if op != .nowPlaying { ownerActed() }
        // Open: as macOS lists it, or heard from and not quit since (the list and the broadcasts can
        // disagree for a moment; 10 Dec "neither is open" with Music open and paused). Apple Events
        // decide for good: one that can't find the app says so (`notRunning`), never launching it.
        var running: [MediaApp] = []
        for app in MediaApp.allCases {
            if app.isRunning { running.append(app); continue }
            guard tracks[app] != nil else { continue }
            if case .failure(.notRunning) = await Task.detached(operation: { MediaPlayers.permission(app, ask: false) }).value { continue }
            running.append(app)
        }
        // What's playing: asked fresh (the broadcasts may be stale), names filled in from them.
        var answers: [MediaApp: Result<Track, MediaPlayers.Failure>] = [:]
        for app in running {
            let answer = await MediaPlayers.state(app, ask: true, assumeRunning: true).map { $0.filling(from: tracks[app]) }
            if case .success(let track) = answer { tracks[app] = track }
            answers[app] = answer
        }
        publish()
        let read = MediaAnswers.read(running: running, answers: answers, heard: tracks)
        if op == .nowPlaying { return MediaAnswers.nowPlaying(read) }
        if read.noneOpen, read.needsAllowing == nil { return SystemOutcome(status: "not_found", detail: "neither Music nor Spotify is open") }
        let known = read.known
        let needsAllowing = read.needsAllowing
        let playing = known.first { $0.state == .playing }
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
        switch await MediaPlayers.send(verb, to: target, assumeRunning: true) {
        case .success:
            lastApp = target
            // The app's own broadcast follows; ask it now so the answer names the track.
            try? await Task.sleep(for: .milliseconds(400))
            if let fresh = try? await MediaPlayers.state(target, ask: false, assumeRunning: true).get() {
                let track = fresh.filling(from: tracks[target])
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
        MediaAnswers.notAllowed(app)
    }
}

/// What Music and Spotify answered, turned into her tool's words. Pure, so it's tested.
enum MediaAnswers {
    struct Read: Equatable {
        /// Players open, as they answered (or, without permission, as they last said).
        var known: [Track]
        /// Open, but macOS hasn't let Nefarith control it.
        var needsAllowing: MediaApp?
        /// Neither app is open.
        var noneOpen: Bool
    }

    /// `running`: the players found open; `answers`: what AppleScript said for each; `heard`: their
    /// last broadcasts (no permission needed), used when AppleScript isn't allowed.
    static func read(running: [MediaApp], answers: [MediaApp: Result<Track, MediaPlayers.Failure>], heard: [MediaApp: Track]) -> Read {
        var known: [Track] = []
        var needsAllowing: MediaApp?
        var open = 0
        for app in running {
            switch answers[app] {
            case .success(let track)?:
                open += 1
                known.append(track)
            case .failure(.notAllowed)?:
                open += 1
                if needsAllowing == nil { needsAllowing = app }
                if let track = heard[app] { known.append(track) }
            case .failure(.notRunning)?:
                continue
            case .failure?, nil:
                open += 1
                if let track = heard[app] { known.append(track) }
            }
        }
        return Read(known: known, needsAllowing: needsAllowing, noneOpen: open == 0)
    }

    /// The `now_playing` answer: what's playing; else what's paused, by name; else needs_permission
    /// when a player is open but not allowed; "neither is open" only when neither is.
    static func nowPlaying(_ read: Read) -> SystemOutcome {
        if let playing = read.known.first(where: { $0.state == .playing }) { return .done(playing.words) }
        if let paused = read.known.first(where: { $0.state == .paused }) { return .done("nothing is playing; \(paused.words)") }
        if let app = read.needsAllowing { return notAllowed(app) }
        if read.noneOpen { return .done("nothing is playing in Music or Spotify (neither is open; music or video in a browser can't be seen)") }
        return .done("nothing is playing in Music or Spotify (music or video in a browser can't be seen)")
    }

    static func notAllowed(_ app: MediaApp) -> SystemOutcome {
        SystemOutcome(status: "needs_permission", detail: "macOS hasn't let Nefarith control \(app.title); they can allow it in System Settings › Privacy & Security › Automation › Nefarith")
    }
}
