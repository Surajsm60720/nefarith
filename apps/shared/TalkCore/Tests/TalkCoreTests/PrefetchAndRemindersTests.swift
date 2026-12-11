import Foundation
import Testing
@testable import TalkCore

/// Records which clips were asked for, in order.
private actor Requests {
    var asked: [Int] = []
    var discarded: [Int] = []
    func ask(_ index: Int) { asked.append(index) }
    func discard(_ index: Int) { discarded.append(index) }
}

@Suite struct ClipPrefetching {
    @Test func theNextClipIsAlreadyOnItsWay() async {
        let log = Requests()
        var clips = ClipPrefetch<Int>(fetch: { index in
            await log.ask(index)
            return index < 3 ? index : nil
        })
        #expect(await clips.take(0) == 0)
        clips.prefetch(1)
        #expect(clips.aheadIndex == 1)
        // Clip 0 plays; clip 1 was asked for meanwhile, and taking it doesn't ask again.
        #expect(await clips.take(1) == 1)
        clips.prefetch(2)
        #expect(await clips.take(2) == 2)
        clips.prefetch(3)
        #expect(await clips.take(3) == nil)
        #expect(await log.asked == [0, 1, 2, 3])
    }

    @Test func offFetchesEachWhenNeeded() async {
        let log = Requests()
        var clips = ClipPrefetch<Int>(enabled: false, fetch: { index in
            await log.ask(index)
            return index
        })
        clips.prefetch(1)
        #expect(clips.aheadIndex == nil)
        #expect(await clips.take(1) == 1)
        #expect(await log.asked == [1])
    }

    @Test func aStoppedReplyReleasesWhatWasFetchedAhead() async throws {
        let log = Requests()
        var clips = ClipPrefetch<Int>(fetch: { index in index }, discard: { index in Task { await log.discard(index) } })
        clips.prefetch(4)
        clips.cancel()
        #expect(clips.aheadIndex == nil)
        for _ in 0..<50 where await log.discarded.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        #expect(await log.discarded == [4])
        // Asking for another clip than the one ahead drops the one ahead too.
        clips.prefetch(5)
        #expect(await clips.take(6) == 6)
        for _ in 0..<50 where await log.discarded.count < 2 { try await Task.sleep(for: .milliseconds(5)) }
        #expect(await log.discarded == [4, 5])
    }
}

@Suite struct GapCounting {
    @Test func countsOnlyAudioThatArrivedAfterTheLastEnded() {
        var gaps = PlaybackGaps()
        // 1 s of audio at t=0: starts after the 20 ms lead.
        #expect(gaps.schedule(seconds: 1, now: 0) == 0.02)
        // The next piece arrives while the first still plays: queued right behind it.
        #expect(gaps.schedule(seconds: 1, now: 0.5) == 1.02)
        #expect(gaps.count == 0)
        // The next one arrives 300 ms after everything ended.
        let start = gaps.schedule(seconds: 0.5, now: 2.3)
        #expect(abs(start - 2.32) < 0.0001)
        #expect(gaps.count == 1)
        #expect(gaps.totalMs == 300 || gaps.totalMs == 299)
        #expect(gaps.audioMs == 2500)
        // A stop starts afresh: the next audio isn't a gap.
        gaps.reset()
        _ = gaps.schedule(seconds: 1, now: 10)
        #expect(gaps.count == 1)
    }
}

@Suite struct PhoneReminderSchedule {
    private let now = ReminderSchedule.date("2026-12-08T10:00:00.000Z")!
    private func item(_ id: Int, _ due: String, _ status: String = "pending", text: String = "call mum") -> ReminderSchedule.Item {
        .init(id: id, text: text, dueAt: due, status: status)
    }
    private func scheduled(_ id: Int, _ due: String, text: String = "call mum", ring: Bool = true) -> ReminderSchedule.Scheduled {
        .init(identifier: ReminderSchedule.identifier(id), id: id, dueAt: due, text: text, ring: ring)
    }

    @Test func schedulesWhatWaitsAndDropsWhatDoesnt() {
        let plan = ReminderSchedule.plan(
            reminders: [item(1, "2026-12-08T11:00:00.000Z"), item(2, "2026-12-08T09:00:00.000Z", "fired"), item(3, "2026-12-08T12:00:00.000Z", "done")],
            pending: [scheduled(3, "2026-12-08T12:00:00.000Z"), scheduled(9, "2026-12-09T08:00:00.000Z")],
            delivered: [], ring: true, now: now)
        #expect(plan.add.map(\.id) == [1])
        #expect(plan.remove == ["reminder.3", "reminder.9"])
        #expect(plan.covered.map(\.id) == [1])
    }

    @Test func leavesAloneWhatIsAlreadyRightAndRedoesWhatChanged() {
        let reminders = [item(1, "2026-12-08T11:00:00.000Z"), item(2, "2026-12-08T11:30:00.000Z", text: "bins out")]
        let same = ReminderSchedule.plan(
            reminders: reminders,
            pending: [scheduled(1, "2026-12-08T11:00:00Z"), scheduled(2, "2026-12-08T11:30:00.000Z", text: "bins out")],
            delivered: [], ring: true, now: now)
        #expect(same.add.isEmpty)
        #expect(same.remove.isEmpty)
        // Snoozed elsewhere (new time), reworded, or the Mac became the speaker (quiet now).
        let changed = ReminderSchedule.plan(
            reminders: reminders,
            pending: [scheduled(1, "2026-12-08T10:50:00.000Z"), scheduled(2, "2026-12-08T11:30:00.000Z", text: "bins")],
            delivered: [], ring: true, now: now)
        #expect(changed.add.map(\.id) == [1, 2])
        let quiet = ReminderSchedule.plan(
            reminders: reminders,
            pending: [scheduled(1, "2026-12-08T11:00:00.000Z"), scheduled(2, "2026-12-08T11:30:00.000Z", text: "bins out")],
            delivered: [], ring: false, now: now)
        #expect(quiet.add.map(\.id) == [1, 2])
    }

    @Test func keepsTheSoonestWithinIOSsLimit() {
        let many = (1...70).map { item($0, ISO8601DateFormatter().string(from: now.addingTimeInterval(Double($0) * 60))) }
        let plan = ReminderSchedule.plan(reminders: many.reversed(), pending: [], delivered: [], ring: true, now: now)
        #expect(plan.add.count == ReminderSchedule.limit)
        #expect(plan.add.first?.id == 1)
        #expect(plan.add.last?.id == 60)
    }

    @Test func clearsDeliveredOnesOnceTheirGoingOffIsOver() {
        let plan = ReminderSchedule.plan(
            reminders: [
                item(1, "2026-12-08T09:59:00.000Z", "fired"),
                item(2, "2026-12-08T10:10:00.000Z"),
                item(3, "2026-12-08T09:50:00.000Z", "done"),
                item(4, "2026-12-08T09:59:58.000Z"),
            ],
            pending: [],
            delivered: [
                scheduled(1, "2026-12-08T09:59:00.000Z"),
                // Snoozed to 10:10: the 9:55 one is over.
                scheduled(2, "2026-12-08T09:55:00.000Z"),
                scheduled(3, "2026-12-08T09:50:00.000Z"),
                // Rang on the phone a moment before the hub fired it: still waiting.
                scheduled(4, "2026-12-08T09:59:58.000Z"),
                // Gone from the hub's lists (older than a week, or deleted).
                scheduled(5, "2026-11-01T09:00:00.000Z"),
            ],
            ring: true, now: now)
        #expect(plan.clearDelivered == ["reminder.2", "reminder.3", "reminder.5"])
    }

    @Test func readsTheHubsListAndNotificationInfo() {
        let parsed = ReminderSchedule.Item(json: ["id": 4, "text": "tea", "dueAt": "2026-12-08T11:00:00.000Z", "status": "pending", "agentId": "yuri", "threadId": NSNull()])
        #expect(parsed?.agentId == "yuri")
        #expect(parsed?.threadId == nil)
        #expect(ReminderSchedule.Item(json: ["id": "4"]) == nil)
        let info: [AnyHashable: Any] = ["id": 4, "dueAt": "2026-12-08T11:00:00.000Z", "text": "tea", "ring": false]
        #expect(ReminderSchedule.Scheduled(identifier: "reminder.4", userInfo: info)?.ring == false)
        #expect(ReminderSchedule.Scheduled(identifier: "other.4", userInfo: info) == nil)
    }

    @Test func tapsThatCouldntReachTheHubWaitButRefusalsDont() {
        let snooze = PendingReminderAction(id: 4, kind: .snooze, dueAt: "2026-12-08T11:00:00.000Z", until: "2026-12-08T11:10:00.000Z", at: now)
        #expect(snooze.path == "/api/reminders/4/snooze")
        #expect(snooze.body["until"] as? String == "2026-12-08T11:10:00.000Z")
        #expect(PendingReminderAction(id: 4, kind: .done, dueAt: "x", at: now).body["until"] == nil)
        #expect(PendingReminderAction.keep(afterStatus: 0))
        #expect(PendingReminderAction.keep(afterStatus: 503))
        // Locked (423): kept, sent again once unlocked.
        #expect(PendingReminderAction.keep(afterStatus: 423))
        #expect(ReminderActionQueue.outcome(status: 423, skipped: false) == .failed)
        #expect(!PendingReminderAction.keep(afterStatus: 409))
        #expect(!PendingReminderAction.keep(afterStatus: 200))
        #expect(ReminderActionQueue.outcome(status: 0, skipped: false) == .failed)
        #expect(ReminderActionQueue.outcome(status: 200, skipped: true) == .skipped)
        #expect(ReminderActionQueue.outcome(status: 409, skipped: false) == .refused)
    }

    @Test func anOfflineSnoozeThenDoneAreBothKeptAndTheDoneFollowsTheSnooze() {
        let hubDue = "2026-12-08T11:00:00.000Z"
        let snooze = PendingReminderAction(id: 4, kind: .snooze, dueAt: hubDue, until: "2026-12-08T11:10:00.000Z", at: now)
        // The Done comes from the snoozed notification, which still carries the hub's time.
        let done = PendingReminderAction(id: 4, kind: .done, dueAt: hubDue, at: now)
        var queue = ReminderActionQueue.adding(snooze, to: [])
        queue = ReminderActionQueue.adding(done, to: queue)
        queue = ReminderActionQueue.adding(PendingReminderAction(id: 4, kind: .done, dueAt: hubDue, at: now), to: queue)
        #expect(queue.map(\.kind) == [.snooze, .done], "both kept, in order; the same tap twice once")
        // Not sent: nothing changes.
        #expect(ReminderActionQueue.settled(snooze, .failed, in: queue) == queue)
        // The hub carried out the snooze: the Done now names the snoozed time.
        let after = ReminderActionQueue.settled(snooze, .applied, in: queue)
        #expect(after.count == 1)
        #expect(after.first?.dueAt == "2026-12-08T11:10:00.000Z")
        // Skipped (its time had passed and it rang here): the Done keeps the hub's time.
        #expect(ReminderActionQueue.settled(snooze, .skipped, in: queue).first?.dueAt == hubDue)
        #expect(ReminderActionQueue.fresh(queue, now: now.addingTimeInterval(90_000)).isEmpty)
    }

    @Test func aSnoozeTappedHereIsLeftAloneUntilTheHubHasIt() {
        // Rings at 11:10 here; the hub still says 11:00, fired.
        let snoozed = ReminderSchedule.Scheduled(identifier: "reminder.4", id: 4, dueAt: "2026-12-08T11:10:00.000Z", text: "call mum", ring: true, hubDueAt: "2026-12-08T11:00:00.000Z")
        let waiting = ReminderSchedule.plan(reminders: [item(4, "2026-12-08T11:00:00.000Z", "fired")], pending: [snoozed], delivered: [], ring: true, now: now, holding: [4])
        #expect(waiting.remove.isEmpty)
        #expect(waiting.add.isEmpty)
        // The hub has it now: scheduled again so a later Done names the hub's new time.
        let synced = ReminderSchedule.plan(reminders: [item(4, "2026-12-08T11:10:00.000Z")], pending: [snoozed], delivered: [], ring: true, now: now)
        #expect(synced.add.map(\.id) == [4])
        #expect(ReminderSchedule.goingOff(4, "2026-12-08T11:10:00Z") == ReminderSchedule.goingOff(4, "2026-12-08T11:10:00.000Z"))
    }
}

@Suite struct Rebuffering {
    @Test func theLeadStartsSmallDoublesAndStops() {
        var rebuffer = Rebuffer()
        #expect(rebuffer.lead == 0)
        #expect(rebuffer.ranDry() == Rebuffer.minLead)
        #expect(rebuffer.ranDry() == Rebuffer.minLead * 2)
        #expect(rebuffer.ranDry() == Rebuffer.minLead * 4)
        #expect(rebuffer.ranDry() == Rebuffer.maxLead)
        #expect(rebuffer.ranDry() == Rebuffer.maxLead)
        #expect(rebuffer.underruns == 5)
    }

    /// Pieces of 0.4 s arriving every 0.55 s (rendering at ~73% of real time): without a lead
    /// every piece after the first follows a gap; with it, only a few do.
    @Test func slowRenderingGapsRarely() {
        var rebuffer = Rebuffer()
        var endsAt = 0.0
        var gaps = 0
        for piece in 0..<20 {
            let now = Double(piece) * 0.55
            var start = now
            if piece > 0, endsAt <= now {
                gaps += 1
                start = now + rebuffer.ranDry()
            } else if piece > 0 {
                start = endsAt
            }
            endsAt = start + 0.4
        }
        #expect(gaps <= 4)
    }

    @Test func fadesInFromSilence() {
        var samples = [Float](repeating: 1, count: 1_000)
        samples.withUnsafeMutableBufferPointer { Rebuffer.fadeIn($0, rate: 24_000) }
        let ramp = Int(24_000 * Rebuffer.fadeSeconds)
        #expect(samples[0] == 0)
        #expect(samples[ramp / 2] > 0.4 && samples[ramp / 2] < 0.6)
        #expect(samples[ramp] == 1)
        #expect(samples[999] == 1)
    }
}
