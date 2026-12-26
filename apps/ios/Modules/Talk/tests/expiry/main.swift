import Foundation

// Checks for ../../ios/ExpiryPure.swift, without the app: `bun run test:native` (apps/ios).

var failures = 0
var checks = 0
func expect(_ condition: @autoclosure () -> Bool, _ what: String, line: Int = #line) {
    checks += 1
    if !condition() {
        failures += 1
        print("FAIL line \(line): \(what)")
    }
}

var calendar = Calendar(identifier: .gregorian)
calendar.timeZone = TimeZone(identifier: "Asia/Kolkata")!
func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

// MARK: The profile

let plist = """
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CreationDate</key><date>2026-12-17T05:41:00Z</date><key>ExpirationDate</key><date>2026-12-24T05:41:00Z</date></dict></plist>
"""
/// Signed bytes on both sides, not valid text, as in the real file.
let signed = Data([0x30, 0x82, 0xFF, 0x00, 0xFE]) + Data(plist.utf8) + Data([0xA0, 0x82, 0xFF, 0x00])
expect(ExpiryProfile.expirationDate(in: signed) == at("2026-12-24T05:41:00Z"), "the date inside the signature")
expect(ExpiryProfile.expirationDate(in: Data([1, 2, 3])) == nil, "not a profile")
expect(ExpiryProfile.expirationDate(in: Data()) == nil, "an empty file")
expect(ExpiryProfile.expirationDate(in: Data(plist.utf8).prefix(120)) == nil, "cut short")
expect(ExpiryProfile.expirationDate(in: Data(plist.replacingOccurrences(of: "ExpirationDate", with: "Other").utf8)) == nil, "no date in it")
// A slice whose indices don't start at 0.
expect(ExpiryProfile.expirationDate(in: (Data([9, 9, 9]) + signed).dropFirst(3)) == at("2026-12-24T05:41:00Z"), "a slice")

// MARK: The alerts

let expiry = at("2026-12-24T05:41:00Z") // 11:11 in Kolkata
let both = ExpiryPlan.alerts(expiry: expiry, now: at("2026-12-20T00:00:00Z"), calendar: calendar)
expect(both.map(\.id) == ExpiryPlan.ids, "both ahead")
expect(both.first?.at == at("2026-12-23T05:41:00Z"), "a day before")
expect(both.first?.text == "Nefarith stops opening tomorrow at 11:11. Install it again from your Mac.", "tomorrow")
expect(both.last?.at == at("2026-12-24T02:41:00Z"), "3 hours before")
expect(both.last?.text == "Nefarith stops opening today at 11:11. Install it again from your Mac.", "today")
let late = ExpiryPlan.alerts(expiry: expiry, now: at("2026-12-23T12:00:00Z"), calendar: calendar)
expect(late.map(\.id) == ["expiry.hours"], "under a day left: only the last one")
expect(ExpiryPlan.alerts(expiry: expiry, now: expiry, calendar: calendar).isEmpty, "over: nothing")
let night = ExpiryPlan.alerts(expiry: at("2026-12-23T20:00:00Z"), now: at("2026-12-20T00:00:00Z"), calendar: calendar)
expect(night.last?.text.contains("tomorrow at 01:30") == true, "3 hours before 01:30 is the evening before")

print("\(checks - failures)/\(checks) app expiry checks passed")
exit(failures == 0 ? 0 : 1)
