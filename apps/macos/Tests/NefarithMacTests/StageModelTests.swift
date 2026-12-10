import Foundation
import Testing
@testable import NefarithMac

/// No-model mode: hiding her 2D model while the Mac is busy, never against the owner's choice.
struct StageModelTests {
    private let start = Date(timeIntervalSince1970: 1_000_000)

    /// Feeds the same sample every 5 s for `seconds`, from `from`; returns the reason at the end.
    private func run(_ governor: inout BusyGovernor, _ sample: LoadSample, from: TimeInterval, seconds: TimeInterval) -> BusyReason? {
        var t = from
        var reason: BusyReason?
        while t <= from + seconds {
            reason = governor.update(sample, at: start.addingTimeInterval(t))
            t += 5
        }
        return reason
    }

    @Test func busyOnlyAfterSustainedLoadAndCalmOnlyAfterAMinute() {
        var g = BusyGovernor()
        let heavy = LoadSample(cpu: 0.9, gpu: 0.2)
        let calm = LoadSample(cpu: 0.2, gpu: 0.1)
        #expect(run(&g, heavy, from: 0, seconds: 20) == nil)
        #expect(run(&g, heavy, from: 25, seconds: 0) == .busy)
        // In between the bars: stays busy, and the calm clock doesn't run.
        #expect(run(&g, LoadSample(cpu: 0.65, gpu: 0.1), from: 30, seconds: 120) == .busy)
        #expect(run(&g, calm, from: 155, seconds: 55) == .busy)
        #expect(run(&g, calm, from: 215, seconds: 0) == nil)
    }

    @Test func aShortSpikeDoesNothing() {
        var g = BusyGovernor()
        #expect(run(&g, LoadSample(cpu: 0.95, gpu: 0.95), from: 0, seconds: 15) == nil)
        #expect(run(&g, LoadSample(cpu: 0.3, gpu: 0.3), from: 20, seconds: 0) == nil)
        // The heavy clock started over.
        #expect(run(&g, LoadSample(cpu: 0.3, gpu: 0.9), from: 25, seconds: 20) == nil)
        #expect(run(&g, LoadSample(cpu: 0.3, gpu: 0.9), from: 50, seconds: 0) == .busy)
    }

    @Test func aGapInSamplesStartsTheClocksOver() {
        var g = BusyGovernor()
        _ = run(&g, LoadSample(cpu: 0.9), from: 0, seconds: 20)
        // The Mac slept for a minute.
        #expect(g.update(LoadSample(cpu: 0.9), at: start.addingTimeInterval(80)) == nil)
    }

    @Test func lowPowerAndHeatHideAtOnce() {
        var g = BusyGovernor()
        #expect(g.update(LoadSample(cpu: 0.1, lowPower: true), at: start) == .lowPower)
        // Leaving Low Power Mode brings it straight back.
        #expect(g.update(LoadSample(cpu: 0.1), at: start.addingTimeInterval(5)) == nil)

        var h = BusyGovernor()
        #expect(h.update(LoadSample(cpu: 0.1, thermal: .serious), at: start) == .hot)
        #expect(h.update(LoadSample(cpu: 0.1, thermal: .fair), at: start.addingTimeInterval(5)) == .busy)
        #expect(run(&h, LoadSample(cpu: 0.1, thermal: .fair), from: 10, seconds: 60) == nil)
    }

    @Test func theOwnersOffAlwaysWins() {
        #expect(StageModelRules.decide(showModel: false, autoHide: true, busy: nil, showAnyway: true) == StageModelDecision(show: false, reason: "owner"))
        #expect(StageModelRules.decide(showModel: true, autoHide: true, busy: .busy, showAnyway: false) == StageModelDecision(show: false, reason: "load", why: .busy))
        #expect(StageModelRules.decide(showModel: true, autoHide: true, busy: .busy, showAnyway: true).show)
        #expect(StageModelRules.decide(showModel: true, autoHide: false, busy: .hot, showAnyway: false).show)
        #expect(StageModelRules.decide(showModel: true, autoHide: true, busy: nil, showAnyway: false).show)
    }

    @Test func thePageGetsTheMessage() {
        #expect(StageModelDecision(show: true).json == #"{"type":"stageModel","show":true}"#)
        #expect(StageModelDecision(show: false, reason: "load", why: .lowPower).json == #"{"type":"stageModel","show":false,"reason":"load","why":"lowPower"}"#)
        let script = TheatreWindowController.stageModelScript(StageModelDecision(show: false, reason: "owner"))
        #expect(script.contains(#"window.__NEFARITH_NATIVE__.stageModel = m"#))
        #expect(script.contains(#"{"type":"stageModel","show":false,"reason":"owner"}"#))
    }

    @Test func cpuShareFromTicks() {
        typealias T = MachineLoadReader.Ticks
        #expect(MachineLoadReader.share(from: T(busy: 100, total: 1000), to: T(busy: 400, total: 2000)) == 0.3)
        #expect(MachineLoadReader.share(from: T(busy: 100, total: 1000), to: T(busy: 100, total: 1000)) == nil)
        // Live readings are in range on this Mac.
        if let ticks = MachineLoadReader.ticks() { #expect(ticks.total >= ticks.busy) }
        if let gpu = MachineLoadReader.gpu() { #expect((0...1).contains(gpu)) }
    }

    @Test func settingsSaysWhyItsHidden() {
        #expect(HerModelStatus.line(busy: nil, autoHide: true, showAnyway: false) == nil)
        #expect(HerModelStatus.line(busy: .busy, autoHide: false, showAnyway: false) == nil)
        #expect(HerModelStatus.line(busy: .busy, autoHide: true, showAnyway: false)?.text == "Hidden now while your Mac is busy")
        #expect(HerModelStatus.line(busy: .busy, autoHide: true, showAnyway: true)?.text == "Showing anyway while your Mac is busy")
    }

    @MainActor @Test func samplesOnlyWhileTheStageIsOnScreenAndAutoHideIsOn() {
        let suite = "StageModelTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let prefs = Preferences(defaults: defaults)
        let control = StageModelControl(prefs: prefs)
        #expect(!control.isSampling)
        control.stageOnScreen = true
        #expect(control.isSampling)
        control.stageOnScreen = false
        #expect(!control.isSampling)
        control.stageOnScreen = true
        prefs.showModel = false
        // Observation hands the change over asynchronously: the owner's off stops it via sync().
        control.stageOnScreen = false
        control.stageOnScreen = true
        #expect(!control.isSampling)
    }
}
