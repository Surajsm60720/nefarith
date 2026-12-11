import SwiftUI
import TalkCore

// MARK: - Reading lines to set up a voice

/// The lines read to set up a voice, about four seconds each, and where the reading has got to.
/// Pure, so it's tested. The owner reads six, three in English and three in Japanese: the same
/// voice scores lower across languages, so she needs both. Anyone else, and "more lines", four (two of each).
struct VoiceEnrolment: Equatable {
    enum Who: Equatable {
        case owner
        case guest(name: String)
        /// More lines for a voice that's already set up.
        case more(profileId: Int, name: String)
    }

    enum LineResult: Equatable { case kept, tooShort(String) }

    /// A line to read out loud; a Japanese one carries its romaji (`reading`), shown under it.
    struct Line: Equatable, Sendable {
        let text: String
        var reading: String?
        init(_ text: String, reading: String? = nil) {
            self.text = text
            self.reading = reading
        }
    }

    nonisolated static let ownerLines: [Line] = [
        Line("Morning. Could you check what's on my calendar today?"),
        Line("今日はちょっと疲れたけど、まあ大丈夫。", reading: "Kyō wa chotto tsukareta kedo, mā daijōbu."),
        Line("Remind me to call the bank at four this afternoon."),
        Line("明日の朝、七時に起こしてくれる？", reading: "Ashita no asa, shichiji ni okoshite kureru?"),
        Line("That's not what I meant. Let me say it another way."),
        Line("静かな音楽をかけて。メールを書いてるから。", reading: "Shizuka na ongaku o kakete. Mēru o kaiteru kara."),
    ]
    nonisolated static let guestLines: [Line] = [
        Line("Hi. Could you tell me what the weather's like today?"),
        Line("はじめまして。今日はちょっと遊びに来ました。", reading: "Hajimemashite. Kyō wa chotto asobi ni kimashita."),
        Line("I'm just visiting. What were you two talking about?"),
        Line("お邪魔しています。何の話をしていたんですか？", reading: "Ojama shite imasu. Nan no hanashi o shite itan desu ka?"),
    ]
    /// More lines for a voice already set up: two English, two Japanese, not the first ones read.
    nonisolated static let moreLines: [Line] = [
        Line("Play something quiet while I finish this email."),
        Line("今夜は何を食べようかな。", reading: "Kon'ya wa nani o tabeyō ka na."),
        Line("Can you turn it down a little? It's too loud."),
        Line("それ、あとでもう一回教えて。", reading: "Sore, ato de mō ikkai oshiete."),
    ]
    /// How long one line may take; most finish sooner, when the reader stops.
    nonisolated static let lineSeconds: Double = 7
    /// Under this, the hub would refuse it as too short anyway.
    nonisolated static let minSeconds: Double = 2.5

    let who: Who
    let lines: [Line]
    private(set) var index = 0
    private(set) var results: [LineResult?]
    /// Known once the first line is kept: the rest go to the same voice.
    private(set) var profileId: Int?

    init(_ who: Who) {
        self.who = who
        switch who {
        case .owner: lines = Self.ownerLines
        case .guest: lines = Self.guestLines
        case .more(let id, _):
            lines = Self.moreLines
            profileId = id
        }
        results = Array(repeating: nil, count: lines.count)
    }

    var line: Line { lines[min(index, lines.count - 1)] }
    var done: Bool { index >= lines.count }
    var kept: Int { results.filter { $0 == .kept }.count }
    var lastResult: LineResult? { index < results.count ? results[index] : nil }

    /// Who the next recording is for, as the hub's `x-nef-profile`.
    var target: VoiceTarget {
        if let profileId { return .profile(profileId) }
        switch who {
        case .owner: return .newOwner
        case .guest(let name): return .newGuest(name)
        case .more(let id, _): return .profile(id)
        }
    }

    /// The hub kept the line: on to the next.
    mutating func kept(profileId id: Int) {
        guard !done else { return }
        profileId = id
        results[index] = .kept
        index += 1
    }

    /// Too short (or nothing heard): the same line again.
    mutating func tooShort(_ note: String) {
        guard !done else { return }
        results[index] = .tooShort(note)
    }
}

// MARK: - Settings › Your voice

/// Settings › Your voice: her knowing the owner's voice (and others'), and the lock on memories,
/// reminders, notes and chats. docs/apps/ARCHITECTURE.md, "Knowing your voice, the lock, and interrupting".
struct YourVoicePane: View {
    @Environment(AppModel.self) private var model
    /// A reading already under way (screenshots).
    var enrolment: VoiceEnrolment?

    var body: some View {
        let lock = model.lock
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            if !model.services.hub.isUp && !lock.previewing {
                SettingsCard {
                    CardRow(divider: false) {
                        Text("Start the hub to set up your voice and the lock.").foregroundStyle(.secondary)
                    } trailing: { EmptyView() }
                }
            } else {
                VoicesCard(enrolment: enrolment)
                LockCard()
            }
        }
        .task(id: model.services.hub.isUp) {
            guard model.services.hub.isUp else { return }
            await lock.refreshVoices()
        }
    }
}

// MARK: Voices

private struct VoicesCard: View {
    @Environment(AppModel.self) private var model
    @State var enrolment: VoiceEnrolment?
    @State private var addingGuest = false
    @State private var guestName = ""
    @State private var renaming: VoiceProfile?
    @State private var newName = ""
    @State private var removing: VoiceProfile?
    @State private var confirmDeleteAll = false
    @State private var problem: String?

    var body: some View {
        let status = model.lock.voices
        let owner = status?.owner
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(
                title: "Recognise my voice",
                footer: "She'll be relaxed with you and a little more formal with others. A recording could sound like you, so your voice alone never unlocks anything."
            ) {
                if let enrolment, enrolment.who == .owner || enrolment.isMore(of: owner) {
                    EnrolmentView(enrolment: enrolmentBinding, onFinish: finish)
                } else if let owner {
                    VoiceRow(profile: owner, title: "You", divider: modelNote(status) != nil) {
                        Button("Read more lines") { start(.more(profileId: owner.id, name: owner.name)) }
                            .disabled(enrolment != nil)
                        Button("Rename…") { newName = owner.name; renaming = owner }
                    }
                } else {
                    CardRow(divider: modelNote(status) != nil) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Read six short lines out loud")
                            Text("Three in English, three in Japanese. About half a minute, somewhere quiet.")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    } trailing: {
                        Button("Set up my voice") { start(.owner) }
                            .disabled(enrolment != nil)
                    }
                }
                if let note = modelNote(status) {
                    CardRow(divider: false) {
                        Text(note).font(.caption).foregroundStyle(.secondary)
                    } trailing: { EmptyView() }
                }
            }

            SettingsCard(title: "Other voices", footer: problem) {
                if case .guest(let name)? = enrolment?.who {
                    EnrolmentView(enrolment: enrolmentBinding, title: name, onFinish: finish)
                }
                let guests = status?.guests ?? []
                ForEach(guests) { guest in
                    VoiceRow(profile: guest, title: guest.name, divider: true) {
                        Button("Rename…") { newName = guest.name; renaming = guest }
                        Button("Remove…") { removing = guest }
                    }
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(guests.isEmpty ? "Add someone you live with" : "Add another voice")
                        Text("She'll know them by name. Four short lines each.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    HStack(spacing: Theme.Space.s) {
                        if !(status?.profiles.isEmpty ?? true) {
                            Button("Delete all voice data…", role: .destructive) { confirmDeleteAll = true }
                        }
                        Button("Add a voice…") { guestName = ""; addingGuest = true }
                            .disabled(enrolment != nil)
                    }
                }
            }
        }
        .alert("Who's this voice?", isPresented: $addingGuest) {
            TextField("Name", text: $guestName)
            Button("Cancel", role: .cancel) {}
            Button("Next") {
                let name = guestName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !name.isEmpty { start(.guest(name: String(name.prefix(64)))) }
            }
        } message: {
            Text("Then they read four short lines, two in English and two in Japanese.")
        }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) { renaming = nil }
            Button("Rename") { if let profile = renaming { rename(profile) } }
        }
        .confirmationDialog("Remove \(removing?.name ?? "this voice")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
            Button("Remove", role: .destructive) { if let profile = removing { remove(profile) } }
        } message: {
            Text("She'll stop knowing their voice. Their chats stay.")
        }
        .confirmationDialog("Delete all voice data?", isPresented: $confirmDeleteAll) {
            Button("Delete", role: .destructive) { deleteAll() }
        } message: {
            Text("Every voice and recording she knows goes, yours included. Your chats, memories and the lock stay.")
        }
    }

    private var enrolmentBinding: Binding<VoiceEnrolment> {
        Binding(get: { enrolment ?? VoiceEnrolment(.owner) }, set: { enrolment = $0 })
    }

    private func modelNote(_ status: VoiceIDStatus?) -> String? {
        guard let status, !status.model.ready else { return nil }
        switch status.model.status {
        case "loading": return "The voice model is loading. Recording works once it's ready."
        case "unknown": return nil
        default: return "The voice model isn't running. Restart Voices in Settings › Hub & Voices."
        }
    }

    private func start(_ who: VoiceEnrolment.Who) {
        problem = nil
        // Changing voices needs the lock open, once there's a passcode.
        guard !model.lock.state.hidesPrivate || !model.lock.state.hasPasscode else {
            model.lock.presentUnlock("Unlock to change voices.")
            return
        }
        enrolment = VoiceEnrolment(who)
    }

    private func finish() {
        enrolment = nil
        Task { await model.lock.voicesChanged() }
    }

    private func rename(_ profile: VoiceProfile) {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        renaming = nil
        guard !name.isEmpty, name != profile.name else { return }
        act { try await LockAPI.rename(profile.id, to: String(name.prefix(64))) }
    }

    private func remove(_ profile: VoiceProfile) {
        removing = nil
        act { try await LockAPI.delete(profile.id) }
    }

    private func deleteAll() {
        act { try await LockAPI.deleteAll() }
    }

    private func act(_ work: @escaping @Sendable () async throws -> Void) {
        problem = nil
        Task { @MainActor in
            do {
                try await work()
            } catch let refusal as HubRefusal where refusal.isLocked {
                model.lock.sawLocked()
                model.lock.presentUnlock("Unlock to change voices.")
            } catch {
                problem = error.localizedDescription
            }
            await model.lock.voicesChanged()
        }
    }
}

private extension VoiceEnrolment {
    func isMore(of owner: VoiceProfile?) -> Bool {
        if case .more(let id, _) = who { return id == owner?.id }
        return false
    }
}

/// One voice: who, and how many recordings from each kind of device.
private struct VoiceRow<Actions: View>: View {
    let profile: VoiceProfile
    let title: String
    var divider: Bool
    @ViewBuilder var actions: Actions

    var body: some View {
        CardRow(divider: divider) {
            HStack(spacing: Theme.Space.m) {
                Image(systemName: profile.isOwner ? "person.wave.2.fill" : "person.fill")
                    .font(.system(size: 15))
                    .foregroundStyle(.secondary)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).lineLimit(1)
                    Text(Self.samplesText(profile)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        } trailing: {
            HStack(spacing: Theme.Space.s) { actions }
        }
    }

    /// "Mac 5 · iPhone 3", leaving out kinds with none; "No recordings yet" when empty.
    static func samplesText(_ profile: VoiceProfile) -> String {
        let kinds: [(String, String)] = [("mac", "Mac"), ("iphone", "iPhone"), ("browser", "Browser")]
        let parts = kinds.compactMap { kind, label in profile.count(kind) > 0 ? "\(label) \(profile.count(kind))" : nil }
        return parts.isEmpty ? "No recordings yet" : "Recordings: " + parts.joined(separator: " · ")
    }
}

// MARK: Reading the lines

/// The lines one at a time: the line to read, large; a live meter while recording; what became of
/// it (kept, or too short and why); and how far through. Record starts each line.
private struct EnrolmentView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var enrolment: VoiceEnrolment
    var title: String?
    let onFinish: () -> Void

    @State private var recorder = LineRecorder()
    @State private var phase: Phase = .ready
    @State private var error: String?

    enum Phase: Equatable { case ready, recording, sending }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            HStack {
                Text(header).font(.callout.weight(.semibold))
                Spacer()
                LineDots(count: enrolment.lines.count, index: enrolment.index, results: enrolment.results)
            }
            if enrolment.done {
                Label(doneText, systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
                    .font(.body.weight(.medium))
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    Text(enrolment.line.text)
                        .font(.system(size: 20, weight: .medium, design: .rounded))
                        .accessibilityLabel("Read this line: \(enrolment.line.text)")
                    // The romaji under a Japanese line; VoiceOver reads it after the line.
                    if let reading = enrolment.line.reading {
                        Text(reading)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, Theme.Space.xs)
                .id(enrolment.index)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 6)))
                LevelBar(level: phase == .recording ? recorder.level : 0, progress: phase == .recording ? recorder.elapsed / recorder.limit : 0)
                    .frame(height: 6)
                    .accessibilityHidden(true)
            }
            HStack(spacing: Theme.Space.s) {
                statusLine
                Spacer(minLength: Theme.Space.m)
                buttons
            }
        }
        .padding(.vertical, Theme.Space.s)
        .animation(reduceMotion ? .easeOut(duration: 0.15) : Theme.settle, value: enrolment.index)
        .onDisappear { recorder.stop() }
    }

    private var header: String {
        if enrolment.done { return title.map { "\($0)'s voice" } ?? "Your voice" }
        return "Line \(enrolment.index + 1) of \(enrolment.lines.count)"
    }

    private var doneText: String {
        switch enrolment.who {
        case .owner: "Done. She'll know it's you."
        case .guest(let name): "Done. She'll know \(name)."
        case .more: "Added. She'll know you a little better."
        }
    }

    @ViewBuilder
    private var statusLine: some View {
        Group {
            if let error {
                Text(error).foregroundStyle(.orange)
            } else {
                switch phase {
                case .recording: Text("Listening… read the line, then stop or pause.")
                case .sending: Text("Checking…")
                case .ready:
                    switch enrolment.lastResult {
                    case .tooShort(let note)?: Text(note).foregroundStyle(.orange)
                    default:
                        if enrolment.index > 0, !enrolment.done { Text("Kept. Next line.") } else if !enrolment.done { Text("Press Record, then read it out.") }
                    }
                }
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private var buttons: some View {
        if enrolment.done {
            Button("Done", action: onFinish).buttonStyle(.glassProminent)
        } else {
            Button("Cancel") {
                recorder.stop()
                onFinish()
            }
            .disabled(phase == .sending)
            switch phase {
            case .recording:
                Button("Stop") { recorder.stop() }.buttonStyle(.glassProminent)
            case .sending:
                ProgressView().controlSize(.small)
            case .ready:
                Button(enrolment.lastResult == nil ? "Record" : "Try again", action: record)
                    .buttonStyle(.glassProminent)
                    .keyboardShortcut(.defaultAction)
            }
        }
    }

    private func record() {
        error = nil
        Task { @MainActor in
            phase = .recording
            let samples: [Float]
            do {
                samples = try await recorder.record(seconds: VoiceEnrolment.lineSeconds, stopOnSilence: true, minSeconds: VoiceEnrolment.minSeconds)
            } catch {
                self.error = error.localizedDescription
                phase = .ready
                return
            }
            let seconds = Double(samples.count) / Double(WAV.sampleRate)
            guard seconds >= 1 else {
                enrolment.tooShort("That was too short. Read the whole line.")
                phase = .ready
                return
            }
            phase = .sending
            do {
                let answer = try await LockAPI.addSample(LineRecorder.wav(samples), to: enrolment.target, ownerName: enrolment.who == .owner ? model.profile.name : nil)
                enrolment.kept(profileId: answer.profileId)
            } catch let refusal as HubRefusal {
                switch refusal.status {
                case 422: enrolment.tooShort(refusal.note ?? "That was too short. Read the whole line.")
                case 423:
                    model.lock.sawLocked()
                    model.lock.presentUnlock("Unlock to change voices.")
                    error = "Unlock, then record the line again."
                default: error = refusal.errorDescription
                }
            } catch {
                self.error = error.localizedDescription
            }
            phase = .ready
        }
    }
}

/// A dot per line: filled once kept, orange while it needs another go, ringed for the current one.
private struct LineDots: View {
    let count: Int
    let index: Int
    let results: [VoiceEnrolment.LineResult?]

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<count, id: \.self) { i in
                let result = i < results.count ? results[i] : nil
                Circle()
                    .fill(fill(result))
                    .frame(width: 7, height: 7)
                    .overlay { if i == index { Circle().strokeBorder(Color.primary.opacity(0.55), lineWidth: 1).frame(width: 11, height: 11) } }
                    .frame(width: 11, height: 11)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("\(results.filter { $0 == .kept }.count) of \(count) lines kept")
    }

    private func fill(_ result: VoiceEnrolment.LineResult?) -> Color {
        switch result {
        case .kept?: .accentColor
        case .tooShort?: .orange
        case nil: Color.primary.opacity(0.18)
        }
    }
}

/// The mic level as a bar, with the time left as a faint fill behind it.
struct LevelBar: View {
    let level: Double
    var progress: Double = 0

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.08))
                Capsule().fill(Color.primary.opacity(0.08)).frame(width: proxy.size.width * min(1, max(0, progress)))
                Capsule().fill(Color.accentColor).frame(width: max(0, proxy.size.width * min(1, level)))
                    .animation(.linear(duration: 0.07), value: level)
            }
        }
    }
}

// MARK: The lock

private struct LockCard: View {
    @Environment(AppModel.self) private var model
    @State private var passcodeSheet: PasscodeSheet.Purpose?
    @State private var confirmReset = false
    @State private var problem: String?
    @State private var busy = false

    nonisolated static let idleChoices = [1, 5, 10, 15, 30, 60, 120, 240]

    var body: some View {
        let lock = model.lock
        let state = lock.state
        SettingsCard(
            title: "Lock",
            footer: problem ?? "This keeps things private from people nearby. It doesn't protect against apps on this Mac."
        ) {
            CardRow {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Lock memories and reminders")
                    Text("People with you can still chat with her, but can't see or change your memories, notes, reminders or chats.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                Toggle("Lock memories and reminders", isOn: Binding(get: { state.on }, set: { setOn($0) }))
                    .labelsHidden().toggleStyle(.flow).disabled(busy)
            }
            if state.on {
                CardRow {
                    HStack(spacing: Theme.Space.s) {
                        Image(systemName: state.unlocked ? "lock.open.fill" : "lock.fill").foregroundStyle(.secondary).frame(width: 18)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(state.unlocked ? "Unlocked on this Mac" : "Locked")
                            if let until = Self.untilText(state) { Text(until).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                } trailing: {
                    if state.unlocked {
                        Button("Lock now") { Task { await lock.lockNow() } }
                    } else {
                        Button("Unlock…") { lock.presentUnlock(nil) }
                    }
                }
                CardRow {
                    Text("Lock again after")
                } trailing: {
                    Picker("Lock again after", selection: Binding(get: { state.idleMinutes }, set: { setIdle($0) })) {
                        ForEach(Self.choices(including: state.idleMinutes), id: \.self) { minutes in
                            Text(Self.minutesText(minutes)).tag(minutes)
                        }
                    }
                    .labelsHidden()
                    .fixedSize()
                    .disabled(!state.unlocked || busy)
                    .help(state.unlocked ? "" : "Unlock to change this.")
                }
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Passcode")
                    Text(state.hasPasscode ? "4 to 8 digits. Touch ID works too." : "Set one to turn the lock on.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                HStack(spacing: Theme.Space.s) {
                    if state.hasPasscode {
                        Button("Forgot…") { confirmReset = true }
                        Button("Change…") { passcodeSheet = .change }
                    } else {
                        Button("Set passcode…") { passcodeSheet = .set(thenTurnOn: false) }
                    }
                }
            }
        }
        .sheet(item: $passcodeSheet) { purpose in
            PasscodeSheet(purpose: purpose) { passcodeSheet = nil }
                .environment(model)
        }
        .confirmationDialog("Reset your passcode?", isPresented: $confirmReset) {
            Button("Reset passcode", role: .destructive) { reset() }
        } message: {
            Text("The lock turns off until you set a new one. Your voices stay.")
        }
        .task { await lock.refresh() }
    }

    nonisolated static func choices(including current: Int) -> [Int] {
        (idleChoices.contains(current) ? idleChoices : (idleChoices + [current]).sorted())
    }

    nonisolated static func minutesText(_ minutes: Int) -> String {
        if minutes % 60 == 0 { return minutes == 60 ? "1 hour" : "\(minutes / 60) hours" }
        return minutes == 1 ? "1 minute" : "\(minutes) minutes"
    }

    static func untilText(_ state: LockState) -> String? {
        guard state.unlocked, let until = state.until.flatMap(PrivacyLock.date) else { return nil }
        return "Locks again at \(until.formatted(date: .omitted, time: .shortened)) if you're away"
    }

    private func setOn(_ on: Bool) {
        let lock = model.lock
        problem = nil
        if on, !lock.state.hasPasscode {
            passcodeSheet = .set(thenTurnOn: true)
            return
        }
        if !on, lock.state.on {
            // Off needs the passcode, unless it was typed here in the last few minutes.
            passcodeSheet = .turnOff
            return
        }
        busy = true
        Task {
            do { try await lock.setOn(on) } catch { problem = error.localizedDescription }
            busy = false
        }
    }

    private func setIdle(_ minutes: Int) {
        let lock = model.lock
        problem = nil
        Task {
            do { try await lock.setIdleMinutes(minutes) } catch let refusal as HubRefusal where refusal.isLocked {
                lock.presentUnlock("Unlock to change this.")
            } catch { problem = error.localizedDescription }
        }
    }

    private func reset() {
        let lock = model.lock
        Task {
            do { try await lock.resetPasscode() } catch { problem = error.localizedDescription }
        }
    }
}

/// Setting, changing or confirming the passcode: digits only, 4 to 8, typed twice when it's new.
struct PasscodeSheet: View {
    enum Purpose: Identifiable, Equatable {
        case set(thenTurnOn: Bool)
        case change
        case turnOff

        var id: String {
            switch self {
            case .set: "set"
            case .change: "change"
            case .turnOff: "off"
            }
        }
    }

    @Environment(AppModel.self) private var model
    let purpose: Purpose
    let onClose: () -> Void

    @State private var current = ""
    @State private var first = ""
    @State private var second = ""
    @State private var problem: String?
    @State private var busy = false
    @FocusState private var focus: Field?

    enum Field { case current, first, second }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            Text(title).font(.title3.weight(.semibold))
            Text(detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            VStack(spacing: Theme.Space.s) {
                if purpose != .set(thenTurnOn: true), purpose != .set(thenTurnOn: false) {
                    SecureField(purpose == .turnOff ? "Passcode" : "Current passcode", text: digits($current))
                        .focused($focus, equals: .current)
                }
                if purpose != .turnOff {
                    SecureField("New passcode", text: digits($first)).focused($focus, equals: .first)
                    SecureField("Type it again", text: digits($second)).focused($focus, equals: .second)
                }
            }
            .textFieldStyle(.roundedBorder)
            .font(.system(.body, design: .monospaced))
            if let problem {
                Text(problem).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel, action: onClose).keyboardShortcut(.cancelAction)
                Button(actionTitle, action: submit)
                    .buttonStyle(.glassProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!ready || busy)
            }
        }
        .padding(Theme.Space.l)
        .frame(width: 360)
        .onAppear { focus = purpose == .set(thenTurnOn: true) || purpose == .set(thenTurnOn: false) ? .first : .current }
    }

    private var title: String {
        switch purpose {
        case .set: "Set a passcode"
        case .change: "Change passcode"
        case .turnOff: "Turn the lock off"
        }
    }

    private var detail: String {
        switch purpose {
        case .set(let on): on ? "4 to 8 digits. You'll use it to unlock when Touch ID or your voice can't." : "4 to 8 digits."
        case .change: "Enter the one you use now, then the new one."
        case .turnOff: "Enter your passcode. Your memories and reminders will show for anyone here."
        }
    }

    private var actionTitle: String {
        switch purpose {
        case .set(let on): on ? "Set and lock" : "Set passcode"
        case .change: "Change"
        case .turnOff: "Turn off"
        }
    }

    private var ready: Bool {
        switch purpose {
        case .turnOff: PasscodeRules.valid(current)
        case .change: PasscodeRules.valid(current) && PasscodeRules.valid(first) && !second.isEmpty
        case .set: PasscodeRules.valid(first) && !second.isEmpty
        }
    }

    private func digits(_ binding: Binding<String>) -> Binding<String> {
        Binding(get: { binding.wrappedValue }, set: { binding.wrappedValue = PasscodeRules.clean($0) })
    }

    private func submit() {
        problem = nil
        if purpose != .turnOff, let mismatch = PasscodeRules.problem(first, second) {
            problem = mismatch
            return
        }
        let lock = model.lock
        busy = true
        Task {
            do {
                switch purpose {
                case .set(let on):
                    try await lock.setPasscode(first, current: nil)
                    if on { try await lock.setOn(true) }
                case .change:
                    try await lock.setPasscode(first, current: current)
                case .turnOff:
                    try await lock.setOn(false, passcode: current)
                }
                busy = false
                onClose()
            } catch {
                busy = false
                problem = error.localizedDescription
            }
        }
    }
}

/// The passcode's rules, as the hub checks them (`PASSCODE` in apps/hub/lock.ts): 4 to 8 digits.
enum PasscodeRules {
    nonisolated static func clean(_ typed: String) -> String {
        String(typed.filter(\.isASCII).filter(\.isNumber).prefix(8))
    }

    nonisolated static func valid(_ code: String) -> Bool {
        (4...8).contains(code.count) && code.allSatisfy { $0.isASCII && $0.isNumber }
    }

    /// Why a new passcode can't be used, or nil.
    nonisolated static func problem(_ first: String, _ second: String) -> String? {
        guard valid(first) else { return "Use 4 to 8 digits." }
        guard first == second else { return "Those don't match. Type the same digits twice." }
        return nil
    }
}

// MARK: - Settings › Voice: talking over her

/// "Talk over her to interrupt", in Settings › Voice.
struct TalkOverCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        SettingsCard(
            title: "Talking over her",
            footer: "With headphones the mic can't hear her. On the Mac's speakers, Apple's echo cancelling keeps her own voice from stopping her, and may lower other apps' sound a little while she talks. If she stops on her own, turn speakers off."
        ) {
            CardRow {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Talk over her to interrupt")
                    Text("Start talking while she speaks: she goes quiet, listens, and answers what you said.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                Toggle("Talk over her to interrupt", isOn: $prefs.talkOver).labelsHidden().toggleStyle(.flow)
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("On the Mac's speakers too")
                    Text("Without headphones.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle("On the Mac's speakers too", isOn: $prefs.talkOverSpeakers).labelsHidden().toggleStyle(.flow)
                    .disabled(!prefs.talkOver)
            }
        }
    }
}
