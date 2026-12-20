import Foundation
import Observation

/// Starts, watches and stops the hub and the voice server. If one is already running
/// (`npm run dev` in a terminal), the app uses it and says so instead of starting another.
@MainActor
@Observable
final class Services {
    enum State: Equatable {
        case stopped
        case starting
        /// Started by this app.
        case running
        /// Started by someone else (a terminal); we use it but can't restart it.
        case attached
        case failed(String)

        var isUp: Bool { self == .running || self == .attached }
    }

    nonisolated static let hubURL = RenderSandbox.local("http://127.0.0.1:8787")
    nonisolated static let viteURL = RenderSandbox.local("http://127.0.0.1:5173")
    nonisolated static let voiceURL = RenderSandbox.local("http://127.0.0.1:8792")

    private(set) var hub: State = .stopped
    private(set) var voice: State = .stopped
    private(set) var voiceHealth: VoiceHealth?
    /// Where the theatre loads from: Vite in development, the hub's built page otherwise.
    private(set) var theatreURL: URL = Services.hubURL

    /// Set while a server that stopped on its own is being started again (Settings › Voice and
    /// Hub & Voices say so); nil once it is up, or when the owner restarted it.
    private(set) var voiceRestart: RestartNote?
    private(set) var hubRestart: RestartNote?

    private var hubProcess: ManagedProcess?
    private var voiceProcess: ManagedProcess?
    /// Each voice start gets a number; a restart supersedes the start in flight, so an
    /// abandoned start can't leave the state on "Starting…" with nothing running.
    private var voiceStart = 0
    /// The same for the hub: a pending automatic restart only runs if nothing started or stopped it meanwhile.
    private var hubStart = 0
    private var voicePolicy = RestartPolicy()
    private var hubPolicy = RestartPolicy()
    /// Health checks in a row the voice server we started didn't answer (a hang, not a slow reply).
    private var voiceUnanswered = 0
    /// The voice server stopped because it hung, so its exit is told as that.
    private weak var hungVoice: ManagedProcess?
    /// Quitting: nothing is started again.
    private var stopping = false
    private var repo: URL?
    private var pollTask: Task<Void, Never>?
    private let defaults = UserDefaults.standard

    var hubEnvironment: () -> [String: String] = { [:] }
    var voiceEnvironment: () -> [String: String] = { [:] }

    func startAll(repo: URL?) async {
        guard let repo else {
            hub = .failed("Couldn't find the Nefarith folder.")
            return
        }
        self.repo = repo
        stopping = false
        await startVoice(repo: repo)
        await startHub(repo: repo)
        startPolling(repo: repo)
    }

    func stopAll() {
        stopping = true
        voiceStart += 1
        hubStart += 1
        pollTask?.cancel()
        hubProcess?.stop()
        voiceProcess?.stop()
        hubProcess = nil
        voiceProcess = nil
        if hub == .running { hub = .stopped }
        if voice == .running { voice = .stopped }
    }

    func restartHub(repo: URL?) async {
        guard let repo else { return }
        if hub == .attached { return }
        hubStart += 1
        hubPolicy.reset()
        hubRestart = nil
        hubProcess?.stop(grace: 2)
        hubProcess = nil
        // Also ends a restart's wait ("Starting" with no process), or startHub would think it already started.
        hub = .stopped
        try? await Task.sleep(for: .milliseconds(600))
        await startHub(repo: repo)
    }

    func restartVoice(repo: URL?) async {
        guard let repo else { return }
        if voice == .attached { return }
        voiceStart += 1
        voicePolicy.reset()
        voiceRestart = nil
        voiceUnanswered = 0
        voiceProcess?.stop(grace: 2)
        voiceProcess = nil
        voice = .stopped
        try? await Task.sleep(for: .milliseconds(600))
        await startVoice(repo: repo)
    }

    // MARK: Hub

    private func startHub(repo: URL) async {
        if hubProcess?.isRunning == true || hub == .attached || hub == .starting { return }
        hub = .starting
        if let health = await Self.hubIdentity() {
            if health.launcher == "mac" {
                // Ours from before (a restart, or a run that crashed): replace it so it has this launch's secrets
                // and current keys. Another launch's ends with its app (NEF_PARENT_PID) within two seconds.
                if let pid = health.pid, pid == defaults.integer(forKey: "hub.lastPid") { kill(pid_t(pid), SIGTERM) }
                guard await Self.gone(pid: health.pid, url: Self.hubURL.appending(path: "api/agents")) else {
                    hub = .failed("Another copy of Nefarith is running the hub. Quit it, then open Nefarith again.")
                    return
                }
            } else if await Self.hubAccepts() {
                // Started in Terminal (npm run dev): it has no launch secret, so it takes this app's requests.
                hub = .attached
                theatreURL = await Self.reachable(Self.viteURL) ? Self.viteURL : Self.hubURL
                return
            } else {
                hub = .failed("A hub started elsewhere is on port 8787 and doesn't accept this app. Stop it, then open Nefarith again.")
                return
            }
        }
        guard let node = await Shell.which("node") else {
            hub = .failed("Node.js isn't installed.")
            return
        }
        if Self.webBuildStale(repo: repo) {
            let npm = await Shell.which("npm")
            if let npm {
                _ = await Shell.run(npm, ["run", "build"], cwd: repo, environment: await Shell.loginEnvironment(), timeout: 300)
            }
        }
        var env = await Shell.loginEnvironment()
        env.merge(hubEnvironment()) { _, new in new }
        env["NEF_LAUNCHER"] = "mac"
        // The app talks to its hub on 8787 only: a port in .env must not move it.
        env["NEF_PORT"] = String(Self.hubURL.port ?? 8787)
        env["NEF_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        // This launch's secrets (LaunchSecrets.swift): the hub then trusts only requests that show the
        // first, and sends the second to the voice server. A value in .env or the shell never wins.
        env["NEF_LOCAL_TOKEN"] = LaunchSecrets.local
        env["NEF_VOICE_TOKEN"] = LaunchSecrets.voice
        let launch = await Self.hubLaunch(node: node, repo: repo, environment: env)
        env.merge(launch.environment) { _, new in new }
        let process = ManagedProcess(
            name: "hub", executable: node,
            arguments: launch.arguments,
            cwd: repo, environment: env)
        do {
            try process.start { [weak self] status in
                Task { @MainActor in
                    guard let self, self.hubProcess === process else { return }
                    self.hubProcess = nil
                    self.hub = .failed(status == 0 ? "The hub stopped." : "The hub quit with an error. Details are in the hub log.")
                    self.hubExited(process, repo: repo)
                }
            }
        } catch {
            hub = .failed("Couldn't start the hub: \(error.localizedDescription)")
            return
        }
        if let note = launch.note { process.note(note) }
        hubProcess = process
        defaults.set(Int(process.pid), forKey: "hub.lastPid")
        for _ in 0..<60 {
            // Up means it takes this launch's secret: a hub still stopping (or anyone else's) answers 401.
            if await Self.hubAccepts() {
                hub = .running
                hubRestart = nil
                theatreURL = Self.hubURL
                return
            }
            if hubProcess == nil { return }
            try? await Task.sleep(for: .milliseconds(500))
        }
        hub = .failed("The hub didn't answer within 30 seconds. Details are in the hub log.")
    }

    /// Is dist/web missing, or older than its sources (after a `git pull`)? Compares the build's
    /// index.html, rewritten by every `npm run build`, with the newest file the page is built from:
    /// a couple of hundred file dates, so a start with nothing changed stays fast.
    nonisolated static func webBuildStale(repo: URL) -> Bool {
        let fm = FileManager.default
        let key: URLResourceKey = .contentModificationDateKey
        func modified(_ url: URL) -> Date? { try? url.resourceValues(forKeys: [key]).contentModificationDate }
        guard let built = modified(repo.appending(path: "dist/web/index.html")) else { return true }
        let files = ["apps/web/index.html", "apps/web/stage.html", "vite.config.ts", "package-lock.json"]
        for file in files where (modified(repo.appending(path: file)) ?? .distantPast) > built { return true }
        for folder in ["apps/web/src", "apps/web/public"] {
            guard let walk = fm.enumerator(at: repo.appending(path: folder), includingPropertiesForKeys: [key]) else { continue }
            for case let url as URL in walk where (modified(url) ?? .distantPast) > built { return true }
        }
        return false
    }

    /// Node's heap limits for the hub: a small young generation (it idles most of the day) and a
    /// ceiling far above its ~40 MB working heap, so a leak ends in a restartable crash, not gigabytes.
    static let hubHeapFlags = ["--max-semi-space-size=4", "--max-old-space-size=1024"]

    /// How the hub is started: arguments, extra environment, and a line for its log when it isn't the usual way.
    struct HubLaunch {
        var arguments: [String]
        var environment: [String: String] = [:]
        var note: String?
    }

    /// The hub runs as one prebuilt file on plain node (tools/hub/build.mjs, well under a second):
    /// no tsx wrapper process, no transform cache. Built before every start, so it always matches
    /// the source. No source maps here (they cost ~30 MB over a long run); `npm start` has them for
    /// debugging. If the build fails, the
    /// hub runs from source through tsx as before, with the heap flags in NODE_OPTIONS so they
    /// reach the hub itself, not only tsx's wrapper.
    static func hubLaunch(node: String, repo: URL, environment: [String: String]) async -> HubLaunch {
        let built = await Shell.run(node, ["tools/hub/build.mjs"], cwd: repo, environment: environment, timeout: 60)
        if built.status == 0, FileManager.default.fileExists(atPath: repo.appending(path: "dist/hub/index.mjs").path) {
            return HubLaunch(arguments: hubHeapFlags + ["dist/hub/index.mjs"])
        }
        let reason = built.output.split(whereSeparator: \.isNewline).last.map(String.init) ?? "exit \(built.status)"
        let options = ([environment["NODE_OPTIONS"]].compactMap { $0 } + hubHeapFlags).joined(separator: " ")
        return HubLaunch(
            arguments: ["node_modules/tsx/dist/cli.mjs", "apps/hub/index.ts"],
            environment: ["NODE_OPTIONS": options],
            note: "Running the hub from source (tsx): building dist/hub failed: \(reason)")
    }

    // MARK: Voice

    private func startVoice(repo: URL) async {
        if voiceProcess?.isRunning == true || voice == .attached || voice == .starting { return }
        voiceStart += 1
        let attempt = voiceStart
        voice = .starting
        if await Self.reachable(Self.voiceURL.appending(path: "health")) {
            guard attempt == voiceStart else { return }
            // One started in Terminal asks for no token; one from an earlier launch wants that launch's and
            // ends with its app within two seconds: wait for it, then start ours.
            if await Self.voiceAccepts() {
                voice = .attached
                voiceHealth = await VoiceHealth.fetch()
                return
            }
            guard await Self.gone(pid: nil, url: Self.voiceURL.appending(path: "health")) else {
                guard attempt == voiceStart else { return }
                voice = .failed("A voice server that doesn't accept this app is on port 8792. Stop it, then open Nefarith again.")
                return
            }
            guard attempt == voiceStart else { return }
        }
        let python = repo.appending(path: "tmp/kokoro/venv/bin/python")
        guard FileManager.default.isExecutableFile(atPath: python.path) else {
            voice = .failed("Voices aren't installed yet.")
            return
        }
        var env = await Shell.loginEnvironment()
        // A restart started meanwhile owns the server now: don't spawn a second one.
        guard attempt == voiceStart else { return }
        env["NEF_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        env.merge(voiceEnvironment()) { _, new in new }
        env["NEF_VOICE_TOKEN"] = LaunchSecrets.voice
        let process = ManagedProcess(
            name: "voice", executable: python.path,
            arguments: ["services/voice/serve.py"], cwd: repo, environment: env)
        do {
            try process.start { [weak self] status in
                Task { @MainActor in
                    guard let self, self.voiceProcess === process else { return }
                    self.voiceProcess = nil
                    self.voice = .failed(status == 0 ? "The voice server stopped." : "The voice server quit with an error. Details are in the voice log.")
                    self.voiceExited(process, repo: repo)
                }
            }
        } catch {
            voice = .failed("Couldn't start the voice server: \(error.localizedDescription)")
            return
        }
        voiceProcess = process
        // The server answers health at once; its one speech model and speech recognition load in the background.
        for _ in 0..<90 {
            // A restart took over: leave the state to the newer start.
            guard attempt == voiceStart else { return }
            if await Self.reachable(Self.voiceURL.appending(path: "health")) {
                guard attempt == voiceStart else { return }
                voice = .running
                voiceRestart = nil
                voiceUnanswered = 0
                voiceHealth = await VoiceHealth.fetch()
                return
            }
            if voiceProcess !== process {
                // The process ended (its exit handler set the reason, or is starting it again) or was stopped.
                if voice == .starting, voiceRestart == nil { voice = .stopped }
                return
            }
            try? await Task.sleep(for: .seconds(1))
        }
        guard attempt == voiceStart else { return }
        voice = .failed("The voice server didn't answer within 90 seconds. Details are in the voice log.")
    }

    // MARK: Starting again

    /// The voice server we started ended on its own (not Restart, not quitting): start it again after a
    /// wait, unless it has stopped too often lately. Never two at once: the new start waits for the old
    /// process to be gone (it is, it exited) and checks the port first, as every start does.
    private func voiceExited(_ process: ManagedProcess, repo: URL) {
        let why = hungVoice === process ? "stopped answering" : process.exitDescription
        guard !stopping, let delay = voicePolicy.next(at: Date()) else {
            if !stopping {
                process.note("The voice server ended (\(why)) and has stopped \(voicePolicy.limit) times in 10 minutes: not starting it again. Restart it in Settings › Voice.")
                voice = .failed("The voice server keeps stopping. Details are in the voice log.")
                voiceRestart = nil
            }
            return
        }
        let note = RestartNote(attempt: voicePolicy.attempts, limit: voicePolicy.limit, why: why, at: Date())
        process.note("The voice server ended (\(why)). Starting it again in \(Int(delay)) s (try \(note.attempt) of \(note.limit)).")
        voiceRestart = note
        voice = .starting
        let generation = voiceStart
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !self.stopping, generation == self.voiceStart, self.voiceProcess == nil else { return }
            self.voice = .stopped
            await self.startVoice(repo: repo)
        }
    }

    private func hubExited(_ process: ManagedProcess, repo: URL) {
        let why = process.exitDescription
        guard !stopping, let delay = hubPolicy.next(at: Date()) else {
            if !stopping {
                process.note("The hub ended (\(why)) and has stopped \(hubPolicy.limit) times in 10 minutes: not starting it again. Restart it in Settings › Hub & Voices.")
                hub = .failed("The hub keeps stopping. Details are in the hub log.")
                hubRestart = nil
            }
            return
        }
        let note = RestartNote(attempt: hubPolicy.attempts, limit: hubPolicy.limit, why: why, at: Date())
        process.note("The hub ended (\(why)). Starting it again in \(Int(delay)) s (try \(note.attempt) of \(note.limit)).")
        hubRestart = note
        hub = .starting
        let generation = hubStart
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !self.stopping, generation == self.hubStart, self.hubProcess == nil else { return }
            self.hub = .stopped
            await self.startHub(repo: repo)
        }
    }

    /// Six health checks in a row unanswered (30 s) from a voice server we started that is still running:
    /// it hangs. Stopped, so its exit starts it again. A long reply doesn't count: /health answers on
    /// its own thread while a reply renders.
    static let voiceHangChecks = 6

    private func watchVoiceAnswers(answered: Bool) {
        guard voice == .running, let process = voiceProcess, process.isRunning else {
            voiceUnanswered = 0
            return
        }
        if answered {
            voiceUnanswered = 0
            return
        }
        guard voiceProcess === process else { return }
        voiceUnanswered += 1
        guard voiceUnanswered >= Self.voiceHangChecks else { return }
        voiceUnanswered = 0
        process.note("The voice server hasn't answered for 30 s: stopping it so it starts again.")
        hungVoice = process
        // Its exit handler runs as for any other exit (voiceExited), so the restart is counted and capped.
        process.stop(grace: 2)
    }

    // MARK: Health

    private func startPolling(repo: URL) {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self else { return }
                // One /health read a poll: what Settings shows, whether ours hangs, whether an attached one went.
                let health = self.voice.isUp ? await VoiceHealth.fetch() : nil
                if self.voice.isUp { self.voiceHealth = health }
                self.watchVoiceAnswers(answered: health != nil)
                // A voice server we only attached to (one a previous launch left behind) goes away
                // with its old parent when the app is relaunched: start our own instead of going quiet.
                if self.voice == .attached, health == nil {
                    self.voice = .stopped
                    await self.startVoice(repo: repo)
                }
                if self.hub == .attached, !(await Self.reachable(Self.hubURL.appending(path: "api/agents"))) {
                    self.hub = .failed("The hub you started in Terminal stopped.")
                }
            }
        }
    }

    struct HubIdentity: Decodable { var pid: Int?; var launcher: String? }

    /// Is a hub on :8787, and who started it?
    static func hubIdentity() async -> HubIdentity? {
        guard await reachable(hubURL.appending(path: "api/agents")) else { return nil }
        var request = URLRequest(url: hubURL.appending(path: "api/health/identity"), timeoutInterval: 2)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        // Without it (a hub from an earlier launch, with an older secret) the hub still says its pid and launcher.
        request.addLocalToken()
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return HubIdentity() }
        return (try? JSONDecoder().decode(HubIdentity.self, from: data)) ?? HubIdentity()
    }

    /// Does the hub on :8787 take this launch's secret? (Ours, or one with none: started in Terminal.)
    static func hubAccepts() async -> Bool {
        var request = URLRequest(url: hubURL.appending(path: "api/agents"), timeoutInterval: 1.5)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.addLocalToken()
        guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        return (response as? HTTPURLResponse)?.statusCode == 200
    }

    /// Does the voice server on :8792 take this launch's token? Any path past its gate says (a 404 is fine).
    static func voiceAccepts() async -> Bool {
        var request = URLRequest(url: voiceURL.appending(path: "v1/launch-check"), timeoutInterval: 1.5)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(LaunchSecrets.voice, forHTTPHeaderField: LaunchSecrets.voiceHeader)
        guard let (_, response) = try? await URLSession.shared.data(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode else { return false }
        return status != 401 && status != 403
    }

    /// Waits up to 10 s for a process (when its pid is known) to end and `url` to stop answering.
    static func gone(pid: Int?, url: URL) async -> Bool {
        for _ in 0..<40 {
            let exited = pid.map { kill(pid_t($0), 0) != 0 && errno == ESRCH } ?? true
            if exited, !(await reachable(url)) { return true }
            try? await Task.sleep(for: .milliseconds(250))
        }
        return false
    }

    static func reachable(_ url: URL) async -> Bool {
        var request = URLRequest(url: url, timeoutInterval: 1.5)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        return (response as? HTTPURLResponse).map { $0.statusCode < 500 } ?? false
    }
}

/// The voice server's own report: which models are loaded.
struct VoiceHealth: Decodable, Equatable, Sendable {
    var ok: Bool
    var model: String?
    var qwen: String?
    var stt: String?

    var qwenReady: Bool { qwen == "ready" }
    var sttReady: Bool { stt == "ready" }

    static func fetch() async -> VoiceHealth? {
        let request = URLRequest(url: Services.voiceURL.appending(path: "health"), timeoutInterval: 2)
        guard let (data, _) = try? await URLSession.shared.data(for: request) else { return nil }
        return try? JSONDecoder().decode(VoiceHealth.self, from: data)
    }
}
