import CoreAudio
import Foundation
import Testing
@testable import NefarithMac

/// Her voice's sound really going to the Mac's output while the page says she speaks (the 21 Dec miss).
@Suite struct VoiceRouteChecks {
    private let airpods: AudioObjectID = 90
    private let speakers: AudioObjectID = 76

    @Test func fineWhenHerSoundRunsOnTheCurrentOutput() {
        let own = [VoiceRoute.OwnOutput(running: false, devices: []), VoiceRoute.OwnOutput(running: true, devices: [airpods])]
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: own) == .fine)
    }

    @Test func elsewhereWhenItStayedOnTheOldOutput() {
        // 21 Dec: the sound moved to AirPods; WebKit's output unit stayed on the speakers.
        let own = [VoiceRoute.OwnOutput(running: true, devices: [speakers])]
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: own) == .elsewhere([speakers]))
        #expect(VoiceRoute.routeReason(.elsewhere([speakers])) == "elsewhere")
    }

    @Test func silentOnlyWhenHerHelperIsSeenAndNotRunning() {
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: [.init(running: false, devices: [])]) == .silent)
        #expect(VoiceRoute.routeReason(.silent) == "silent")
        // No helper of ours seen (only the app), or the app itself playing: not enough to call it silent.
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: []) == .fine)
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: [.init(running: false, devices: [], helper: false)]) == .fine)
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: [.init(running: false, devices: []), .init(running: true, devices: [airpods], helper: false)]) == .fine)
    }

    @Test func unknownIsNeverTrouble() {
        // Core Audio couldn't be read, or which helpers are ours couldn't be told.
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: nil) == .fine)
    }

    @Test func aStuckHelperIsntHiddenByTheAppsOwnSound() {
        let own = [VoiceRoute.OwnOutput(running: true, devices: [speakers]), VoiceRoute.OwnOutput(running: true, devices: [airpods], helper: false)]
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: own) == .elsewhere([speakers]))
    }

    @Test func noJudgementWithoutAnswers() {
        // Core Audio didn't name a device, or there's no default output: nothing to go on.
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: [.init(running: true, devices: [])]) == .fine)
        #expect(VoiceRoute.verdict(defaultOutput: nil, own: [.init(running: true, devices: [speakers])]) == .fine)
        #expect(VoiceRoute.routeReason(.fine) == nil)
    }

    @Test func anyOfHerOutputsOnTheCurrentOneIsEnough() {
        let own = [VoiceRoute.OwnOutput(running: true, devices: [speakers]), VoiceRoute.OwnOutput(running: true, devices: [airpods])]
        #expect(VoiceRoute.verdict(defaultOutput: airpods, own: own) == .fine)
    }

    @Test func tellsThePage() throws {
        let data = try #require(VoiceRoute.routeJSON("wake").data(using: .utf8))
        let body = try #require(try JSONSerialization.jsonObject(with: data) as? [String: String])
        #expect(body == ["type": "audioRoute", "reason": "wake"])
    }

    @Test func logsThePagesReportPlainly() {
        let failed = VoiceRoute.problemLine(reason: "the audio clock stood still; again: the audio clock stood still", outcome: "failed", output: "AirPods (airpods)", own: "MacBook Air Speakers")
        #expect(failed == "her voice: the audio clock stood still; again: the audio clock stood still; it still didn't play; she said so on stage (sound output: AirPods (airpods); her sound on: MacBook Air Speakers)")
        let recovered = VoiceRoute.problemLine(reason: "her sound was on another output", outcome: "recovered", output: "AirPods (airpods)", own: "AirPods")
        #expect(recovered.contains("started again on a fresh output, and it played"))
        // A page can't flood the log with one huge reason.
        #expect(VoiceRoute.problemLine(reason: String(repeating: "x", count: 5000), outcome: "failed", output: "-", own: "-").count < 400)
    }
}
