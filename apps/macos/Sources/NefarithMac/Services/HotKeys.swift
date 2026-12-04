import AppKit
import Carbon.HIToolbox

/// A global keyboard shortcut: a key code plus modifiers, stored as plain numbers so it
/// survives across keyboard layouts.
struct KeyShortcut: Codable, Hashable, Sendable {
    var keyCode: UInt32
    /// Carbon modifier flags (cmdKey, optionKey, controlKey, shiftKey).
    var modifiers: UInt32

    /// Option-Space: free on a stock Mac, one hand, close to how Spotlight and Siri feel.
    static let defaultTalk = KeyShortcut(keyCode: UInt32(kVK_Space), modifiers: UInt32(optionKey))

    init(keyCode: UInt32, modifiers: UInt32) {
        self.keyCode = keyCode
        self.modifiers = modifiers
    }

    init?(event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        var mods: UInt32 = 0
        if flags.contains(.command) { mods |= UInt32(cmdKey) }
        if flags.contains(.option) { mods |= UInt32(optionKey) }
        if flags.contains(.control) { mods |= UInt32(controlKey) }
        if flags.contains(.shift) { mods |= UInt32(shiftKey) }
        self.init(keyCode: UInt32(event.keyCode), modifiers: mods)
    }

    /// A global shortcut needs at least one of Command, Option or Control, or it would
    /// steal ordinary typing. Function keys are the exception.
    var isUsableGlobally: Bool {
        let strong = UInt32(cmdKey | optionKey | controlKey)
        return modifiers & strong != 0 || Self.functionKeys.contains(Int(keyCode))
    }

    /// Shortcuts macOS or common apps already own, so recording one gets a warning.
    var knownConflict: String? {
        let cmd = UInt32(cmdKey), opt = UInt32(optionKey), ctrl = UInt32(controlKey), shift = UInt32(shiftKey)
        switch (Int(keyCode), modifiers) {
        case (kVK_Space, cmd): return "Spotlight uses this."
        case (kVK_Space, cmd | opt): return "Finder search uses this."
        case (kVK_Space, ctrl): return "Switching input sources uses this."
        case (kVK_Space, ctrl | opt): return "Switching input sources uses this."
        case (kVK_Tab, cmd): return "The app switcher uses this."
        case (kVK_ANSI_Q, cmd), (kVK_ANSI_W, cmd), (kVK_ANSI_C, cmd), (kVK_ANSI_V, cmd), (kVK_ANSI_X, cmd), (kVK_ANSI_Z, cmd), (kVK_ANSI_A, cmd):
            return "Every app uses this."
        case (kVK_ANSI_3, cmd | shift), (kVK_ANSI_4, cmd | shift), (kVK_ANSI_5, cmd | shift):
            return "Screenshots use this."
        case (kVK_ANSI_Q, cmd | ctrl): return "Lock Screen uses this."
        default:
            _ = opt
            return nil
        }
    }

    /// The shortcut as macOS writes it in menus, e.g. "⌥Space".
    var displayString: String {
        var s = ""
        if modifiers & UInt32(controlKey) != 0 { s += "⌃" }
        if modifiers & UInt32(optionKey) != 0 { s += "⌥" }
        if modifiers & UInt32(shiftKey) != 0 { s += "⇧" }
        if modifiers & UInt32(cmdKey) != 0 { s += "⌘" }
        return s + Self.keyName(Int(keyCode))
    }

    private static let functionKeys: Set<Int> = [
        kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10,
        kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
    ]

    static func keyName(_ code: Int) -> String {
        switch code {
        case kVK_Space: return "Space"
        case kVK_Return: return "↩"
        case kVK_Tab: return "⇥"
        case kVK_Delete: return "⌫"
        case kVK_Escape: return "⎋"
        case kVK_LeftArrow: return "←"
        case kVK_RightArrow: return "→"
        case kVK_UpArrow: return "↑"
        case kVK_DownArrow: return "↓"
        case kVK_F1: return "F1"
        case kVK_F2: return "F2"
        case kVK_F3: return "F3"
        case kVK_F4: return "F4"
        case kVK_F5: return "F5"
        case kVK_F6: return "F6"
        case kVK_F7: return "F7"
        case kVK_F8: return "F8"
        case kVK_F9: return "F9"
        case kVK_F10: return "F10"
        case kVK_F11: return "F11"
        case kVK_F12: return "F12"
        case kVK_F13: return "F13"
        case kVK_F14: return "F14"
        case kVK_F15: return "F15"
        case kVK_F16: return "F16"
        case kVK_F17: return "F17"
        case kVK_F18: return "F18"
        case kVK_F19: return "F19"
        case kVK_F20: return "F20"
        default: return layoutCharacter(code) ?? "Key \(code)"
        }
    }

    /// The character the current keyboard layout prints for a key code.
    private static func layoutCharacter(_ code: Int) -> String? {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
        return data.withUnsafeBytes { buffer -> String? in
            guard let layout = buffer.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return nil }
            var dead: UInt32 = 0
            var chars = [UniChar](repeating: 0, count: 4)
            var length = 0
            let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()),
                                        OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, chars.count, &length, &chars)
            guard status == noErr, length > 0 else { return nil }
            return String(utf16CodeUnits: chars, count: length).uppercased()
        }
    }
}

/// Registers global shortcuts with Carbon's RegisterEventHotKey: no Accessibility
/// permission and no event tap, so it costs nothing while idle.
@MainActor
final class HotKeyCenter {
    static let shared = HotKeyCenter()

    private var refs: [UInt32: EventHotKeyRef] = [:]
    private var actions: [UInt32: () -> Void] = [:]
    private var nextID: UInt32 = 1
    private var handler: EventHandlerRef?
    private var escapeRef: EventHotKeyRef?
    private var escapeAction: (() -> Void)?
    private static let escapeID: UInt32 = .max

    private init() {}

    /// Replaces every registration. Returns the shortcuts macOS refused (taken by another app).
    @discardableResult
    func register(_ bindings: [(KeyShortcut, () -> Void)]) -> [KeyShortcut] {
        unregisterAll()
        installHandlerIfNeeded()
        var refused: [KeyShortcut] = []
        for (shortcut, action) in bindings {
            let id = nextID
            nextID += 1
            var ref: EventHotKeyRef?
            let hotKeyID = EventHotKeyID(signature: OSType(0x4E454652) /* NEFR */, id: id)
            let status = RegisterEventHotKey(shortcut.keyCode, shortcut.modifiers, hotKeyID, GetEventDispatcherTarget(), 0, &ref)
            if status == noErr, let ref {
                refs[id] = ref
                actions[id] = action
            } else {
                refused.append(shortcut)
            }
        }
        return refused
    }

    func unregisterAll() {
        for ref in refs.values { UnregisterEventHotKey(ref) }
        refs.removeAll()
        actions.removeAll()
    }

    /// Pause shortcuts while one is being recorded, so pressing the current one doesn't fire it.
    func suspend() { unregisterAll() }

    /// Plain Escape, held only while the listening pill is up (it's every other app's key
    /// the rest of the time). Kept apart from `register`, which replaces the owner's shortcuts.
    func setEscape(_ action: (() -> Void)?) {
        escapeAction = action
        if action != nil, escapeRef == nil {
            installHandlerIfNeeded()
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x4E454652), id: Self.escapeID)
            if RegisterEventHotKey(UInt32(kVK_Escape), 0, id, GetEventDispatcherTarget(), 0, &ref) == noErr { escapeRef = ref }
        } else if action == nil, let ref = escapeRef {
            UnregisterEventHotKey(ref)
            escapeRef = nil
        }
    }

    fileprivate func fire(_ id: UInt32) {
        if id == Self.escapeID { escapeAction?(); return }
        actions[id]?()
    }

    private func installHandlerIfNeeded() {
        guard handler == nil else { return }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetEventDispatcherTarget(), { _, event, _ -> OSStatus in
            var hotKeyID = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                              MemoryLayout<EventHotKeyID>.size, nil, &hotKeyID)
            let id = hotKeyID.id
            MainActor.assumeIsolated { HotKeyCenter.shared.fire(id) }
            return noErr
        }, 1, &spec, nil, &handler)
    }
}
