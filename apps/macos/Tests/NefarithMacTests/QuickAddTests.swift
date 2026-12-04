import Foundation
import Testing
@testable import NefarithMac

@Suite struct QuickAddTimes {
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Kolkata")!
        return c
    }

    private func at(_ hour: Int, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: hour, minute: minute))!
    }

    @Test func morningOffersSixPmAndTomorrow() {
        let presets = QuickAddTime.presets(now: at(10), calendar: calendar)
        #expect(presets.map(\.id) == ["20m", "1h", "evening", "tomorrow"])
        #expect(presets[0].date == at(10, 20))
        #expect(presets[2].label == "6 pm")
        #expect(presets[2].date == at(18))
        let nine = calendar.date(from: DateComponents(year: 2026, month: 12, day: 5, hour: 9))!
        #expect(presets[3].date == nine)
    }

    @Test func lateAfternoonMovesTheEveningToEight() {
        let presets = QuickAddTime.presets(now: at(17), calendar: calendar)
        #expect(presets.first { $0.id == "evening" }?.label == "8 pm")
    }

    @Test func lateEveningDropsTheEveningChip() {
        let presets = QuickAddTime.presets(now: at(21, 30), calendar: calendar)
        #expect(presets.map(\.id) == ["20m", "1h", "tomorrow"])
    }

    @Test func remindersGoWithTheMacsOffset() {
        let date = at(18)
        let text = HubClient.isoWithOffset(date, timeZone: TimeZone(identifier: "Asia/Kolkata")!)
        #expect(text == "2026-12-04T18:00:00+05:30")
        // The hub's OFFSET_PATTERN in apps/hub/reminders.ts.
        #expect(text.range(of: #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:?\d{2})$"#, options: .regularExpression) != nil)
    }

    @Test func ownTimeStartsAtTheNextSensibleHour() {
        #expect(QuickAddTime.suggested(now: at(10, 20), calendar: calendar) == at(11))
        // Less than 15 minutes to the hour: the hour after.
        #expect(QuickAddTime.suggested(now: at(10, 50), calendar: calendar) == at(12))
    }

    @Test func ownTimeInThePastIsRefused() {
        #expect(QuickAddTime.problem(at(9), now: at(10)) == "That time has passed. Pick a later one.")
        #expect(QuickAddTime.problem(at(10), now: at(10)) != nil)
        #expect(QuickAddTime.problem(at(10, 1), now: at(10)) == nil)
    }

    @Test func ownTimeIsSaidPlainly() {
        let now = at(10)
        #expect(QuickAddTime.spoken(at(16, 30), now: now, calendar: calendar) == "4:30 pm today")
        let tomorrow = calendar.date(from: DateComponents(year: 2026, month: 12, day: 5, hour: 9))!
        #expect(QuickAddTime.spoken(tomorrow, now: now, calendar: calendar) == "9:00 am tomorrow")
        let monday = calendar.date(from: DateComponents(year: 2026, month: 12, day: 7, hour: 18))!
        #expect(QuickAddTime.spoken(monday, now: now, calendar: calendar) == "Monday at 6:00 pm")
        let later = calendar.date(from: DateComponents(year: 2026, month: 12, day: 18, hour: 18))!
        #expect(QuickAddTime.spoken(later, now: now, calendar: calendar) == "Fri 18 Dec at 6:00 pm")
        #expect(QuickAddTime.until(at(12, 10), now: now) == "in 2 h 10 min")
        #expect(QuickAddTime.until(at(10, 25), now: now) == "in 25 min")
    }

    @Test func todayAndTomorrowKeepTheTime() {
        let now = at(10)
        let tomorrowFour = QuickAddTime.moving(at(16, 30), toDayOffset: 1, from: now, calendar: calendar)
        #expect(tomorrowFour == calendar.date(from: DateComponents(year: 2026, month: 12, day: 5, hour: 16, minute: 30))!)
        #expect(QuickAddTime.isDay(tomorrowFour, offset: 1, from: now, calendar: calendar))
        #expect(QuickAddTime.moving(tomorrowFour, toDayOffset: 0, from: now, calendar: calendar) == at(16, 30))
    }
}
