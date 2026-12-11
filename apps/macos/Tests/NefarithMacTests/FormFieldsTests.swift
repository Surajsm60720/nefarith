import Foundation
import Testing
@testable import NefarithMac

// Text fields on the screen (FormFields.swift): what counts as a field, its label, password fields,
// the caps, the request and reply shapes. A fake tree stands in for another app's: no UI is read.

/// A node of a made-up accessibility tree.
private struct FakeNode: FieldNode {
    var role: String?
    var subrole: String? = nil
    var children: [FakeNode] = []
    var labels = FieldLabels()
    var hasValue = false
    var valueSettable = true
    var enabled = true

    static func field(_ label: String, role: String = "AXTextField", subrole: String? = nil, filled: Bool = false) -> FakeNode {
        FakeNode(role: role, subrole: subrole, labels: FieldLabels(description: label), hasValue: filled)
    }

    static func group(_ children: [FakeNode]) -> FakeNode { FakeNode(role: "AXGroup", children: children) }
}

@Suite struct FormFieldsTests {
    @Test func listsTextFieldsInOrderWithTheirKind() {
        let window = FakeNode(role: "AXWindow", children: [
            .group([.field("First name"), .field("Email", filled: true)]),
            FakeNode(role: "AXStaticText", labels: FieldLabels(title: "Not a field")),
            .group([.group([.field("Notes", role: "AXTextArea")])]),
            .field("Search", subrole: "AXSearchField"),
            .field("Country", role: "AXComboBox"),
            FakeNode(role: "AXButton", labels: FieldLabels(title: "Submit")),
        ])
        let listed = FormFieldRules.walk(window).map(\.field)
        #expect(listed == [
            ListedField(id: 1, label: "First name", kind: .textField, filled: false),
            ListedField(id: 2, label: "Email", kind: .textField, filled: true),
            ListedField(id: 3, label: "Notes", kind: .textArea, filled: false),
            ListedField(id: 4, label: "Search", kind: .searchField, filled: false),
            ListedField(id: 5, label: "Country", kind: .comboBox, filled: false),
        ])
    }

    @Test func neverListsAPasswordFieldOrWhatIsInsideIt() {
        let window = FakeNode(role: "AXWindow", children: [
            .field("Password", role: "AXSecureTextField"),
            .field("PIN", subrole: "AXSecureTextField"),
            FakeNode(role: "AXSecureTextField", children: [.field("Hidden inside")]),
            .field("Username"),
        ])
        #expect(FormFieldRules.walk(window).map(\.field.label) == ["Username"])
        #expect(FormFieldRules.isSecure(role: "AXTextField", subrole: "AXSecureTextField"))
        #expect(FormFieldRules.kind(role: "AXSecureTextField", subrole: nil) == nil)
    }

    @Test func skipsReadOnlyAndDisabledFields() {
        var readOnly = FakeNode.field("Total")
        readOnly.valueSettable = false
        var disabled = FakeNode.field("Locked")
        disabled.enabled = false
        let window = FakeNode(role: "AXWindow", children: [readOnly, disabled, .field("Name")])
        #expect(FormFieldRules.walk(window).map(\.field.label) == ["Name"])
    }

    @Test func picksTheFirstLabelThatSaysSomething() {
        #expect(FormFieldRules.label(FieldLabels(title: "Title", titleElement: "Beside", description: "Desc", placeholder: "Type here")) == "Title")
        #expect(FormFieldRules.label(FieldLabels(title: "  ", titleElement: "Email\naddress", description: "Desc")) == "Email address")
        #expect(FormFieldRules.label(FieldLabels(description: nil, placeholder: "you@example.com")) == "you@example.com")
        #expect(FormFieldRules.label(FieldLabels(help: "Your city")) == "Your city")
        #expect(FormFieldRules.label(FieldLabels()) == "")
        let long = FormFieldRules.label(FieldLabels(title: String(repeating: "a", count: 200)))
        #expect(long.count == FormFieldRules.labelMax && long.hasSuffix("…"))
    }

    @Test func stopsAtTheCaps() {
        // At most 40 fields.
        let many = FakeNode(role: "AXWindow", children: (1...60).map { .field("F\($0)") })
        let listed = FormFieldRules.walk(many).map(\.field)
        #expect(listed.count == FormFieldRules.maxFields)
        #expect(listed.last?.id == FormFieldRules.maxFields)
        // Not past the depth limit.
        var deep = FakeNode.field("Too deep")
        for _ in 0..<(FormFieldRules.maxDepth + 2) { deep = .group([deep]) }
        #expect(FormFieldRules.walk(FakeNode(role: "AXWindow", children: [deep, .field("Shallow")])).map(\.field.label) == ["Shallow"])
        // Out of time: nothing more is read.
        #expect(FormFieldRules.walk(many, timeUp: { true }).isEmpty)
    }

    @Test func fillsOnlyTheSameWindowSoonAfterTheLook() {
        let now = Date()
        #expect(FormFieldRules.sameWindow(lookedPID: 42, frontPID: 42, windowsEqual: true, lookedAt: now.addingTimeInterval(-30), now: now))
        #expect(!FormFieldRules.sameWindow(lookedPID: 42, frontPID: 7, windowsEqual: true, lookedAt: now, now: now))
        #expect(!FormFieldRules.sameWindow(lookedPID: 42, frontPID: 42, windowsEqual: false, lookedAt: now, now: now))
        #expect(!FormFieldRules.sameWindow(lookedPID: 42, frontPID: nil, windowsEqual: true, lookedAt: now, now: now))
        #expect(!FormFieldRules.sameWindow(lookedPID: 42, frontPID: 42, windowsEqual: true, lookedAt: now.addingTimeInterval(-FormFieldRules.keepSeconds - 1), now: now))
    }

    @Test func checksWhatWasReadBack() {
        #expect(FormFieldRules.matches(written: "Tokyo", readBack: "Tokyo"))
        #expect(FormFieldRules.matches(written: "a\nb", readBack: "a\r\nb"))
        #expect(!FormFieldRules.matches(written: "09012345678", readBack: "090-1234-5678"))
        #expect(!FormFieldRules.matches(written: "x", readBack: nil))
    }

    @Test func readsAFillRequestWithinItsCaps() throws {
        let id = UUID().uuidString, token = UUID().uuidString.lowercased()
        var fills: [[String: Any]] = [
            ["id": 1, "text": "Sam"],
            ["id": 1, "text": "again"],
            ["id": 2, "text": ""],
            ["id": 3, "text": String(repeating: "x", count: FormFieldRules.maxChars + 1)],
            ["id": "4", "text": "string id"],
            ["id": 0, "text": "zero"],
        ]
        fills += (5...40).map { ["id": $0, "text": "t\($0)"] }
        let request = try #require(FillRequest(json: ["id": id, "family": "fields", "op": "fill", "params": ["token": token, "fills": fills]]))
        #expect(request.token == token)
        #expect(request.fills.count == FormFieldRules.maxFills)
        #expect(request.fills.first == FillRequest.Fill(id: 1, text: "Sam"))
        #expect(!request.fills.contains { $0.id == 2 || $0.id == 3 || $0.id == 4 || $0.id == 0 })
        #expect(FillRequest(json: ["id": id, "family": "capture", "op": "fill", "params": ["token": token, "fills": fills]]) == nil)
        #expect(FillRequest(json: ["id": id, "family": "fields", "op": "fill", "params": ["token": "nope", "fills": fills]]) == nil)
        #expect(FillRequest(json: ["id": id, "family": "fields", "op": "fill", "params": ["token": token, "fills": [["id": 2, "text": ""]]]]) == nil)
        // A capture request is still a capture request.
        #expect(FillRequest(json: ["id": id, "family": "capture", "op": "screen", "params": [:]]) == nil)
    }

    @Test func shapesTheReplies() throws {
        let id = UUID().uuidString
        let results = FillReply.results(id, [(1, .filled), (2, .readOnly), (3, .secure), (4, .notFound), (5, .changed)])
        #expect(results["ok"] as? Bool == true)
        let list = try #require((results["data"] as? [String: Any])?["results"] as? [[String: Any]])
        #expect(list.map { $0["status"] as? String } == ["filled", "read_only", "secure", "not_found", "changed"])
        #expect(FillReply.windowChanged(id)["status"] as? String == "not_found")
        #expect(FillReply.needsAccess(id)["status"] as? String == "needs_access")
        #expect(FillReply.off(id)["status"] as? String == "off")
        let fields = FillReply.fields(token: "t", app: "Safari", window: "Sign up", listed: [ListedField(id: 1, label: "Email", kind: .textField, filled: true)])
        let items = try #require(fields["items"] as? [[String: Any]])
        #expect(items.first?["kind"] as? String == "textField")
        #expect(items.first?["filled"] as? Bool == true)
        // Only whether a field holds something: there's no value key.
        #expect(items.first?["value"] == nil)
        // The screen reply carries them, or says Accessibility is missing.
        let jpeg = Data([0xFF, 0xD8, 0xFF])
        let withFields = try #require(CaptureReply.image(id, jpeg: jpeg, width: 100, height: 50, fields: fields)["data"] as? [String: Any])
        #expect(withFields["fields"] != nil && withFields["fieldsAccess"] == nil)
        let noAccess = try #require(CaptureReply.image(id, jpeg: jpeg, width: 100, height: 50, fieldsAccess: false)["data"] as? [String: Any])
        #expect(noAccess["fieldsAccess"] as? Bool == false && noAccess["fields"] == nil)
    }
}
