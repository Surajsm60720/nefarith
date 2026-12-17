import AppKit
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Navigation

/// Where Settings › Connections is: the page itself, the Connectors list, or one connector.
enum ConnectionsRoute: Hashable, Sendable {
    case list
    case connector(String)
}

/// Settings › Connections, drilled down like System Settings: the master switch and a
/// Connectors row; the list, grouped by kind; then one page per connector with its account,
/// setup, changes, what she can do and a Check. Tokens stay in the Keychain and go to the hub
/// over a write-only route; a saved token is never shown again.
struct ConnectorsPane: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsNavigation.self) private var nav

    var body: some View {
        @Bindable var nav = nav
        // Back and forward go through the navigation, which ignores them mid-swipe.
        ConnectionsSettings(connectors: model.connectors, history: $nav.history, go: { nav.go($0) })
            .task(id: model.services.hub.isUp) { await model.connectors.refresh() }
    }
}

/// The pane's content, apart from the app so it can be drawn with a stand-in hub. Back with the
/// back button, ⌘[, a two-finger swipe right or a mouse's back button; forward again with ⌘],
/// a swipe left or the forward button (see `SettingsSwipe`).
struct ConnectionsSettings: View {
    let connectors: ConnectorsModel
    @Binding var history: PageHistory<ConnectionsRoute>
    /// Back or forward; the app's navigation ignores it while a swipe is moving the page.
    var go: (PageMove) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(connectors: ConnectorsModel, history: Binding<PageHistory<ConnectionsRoute>>, go: ((PageMove) -> Void)? = nil) {
        self.connectors = connectors
        _history = history
        self.go = go ?? { move in history.wrappedValue.go(move) }
    }

    var body: some View {
        ConnectionsPage(route: history.path.last, connectors: connectors, open: { history.push($0) }, back: { go(.back) })
            .animation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.32, bounce: 0.08), value: history.path)
            .background {
                // ⌘] goes forward again after going back, as in Safari and System Settings.
                if history.canGoForward {
                    Button("Forward") { go(.forward) }
                        .keyboardShortcut("]", modifiers: .command)
                        .focusable(false)
                        .opacity(0)
                        .frame(width: 0, height: 0)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityAction(named: "Forward") { if history.canGoForward { go(.forward) } }
    }
}

/// One page inside Connections: the first page (nil), the Connectors list, or one connector.
struct ConnectionsPage: View {
    let route: ConnectionsRoute?
    let connectors: ConnectorsModel
    let open: (ConnectionsRoute) -> Void
    let back: () -> Void
    /// A still copy drawn under a swipe: its back button takes no ⌘[.
    var preview = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        switch route {
        case nil:
            ConnectionsRoot(connectors: connectors, open: { open(.list) })
                .transition(transition)
        case .list:
            VStack(alignment: .leading, spacing: Theme.Space.l) {
                BackBar(title: "Connections", back: back, shortcut: !preview)
                ConnectorsListPage(connectors: connectors, open: { open(.connector($0)) })
            }
            .transition(transition)
        case .connector(let id):
            VStack(alignment: .leading, spacing: Theme.Space.l) {
                BackBar(title: "Connectors", back: back, shortcut: !preview)
                if let connector = connectors.connector(id) {
                    ConnectorPage(connectors: connectors, connector: connector)
                } else if connectors.load == .loaded {
                    Text("The hub no longer lists this connector.").font(.callout).foregroundStyle(.secondary)
                } else {
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                }
            }
            .transition(transition)
        }
    }

    private var transition: AnyTransition {
        reduceMotion ? .opacity : .asymmetric(insertion: .opacity.combined(with: .offset(x: 24)), removal: .opacity)
    }
}

/// Back to the page before, like System Settings' back button. ⌘[ and a swipe right work too.
private struct BackBar: View {
    let title: String
    let back: () -> Void
    var shortcut = true

    var body: some View {
        Button(action: back) {
            Label(title, systemImage: "chevron.left")
                .font(.callout.weight(.medium))
        }
        .buttonStyle(.glass)
        .keyboardShortcut(shortcut ? KeyboardShortcut("[", modifiers: .command) : nil)
        .accessibilityLabel("Back to \(title)")
        .help("Back to \(title) (⌘[)")
    }
}

// MARK: - Connections

/// The first page: the master switch, then a row into the Connectors list.
private struct ConnectionsRoot: View {
    let connectors: ConnectorsModel
    let open: () -> Void
    /// Connectors turned on from a phone or a page, waiting for Confirm (PendingSwitchCard).
    @State private var pendingMaster: HubSettings.PendingSwitch?

    var body: some View {
        // The switch on the left, the way into the list on the right.
        SettingsColumns {
            if let pendingMaster {
                PendingSwitchCard(setting: "connectors", pending: pendingMaster) {
                    await connectors.refresh()
                } reload: {
                    let next = (try? await SharedSettings.fetch())?.connectorsPending
                    withAnimation(Theme.settle) { self.pendingMaster = next }
                }
                .transition(.opacity)
                .settingsColumn(.span)
            }
            masterCard
            switch connectors.load {
            case .unreachable:
                SettingsCard {
                    CardRow(divider: false) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("The hub isn't running")
                            Text("Connectors show up here once it is. Sign-ins and tokens you saved are sent when it starts.")
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    } trailing: { EmptyView() }
                }
                .settingsColumn(.trailing)
            default:
                SettingsCard {
                    DrillRow(divider: false, action: open) {
                        BadgeLabel(symbol: SettingsSection.connectors.symbol, title: "Connectors", detail: "Services they can read from, and the accounts you sign in with.", her: true)
                    } trailing: {
                        if let list = connectors.list {
                            Text("\(list.onCount) on").foregroundStyle(.secondary)
                        } else {
                            ProgressView().controlSize(.small)
                        }
                    }
                    .accessibilityLabel("Connectors, \(connectors.list.map { "\($0.onCount) on" } ?? "loading")")
                }
                .settingsColumn(.trailing)
            }
            if let problem = connectors.problem {
                Text(problem).font(.caption).foregroundStyle(.orange).padding(.horizontal, Theme.Space.xs)
                    .settingsColumn(.span)
            }
        }
        .watchHubSettings { settings in
            if settings?.connectorsPending != pendingMaster { withAnimation(Theme.settle) { pendingMaster = settings?.connectorsPending } }
        }
    }

    private var masterCard: some View {
        let state = connectors.master
        return SettingsCard(footer: "Tokens and sign-ins are kept in your Keychain. Nefarith never shows them again.") {
            CardRow(divider: false) {
                BadgeLabel(symbol: "switch.2", title: "Let them use connectors", detail: state?.note ?? "Needs the hub.")
            } trailing: {
                Toggle(
                    "Let them use connectors",
                    isOn: Binding(get: { state?.on ?? false }, set: { on in Task { await connectors.setMaster(on) } })
                )
                .labelsHidden()
                .toggleStyle(.flow)
                .disabled(state == nil || state?.locked == true)
            }
        }
    }
}

// MARK: - Connectors list

/// Every connector the hub lists, grouped by kind: icon, name, one line, and its state or the
/// account signed in.
private struct ConnectorsListPage: View {
    let connectors: ConnectorsModel
    let open: (String) -> Void

    var body: some View {
        // Kinds of connector down two columns, balanced by how many rows each holds.
        SettingsColumns {
            PaneTitle(symbol: SettingsSection.connectors.symbol, title: "Connectors", subtitle: "Each one stays off until you turn it on.")
                .settingsColumn(.span)

            if connectors.master?.on == false {
                Text("Connectors are turned off. Turn them on in Connections.")
                    .font(.callout).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
                    .settingsColumn(.span)
            }

            switch connectors.load {
            case .loaded:
                let groups = connectors.list.map { ConnectorCategory.grouped($0.connectors) } ?? []
                let columns = ConnectorColumns.assign(groups.map(\.connectors.count))
                if !groups.isEmpty {
                    ForEach(Array(groups.enumerated()), id: \.element.category) { index, group in
                        SettingsCard(title: group.category.title) {
                            ForEach(Array(group.connectors.enumerated()), id: \.element.id) { i, connector in
                                ConnectorListRow(connectors: connectors, connector: connector, divider: i < group.connectors.count - 1) {
                                    open(connector.id)
                                }
                            }
                        }
                        .settingsColumn(columns.groups[index])
                    }
                } else {
                    Text("The hub has no connectors yet.").font(.callout).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
                }
                AddMcpServerCard(connectors: connectors, open: open)
                    .settingsColumn(columns.next)
                AddFromFileCard(connectors: connectors, open: open)
                    .settingsColumn(columns.next)
            case .unreachable:
                Text("The hub isn't running. Connectors show up here once it is.")
                    .font(.callout).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
                    .settingsColumn(.span)
            case .idle, .loading:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                    .settingsColumn(.span)
            }
        }
    }
}

/// Which column each kind of connector goes in: the next kind goes to the column with fewer rows so
/// far (ties to the left), so the two columns end about level; `next` is where the add cards go.
enum ConnectorColumns {
    nonisolated static func assign(_ rows: [Int]) -> (groups: [SettingsColumn], next: SettingsColumn) {
        var total = [0, 0]
        var groups: [SettingsColumn] = []
        for count in rows {
            // A card's title and padding weigh about one row.
            let i = total[1] < total[0] ? 1 : 0
            total[i] += count + 1
            groups.append(i == 0 ? .leading : .trailing)
        }
        return (groups, total[1] < total[0] ? .trailing : .leading)
    }
}

/// Adding a connector from a manifest file: pick it, see where it connects and what it reads, then
/// add it (off). Only this app can add one; pages and phones can turn it on or off and remove it.
private struct AddFromFileCard: View {
    let connectors: ConnectorsModel
    let open: (String) -> Void

    var body: some View {
        SettingsCard(title: "From a file", footer: footer) {
            if let pick = connectors.manifest {
                if let preview = pick.preview {
                    ManifestPreviewRows(preview: preview, fileName: pick.fileName)
                    CardRow(divider: false) {
                        Text("It starts off. Turn it on from its page.")
                            .font(.caption).foregroundStyle(.secondary)
                    } trailing: {
                        HStack(spacing: Theme.Space.s) {
                            Button("Cancel") { connectors.cancelManifest() }
                            Button("Add \(preview.name)") {
                                Task { if let id = await connectors.addManifest() { open(id) } }
                            }
                            .buttonStyle(.glassProminent)
                            .disabled(connectors.manifestBusy)
                        }
                    }
                } else {
                    CardRow(divider: false) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Can't add \(pick.fileName)")
                            ForEach(Array(pick.problems.enumerated()), id: \.offset) { _, line in
                                Text(line).font(.caption).foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    } trailing: {
                        HStack(spacing: Theme.Space.s) {
                            Button("Cancel") { connectors.cancelManifest() }
                            Button("Choose Another…", action: choose).disabled(connectors.manifestBusy)
                        }
                    }
                }
            } else {
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Add a connector from a manifest file")
                        Text("You'll see where it connects and what it reads before it's added.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: {
                    if connectors.manifestBusy {
                        ProgressView().controlSize(.small)
                    } else {
                        Button("Choose File…", action: choose)
                    }
                }
            }
        }
    }

    private var footer: String? {
        connectors.manifest?.preview == nil ? "A manifest file lists one service's address and the reads it allows. Nothing in it runs." : nil
    }

    private func choose() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = [.json]
        panel.prompt = "Check File"
        panel.message = "Choose a connector manifest (.json)."
        guard panel.runModal() == .OK, let url = panel.url else { return }
        Task { await connectors.pickManifest(url) }
    }
}

/// What a manifest file reaches and reads, as the hub checked it.
struct ManifestPreviewRows: View {
    let preview: ManifestPreview
    var fileName: String?

    var body: some View {
        CardRow {
            HStack(spacing: Theme.Space.m) {
                ConnectorLogo(id: "", symbol: "puzzlepiece.extension.fill", category: "other", size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text(preview.name)
                    Text(preview.description).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        } trailing: {
            if let fileName { Text(fileName).font(.caption).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.middle) }
        }
        CardRow {
            VStack(alignment: .leading, spacing: 1) {
                Text("Connects to")
                Text(connectsLine)
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } trailing: {
            Text(preview.reaches)
                .font(.callout.monospaced())
                .foregroundStyle(.primary)
                .textSelection(.enabled)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        if !preview.secrets.isEmpty {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text(preview.secrets.count == 1 ? "Needs a token" : "Needs \(preview.secrets.count) tokens")
                    Text("\(preview.secrets.map(\.label).joined(separator: ", ")). Kept in your Keychain and sent only to \(destination).")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: { EmptyView() }
        }
        ForEach(preview.actions) { action in
            CardRow {
                VStack(alignment: .leading, spacing: 2) {
                    Text(action.description).fixedSize(horizontal: false, vertical: true)
                    Text(action.request)
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    if let line = ConnectorWords.sendsLine(action.sends, to: destination) {
                        Text(line).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                    }
                }
            } trailing: { EmptyView() }
        }
    }

    /// Where its requests go, in a sentence: the file's host, or the address you'll type.
    private var destination: String {
        preview.ownerTyped ? "the address you type" : (preview.host ?? "that address")
    }

    /// The file's own label for a typed address is shown here, as its words, never in the Connects to slot.
    private var connectsLine: String {
        guard preview.ownerTyped else { return "Only this address. Redirects elsewhere aren't followed." }
        let label = preview.addressLabel.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        let named = label.isEmpty || label == "Address" ? "" : " The file calls it “\(label)”."
        return "An address on your network, which you type on its page after adding it.\(named)"
    }
}

/// How Settings says what a connector from a file sends out.
enum ConnectorWords {
    /// "Sends words she chooses (title) to en.wikipedia.org.", or nil when it sends none.
    nonisolated static func sendsLine(_ inputs: [String], to destination: String) -> String? {
        guard !inputs.isEmpty else { return nil }
        let names = inputs.map { $0.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", ")
        return "Sends words she chooses (\(names)) to \(destination)."
    }
}

private struct ConnectorListRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let divider: Bool
    let action: () -> Void

    var body: some View {
        DrillRow(divider: divider, action: action) {
            HStack(spacing: Theme.Space.m) {
                ConnectorLogo(connector: connector, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text(connector.name)
                    Text(connector.blurb).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
                }
            }
        } trailing: {
            ConnectorRowState(connectors: connectors, connector: connector)
        }
        .accessibilityLabel("\(connector.name), \(ConnectorSummary.line(connector, on: connectors.isEnabled(connector), calendar: connectors.calendarAccess(connector)))")
        .accessibilityHint("Opens \(connector.name)")
    }
}

/// What a row says on the right: the account signed in, or its state in two or three words.
private struct ConnectorRowState: View {
    let connectors: ConnectorsModel
    let connector: HubConnector

    var body: some View {
        let on = connectors.isEnabled(connector)
        if !connector.accounts.isEmpty, connector.auth.isOAuth {
            HStack(spacing: 6) {
                AvatarStack(accounts: connector.accounts)
                Text(ConnectorSummary.accounts(connector.accounts))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !on { Text("· Off").foregroundStyle(.tertiary) }
            }
        } else {
            HStack(spacing: 5) {
                let access = connectors.calendarAccess(connector)
                Circle().fill(ConnectorSummary.dot(connector, on: on, calendar: access)).frame(width: 7, height: 7)
                Text(ConnectorSummary.line(connector, on: on, calendar: access)).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }
}

/// The short words a list row uses.
enum ConnectorSummary {
    /// `calendar`: this Mac's Calendar access, for Apple Calendar (nil for the others).
    nonisolated static func line(_ connector: HubConnector, on: Bool, calendar: CalendarAccess? = nil) -> String {
        if connector.held != nil { return "Waiting for you to confirm" }
        guard on else { return "Off" }
        if let calendar, !calendar.granted, connector.status != "master_off" { return calendar.line }
        switch connector.status {
        case "master_off": return "Off"
        case "needs_secret": return connector.auth.isOAuth ? "Not signed in" : "Needs a token"
        case "needs_config": return connector.needsClientID ? "Needs a client ID" : "Needs its address"
        case "error": return "Last try failed"
        case "ready": return connector.auth.isOAuth && !connector.accounts.isEmpty ? accounts(connector.accounts) : "On"
        default: return connector.statusText
        }
    }

    /// "you@gmail.com", or "you@gmail.com + 1".
    nonisolated static func accounts(_ accounts: [HubConnector.Account]) -> String {
        guard let first = accounts.first else { return "" }
        let label = first.detail ?? first.title
        return accounts.count > 1 ? "\(label) + \(accounts.count - 1)" : label
    }

    static func dot(_ connector: HubConnector, on: Bool, calendar: CalendarAccess? = nil) -> Color {
        guard on, connector.status != "master_off" else { return Color.secondary.opacity(0.45) }
        if let calendar, !calendar.granted { return .orange }
        switch connector.status {
        case "ready": return .green
        case "needs_secret", "needs_config": return .orange
        case "error": return .red
        default: return Color.secondary.opacity(0.45)
        }
    }
}

// MARK: - Shared pieces

/// A row that opens a page: the whole row is the button, with a chevron at the end and a quiet
/// wash under the pointer. Tab reaches it; Space or Return opens it.
struct DrillRow<Leading: View, Trailing: View>: View {
    var divider = true
    let action: () -> Void
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing
    @State private var hovering = false
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(spacing: 0) {
            Button(action: action) {
                HStack(alignment: .center, spacing: Theme.Space.m) {
                    leading
                    Spacer(minLength: Theme.Space.m)
                    trailing.font(.callout)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
                .padding(.vertical, 8)
                .contentShape(.rect)
                .background {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Color.primary.opacity(hovering ? (colorScheme == .dark ? 0.06 : 0.04) : 0))
                        .padding(.horizontal, -6)
                }
            }
            .buttonStyle(.plain)
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
            if divider { Divider() }
        }
    }
}

/// Profile pictures, loaded once per address and kept while the app runs (a few small images),
/// so going back and forth between pages doesn't flash the initials again.
@MainActor
@Observable
final class AvatarImages {
    static let shared = AvatarImages()
    private(set) var images: [URL: NSImage] = [:]
    @ObservationIgnored private var loading: Set<URL> = []

    func image(_ url: URL) -> NSImage? {
        if let image = images[url] { return image }
        guard !loading.contains(url) else { return nil }
        loading.insert(url)
        Task {
            defer { loading.remove(url) }
            guard let (data, response) = try? await URLSession.shared.data(from: url),
                  (response as? HTTPURLResponse)?.statusCode == 200, data.count < 2_000_000,
                  let image = NSImage(data: data) else { return }
            images[url] = image
        }
        return nil
    }
}

/// An account's profile picture, or its initials on a soft disc while it loads or when it has none.
struct AccountAvatar: View {
    let account: HubConnector.Account
    var size: CGFloat = 32

    var body: some View {
        ZStack {
            initials
            if let url = account.avatar, let image = AvatarImages.shared.image(url) {
                Image(nsImage: image).resizable().scaledToFill()
            }
        }
        .frame(width: size, height: size)
        .clipShape(.circle)
        .overlay { Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5) }
        .accessibilityHidden(true)
    }

    private var initials: some View {
        Circle()
            .fill(LinearGradient(colors: [Color(hex: 0x8C87A3), Color(hex: 0x5E5A73)], startPoint: .top, endPoint: .bottom))
            .overlay {
                Text(account.initials)
                    .font(.system(size: size * 0.38, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
            }
    }
}

/// Up to three pictures, overlapping.
private struct AvatarStack: View {
    let accounts: [HubConnector.Account]

    var body: some View {
        HStack(spacing: -7) {
            ForEach(accounts.prefix(3)) { account in
                AccountAvatar(account: account, size: 20)
                    .background(Circle().fill(.background).padding(-1.5))
            }
        }
    }
}

/// The hub's status for a connector, in its words.
struct ConnectorStatus: View {
    let connector: HubConnector
    /// This Mac's Calendar access, for Apple Calendar: until it's allowed, that's what it says.
    var calendar: CalendarAccess? = nil

    var body: some View {
        StatusLabel(text: text, tone: tone)
            .lineLimit(1)
            .help(connector.statusText)
    }

    /// The hub's words, except that an OAuth connector missing its token is "Not signed in".
    private var needsAccess: Bool {
        guard let calendar else { return false }
        return !calendar.granted && connector.enabled && connector.status != "master_off"
    }

    private var text: String {
        if needsAccess, let calendar { return calendar.line }
        if connector.auth.isOAuth, connector.status == "needs_secret" { return "Not signed in" }
        if connector.needsClientID, connector.status == "needs_config" { return "Needs a client ID" }
        return connector.statusText.trimmingCharacters(in: CharacterSet(charactersIn: "."))
    }

    private var tone: StatusLabel.Tone {
        if needsAccess { return .warning }
        return switch connector.status {
        case "ready": .ok
        case "needs_secret", "needs_config": .warning
        case "error": .failed
        default: .neutral
        }
    }
}
