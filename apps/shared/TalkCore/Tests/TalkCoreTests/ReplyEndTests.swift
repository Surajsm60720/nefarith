import Foundation
import Testing
@testable import TalkCore

@Suite struct ReplyEnding {
    private func headers(_ map: [String: String]) -> (String) -> String? { { map[$0] } }

    @Test func readsWhatTheHubSaid() {
        #expect(ClipReply(status: 200, header: headers([:])) == .audio)
        #expect(ClipReply(status: 204, header: headers(["x-nef-speech-end": "1", "x-nef-clip-count": "3"])) == .end(count: 3))
        // An older hub's bare 204 is still the end.
        #expect(ClipReply(status: 204, header: headers([:])) == .end(count: nil))
        #expect(ClipReply(status: 204, header: headers(["x-nef-speech-pending": "1"])) == .pending)
        #expect(ClipReply(status: 502, header: headers(["x-nef-clip-failed": "1"])) == .failed)
        #expect(ClipReply(status: 500, header: headers([:])) == .failed)
        #expect(ClipReply(status: 404, header: headers([:])) == .missing)
        #expect(ClipReply(status: nil, header: headers([:])) == .unreachable)
    }

    @Test func endsOnlyAtTheEndMarkerHoweverLongTheGaps() {
        var end = ReplyEnd(now: 0)
        // Japanese: each clip takes seconds to render.
        #expect(end.step(.audio, now: 4, turnOpen: true) == .play)
        #expect(!end.overdue(10, turnOpen: false), "a 6 s render gap is a wait")
        #expect(end.step(.audio, now: 10, turnOpen: false) == .play)
        #expect(end.reason == nil)
        #expect(end.step(.end(count: 2), now: 10.5, turnOpen: false) == .end)
        #expect(end.reason == "end")
        #expect(end.clipCount == 2)
    }

    @Test func skipsAClipThatCouldntBeVoicedAndStillWaitsForTheEnd() {
        var end = ReplyEnd(now: 0)
        #expect(end.step(.audio, now: 1, turnOpen: false) == .play)
        #expect(end.step(.failed, now: 2, turnOpen: false) == .next)
        #expect(end.reason == nil)
        #expect(end.step(.audio, now: 3, turnOpen: false) == .play)
        #expect(end.step(.end(count: nil), now: 3.1, turnOpen: false) == .end)
    }

    @Test func givesUpAfterSeveralFailedClipsInARow() {
        var end = ReplyEnd(now: 0)
        for i in 1..<ReplyEnd.maxFailedInARow { #expect(end.step(.failed, now: Double(i), turnOpen: false) == .next) }
        #expect(end.step(.failed, now: 10, turnOpen: false) == .end)
        #expect(end.reason?.contains("in a row") == true)
    }

    @Test func asksAgainThenGivesUpAndSaysWhy() {
        var end = ReplyEnd(now: 0)
        #expect(end.step(.audio, now: 1, turnOpen: false) == .play)
        #expect(end.step(.unreachable, now: 1.5, turnOpen: false) == .retry)
        #expect(end.step(.pending, now: 5, turnOpen: false) == .retry)
        #expect(end.step(.pending, now: 1 + ReplyEnd.giveUpAfter, turnOpen: false) == .end)
        #expect(end.reason?.contains("no end of speech") == true)
    }

    @Test func waitsWhileHerWordsAreStillBeingWritten() {
        var end = ReplyEnd(now: 0)
        #expect(end.step(.audio, now: 1, turnOpen: true) == .play)
        #expect(!end.overdue(60, turnOpen: true), "a long tool call between sentences")
        #expect(end.step(.pending, now: 90, turnOpen: true) == .retry)
        end.progress(95) // her words are all written
        #expect(!end.overdue(95 + ReplyEnd.giveUpAfter - 1, turnOpen: false))
        #expect(end.overdue(95 + ReplyEnd.giveUpAfter, turnOpen: false))
    }

    @Test func anUnreachableHubIsGivenUpThirtySecondsAfterTheFirstFailedRequest() {
        var end = ReplyEnd(now: 0)
        #expect(end.step(.audio, now: 1, turnOpen: true) == .play)
        // A 40 s tool call: one failed request well after the last clip is asked again, not the end.
        #expect(end.step(.unreachable, now: 41, turnOpen: true) == .retry)
        #expect(end.step(.unreachable, now: 41 + ReplyEnd.giveUpAfter - 1, turnOpen: true) == .retry)
        #expect(end.step(.unreachable, now: 41 + ReplyEnd.giveUpAfter, turnOpen: true) == .end)
        #expect(end.reason?.contains("out of reach for 30 s") == true)
        // Any answer starts the count again.
        var flaky = ReplyEnd(now: 0)
        #expect(flaky.step(.unreachable, now: 1, turnOpen: true) == .retry)
        #expect(flaky.step(.pending, now: 20, turnOpen: true) == .retry)
        #expect(flaky.step(.unreachable, now: 25, turnOpen: true) == .retry)
        #expect(flaky.step(.unreachable, now: 25 + ReplyEnd.giveUpAfter - 1, turnOpen: true) == .retry)
        #expect(flaky.step(.unreachable, now: 25 + ReplyEnd.giveUpAfter, turnOpen: true) == .end)
    }

    @Test func aReplyForgottenMidWayEndsAndSaysWhy() {
        var end = ReplyEnd(now: 0)
        #expect(end.step(.audio, now: 1, turnOpen: true) == .play)
        #expect(end.step(.missing, now: 2, turnOpen: true) == .end)
        #expect(end.reason?.contains("doesn't know this reply") == true)
    }

    @Test func warnsWhenTheClipCountDiffers() {
        #expect(ReplyEnd.clipCountMismatch(asked: 3, count: 3) == nil)
        #expect(ReplyEnd.clipCountMismatch(asked: 3, count: nil) == nil)
        #expect(ReplyEnd.clipCountMismatch(asked: 2, count: 3) == "the hub said 3 clips, asked for 2")
    }
}

@MainActor
@Suite struct ReplySharing {
    @Test func aStaleReplyFinishingLateLeavesTheNewOneAlone() {
        let watches = ReplyWatches()
        let old = watches.begin(now: 0)
        let new = watches.begin(now: 1)
        watches.finish(old)
        #expect(watches.current === new)
        watches.finish(new)
        #expect(watches.current == nil)
    }

    @Test func aStaleTurnClosingLeavesTheNewTurnsWordsOpen() {
        var words = TurnWords()
        words.open(1)
        words.open(2)
        words.close(1)
        #expect(words.isOpen(2))
        #expect(!words.isOpen(1))
        words.close(2)
        #expect(!words.isOpen(2))
    }
}

/// A clip that never comes until it's cancelled (the hub holding the request).
private actor Gate {
    var open = false
    func set() { open = true }
}

@Suite struct ClipWaiting {
    @Test func aSlowClipIsWaitedFor() async {
        var clips = ClipPrefetch<Int>(fetch: { index in
            try? await Task.sleep(for: .milliseconds(150))
            return index
        })
        let got = await clips.take(2, every: 0.02, giveUp: { false })
        #expect(got == .some(2))
    }

    @Test func aGiveUpStopsTheWaitAndCancelsTheFetch() async {
        let cancelled = Gate()
        var clips = ClipPrefetch<Int>(fetch: { index in
            await withTaskCancellationHandler {
                try? await Task.sleep(for: .seconds(30))
            } onCancel: {
                Task { await cancelled.set() }
            }
            return index
        })
        let gate = Gate()
        Task {
            try? await Task.sleep(for: .milliseconds(60))
            await gate.set()
        }
        let started = Date()
        let got = await clips.take(0, every: 0.02, giveUp: { await gate.open })
        #expect(got == nil)
        #expect(Date().timeIntervalSince(started) < 2)
        for _ in 0..<50 where !(await cancelled.open) { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(await cancelled.open)
    }

    @Test func aFetchWithNoResponseIsNotAGiveUp() async {
        var clips = ClipPrefetch<Int>(fetch: { _ in nil })
        let got = await clips.take(0, every: 0.02, giveUp: { false })
        #expect(got == .some(nil))
        // A clip fetched ahead is the one taken.
        clips.prefetch(1)
        #expect(await clips.take(1, every: 0.02, giveUp: { false }) == .some(nil))
    }
}
