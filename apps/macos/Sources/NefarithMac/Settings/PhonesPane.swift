import AppKit
import SwiftUI

/// Settings › iPhone: let the iPhone app connect (over Tailscale, and on home Wi‑Fi if the owner
/// asks), pair one with a QR code or a 6-digit code, and see, rename or remove linked devices.
/// The web counterpart is apps/web/src/PhonesPanel.tsx. A code is made only while the pane is on
/// screen, and a new one replaces it when it runs out or a phone uses it.
struct PhonesPane: View {
    @Environment(AppModel.self) private var model
    @State private var access: PhoneAccessStatus?
    @State private var devices: [LinkedDevice]?
    @State private var offer: PairingOffer?
    @State private var error: String?
    @State private var saving = false
    @State private var visible = false

    var body: some View {
        // Access and your iPhones on the left; the code to pair one on the right.
        SettingsColumns {
            accessCard
            if let error {
                Text(error).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Theme.Space.xs)
            }
            if access?.isOpen == true, let offer {
                AddPhoneCard(offer: offer, newCode: { Task { await issue() } })
                    .settingsColumn(.trailing)
            }
            // Under access while a code shows on the right; beside it otherwise.
            DevicesCard(devices: devices, failed: { error = $0 }, changed: { Task { await loadDevices() } })
                .settingsColumn(.auto)
        }
        .background(WindowVisibility(visible: $visible))
        .task(id: model.services.hub.isUp) {
            guard model.services.hub.isUp else { return }
            await loadAccess()
            await loadDevices()
        }
        .onChange(of: model.devicesChange) { _, change in
            Task {
                if change.kind == "access" { await loadAccess() } else { await loadDevices() }
                // The code on screen was just used: a fresh one at once.
                if change.kind == "paired" { offer = nil }
            }
        }
        // A code only while the pane is on screen with the listener open; a new one when the
        // networks change (the link carries the addresses) or the old one is used or runs out.
        .onChange(of: networks) { offer = nil }
        // A code only while the pane is on screen with the listener open; a new one when the
        // networks change (the link carries the addresses) or the old one is used or runs out.
        .task(id: CodeKey(open: visible && access?.isOpen == true, code: offer?.code)) {
            guard visible, access?.isOpen == true else {
                offer = nil
                return
            }
            if let offer, let expiry = offer.expiry, expiry > .now {
                try? await Task.sleep(for: .seconds(expiry.timeIntervalSinceNow + 0.2))
            }
            // A failed try waits a while rather than going again at once.
            while !Task.isCancelled, !(await issue()) {
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    private var networks: [Bool] { [access?.tailnet ?? false, access?.lan ?? false] }

    private struct CodeKey: Equatable {
        var open: Bool
        var code: String?
    }

    // MARK: Phone access

    private var accessCard: some View {
        SettingsCard(title: "Phone access") {
            CardRow(divider: access?.isOn == true) {
                BadgeLabel(symbol: "iphone", title: "Let your iPhone connect", detail: access?.forced.tailnet == true ? PhoneLink.forcedNote : "Through Tailscale, at home or away.", her: true)
            } trailing: {
                Toggle("Let your iPhone connect", isOn: Binding(
                    get: { access?.tailnet ?? false },
                    set: { on in setNetworks(tailnet: on, lan: on ? (access?.lan ?? false) : false) }))
                    .labelsHidden().toggleStyle(.flow)
                    .disabled(access == nil || saving || access?.forced.tailnet == true)
            }
            if let access, access.isOn {
                CardRow(divider: PhoneLink.status(access) != nil) {
                    BadgeLabel(symbol: "globe", title: "Also on your home Wi‑Fi", detail: access.forced.lan ? PhoneLink.forcedNote : PhoneLink.lanNote)
                } trailing: {
                    Toggle("Also on your home Wi‑Fi", isOn: Binding(
                        get: { access.lan },
                        set: { on in setNetworks(tailnet: access.tailnet, lan: on) }))
                        .labelsHidden().toggleStyle(.flow)
                        .disabled(saving || access.forced.lan)
                }
                if let status = PhoneLink.status(access) {
                    CardRow(divider: false) {
                        StatusLabel(text: status.text, tone: status.tone == .ok ? .ok : status.tone == .warning ? .warning : .busy)
                            .fixedSize(horizontal: false, vertical: true)
                    } trailing: {
                        EmptyView()
                    }
                }
            }
        }
    }

    // MARK: Calls

    private func setNetworks(tailnet: Bool, lan: Bool) {
        guard !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                access = try await HubClient.setPhoneAccess(tailnet: tailnet, lan: lan)
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func loadAccess() async {
        do {
            access = try await HubClient.phoneAccess()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func loadDevices() async {
        do {
            devices = try await HubClient.linkedDevices()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @discardableResult
    private func issue() async -> Bool {
        do {
            offer = try await HubClient.newPairing()
            error = nil
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
}

// MARK: - Add an iPhone

private struct AddPhoneCard: View {
    let offer: PairingOffer
    let newCode: () -> Void
    @State private var copied = false

    private var addresses: [HubAddress] { PhoneLink.phoneAddresses(offer.addresses) }

    var body: some View {
        SettingsCard(title: "Add an iPhone", footer: addresses.contains { $0.kind == "tailscale" } ? nil : PhoneLink.noTailscale) {
            // The code beside the QR when the column is wide enough, under it when it isn't.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: Theme.Space.l) {
                    QRCodeView(text: offer.link, side: 172)
                    codeColumn.frame(minWidth: 210, alignment: .leading)
                    Spacer(minLength: 0)
                }
                VStack(alignment: .leading, spacing: Theme.Space.m) {
                    QRCodeView(text: offer.link, side: 172)
                    codeColumn
                }
            }
            .padding(.vertical, Theme.Space.m)
            if !addresses.isEmpty {
                Divider()
                ForEach(Array(addresses.enumerated()), id: \.element) { index, address in
                    CardRow(divider: index < addresses.count - 1) {
                        Text(PhoneLink.kindLabel(address.kind)).foregroundStyle(.secondary)
                    } trailing: {
                        Text(PhoneLink.host(address.url)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                    }
                }
            }
        }
    }

    private var codeColumn: some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            Text("Scan this with your iPhone's Camera, or type the code in the Nefarith app.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text(PhoneLink.grouped(offer.code))
                .font(.system(size: 30, weight: .semibold, design: .rounded).monospacedDigit())
                .tracking(2)
                .textSelection(.enabled)
                .accessibilityLabel("Code \(offer.code.map(String.init).joined(separator: " "))")
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let left = (offer.expiry ?? .now).timeIntervalSince(context.date)
                Text(left > 0 ? "Works for \(PhoneLink.countdown(left)), once." : "Making a new code…")
                    .font(.caption).foregroundStyle(.secondary).monospacedDigit()
            }
            HStack(spacing: Theme.Space.s) {
                Button("New Code", action: newCode)
                Button(copied ? "Copied" : "Copy Link") { copy() }
            }
            .buttonStyle(.glass)
            .padding(.top, Theme.Space.xs)
        }
    }

    private func copy() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(offer.link, forType: .string)
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}

/// The pairing link as a QR code: black modules on white with a 4-module quiet zone, so the
/// iPhone Camera reads it in dark mode too; scaled by whole pixels with no smoothing.
private struct QRCodeView: View {
    let text: String
    let side: CGFloat
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let image = QRMatrix(text)?.image(quiet: 4)
        Group {
            if let image {
                // Whole device pixels per module, so every module is the same width.
                let perModule = max(1, (side * displayScale / CGFloat(image.width)).rounded(.down))
                let drawn = perModule * CGFloat(image.width) / displayScale
                Image(decorative: image, scale: 1)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: drawn, height: drawn)
                    // The quiet zone is part of the image: the corners are rounded inside it.
                    .clipShape(.rect(cornerRadius: Theme.Radius.control))
                    .frame(width: side, height: side)
            } else {
                RoundedRectangle(cornerRadius: Theme.Radius.control).fill(.white).frame(width: side, height: side)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("QR code to link your iPhone")
    }
}

// MARK: - Your iPhones

private struct DevicesCard: View {
    let devices: [LinkedDevice]?
    let failed: (String) -> Void
    let changed: () -> Void
    @State private var removing: LinkedDevice?
    @State private var renaming: LinkedDevice?
    @State private var newName = ""

    var body: some View {
        SettingsCard(title: "Your iPhones") {
            if let devices, !devices.isEmpty {
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    VStack(spacing: 0) {
                        ForEach(Array(devices.enumerated()), id: \.element.id) { index, device in
                            row(device, now: context.date, divider: index < devices.count - 1)
                        }
                    }
                }
            } else {
                CardRow(divider: false) {
                    Text(devices == nil ? "Looking…" : "None linked yet.").foregroundStyle(.secondary)
                } trailing: {
                    EmptyView()
                }
            }
        }
        .confirmationDialog(
            "Remove \(removing?.name ?? "this device")?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            presenting: removing
        ) { device in
            Button("Remove", role: .destructive) { remove(device) }
        } message: { _ in
            Text("It stops working at once. You can link it again with a new code.")
        }
        .alert(
            "Rename \(renaming?.name ?? "")",
            isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }),
            presenting: renaming
        ) { device in
            TextField("Name", text: $newName)
            Button("Rename") { rename(device) }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func row(_ device: LinkedDevice, now: Date, divider: Bool) -> some View {
        CardRow(divider: divider) {
            HStack(spacing: Theme.Space.m) {
                RowBadge(symbol: device.platform == "ios" ? "iphone" : "globe")
                VStack(alignment: .leading, spacing: 1) {
                    Text(device.name).lineLimit(1)
                    Text(PhoneLink.detail(device, now: now)).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
            }
        } trailing: {
            HStack(spacing: Theme.Space.s) {
                Button("Rename…") {
                    newName = device.name
                    renaming = device
                }
                Button("Remove…") { removing = device }
            }
        }
    }

    private func remove(_ device: LinkedDevice) {
        Task {
            do { try await HubClient.removeDevice(device.id) } catch { failed(error.localizedDescription) }
            changed()
        }
    }

    private func rename(_ device: LinkedDevice) {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != device.name else { return }
        Task {
            do { try await HubClient.renameDevice(device.id, to: String(name.prefix(64))) } catch { failed(error.localizedDescription) }
            changed()
        }
    }
}

// MARK: - Visibility

/// Whether the view's window is on screen (not closed, minimised or fully covered), so the pane
/// makes pairing codes only while someone can see them.
private struct WindowVisibility: NSViewRepresentable {
    @Binding var visible: Bool

    func makeNSView(context: Context) -> Probe {
        let probe = Probe()
        probe.onChange = { value in
            if visible != value { visible = value }
        }
        return probe
    }

    func updateNSView(_ view: Probe, context: Context) {
        view.onChange = { value in
            if visible != value { visible = value }
        }
    }

    static func dismantleNSView(_ view: Probe, coordinator: ()) {
        view.onChange(false)
        view.stop()
    }

    final class Probe: NSView {
        var onChange: (Bool) -> Void = { _ in }
        private var observer: NSObjectProtocol?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stop()
            guard let window else {
                onChange(false)
                return
            }
            observer = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.report() }
            }
            report()
        }

        func stop() {
            if let observer { NotificationCenter.default.removeObserver(observer) }
            observer = nil
        }

        private func report() {
            let value = window.map { $0.isVisible && $0.occlusionState.contains(.visible) } ?? false
            DispatchQueue.main.async { [weak self] in self?.onChange(value) }
        }
    }
}
