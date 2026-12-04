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
}
