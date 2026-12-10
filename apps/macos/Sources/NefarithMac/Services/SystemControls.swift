import AppKit
import AudioToolbox
import CoreAudio
import CoreGraphics
import Foundation

/// Sound, screen and music on this Mac, for a turn's `{type:"system", op, level?}` action (the hub's
/// `control_system`, or a plain command it read: apps/hub/system-controls.ts). Each op is carried out
/// here and reported back honestly (`NativeTalk.MacReport`): she only says it's done when it is.
///
/// Routes, as checked on an Apple Silicon MacBook (macOS 27):
/// - Volume and mute: CoreAudio, on the default output device (public API).
/// - Screen brightness: DisplayServices (private, loaded at run time), built-in display only. An
///   external display's brightness isn't reachable this way, and she says so.
/// - Keyboard backlight: CoreBrightness's `KeyboardBrightnessClient` (private, loaded at run time).
/// - Music and Spotify: AppleScript (`MediaPlayers`). macOS asks the owner once per app (Automation).
///   Her media ops can't see or reach browser audio and video: MediaRemote is closed to apps like this
///   one since macOS 15.4. Only the pause while she talks reaches other apps (`AudioSources`, `MediaKey`).
/// - Do Not Disturb: no public switch. She runs a shortcut the owner made once (`FocusShortcuts`).
struct SystemCommand: Equatable, Sendable {
    enum Op: String, CaseIterable, Sendable {
        case nowPlaying = "now_playing", play, pause, next, previous
        case volumeSet = "volume_set", volumeUp = "volume_up", volumeDown = "volume_down", mute, unmute
        case brightnessSet = "brightness_set", brightnessUp = "brightness_up", brightnessDown = "brightness_down"
        case keyboardSet = "keyboard_set", keyboardUp = "keyboard_up", keyboardDown = "keyboard_down"
        case focusOn = "focus_on", focusOff = "focus_off"

        var takesLevel: Bool { self == .volumeSet || self == .brightnessSet || self == .keyboardSet }
        var isMedia: Bool { [.nowPlaying, .play, .pause, .next, .previous].contains(self) }
    }

    let op: Op
    /// 0...1, for the *_set ops.
    let level: Double?

    /// From a turn's action (`{type:"system", op, level?}`); nil if it isn't one.
    init?(_ data: [String: Any]) {
        guard data["type"] as? String == "system", let raw = data["op"] as? String, let op = Op(rawValue: raw) else { return nil }
        let percent = (data["level"] as? NSNumber)?.doubleValue
        if op.takesLevel {
            guard let percent, percent >= 0, percent <= 100 else { return nil }
            level = percent / 100
        } else {
            level = nil
        }
        self.op = op
    }

    init(op: Op, level: Double? = nil) {
        self.op = op
        self.level = level
    }
}

/// What came of one: a status from apps/hub/mac-results.ts and a few words.
struct SystemOutcome: Equatable, Sendable {
    var status: String
    var detail: String?
    static func done(_ detail: String? = nil) -> SystemOutcome { SystemOutcome(status: "done", detail: detail) }
}

enum SystemLevels {
    /// One "turn it up": two presses of the volume or brightness key.
    static let step = 0.125

    /// The level after a step up or down, snapped to sixteenths like the keys, in 0...1.
    static func stepped(_ current: Double, up: Bool, floor: Double = 0) -> Double {
        let next = current + (up ? step : -step)
        let snapped = (next * 16).rounded() / 16
        return min(1, max(floor, snapped))
    }

    /// "40%".
    static func percent(_ value: Double) -> String { "\(Int((value * 100).rounded()))%" }

    /// The lowest brightness she sets: never a black screen the owner can't read to fix.
    static let minimumBrightness = 0.06
}

@MainActor
enum SystemControls {
    /// Carries one out. Media ops go through `media` (which also knows what's playing).
    static func perform(_ command: SystemCommand, media: MediaWatch?) async -> SystemOutcome {
        switch command.op {
        case .nowPlaying, .play, .pause, .next, .previous:
            guard let media else { return SystemOutcome(status: "failed", detail: "music control isn't running") }
            return await media.perform(command.op)
        case .volumeSet, .volumeUp, .volumeDown, .mute, .unmute:
            return SystemVolume.perform(command)
        case .brightnessSet, .brightnessUp, .brightnessDown:
            return DisplayBrightness.perform(command)
        case .keyboardSet, .keyboardUp, .keyboardDown:
            return KeyboardBacklight.perform(command)
        case .focusOn, .focusOff:
            return await FocusShortcuts.run(on: command.op == .focusOn)
        }
    }
}

// MARK: Volume

/// The default output device's volume and mute (CoreAudio).
enum SystemVolume {
    static func defaultOutput() -> AudioObjectID? {
        var device = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr, device != kAudioObjectUnknown else { return nil }
        return device
    }

    private static func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
    }

    /// 0...1, or nil when this output has no volume of its own (some HDMI or AirPlay outputs).
    static func volume(_ device: AudioObjectID? = defaultOutput()) -> Double? {
        guard let device else { return nil }
        var address = address(kAudioHardwareServiceDeviceProperty_VirtualMainVolume)
        var value: Float32 = 0
        var size = UInt32(MemoryLayout<Float32>.size)
        guard AudioObjectHasProperty(device, &address), AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else { return nil }
        return Double(value)
    }

    @discardableResult
    static func setVolume(_ value: Double, _ device: AudioObjectID? = defaultOutput()) -> Bool {
        guard let device else { return false }
        var address = address(kAudioHardwareServiceDeviceProperty_VirtualMainVolume)
        var settable: DarwinBoolean = false
        guard AudioObjectHasProperty(device, &address), AudioObjectIsPropertySettable(device, &address, &settable) == noErr, settable.boolValue else { return false }
        var level = Float32(min(1, max(0, value)))
        return AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(MemoryLayout<Float32>.size), &level) == noErr
    }

    static func muted(_ device: AudioObjectID? = defaultOutput()) -> Bool? {
        guard let device else { return nil }
        var address = address(kAudioDevicePropertyMute)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectHasProperty(device, &address), AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value != 0
    }

    @discardableResult
    static func setMuted(_ on: Bool, _ device: AudioObjectID? = defaultOutput()) -> Bool {
        guard let device else { return false }
        var address = address(kAudioDevicePropertyMute)
        var settable: DarwinBoolean = false
        guard AudioObjectHasProperty(device, &address), AudioObjectIsPropertySettable(device, &address, &settable) == noErr, settable.boolValue else { return false }
        var value: UInt32 = on ? 1 : 0
        return AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(MemoryLayout<UInt32>.size), &value) == noErr
    }

    static func perform(_ command: SystemCommand) -> SystemOutcome {
        guard let device = defaultOutput() else { return SystemOutcome(status: "failed", detail: "no sound output found") }
        let name = AudioOutputWatch.deviceName(device) ?? "this output"
        switch command.op {
        case .mute, .unmute:
            let on = command.op == .mute
            guard setMuted(on, device) else { return SystemOutcome(status: "unsupported", detail: "\(name) can't be muted from here") }
            return muted(device) == on ? .done(on ? "muted" : "sound back on at \(volume(device).map(SystemLevels.percent) ?? "its old level")") : SystemOutcome(status: "failed", detail: "it didn't change")
        default:
            guard let current = volume(device) else { return SystemOutcome(status: "unsupported", detail: "\(name) has no volume Nefarith can change; use its own controls") }
            let target: Double = switch command.op {
            case .volumeSet: command.level ?? current
            case .volumeUp: SystemLevels.stepped(current, up: true)
            default: SystemLevels.stepped(current, up: false)
            }
            guard setVolume(target, device) else { return SystemOutcome(status: "unsupported", detail: "\(name)'s volume can't be changed from here") }
            // Turning it up (or to a level above nothing) unmutes, as the keys do.
            if target > 0, muted(device) == true { setMuted(false, device) }
            let now = volume(device) ?? target
            guard abs(now - target) < 0.02 else { return SystemOutcome(status: "failed", detail: "the volume stayed at \(SystemLevels.percent(now))") }
            if command.op == .volumeDown, current <= 0.001 { return .done("it was already at 0%") }
            if command.op == .volumeUp, current >= 0.999 { return .done("it was already at 100%") }
            return .done("now \(SystemLevels.percent(now))")
        }
    }
}

// MARK: Screen brightness

/// The built-in display's brightness, through DisplayServices (private; loaded at run time so a
/// change in it can never stop the app from starting).
enum DisplayBrightness {
    private typealias Get = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
    private typealias Set = @convention(c) (CGDirectDisplayID, Float) -> Int32
    private typealias Can = @convention(c) (CGDirectDisplayID) -> Bool

    private nonisolated(unsafe) static let handle = dlopen("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices", RTLD_NOW)
    private static func symbol<T>(_ name: String, _: T.Type) -> T? {
        guard let handle, let pointer = dlsym(handle, name) else { return nil }
        return unsafeBitCast(pointer, to: T.self)
    }

    /// The built-in display, if one is on.
    static func builtIn() -> CGDirectDisplayID? {
        var count: UInt32 = 0
        var displays = [CGDirectDisplayID](repeating: 0, count: 16)
        guard CGGetOnlineDisplayList(16, &displays, &count) == .success else { return nil }
        return displays.prefix(Int(count)).first { CGDisplayIsBuiltin($0) != 0 && CGDisplayIsAsleep($0) == 0 }
    }

    static func brightness(_ display: CGDirectDisplayID) -> Double? {
        guard let get = symbol("DisplayServicesGetBrightness", Get.self) else { return nil }
        var value: Float = -1
        guard get(display, &value) == 0, value >= 0 else { return nil }
        return Double(value)
    }

    static func setBrightness(_ value: Double, _ display: CGDirectDisplayID) -> Bool {
        guard let set = symbol("DisplayServicesSetBrightness", Set.self) else { return false }
        if let can = symbol("DisplayServicesCanChangeBrightness", Can.self), !can(display) { return false }
        return set(display, Float(min(1, max(0, value)))) == 0
    }

    static func perform(_ command: SystemCommand) -> SystemOutcome {
        guard let display = builtIn() else {
            return SystemOutcome(status: "unsupported", detail: "only the built-in screen's brightness can be changed, and it's off or closed")
        }
        guard let current = brightness(display) else { return SystemOutcome(status: "unsupported", detail: "this Mac doesn't let Nefarith read the brightness") }
        let wanted: Double = switch command.op {
        case .brightnessSet: command.level ?? current
        case .brightnessUp: SystemLevels.stepped(current, up: true)
        default: SystemLevels.stepped(current, up: false, floor: SystemLevels.minimumBrightness)
        }
        let target = max(SystemLevels.minimumBrightness, wanted)
        guard setBrightness(target, display) else { return SystemOutcome(status: "unsupported", detail: "this Mac doesn't let Nefarith change the brightness") }
        let now = brightness(display) ?? target
        guard abs(now - target) < 0.02 else { return SystemOutcome(status: "failed", detail: "the brightness stayed at \(SystemLevels.percent(now))") }
        if command.op == .brightnessSet, wanted < target { return .done("now \(SystemLevels.percent(now)), the lowest she sets so the screen stays readable") }
        return .done("now \(SystemLevels.percent(now))")
    }
}

// MARK: Keyboard backlight

/// The keyboard backlight, through CoreBrightness's `KeyboardBrightnessClient` (private; loaded at
/// run time). macOS may still dim it by itself in bright light or when the keyboard is idle.
@MainActor
enum KeyboardBacklight {
    private typealias GetF = @convention(c) (AnyObject, Selector, UInt64) -> Float
    private typealias SetF = @convention(c) (AnyObject, Selector, Float, UInt64) -> Bool

    private static let client: NSObject? = {
        guard dlopen("/System/Library/PrivateFrameworks/CoreBrightness.framework/CoreBrightness", RTLD_NOW) != nil,
              let type = NSClassFromString("KeyboardBrightnessClient") as? NSObject.Type else { return nil }
        let client = type.init()
        let needed = ["copyKeyboardBacklightIDs", "brightnessForKeyboard:", "setBrightness:forKeyboard:"]
        return needed.allSatisfy { client.responds(to: NSSelectorFromString($0)) } ? client : nil
    }()

    /// The built-in keyboard's backlight id, if there is one.
    static func keyboard() -> UInt64? {
        guard let client, let ids = client.perform(NSSelectorFromString("copyKeyboardBacklightIDs"))?.takeRetainedValue() as? [NSNumber] else { return nil }
        return ids.first?.uint64Value
    }

    static func brightness(_ id: UInt64) -> Double? {
        guard let client else { return nil }
        let selector = NSSelectorFromString("brightnessForKeyboard:")
        let get = unsafeBitCast(client.method(for: selector), to: GetF.self)
        let value = get(client, selector, id)
        return value.isFinite && value >= 0 ? Double(value) : nil
    }

    static func setBrightness(_ value: Double, _ id: UInt64) -> Bool {
        guard let client else { return false }
        let selector = NSSelectorFromString("setBrightness:forKeyboard:")
        let set = unsafeBitCast(client.method(for: selector), to: SetF.self)
        return set(client, selector, Float(min(1, max(0, value))), id)
    }

    static func perform(_ command: SystemCommand) -> SystemOutcome {
        guard let id = keyboard() else { return SystemOutcome(status: "unsupported", detail: "no keyboard backlight Nefarith can reach on this Mac") }
        guard let current = brightness(id) else { return SystemOutcome(status: "unsupported", detail: "the keyboard backlight can't be read") }
        let target: Double = switch command.op {
        case .keyboardSet: command.level ?? current
        case .keyboardUp: SystemLevels.stepped(current, up: true)
        default: SystemLevels.stepped(current, up: false)
        }
        guard setBrightness(target, id) else { return SystemOutcome(status: "failed", detail: "the keyboard backlight didn't change") }
        let now = brightness(id) ?? target
        return .done(now < 0.01 ? "off" : "now \(SystemLevels.percent(now))")
    }
}

// MARK: Do Not Disturb

/// Do Not Disturb has no public switch on macOS. She runs one of two shortcuts the owner makes once in
/// Shortcuts (each a single "Set Focus" action: Do Not Disturb, On or Off). Without them nothing
/// happens and she says what to make; a shortcut that ran is reported as run, nothing more.
enum FocusShortcuts {
    static let on = "Nefarith Focus On"
    static let off = "Nefarith Focus Off"

    /// What the owner makes, in her words.
    static func howTo(_ name: String, on: Bool) -> String {
        "make a shortcut named “\(name)” in the Shortcuts app first: one “Set Focus” action, Do Not Disturb, turned \(on ? "On" : "Off")"
    }

    static func run(on: Bool) async -> SystemOutcome {
        let name = on ? Self.on : Self.off
        // Never through a shell: the name goes in as one argument.
        let list = await Shell.run("/usr/bin/shortcuts", ["list"], timeout: 10)
        guard list.ok else { return SystemOutcome(status: "failed", detail: "the Shortcuts app didn't answer") }
        guard hasShortcut(name, in: list.output) else { return SystemOutcome(status: "unsupported", detail: howTo(name, on: on)) }
        guard await Shell.run("/usr/bin/shortcuts", ["run", name], timeout: 20).ok else {
            return SystemOutcome(status: "failed", detail: "the shortcut “\(name)” didn't finish")
        }
        return .done("ran the shortcut “\(name)”")
    }

    /// `shortcuts list` prints one name a line.
    nonisolated static func hasShortcut(_ name: String, in list: String) -> Bool {
        list.split(whereSeparator: \.isNewline).contains { $0.trimmingCharacters(in: .whitespaces).caseInsensitiveCompare(name) == .orderedSame }
    }
}
