import AppKit
import ApplicationServices
import Foundation
import Testing
@testable import NefarithMac

// A live check of the Accessibility walk and fill (FormFields.swift) against a window of this test
// process: two text fields and a password field. Runs only with NEF_AX_LIVE=1 and Accessibility allowed
// for the terminal, since it needs a real window and macOS's permission.

@Suite struct FormFieldsLiveTests {
    @MainActor
    @Test(.enabled(if: ProcessInfo.processInfo.environment["NEF_AX_LIVE"] == "1" && AXIsProcessTrusted()))
    func walksAndFillsARealWindow() async throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.finishLaunching()
        let window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 400, height: 220), styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "Sign up"
        let name = NSTextField(frame: NSRect(x: 20, y: 160, width: 300, height: 24))
        name.placeholderString = "Full name"
        let email = NSTextField(frame: NSRect(x: 20, y: 120, width: 300, height: 24))
        email.placeholderString = "Email"
        email.stringValue = "old@example.com"
        let password = NSSecureTextField(frame: NSRect(x: 20, y: 80, width: 300, height: 24))
        password.placeholderString = "Password"
        for view in [name, email, password] { window.contentView?.addSubview(view) }
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        let pid = ProcessInfo.processInfo.processIdentifier
        // Off the main thread: macOS answers this process's own Accessibility questions on it.
        let work = Task.detached { () -> ([ListedField], [FillOutcome]) in
            let appElement = AXUIElementCreateApplication(pid)
            let windows: [AXUIElement] = WindowControl.attribute(appElement, kAXWindowsAttribute) ?? []
            guard let axWindow = windows.first(where: { (WindowControl.attribute($0, kAXTitleAttribute) as String?) == "Sign up" }) else { return ([], []) }
            let found = FormFieldRules.walk(AXFieldNode(element: axWindow))
            let snapshot = FieldSnapshot(pid: pid, app: "Tests", title: "Sign up", window: axWindow, elements: Dictionary(uniqueKeysWithValues: found.map { ($0.field.id, $0.node.element) }), listed: found.map(\.field))
            let outcomes = FormFill.fill([.init(id: 1, text: "Sam Owner"), .init(id: 2, text: "sam@example.com"), .init(id: 3, text: "nope")], in: snapshot)
            return (found.map(\.field), outcomes.map(\.outcome))
        }
        // The main run loop must turn for macOS to answer them.
        let finished = Finished()
        Task.detached { _ = await work.value; finished.set() }
        spinMainRunLoop(until: finished, seconds: 10)
        let (listed, outcomes) = await work.value
        #expect(listed.map(\.label) == ["Full name", "Email"])
        #expect(listed.map(\.filled) == [false, true])
        #expect(outcomes == [.filled, .filled, .notFound])
        #expect(name.stringValue == "Sam Owner")
        #expect(email.stringValue == "sam@example.com")
        #expect(password.stringValue == "")
    }
}

private final class Finished: @unchecked Sendable {
    private let lock = NSLock()
    private var flag = false
    var done: Bool { lock.withLock { flag } }
    func set() { lock.withLock { flag = true } }
}

/// Turns the main run loop until `finished` or the time is up (a plain function: not allowed in async code directly).
@MainActor
private func spinMainRunLoop(until finished: Finished, seconds: Double) {
    let deadline = Date().addingTimeInterval(seconds)
    while !finished.done, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
}
