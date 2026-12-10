import Foundation

/// Pausing what's playing while she talks, and putting it back after (owner's rule): every time her
/// voice starts, whatever is playing then is paused, whatever happened before (a pause from an
/// earlier reply doesn't excuse the next one). After she's done, only what Nefarith paused is played
/// again, and not if the owner played, paused or changed anything meanwhile. Pure, so it's tested;
/// `MediaWatch` asks what's playing, carries out the steps and logs every one.
struct TalkPause: Equatable {
    enum Mode: String, CaseIterable, Sendable {
        /// Pause it, play it again after.
        case pause
        /// Lower Music's or Spotify's own volume while she talks (not the Mac's: hers would drop too),
        /// put it back after. Other apps have no volume of their own Nefarith can reach: paused instead.
        case duck
        case off
    }

    /// One thing Nefarith did that it will undo after.
    enum Hold: Equatable {
        /// Music or Spotify, paused through AppleScript.
        case paused(Track)
        /// Music's or Spotify's own volume, lowered.
        case ducked(MediaApp, from: Double, to: Double)
        /// Another app, paused with the play/pause key.
        case keyed(AudioSource)

        var name: String {
            switch self {
            case .paused(let track): track.app.title
            case .ducked(let app, _, _): app.title
            case .keyed(let source): source.name
            }
        }

        var player: MediaApp? {
            switch self {
            case .paused(let track): track.app
            case .ducked(let app, _, _): app
            case .keyed: nil
            }
        }
    }

    struct Held: Equatable {
        var hold: Hold
        /// Something changed that wasn't us: leave it as the owner has it.
        var ownerTouched = false
    }

    /// What to do now. `skip` is only logged, so every decision leaves a line.
    enum Step: Equatable {
        case pause(MediaApp)
        case duck(MediaApp, to: Double)
        /// Pause another app with the play/pause key. `instead`: the owner chose "Lower volume".
        case pressKey(AudioSource, instead: Bool)
        case resume(MediaApp)
        case restoreVolume(MediaApp, Double)
        /// Play the app paused with the key again (the same key).
        case pressKeyAgain(AudioSource)
        case skip(String)
    }

    /// How low ducking goes: this share of the volume it found.
    static let duckShare = 0.3

    private(set) var held: [Held] = []
    /// Apps making sound when her voice started that weren't paused (an idle page's stream, one the key
    /// can't reach): not the owner's doing, so they don't stop anything coming back.
    private(set) var background: Set<pid_t> = []
    /// Until when a player's broadcasts are the echo of something Nefarith did (its own pause or play,
    /// or a play/pause key press, which reaches whichever player macOS picks): never the owner's doing.
    private(set) var oursUntil: [MediaApp: Date] = [:]
    /// How long after its own command or key press a player's broadcasts count as Nefarith's.
    static let echoFor: TimeInterval = 4

    init() {}

    /// Nefarith is about to send `app` a command, or (nil) press the play/pause key, which may reach
    /// either player: what they say for the next few seconds is that, not the owner.
    mutating func weActed(on app: MediaApp?, at now: Date = .now) {
        for player in app.map({ [$0] }) ?? MediaApp.allCases { oursUntil[player] = now.addingTimeInterval(Self.echoFor) }
    }

    /// The same track, as far as anyone can tell: AppleScript can't always name a streamed track
    /// (nil), while the broadcast does, and a missing name isn't a change.
    static func sameTrack(_ a: Track, _ b: Track) -> Bool {
        guard let first = a.title, let second = b.title else { return true }
        return first == second
    }

    /// Her voice started. `players`: Music and Spotify as they say now; `volumes`: their own volume
    /// (for ducking); `others`: other apps making sound, with `evidence` that each is really playing;
    /// `keyIgnored`: apps the key didn't stop before; `unreachable`: apps whose press opened a player.
    mutating func voiceStarted(mode: Mode, players: [Track], volumes: [MediaApp: Double] = [:], others: [AudioSource] = [], evidence: [pid_t: KeyEvidence] = [:], keyIgnored: Set<pid_t> = [], unreachable: Set<pid_t> = []) -> [Step] {
        if mode == .off { return [.skip("set to leave it")] }
        var steps: [Step] = []
        for track in players where track.state == .playing {
            switch mode {
            case .off: break
            case .pause:
                // Playing again (the owner, or the app itself): paused again, and this pause is the one undone after.
                held.removeAll { $0.hold.player == track.app }
                held.append(Held(hold: .paused(track)))
                steps.append(.pause(track.app))
            case .duck:
                guard let volume = volumes[track.app] else {
                    steps.append(.skip("\(track.app.title): its volume couldn't be read"))
                    continue
                }
                if let index = held.firstIndex(where: { $0.hold.player == track.app }), case .ducked(_, _, let to) = held[index].hold, abs(volume - to) < 0.02 {
                    steps.append(.skip("\(track.app.title): still lowered"))
                    continue
                }
                guard volume > 0.1 else {
                    steps.append(.skip("\(track.app.title): already quiet"))
                    continue
                }
                let to = max(0.05, (volume * Self.duckShare * 100).rounded() / 100)
                held.removeAll { $0.hold.player == track.app }
                held.append(Held(hold: .ducked(track.app, from: volume, to: to)))
                steps.append(.duck(track.app, to: to))
            }
        }
        // The key reaches one app (the one macOS last saw play), so one other app at a time.
        var keyed = false
        background.formUnion(others.map(\.appPID))
        // Music or Spotify playing, or paused or lowered by Nefarith in this talk: macOS's "now playing"
        // app is that player, so the key would reach it and undo our own pause (10 Dec: it started Music).
        let busyPlayer = players.first { $0.state == .playing }?.app ?? held.compactMap(\.hold.player).first
        // Music or Spotify open but not playing: the key would most likely go to them and start them.
        let openPlayers = players.filter { $0.state != .playing }.map(\.app)
        for source in others {
            if let why = KeyPolicy.skipReason(source, evidence: evidence[source.appPID], ignored: keyIgnored.contains(source.appPID), unreachable: unreachable.contains(source.appPID), openPlayers: openPlayers, busyPlayer: busyPlayer) {
                steps.append(.skip(why))
                continue
            }
            if keyed {
                steps.append(.skip("\(source.name): the play/pause key reaches one app at a time"))
                continue
            }
            keyed = true
            background.remove(source.appPID)
            held.removeAll { $0.hold == .keyed(source) }
            held.append(Held(hold: .keyed(source)))
            steps.append(.pressKey(source, instead: mode == .duck))
        }
        if steps.isEmpty {
            let holding = held.map(\.hold.name)
            steps.append(.skip(holding.isEmpty ? "nothing playing" : "nothing else playing; \(holding.joined(separator: ", ")) still paused"))
        }
        return steps
    }

    /// A step didn't happen (no permission, the app quit, the key didn't stop it): nothing to undo.
    mutating func didntTake(_ step: Step) {
        switch step {
        case .pause(let app), .duck(let app, _): held.removeAll { $0.hold.player == app }
        case .pressKey(let source, _):
            held.removeAll { $0.hold == .keyed(source) }
            background.insert(source.appPID)
        default: break
        }
    }

    /// A player said something while she talked. Our own pause comes back as "paused" for the same
    /// track; anything else (playing again, another track, the other player starting) was the owner,
    /// unless it's the echo of something Nefarith just did (`weActed`).
    mutating func playerSaid(_ track: Track, at now: Date = .now) {
        if let until = oursUntil[track.app], now < until { return }
        for index in held.indices {
            switch held[index].hold {
            case .paused(let paused) where paused.app == track.app:
                if track.state == .playing || !Self.sameTrack(track, paused) { held[index].ownerTouched = true }
            case .ducked(let app, _, _) where app == track.app:
                if track.state != .playing { held[index].ownerTouched = true }
            default:
                // Another player started: the owner chose music; nothing of ours comes back on top of it.
                if track.state == .playing { held[index].ownerTouched = true }
            }
        }
    }

    /// The owner asked for a music or volume change themselves (a command, or her tool).
    mutating func ownerActed() {
        for index in held.indices { held[index].ownerTouched = true }
    }

    /// The talk is over. `players`: Music and Spotify as they say now; `volumes`: their volume now;
    /// `others`: other apps making sound now; `running`: whether an app is still open.
    mutating func voiceEnded(players: [MediaApp: Track], volumes: [MediaApp: Double] = [:], others: [AudioSource] = [], running: (pid_t) -> Bool = { _ in true }) -> [Step] {
        defer { self = TalkPause() }
        if held.isEmpty { return [] }
        var steps: [Step] = []
        // Something we didn't pause is playing now: the owner put it on.
        let ours = held.compactMap { held -> pid_t? in if case .keyed(let source) = held.hold { source.appPID } else { nil } }
        let foreign = others.filter { !ours.contains($0.appPID) && !background.contains($0.appPID) }.map(\.name)
            + players.values.filter { track in track.state == .playing && !held.contains { $0.hold.player == track.app } }.map(\.app.title)
        // The key first: it goes to the app last playing, which Spotify playing again would become.
        let keyedFirst = held.filter { if case .keyed = $0.hold { true } else { false } } + held.filter { if case .keyed = $0.hold { false } else { true } }
        for item in keyedFirst {
            let name = item.hold.name
            if item.ownerTouched {
                steps.append(.skip("\(name): left as you set it"))
                continue
            }
            switch item.hold {
            case .paused(let paused):
                guard let current = players[paused.app] else { steps.append(.skip("\(name): closed")); continue }
                guard current.state == .paused else { steps.append(.skip("\(name): \(current.state.rawValue) now")); continue }
                guard Self.sameTrack(current, paused) else { steps.append(.skip("\(name): another track now")); continue }
                if !foreign.isEmpty { steps.append(.skip("\(name): \(foreign.joined(separator: ", ")) playing now")); continue }
                steps.append(.resume(paused.app))
            case .ducked(let app, let from, let to):
                guard let volume = volumes[app], abs(volume - to) < 0.02 else { steps.append(.skip("\(name): volume changed meanwhile")); continue }
                steps.append(.restoreVolume(app, from))
            case .keyed(let source):
                if others.contains(where: { $0.appPID == source.appPID }) { steps.append(.skip("\(name): playing again already")); continue }
                if !running(source.appPID) { steps.append(.skip("\(name): closed")); continue }
                if !foreign.isEmpty { steps.append(.skip("\(name): \(foreign.joined(separator: ", ")) playing now")); continue }
                steps.append(.pressKeyAgain(source))
            }
        }
        return steps
    }
}

/// What Nefarith has seen of another app's sound before pressing the play/pause key for it.
struct KeyEvidence: Equatable, Sendable {
    /// How long its output has run without a break, as sampled.
    var soundFor: TimeInterval
    /// Samples in a row that found it making sound.
    var samples: Int
    /// A regular app with a window of its own (not a stream from a helper or a background agent).
    var hasWindow: Bool
    /// A web browser: a page can hold a silent audio stream open for as long as it's open.
    var isBrowser = false
    /// Seconds since the app was last in front (0: in front now); nil: not seen in front since Nefarith started.
    var frontAgo: TimeInterval? = nil

    /// Steady sound for 2 s across two samples, from an app with a window.
    var strong: Bool { soundFor >= KeyPolicy.steadyFor && samples >= 2 && hasWindow }

    /// A browser counts only if the owner had it in front in the last minute: one left open in the
    /// background with a page's idle stream isn't playing anything they're watching.
    var browserInUse: Bool { !isBrowser || (frontAgo.map { $0 <= KeyPolicy.browserFrontWithin } ?? false) }
}

/// When the play/pause key may be pressed for an app. The key goes to macOS's "now playing" app,
/// which Nefarith can't name; pressed for an open stream that isn't media it can start Music or
/// Spotify instead. Her talking must never start music, so the key is pressed only on good evidence.
enum KeyPolicy {
    static let steadyFor: TimeInterval = 2
    /// A browser must have been in front this recently for its sound to count.
    static let browserFrontWithin: TimeInterval = 60

    /// Web browsers by bundle id (their sound is often an idle page's stream).
    static let browsers: Set<String> = [
        "com.apple.Safari", "com.apple.SafariTechnologyPreview", "com.kagi.kagimacOS", "com.kagi.kagimacOS.RC",
        "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.canary", "org.chromium.Chromium",
        "company.thebrowser.Browser", "company.thebrowser.dia", "com.brave.Browser", "com.microsoft.edgemac",
        "org.mozilla.firefox", "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly", "app.zen-browser.zen",
        "com.operasoftware.Opera", "com.vivaldi.Vivaldi", "com.openai.atlas", "ai.perplexity.comet", "org.torproject.torbrowser",
    ]

    static func isBrowser(_ bundleID: String?) -> Bool { bundleID.map(browsers.contains) ?? false }

    /// Why not to press for `source`, or nil to press. Pure, so it's tested. `busyPlayer`: Music or
    /// Spotify playing, or paused or lowered by Nefarith in this talk (the key would reach it).
    static func skipReason(_ source: AudioSource, evidence: KeyEvidence?, ignored: Bool, unreachable: Bool, openPlayers: [MediaApp], busyPlayer: MediaApp? = nil) -> String? {
        if let busyPlayer { return "\(source.name): the play/pause key would go to \(busyPlayer.title), not to it" }
        if unreachable { return "\(source.name): the play/pause key opened a player instead before" }
        if ignored { return "\(source.name): the play/pause key didn't stop it before" }
        if let evidence, evidence.strong, !evidence.browserInUse {
            return "\(source.name): a browser's audio stream, and it hasn't been in front in the last minute (an idle page keeps one open)"
        }
        if evidence?.strong == true { return nil }
        if let player = openPlayers.first { return "\(source.name) may not be playing, and the key would go to \(player.title) (open, not playing)" }
        return "\(source.name) has an open audio stream but may not be playing"
    }
}
