import AppKit
import ApplicationServices
import Foundation

// Text fields on the screen (plan f-screen.2). With a screen look this Mac lists the editable text fields
// in the front window that isn't Nefarith's, through the Accessibility API: a short id, a label, the kind,
// and only whether a field already holds something, never what. Password fields are skipped whole: never
// listed, read or written. The hub fences the list as outside data (apps/hub/form-fill.ts) and her
// `fill_fields` tool may later ask, on the hub's `mac_request` (family `fields`, op `fill`), to write text
// into some of them. This Mac fills only fields from its latest look, only while that same window is in
// front, only right after the owner sent a message from here, and reads each one back. No clicks, no
// submitting, no paste. Nothing is logged but counts.
//
// The rules (what counts as a field, its label, the caps, the request and reply shapes) are pure and
// unit-tested with a fake tree; `AXFieldNode` and `FormFill` are the live parts.

/// The kinds of field listed, in the hub's words.
enum FieldKind: String, Sendable, Equatable {
    case textField, textArea, comboBox, searchField
}

/// What the label is read from, in the order tried.
struct FieldLabels: Sendable, Equatable {
    var title: String?
    /// The text of the element that titles it (`AXTitleUIElement`): a form's "Email" beside the box.
    var titleElement: String?
    var description: String?
    var placeholder: String?
    var help: String?
}

/// One node of an accessibility tree as the walk reads it: the live app's (`AXFieldNode`) or a test's.
protocol FieldNode {
    var role: String? { get }
    var subrole: String? { get }
    var children: [Self] { get }
    var labels: FieldLabels { get }
    /// It holds some text now (only whether: the text itself is never kept).
    var hasValue: Bool { get }
    /// Its value can be set from outside the app.
    var valueSettable: Bool { get }
    var enabled: Bool { get }
}

/// One field as listed for the hub.
struct ListedField: Sendable, Equatable {
    var id: Int
    var label: String
    var kind: FieldKind
    var filled: Bool
}

enum FormFieldRules {
    /// The most fields listed for one look (the hub's FIELDS_MAX).
    nonisolated static let maxFields = 40
    /// How deep the walk goes (web pages nest deep), how many nodes it visits, and for how long.
    nonisolated static let maxDepth = 48
    nonisolated static let maxVisited = 4000
    nonisolated static let budgetSeconds: Double = 0.3
    nonisolated static let labelMax = 80
    /// The most fields one fill writes, and characters per field (the hub's FILL_MAX_FIELDS, FILL_MAX_CHARS).
    nonisolated static let maxFills = 20
    nonisolated static let maxChars = 2000
    /// A look's fields can be filled this long after it (the hub's FIELDS_TTL_MS).
    nonisolated static let keepSeconds: Double = 600

    /// A password field, by role or subrole (Safari's `<input type=password>` is a text field with that subrole).
    nonisolated static func isSecure(role: String?, subrole: String?) -> Bool {
        role == "AXSecureTextField" || subrole == "AXSecureTextField"
    }

    /// The kind of a text field that may be listed, or nil for anything else (a password field included).
    nonisolated static func kind(role: String?, subrole: String?) -> FieldKind? {
        if isSecure(role: role, subrole: subrole) { return nil }
        switch role {
        case "AXTextField": return subrole == "AXSearchField" ? .searchField : .textField
        case "AXTextArea": return .textArea
        case "AXComboBox": return .comboBox
        default: return nil
        }
    }

    /// The first label that says something: its title, the element titling it, its description, its
    /// placeholder, then its help. Spaces collapsed, cut at `labelMax`. Empty when there's none.
    nonisolated static func label(_ labels: FieldLabels) -> String {
        for raw in [labels.title, labels.titleElement, labels.description, labels.placeholder, labels.help] {
            guard let raw else { continue }
            let text = raw.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
                .unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }.map(String.init).joined()
            if !text.isEmpty { return text.count > labelMax ? String(text.prefix(labelMax - 1)) + "…" : text }
        }
        return ""
    }

    /// The editable, enabled text fields under `root`, in tree order (roughly top to bottom), numbered
    /// from 1. Never enters a password field or a field's own insides. Stops at `maxFields`, `maxDepth`,
    /// `maxVisited`, or when `timeUp` says so.
    nonisolated static func walk<N: FieldNode>(_ root: N, timeUp: () -> Bool = { false }) -> [(node: N, field: ListedField)] {
        var found: [(node: N, field: ListedField)] = []
        var visited = 0
        // Depth first, children in order, without recursion: a deep page can't overflow the stack.
        var stack: [(node: N, depth: Int)] = [(root, 0)]
        while let (node, depth) = stack.popLast() {
            if found.count >= maxFields || visited >= maxVisited || timeUp() { break }
            visited += 1
            let role = node.role, subrole = node.subrole
            if isSecure(role: role, subrole: subrole) { continue }
            if let kind = kind(role: role, subrole: subrole) {
                if node.enabled, node.valueSettable {
                    found.append((node, ListedField(id: found.count + 1, label: label(node.labels), kind: kind, filled: node.hasValue)))
                }
                continue
            }
            guard depth < maxDepth else { continue }
            for child in node.children.reversed() { stack.append((child, depth + 1)) }
        }
        return found
    }

    /// Whether a fill may go ahead: the same app's same window is in front, and the look is recent.
    nonisolated static func sameWindow(lookedPID: Int32, frontPID: Int32?, windowsEqual: Bool, lookedAt: Date, now: Date) -> Bool {
        guard let frontPID, frontPID == lookedPID, windowsEqual else { return false }
        let age = now.timeIntervalSince(lookedAt)
        return age >= 0 && age <= keepSeconds
    }

    /// What was read back is what was written (line endings aside).
    nonisolated static func matches(written: String, readBack: String?) -> Bool {
        guard let readBack else { return false }
        let fold = { (text: String) in text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n") }
        return fold(written) == fold(readBack)
    }
}

/// How one field's fill went, in the hub's words (form-fill.ts).
enum FillOutcome: String, Sendable, Equatable {
    case filled, changed, notFound = "not_found", secure, readOnly = "read_only", failed
}

/// One request from the hub to fill fields from the latest look.
struct FillRequest: Sendable, Equatable {
    struct Fill: Sendable, Equatable {
        var id: Int
        var text: String
    }

    var id: String
    var token: String
    var fills: [Fill]

    /// `{id, family: "fields", op: "fill", params: {token, fills: [{id, text}]}}`; nil for anything else.
    /// A fill with no text, too much text, or a repeated field is dropped; at most `maxFills` are kept.
    nonisolated init?(json: [String: Any]) {
        guard let id = json["id"] as? String, UUID(uuidString: id) != nil,
              json["family"] as? String == "fields", json["op"] as? String == "fill",
              let params = json["params"] as? [String: Any],
              let token = params["token"] as? String, UUID(uuidString: token) != nil,
              let raw = params["fills"] as? [[String: Any]] else { return nil }
        var fills: [Fill] = []
        for entry in raw {
            guard fills.count < FormFieldRules.maxFills,
                  let field = (entry["id"] as? NSNumber)?.intValue, field >= 1,
                  let text = entry["text"] as? String, !text.isEmpty, text.count <= FormFieldRules.maxChars,
                  !fills.contains(where: { $0.id == field }) else { continue }
            fills.append(Fill(id: field, text: text))
        }
        guard !fills.isEmpty else { return nil }
        self.id = id
        self.token = token
        self.fills = fills
    }
}

/// The reply bodies, in the hub's shape (`{id, ok, data?, status?, error?}`). Never logged.
enum FillReply {
    nonisolated static func results(_ id: String, _ outcomes: [(id: Int, outcome: FillOutcome)]) -> [String: Any] {
        ["id": id, "ok": true, "data": ["results": outcomes.map { ["id": $0.id, "status": $0.outcome.rawValue] as [String: Any] }]]
    }

    nonisolated static func needsAccess(_ id: String) -> [String: Any] {
        ["id": id, "ok": false, "status": "needs_access", "error": "Accessibility isn't allowed for Nefarith in System Settings › Privacy & Security."]
    }

    nonisolated static func off(_ id: String) -> [String: Any] {
        ["id": id, "ok": false, "status": "off", "error": "\"Let her control apps and windows\" is off in Nefarith's Settings › Permissions."]
    }

    /// The window she looked at isn't in front any more, or the look is too old or not this Mac's latest.
    nonisolated static func windowChanged(_ id: String) -> [String: Any] {
        ["id": id, "ok": false, "status": "not_found", "error": "The window she looked at isn't in front any more."]
    }

    nonisolated static func notNow(_ id: String) -> [String: Any] {
        ["id": id, "ok": false, "status": "failed", "error": "This Mac fills fields only right after you ask on it."]
    }

    /// The fields of a look, for the screen reply's `fields`.
    nonisolated static func fields(token: String, app: String, window: String, listed: [ListedField]) -> [String: Any] {
        [
            "token": token,
            "app": app,
            "window": window,
            "items": listed.map { ["id": $0.id, "label": $0.label, "kind": $0.kind.rawValue, "filled": $0.filled] as [String: Any] },
        ]
    }
}

// MARK: - The live tree

/// An element of another app's accessibility tree.
struct AXFieldNode: FieldNode {
    let element: AXUIElement

    private func string(_ name: String) -> String? { WindowControl.attribute(element, name) as String? }

    var role: String? { string(kAXRoleAttribute) }
    var subrole: String? { string(kAXSubroleAttribute) }
    var children: [AXFieldNode] { ((WindowControl.attribute(element, kAXChildrenAttribute) as [AXUIElement]?) ?? []).map(AXFieldNode.init) }
    var labels: FieldLabels {
        let titled: AXUIElement? = WindowControl.attribute(element, kAXTitleUIElementAttribute)
        return FieldLabels(
            title: string(kAXTitleAttribute),
            titleElement: titled.flatMap { (WindowControl.attribute($0, kAXValueAttribute) as String?) ?? (WindowControl.attribute($0, kAXTitleAttribute) as String?) },
            description: string(kAXDescriptionAttribute),
            placeholder: string(kAXPlaceholderValueAttribute),
            help: string(kAXHelpAttribute))
    }
    var hasValue: Bool { !(string(kAXValueAttribute) ?? "").isEmpty }
    var valueSettable: Bool {
        var settable = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success && settable.boolValue
    }
    var enabled: Bool { (WindowControl.attribute(element, kAXEnabledAttribute) as Bool?) ?? true }
}

/// One look's fields: the window and its field elements, so a fill can reach only those.
final class FieldSnapshot: @unchecked Sendable {
    let token: String
    let pid: Int32
    let app: String
    let title: String
    let window: AXUIElement
    let elements: [Int: AXUIElement]
    let listed: [ListedField]
    let at: Date

    init(token: String = UUID().uuidString.lowercased(), pid: Int32, app: String, title: String, window: AXUIElement, elements: [Int: AXUIElement], listed: [ListedField], at: Date = Date()) {
        self.token = token
        self.pid = pid
        self.app = app
        self.title = title
        self.window = window
        self.elements = elements
        self.listed = listed
        self.at = at
    }

    var reply: [String: Any] { FillReply.fields(token: token, app: app, window: title, listed: listed) }
}

enum FormFill {
    /// The latest screen look's fields: replaced by each screen look, empty after a look with none.
    @MainActor static var latest: FieldSnapshot?

    /// The front app that isn't Nefarith, on the main actor (the same window the screen look is about).
    @MainActor
    static func frontApp() -> NSRunningApplication? {
        let own = ProcessInfo.processInfo.processIdentifier
        let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && $0.processIdentifier != own }
        return WindowControl.frontApp(own: own, apps: apps)
    }

    /// Reads the text fields of `pid`'s front window, within the time budget. Nil when there's no window
    /// or no field. Needs Accessibility (the caller checks).
    nonisolated static func read(pid: Int32, appName: String) -> FieldSnapshot? {
        let app = AXUIElementCreateApplication(pid)
        // A hung app can't hold the look up: each call gives up after a quarter second.
        AXUIElementSetMessagingTimeout(app, 0.25)
        // Chromium browsers and Electron apps build their web content's tree only when asked.
        _ = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        guard let window = WindowControl.frontWindow(of: app) else { return nil }
        let deadline = Date().addingTimeInterval(FormFieldRules.budgetSeconds)
        let found = FormFieldRules.walk(AXFieldNode(element: window)) { Date() >= deadline }
        guard !found.isEmpty else { return nil }
        let title = (WindowControl.attribute(window, kAXTitleAttribute) as String?) ?? ""
        return FieldSnapshot(
            pid: pid, app: appName, title: title, window: window,
            elements: Dictionary(uniqueKeysWithValues: found.map { ($0.field.id, $0.node.element) }),
            listed: found.map(\.field))
    }

    /// Answers one fill request and posts the reply. Never throws: a failure is the reply.
    @MainActor
    static func handle(_ request: FillRequest, model: AppModel) async {
        let reply: [String: Any]
        if !model.prefs.controlApps {
            reply = FillReply.off(request.id)
        } else if !CaptureRules.recentTurn(sentAt: model.turnSentAt, now: Date()) {
            // The hub's word alone isn't enough: the owner must have just asked on this Mac.
            NativeTalk.log("fill refused: no message sent from this Mac just now")
            reply = FillReply.notNow(request.id)
        } else if !AXIsProcessTrusted() {
            reply = FillReply.needsAccess(request.id)
        } else if let snapshot = latest, snapshot.token == request.token, let front = frontApp(),
                  FormFieldRules.sameWindow(
                      lookedPID: snapshot.pid, frontPID: front.processIdentifier,
                      windowsEqual: WindowControl.frontWindow(of: AXUIElementCreateApplication(front.processIdentifier)).map { CFEqual($0, snapshot.window) } ?? false,
                      lookedAt: snapshot.at, now: Date()) {
            let fills = request.fills
            let outcomes = await Task.detached { fill(fills, in: snapshot) }.value
            NativeTalk.log("fill: \(outcomes.filter { $0.outcome == .filled }.count) of \(outcomes.count) fields filled")
            reply = FillReply.results(request.id, outcomes)
        } else {
            NativeTalk.log("fill refused: the window she looked at isn't in front")
            reply = FillReply.windowChanged(request.id)
        }
        guard let body = try? JSONSerialization.data(withJSONObject: reply) else { return }
        await MacReplies.post(body)
    }

    /// Writes each fill into its field and reads it back. Only fields of this snapshot; never a password field.
    nonisolated static func fill(_ fills: [FillRequest.Fill], in snapshot: FieldSnapshot) -> [(id: Int, outcome: FillOutcome)] {
        fills.map { fill in
            guard let element = snapshot.elements[fill.id] else { return (fill.id, .notFound) }
            AXUIElementSetMessagingTimeout(element, 0.5)
            // Still there, and still not a password field (a page can swap a field's type).
            var role: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) == .success else { return (fill.id, .notFound) }
            let subrole: String? = WindowControl.attribute(element, kAXSubroleAttribute)
            if FormFieldRules.isSecure(role: role as? String, subrole: subrole) { return (fill.id, .secure) }
            guard FormFieldRules.kind(role: role as? String, subrole: subrole) != nil else { return (fill.id, .notFound) }
            guard AXFieldNode(element: element).valueSettable else { return (fill.id, .readOnly) }
            _ = WindowControl.set(element, kAXFocusedAttribute, kCFBooleanTrue)
            guard WindowControl.set(element, kAXValueAttribute, fill.text as CFString) else { return (fill.id, .failed) }
            let back: String? = WindowControl.attribute(element, kAXValueAttribute)
            return (fill.id, FormFieldRules.matches(written: fill.text, readBack: back) ? .filled : .changed)
        }
    }
}
