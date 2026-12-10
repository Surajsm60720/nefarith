import Foundation
import Testing
@testable import NefarithMac

@Suite struct SystemCommands {
    @Test func readsTheHubsActions() {
        #expect(SystemCommand(["type": "system", "op": "volume_set", "level": 30]) == SystemCommand(op: .volumeSet, level: 0.3))
        #expect(SystemCommand(["type": "system", "op": "pause"]) == SystemCommand(op: .pause))
        #expect(SystemCommand(["type": "system", "op": "keyboard_set", "level": 0]) == SystemCommand(op: .keyboardSet, level: 0))
        // Ops without a level ignore one.
        #expect(SystemCommand(["type": "system", "op": "next", "level": 50]) == SystemCommand(op: .next))
    }

    @Test func refusesAnythingElse() {
        #expect(SystemCommand(["type": "system", "op": "shell"]) == nil)
        #expect(SystemCommand(["type": "system", "op": "volume_set"]) == nil)
        #expect(SystemCommand(["type": "system", "op": "brightness_set", "level": 140]) == nil)
        #expect(SystemCommand(["type": "window", "op": "pause"]) == nil)
    }

    @Test func stepsLikeTheKeys() {
        #expect(SystemLevels.stepped(0.5, up: true) == 0.625)
        #expect(SystemLevels.stepped(0.5, up: false) == 0.375)
        #expect(SystemLevels.stepped(0.95, up: true) == 1)
        #expect(SystemLevels.stepped(0.05, up: false) == 0)
        #expect(SystemLevels.stepped(0.1, up: false, floor: SystemLevels.minimumBrightness) == SystemLevels.minimumBrightness)
        #expect(SystemLevels.percent(0.0625) == "6%")
    }

    @Test func findsTheFocusShortcutsByName() {
        let list = "Morning\nNefarith Focus On\nnefarith focus off \n"
        #expect(FocusShortcuts.hasShortcut("Nefarith Focus On", in: list))
        #expect(FocusShortcuts.hasShortcut("Nefarith Focus Off", in: list))
        #expect(!FocusShortcuts.hasShortcut("Nefarith Focus", in: list))
        #expect(FocusShortcuts.howTo(FocusShortcuts.on, on: true).contains("Set Focus"))
    }
}

@Suite struct NowPlayingMessages {
    @Test func readsAPlayersBroadcast() {
        let track = Track(app: .spotify, info: ["Player State": "Playing", "Name": "Blue", "Artist": "Joni Mitchell"])
        #expect(track == Track(app: .spotify, state: .playing, title: "Blue", artist: "Joni Mitchell"))
        #expect(track?.words == "Spotify: “Blue” by Joni Mitchell, playing")
        #expect(Track(app: .music, info: ["Name": "No state"]) == nil)
        #expect(Track(app: .music, info: ["Player State": "Stopped"])?.state == .stopped)
    }

    @Test func tellsThePageWhatsPlaying() throws {
        let now = NowPlaying([Track(app: .music, state: .paused, title: "A"), Track(app: .spotify, state: .playing, title: "Blue", artist: "Joni")])
        #expect(now == NowPlaying(playing: true, title: "Blue", artist: "Joni", app: "Spotify"))
        let json = try #require(try JSONSerialization.jsonObject(with: Data(now.json.utf8)) as? [String: Any])
        #expect(json["type"] as? String == "nowPlaying")
        #expect(json["playing"] as? Bool == true)
        #expect(json["app"] as? String == "Spotify")
        #expect(NowPlaying([Track(app: .music, state: .paused)]) == .silent)
        #expect(NowPlaying.silent.json == #"{"playing":false,"type":"nowPlaying"}"#)
    }
}

@Suite struct PauseWhileSheTalks {
    let song = Track(app: .spotify, state: .playing, title: "Blue")

    @Test func pausesAndPlaysAgain() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, playing: song, volume: nil) == .pause(.spotify))
        // A second reply in the same talk pauses nothing more.
        #expect(talk.voiceStarted(mode: .pause, playing: nil, volume: nil) == .none)
        // Our own pause comes back from Spotify: still ours.
        talk.playerSaid(Track(app: .spotify, state: .paused, title: "Blue"))
        #expect(talk.voiceEnded(current: Track(app: .spotify, state: .paused, title: "Blue"), volume: nil) == .resume(.spotify))
        #expect(talk == TalkPause())
    }

    @Test func leavesItWhenTheOwnerChangedIt() {
        var talk = TalkPause()
        _ = talk.voiceStarted(mode: .pause, playing: song, volume: nil)
        talk.playerSaid(Track(app: .spotify, state: .playing, title: "Blue"))
        #expect(talk.voiceEnded(current: Track(app: .spotify, state: .paused, title: "Blue"), volume: nil) == .none)

        _ = talk.voiceStarted(mode: .pause, playing: song, volume: nil)
        talk.playerSaid(Track(app: .spotify, state: .paused, title: "Another song"))
        #expect(talk.voiceEnded(current: Track(app: .spotify, state: .paused, title: "Another song"), volume: nil) == .none)

        _ = talk.voiceStarted(mode: .pause, playing: song, volume: nil)
        talk.ownerActed()
        #expect(talk.voiceEnded(current: Track(app: .spotify, state: .paused, title: "Blue"), volume: nil) == .none)

        // Quit meanwhile: nothing to play again.
        _ = talk.voiceStarted(mode: .pause, playing: song, volume: nil)
        #expect(talk.voiceEnded(current: nil, volume: nil) == .none)
    }

    @Test func touchesNothingWhenNothingPlaysOrItsOff() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, playing: nil, volume: nil) == .none)
        #expect(talk.voiceStarted(mode: .pause, playing: Track(app: .music, state: .paused), volume: nil) == .none)
        #expect(talk.voiceStarted(mode: .off, playing: song, volume: 0.8) == .none)
        #expect(talk.voiceEnded(current: nil, volume: nil) == .none)
    }

    @Test func lowersThePlayersVolumeAndPutsItBack() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .duck, playing: song, volume: 0.8) == .duck(.spotify, to: 0.24))
        #expect(talk.voiceEnded(current: nil, volume: 0.24) == .restoreVolume(.spotify, 0.8))
        // Turned up meanwhile: left where the owner put it.
        _ = talk.voiceStarted(mode: .duck, playing: song, volume: 0.8)
        #expect(talk.voiceEnded(current: nil, volume: 0.6) == .none)
        // Already quiet: nothing to lower.
        #expect(talk.voiceStarted(mode: .duck, playing: song, volume: 0.05) == .none)
    }
}

@Suite struct Headphones {
    private func fourCC(_ s: String) -> UInt32 { s.utf8.reduce(0) { $0 << 8 | UInt32($1) } }

    @Test func knowsWhatAnOutputIs() {
        let airpods = AudioOutputWatch.describe(name: "Sam’s AirPods Pro", transport: fourCC("blue"), dataSource: nil)
        #expect(airpods == .init(name: "AirPods Pro", kind: .airpods, headphones: true))
        #expect(AudioOutputWatch.describe(name: "MacBook Air Speakers", transport: fourCC("bltn"), dataSource: fourCC("ispk")) == .init(name: "MacBook Air Speakers", kind: .speakers, headphones: false))
        #expect(AudioOutputWatch.describe(name: "External Headphones", transport: fourCC("bltn"), dataSource: fourCC("hdpn")) == .init(name: "headphones", kind: .headphones, headphones: true))
        #expect(AudioOutputWatch.describe(name: "WH-1000XM5", transport: fourCC("blue"), dataSource: nil).headphones)
        #expect(AudioOutputWatch.describe(name: "Kitchen Speaker", transport: fourCC("blue"), dataSource: nil) == .init(name: "Kitchen Speaker", kind: .bluetooth, headphones: false))
        #expect(AudioOutputWatch.describe(name: "LG UltraFine", transport: fourCC("dprt"), dataSource: nil).kind == .display)
    }

    @Test func keepsTheOwnersNameOff() {
        #expect(AudioOutputWatch.cleanName("Suraj's AirPods") == "AirPods")
        #expect(AudioOutputWatch.cleanName("Mary Jane’s Beats Studio") == "Beats Studio")
        #expect(AudioOutputWatch.cleanName("MacBook Air Speakers") == "MacBook Air Speakers")
        #expect(AudioOutputWatch.cleanName("   ") == "an output")
    }

    @Test func tellsThePage() throws {
        let json = try #require(try JSONSerialization.jsonObject(with: Data(AudioOutputWatch.Output(name: "AirPods", kind: .airpods, headphones: true).json.utf8)) as? [String: Any])
        #expect(json["type"] as? String == "audioOutput")
        #expect(json["kind"] as? String == "airpods")
        #expect(json["headphones"] as? Bool == true)
    }
}

/// Real calls on this Mac, each put back exactly as it was. Only with NEF_LIVE_SYSTEM=1 (never in CI):
/// `NEF_LIVE_SYSTEM=1 swift test --filter LiveSystem`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["NEF_LIVE_SYSTEM"] == "1"))
@MainActor
struct LiveSystem {
    @Test func volumeChangesAndComesBack() throws {
        let device = try #require(SystemVolume.defaultOutput())
        let before = try #require(SystemVolume.volume(device))
        let mutedBefore = SystemVolume.muted(device)
        defer {
            SystemVolume.setVolume(before, device)
            if let mutedBefore { SystemVolume.setMuted(mutedBefore, device) }
        }
        let up = SystemVolume.perform(SystemCommand(op: .volumeUp))
        #expect(up.status == "done", "\(up)")
        #expect(SystemVolume.volume(device)! > before || before >= 0.999)
        SystemVolume.setVolume(before, device)
        #expect(abs(SystemVolume.volume(device)! - before) < 0.001)
        print("live volume: \(before) → up: \(up.detail ?? "") → back to \(SystemVolume.volume(device)!)")
    }

    @Test func brightnessReadsAndSetsTheSameValue() throws {
        let display = try #require(DisplayBrightness.builtIn())
        let before = try #require(DisplayBrightness.brightness(display))
        defer { _ = DisplayBrightness.setBrightness(before, display) }
        #expect(DisplayBrightness.setBrightness(before, display))
        #expect(abs(DisplayBrightness.brightness(display)! - before) < 0.01)
        print("live brightness: \(before)")
    }

    @Test func keyboardBacklightReadsAndSetsTheSameValue() throws {
        let id = try #require(KeyboardBacklight.keyboard())
        let before = try #require(KeyboardBacklight.brightness(id))
        defer { _ = KeyboardBacklight.setBrightness(before, id) }
        #expect(KeyboardBacklight.setBrightness(before, id))
        print("live keyboard: \(before)")
    }

    @Test func focusWithoutTheShortcutSaysWhatToMake() async {
        let outcome = await FocusShortcuts.run(on: true)
        print("live focus: \(outcome)")
        #expect(outcome.status == "unsupported" || outcome.status == "done")
    }

    @Test func outputIsDescribed() {
        print("live output: \(String(describing: AudioOutputWatch.current()))")
        #expect(AudioOutputWatch.current() != nil)
    }
}
