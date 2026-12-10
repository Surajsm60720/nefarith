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
    let pausedSong = Track(app: .spotify, state: .paused, title: "Blue")
    let youtube = AudioSource(appPID: 501, bundleID: "com.kagi.kagimacOS", name: "Orion")
    let vlc = AudioSource(appPID: 777, bundleID: "org.videolan.vlc", name: "VLC")
    /// Both have played steadily for a while, each with a window, Orion (a browser) in front: good evidence for the key.
    let steady: [pid_t: KeyEvidence] = [501: KeyEvidence(soundFor: 5, samples: 5, hasWindow: true, isBrowser: true, frontAgo: 0), 777: KeyEvidence(soundFor: 5, samples: 5, hasWindow: true)]

    @Test func pausesAndPlaysAgain() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [song]) == [.pause(.spotify)])
        // A second reply with nothing playing pauses nothing more, and says why.
        #expect(talk.voiceStarted(mode: .pause, players: [pausedSong]) == [.skip("nothing else playing; Spotify still paused")])
        // Our own pause comes back from Spotify: still ours.
        talk.playerSaid(pausedSong)
        #expect(talk.voiceEnded(players: [.spotify: pausedSong]) == [.resume(.spotify)])
        #expect(talk == TalkPause())
    }

    /// The owner's report (10 Dec): paused for the first reply, not for the second. Spotify played
    /// again between replies (hands-free, so the talk never ended); the old record said "already
    /// paused" and the second reply skipped. Every reply now pauses whatever is playing.
    @Test func everyReplyPausesWhatsPlayingWhateverHappenedBefore() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [song]) == [.pause(.spotify)])
        talk.playerSaid(pausedSong)
        // Hands-free listening, then the owner (or Spotify) plays it again.
        talk.playerSaid(song)
        #expect(talk.voiceStarted(mode: .pause, players: [song]) == [.pause(.spotify)])
        talk.playerSaid(pausedSong)
        // It was playing when the second reply began: that pause is ours and is undone.
        #expect(talk.voiceEnded(players: [.spotify: pausedSong]) == [.resume(.spotify)])
    }

    @Test func manyRepliesInARowPauseOnceAndPlayOnce() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [song]) == [.pause(.spotify)])
        talk.playerSaid(pausedSong)
        for _ in 0..<3 {
            #expect(talk.voiceStarted(mode: .pause, players: [pausedSong]) == [.skip("nothing else playing; Spotify still paused")])
        }
        #expect(talk.voiceEnded(players: [.spotify: pausedSong]) == [.resume(.spotify)])
        #expect(talk.voiceEnded(players: [.spotify: pausedSong]) == [])
    }

    @Test func leavesItWhenTheOwnerChangedIt() {
        var talk = TalkPause()
        _ = talk.voiceStarted(mode: .pause, players: [song])
        talk.playerSaid(song)
        #expect(talk.voiceEnded(players: [.spotify: pausedSong]) == [.skip("Spotify: left as you set it")])

        _ = talk.voiceStarted(mode: .pause, players: [song])
        talk.playerSaid(Track(app: .spotify, state: .paused, title: "Another song"))
        #expect(talk.voiceEnded(players: [.spotify: Track(app: .spotify, state: .paused, title: "Another song")]) == [.skip("Spotify: left as you set it")])

        _ = talk.voiceStarted(mode: .pause, players: [song])
        talk.ownerActed()
        #expect(talk.voiceEnded(players: [.spotify: pausedSong]) == [.skip("Spotify: left as you set it")])

        // Quit meanwhile: nothing to play again.
        _ = talk.voiceStarted(mode: .pause, players: [song])
        #expect(talk.voiceEnded(players: [:]) == [.skip("Spotify: closed")])

        // Music started meanwhile: Spotify doesn't come back on top of it.
        _ = talk.voiceStarted(mode: .pause, players: [song])
        talk.playerSaid(Track(app: .music, state: .playing, title: "Other"))
        #expect(talk.voiceEnded(players: [.spotify: pausedSong, .music: Track(app: .music, state: .playing, title: "Other")]) == [.skip("Spotify: left as you set it")])
    }

    @Test func touchesNothingWhenNothingPlaysOrItsOff() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: []) == [.skip("nothing playing")])
        #expect(talk.voiceStarted(mode: .pause, players: [Track(app: .music, state: .paused)]) == [.skip("nothing playing")])
        #expect(talk.voiceStarted(mode: .off, players: [song], others: [youtube]) == [.skip("set to leave it")])
        #expect(talk.voiceEnded(players: [:]) == [])
    }

    @Test func lowersThePlayersVolumeAndPutsItBack() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .duck, players: [song], volumes: [.spotify: 0.8]) == [.duck(.spotify, to: 0.24)])
        // Next reply, still lowered: left.
        #expect(talk.voiceStarted(mode: .duck, players: [song], volumes: [.spotify: 0.24]) == [.skip("Spotify: still lowered")])
        #expect(talk.voiceEnded(players: [.spotify: song], volumes: [.spotify: 0.24]) == [.restoreVolume(.spotify, 0.8)])
        // Turned up meanwhile: left where the owner put it.
        _ = talk.voiceStarted(mode: .duck, players: [song], volumes: [.spotify: 0.8])
        #expect(talk.voiceEnded(players: [.spotify: song], volumes: [.spotify: 0.6]) == [.skip("Spotify: volume changed meanwhile")])
        // Already quiet: nothing to lower.
        #expect(talk.voiceStarted(mode: .duck, players: [song], volumes: [.spotify: 0.05]) == [.skip("Spotify: already quiet")])
    }

    @Test func pausesAnyOtherAppWithTheKey() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: steady) == [.pressKey(youtube, instead: false)])
        // Silent now (the key worked), still silent after: pressed again to play it.
        #expect(talk.voiceStarted(mode: .pause, players: [], others: []) == [.skip("nothing else playing; Orion still paused")])
        #expect(talk.voiceEnded(players: [:], others: []) == [.pressKeyAgain(youtube)])
    }

    @Test func lowerVolumeFallsBackToPauseForOtherApps() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .duck, players: [], others: [youtube], evidence: steady) == [.pressKey(youtube, instead: true)])
    }

    @Test func otherAppsComeBackOnlyIfStillSilentAndNothingElsePlays() {
        var talk = TalkPause()
        _ = talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: steady)
        // Playing again already (the owner pressed play): no key, which would pause it.
        #expect(talk.voiceEnded(players: [:], others: [youtube]) == [.skip("Orion: playing again already")])

        _ = talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: steady)
        #expect(talk.voiceEnded(players: [:], others: [vlc]) == [.skip("Orion: VLC playing now")])

        _ = talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: steady)
        #expect(talk.voiceEnded(players: [:], others: [], running: { _ in false }) == [.skip("Orion: closed")])
    }

    @Test func theKeyReachesOneAppAndSkipsOnesItMissedBefore() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube, vlc], evidence: steady) == [
            .pressKey(youtube, instead: false),
            .skip("VLC: the play/pause key reaches one app at a time"),
        ])
        _ = talk.voiceEnded(players: [:])
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube, vlc], evidence: steady, keyIgnored: [youtube.appPID]) == [
            .skip("Orion: the play/pause key didn't stop it before"),
            .pressKey(vlc, instead: false),
        ])
    }

    @Test func aPressThatDidntTakeLeavesNothingToUndo() {
        var talk = TalkPause()
        let step = TalkPause.Step.pressKey(youtube, instead: false)
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: steady) == [step])
        talk.didntTake(step)
        #expect(talk.held.isEmpty)
        // Still making sound after (it was never ours): it doesn't count as the owner's.
        _ = talk.voiceStarted(mode: .pause, players: [song], others: [youtube], evidence: steady, keyIgnored: [youtube.appPID])
        #expect(talk.voiceEnded(players: [.spotify: pausedSong], others: [youtube]) == [.resume(.spotify)])
    }

    /// Spotify playing too: macOS's "now playing" app is Spotify, so the key would reach it and undo
    /// our own pause. Only Spotify is paused, and only it comes back.
    @Test func spotifyAndABrowserTogether() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [song], others: [youtube], evidence: steady) == [
            .pause(.spotify), .skip("Orion: the play/pause key would go to Spotify, not to it"),
        ])
        #expect(talk.voiceEnded(players: [.spotify: pausedSong], others: [youtube]) == [.resume(.spotify)])
    }

    // The 10 Dec report: Apple Music playing a playlist, Orion open with nothing playing (its pages keep a
    // stream open), hands-free. The key went to Music, started it, and the undo press and Music's echoes
    // were taken for the owner: Music never came back, and Orion was "pressed for" every reply after.

    let ching = Track(app: .music, state: .playing, title: "Ching Cheng Hanji", artist: "Gippeul")
    let chingPaused = Track(app: .music, state: .paused, title: "Ching Cheng Hanji", artist: "Gippeul")

    @Test func theKeyIsNeverPressedWhileAPlayerIsPlayingOrPausedByUs() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [ching], others: [youtube], evidence: steady) == [
            .pause(.music), .skip("Orion: the play/pause key would go to Music, not to it"),
        ])
        // Next reply in the same talk: Music is still ours, paused: the key would start it.
        #expect(talk.voiceStarted(mode: .pause, players: [chingPaused], others: [youtube], evidence: steady) == [
            .skip("Orion: the play/pause key would go to Music, not to it"),
        ])
        // Lowered rather than paused: still playing, still the key's target.
        var ducked = TalkPause()
        #expect(ducked.voiceStarted(mode: .duck, players: [ching], volumes: [.music: 0.8], others: [vlc], evidence: steady) == [
            .duck(.music, to: 0.24), .skip("VLC: the play/pause key would go to Music, not to it"),
        ])
        // Nothing of the players' playing or ours: the key is pressed as before.
        var free = TalkPause()
        #expect(free.voiceStarted(mode: .pause, players: [], others: [vlc], evidence: steady) == [.pressKey(vlc, instead: false)])
    }

    @Test func replaysTheTenthOfDecemberAndMusicComesBack() {
        let t0 = Date(timeIntervalSinceReferenceDate: 0)
        var talk = TalkPause()
        // 05:04:07 reply 1. AppleScript couldn't name the streamed track (nil title); Music is paused.
        let playingNoName = Track(app: .music, state: .playing)
        let pausedNoName = Track(app: .music, state: .paused)
        talk.weActed(on: .music, at: t0)
        #expect(talk.voiceStarted(mode: .pause, players: [playingNoName], others: [youtube], evidence: steady) == [
            .pause(.music), .skip("Orion: the play/pause key would go to Music, not to it"),
        ])
        // Music's own broadcast of our pause names the track: still ours.
        talk.playerSaid(chingPaused, at: t0.addingTimeInterval(0.3))
        // Had a key press happened (05:04:08), its echoes (Music playing, then paused by the undo) are ours too.
        talk.weActed(on: nil, at: t0.addingTimeInterval(1))
        talk.playerSaid(ching, at: t0.addingTimeInterval(1.2))
        talk.playerSaid(chingPaused, at: t0.addingTimeInterval(1.8))
        talk.weActed(on: nil, at: t0.addingTimeInterval(1.9))
        talk.playerSaid(chingPaused, at: t0.addingTimeInterval(2.5))
        #expect(talk.held.map(\.ownerTouched) == [false])
        // 05:04:27 reply 2 (hands-free, the talk never ended): Music paused by us; nothing is pressed.
        #expect(talk.voiceStarted(mode: .pause, players: [pausedNoName], others: [youtube], evidence: steady, keyIgnored: [youtube.appPID]) == [
            .skip("Orion: the play/pause key would go to Music, not to it"),
        ])
        // Even if Music were playing again then (the old key fight left it on), pausing it again keeps it ours.
        talk.weActed(on: .music, at: t0.addingTimeInterval(20))
        #expect(talk.voiceStarted(mode: .pause, players: [playingNoName], others: [youtube], evidence: steady) == [
            .pause(.music), .skip("Orion: the play/pause key would go to Music, not to it"),
        ])
        talk.playerSaid(chingPaused, at: t0.addingTimeInterval(20.4))
        // A late echo after the window, still paused on the same track: not the owner either.
        talk.playerSaid(chingPaused, at: t0.addingTimeInterval(40))
        // 05:04:49 cancelled, idle: Music comes back.
        #expect(talk.voiceEnded(players: [.music: pausedNoName], others: [youtube]) == [.resume(.music)])
    }

    @Test func ourOwnEchoesNeverCountAsTheOwnerButTheOwnerStillDoes() {
        let t0 = Date(timeIntervalSinceReferenceDate: 0)
        var talk = TalkPause()
        talk.weActed(on: .music, at: t0)
        _ = talk.voiceStarted(mode: .pause, players: [ching])
        // Playing within the echo window (the key's doing): ignored.
        talk.playerSaid(ching, at: t0.addingTimeInterval(1))
        #expect(talk.held.map(\.ownerTouched) == [false])
        // The owner plays it well after: theirs.
        talk.playerSaid(ching, at: t0.addingTimeInterval(TalkPause.echoFor + 1))
        #expect(talk.voiceEnded(players: [.music: chingPaused]) == [.skip("Music: left as you set it")])
        // A key press reaches either player: Spotify's echo is ours too.
        talk.weActed(on: nil, at: t0)
        _ = talk.voiceStarted(mode: .pause, players: [ching])
        talk.playerSaid(song, at: t0.addingTimeInterval(1))
        #expect(talk.voiceEnded(players: [.music: chingPaused]) == [.resume(.music)])
    }

    @Test func aTrackWithoutANameIsTheSameTrack() {
        #expect(TalkPause.sameTrack(Track(app: .music, state: .paused), chingPaused))
        #expect(TalkPause.sameTrack(chingPaused, Track(app: .music, state: .paused)))
        #expect(!TalkPause.sameTrack(chingPaused, Track(app: .music, state: .paused, title: "Another")))
        // Named by AppleScript neither time: comes back.
        var talk = TalkPause()
        _ = talk.voiceStarted(mode: .pause, players: [Track(app: .music, state: .playing)])
        talk.playerSaid(chingPaused, at: .distantFuture)
        #expect(talk.voiceEnded(players: [.music: Track(app: .music, state: .paused)]) == [.resume(.music)])
    }

    @Test func aBrowserCountsOnlyIfItWasInFrontInTheLastMinute() {
        func evidence(_ ago: TimeInterval?) -> [pid_t: KeyEvidence] { [501: KeyEvidence(soundFor: 30, samples: 30, hasWindow: true, isBrowser: true, frontAgo: ago)] }
        let idle = "Orion: a browser's audio stream, and it hasn't been in front in the last minute (an idle page keeps one open)"
        for ago in [nil, 61, 600] as [TimeInterval?] {
            var talk = TalkPause()
            #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: evidence(ago)) == [.skip(idle)])
            #expect(talk.held.isEmpty)
        }
        for ago in [0, 30, 60] as [TimeInterval] {
            var talk = TalkPause()
            #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: evidence(ago)) == [.pressKey(youtube, instead: false)])
        }
        // Not a browser: never needed to be in front.
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [vlc], evidence: [777: KeyEvidence(soundFor: 5, samples: 5, hasWindow: true)]) == [.pressKey(vlc, instead: false)])
        #expect(KeyPolicy.isBrowser("com.kagi.kagimacOS"))
        #expect(KeyPolicy.isBrowser("com.apple.Safari"))
        #expect(!KeyPolicy.isBrowser("org.videolan.vlc"))
        #expect(!KeyPolicy.isBrowser(nil))
    }

    // The owner's rule: her talking never starts music. The key goes to macOS's "now playing" app,
    // which can be Music or Spotify, so it's pressed only on good evidence.

    @Test func anOpenStreamIsntEnoughToPressTheKey() {
        var talk = TalkPause()
        // Just opened (one sample), or under 2 s: may not be playing.
        for evidence in [KeyEvidence(soundFor: 0, samples: 1, hasWindow: true), KeyEvidence(soundFor: 1.5, samples: 2, hasWindow: true)] {
            #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: [501: evidence]) == [.skip("Orion has an open audio stream but may not be playing")])
        }
        // Steady, but no window of its own (a background or helper-only stream).
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: [501: KeyEvidence(soundFor: 9, samples: 9, hasWindow: false)]) == [.skip("Orion has an open audio stream but may not be playing")])
        // Never sampled.
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube]) == [.skip("Orion has an open audio stream but may not be playing")])
        #expect(talk.held.isEmpty)
        // Steady for 2 s across two samples, with a window (a browser, in front lately): pressed.
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: [501: KeyEvidence(soundFor: 2, samples: 2, hasWindow: true, isBrowser: true, frontAgo: 10)]) == [.pressKey(youtube, instead: false)])
    }

    @Test func aPausedPlayerWouldTakeTheKey() {
        var talk = TalkPause()
        let weak: [pid_t: KeyEvidence] = [501: KeyEvidence(soundFor: 1, samples: 1, hasWindow: true)]
        // Spotify open and paused, Orion's stream not proven: the key would start Spotify.
        #expect(talk.voiceStarted(mode: .pause, players: [pausedSong], others: [youtube], evidence: weak) == [
            .skip("Orion may not be playing, and the key would go to Spotify (open, not playing)"),
        ])
        #expect(talk.held.isEmpty)
        // Strong evidence for Orion: it's the one playing, so it's what the key reaches.
        #expect(talk.voiceStarted(mode: .pause, players: [pausedSong], others: [youtube], evidence: steady) == [.pressKey(youtube, instead: false)])
    }

    @Test func anAppWhosePressOpenedAPlayerIsNeverPressedForAgain() {
        var talk = TalkPause()
        #expect(talk.voiceStarted(mode: .pause, players: [], others: [youtube], evidence: steady, unreachable: [youtube.appPID]) == [
            .skip("Orion: the play/pause key opened a player instead before"),
        ])
        #expect(talk.held.isEmpty)
        #expect(KeyPolicy.skipReason(youtube, evidence: steady[501], ignored: true, unreachable: true, openPlayers: [.music]) == "Orion: the play/pause key opened a player instead before")
        #expect(KeyPolicy.skipReason(youtube, evidence: steady[501], ignored: false, unreachable: false, openPlayers: [.music]) == nil)
    }
}

@Suite struct NowPlayingAnswers {
    let paused = Track(app: .music, state: .paused, title: "Ching Cheng Hanji", artist: "Gippeul")

    /// 10 Dec: Music open and paused (by her), and now_playing said "neither is open".
    @Test func saysWhatsPausedWhenNothingPlays() {
        let read = MediaAnswers.read(running: [.music], answers: [.music: .success(paused)], heard: [:])
        #expect(MediaAnswers.nowPlaying(read) == .done("nothing is playing; Music: “Ching Cheng Hanji” by Gippeul, paused"))
    }

    @Test func notAllowedIsNeedsPermissionNotNotOpen() {
        let read = MediaAnswers.read(running: [.music], answers: [.music: .failure(.notAllowed(asked: true))], heard: [:])
        #expect(!read.noneOpen)
        #expect(MediaAnswers.nowPlaying(read).status == "needs_permission")
        // The broadcast (no permission needed) still says what it is.
        let heard = MediaAnswers.read(running: [.music], answers: [.music: .failure(.notAllowed(asked: false))], heard: [.music: paused])
        #expect(MediaAnswers.nowPlaying(heard) == .done("nothing is playing; Music: “Ching Cheng Hanji” by Gippeul, paused"))
    }

    @Test func neitherOpenOnlyWhenNeitherIs() {
        #expect(MediaAnswers.nowPlaying(MediaAnswers.read(running: [], answers: [:], heard: [:])).detail?.contains("neither is open") == true)
        let quit = MediaAnswers.read(running: [.music], answers: [.music: .failure(.notRunning)], heard: [:])
        #expect(quit.noneOpen)
        let idle = MediaAnswers.read(running: [.spotify], answers: [.spotify: .success(Track(app: .spotify, state: .stopped))], heard: [:])
        #expect(MediaAnswers.nowPlaying(idle) == .done("nothing is playing in Music or Spotify (music or video in a browser can't be seen)"))
    }

    @Test func playingWins() {
        let playing = Track(app: .spotify, state: .playing, title: "Blue")
        let read = MediaAnswers.read(running: [.music, .spotify], answers: [.music: .success(paused), .spotify: .success(playing)], heard: [:])
        #expect(MediaAnswers.nowPlaying(read) == .done("Spotify: “Blue”, playing"))
    }

    @Test func aNamelessAnswerTakesTheBroadcastsName() {
        let fresh = Track(app: .music, state: .paused)
        #expect(fresh.filling(from: paused) == paused)
        #expect(fresh.filling(from: nil) == fresh)
        #expect(fresh.filling(from: Track(app: .spotify, state: .paused, title: "Blue")) == fresh)
        let named = Track(app: .music, state: .paused, title: "Other")
        #expect(named.filling(from: paused) == named)
    }
}

@Suite struct SoundFromOtherApps {
    func process(_ pid: pid_t, app: pid_t, _ bundle: String?, _ name: String?, regular: Bool = true, exe: String = "app", output: Bool = true, input: Bool = false) -> AudioSources.Process {
        AudioSources.Process(pid: pid, appPID: app, appBundleID: bundle, appName: name, appIsRegular: regular, executable: exe, output: output, input: input)
    }

    @Test func findsBrowsersAndPlayersButNotNefarithOrTheSystem() {
        let picked = AudioSources.pick([
            process(10, app: 9, "com.kagi.kagimacOS", "Orion", exe: "com.apple.WebKit.GPU.Orion"),
            process(11, app: 9, "com.kagi.kagimacOS", "Orion", exe: "com.apple.WebKit.Networking"),
            process(20, app: 1, "com.nefarith.mac", "Nefarith", exe: "com.apple.WebKit.GPU"),
            process(21, app: 21, nil, nil, regular: false, exe: "python3.12"),
            process(22, app: 1, "com.nefarith.mac", "Nefarith", exe: "python3"),
            process(30, app: 30, "com.spotify.client", "Spotify"),
            process(40, app: 40, nil, nil, regular: false, exe: "systemsoundserverd"),
            process(50, app: 50, "org.videolan.vlc", "VLC", output: false),
            process(60, app: 60, "com.apple.TV", "TV"),
        ], ownPID: 1)
        #expect(picked.sources == [
            AudioSource(appPID: 9, bundleID: "com.kagi.kagimacOS", name: "Orion"),
            AudioSource(appPID: 60, bundleID: "com.apple.TV", name: "TV"),
        ])
        #expect(picked.leftOut.isEmpty)
    }

    @Test func leavesCallsAlone() {
        let picked = AudioSources.pick([
            process(10, app: 10, "us.zoom.xos", "zoom.us"),
            process(11, app: 10, "us.zoom.xos", "zoom.us", output: false, input: true),
        ], ownPID: 1)
        #expect(picked.sources.isEmpty)
        #expect(picked.leftOut == ["zoom.us is using the mic too (a call?)"])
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

    @Test func listsAppsMakingSound() {
        for process in AudioSources.processes() where process.output || process.input {
            print("live audio: pid \(process.pid) \(process.executable) for \(process.appName ?? "?") (\(process.appBundleID ?? "-")) output \(process.output) input \(process.input)")
        }
        print("live sources: \(AudioSources.now())")
    }

    @Test func outputIsDescribed() {
        print("live output: \(String(describing: AudioOutputWatch.current()))")
        #expect(AudioOutputWatch.current() != nil)
    }
}
