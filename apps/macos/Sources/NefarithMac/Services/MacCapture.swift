import AppKit
import ApplicationServices
import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// One picture when the owner asks a companion "what's on my screen?" or "how do I look?"
/// (apps/hub/capture.ts decides; CaptureBridge.swift holds the rules). Answers the hub's `capture`
/// requests on `/api/mac/replies` and keeps nothing: no file, no log, no copy in memory after the
/// reply is sent.
///
/// - Screen: one ScreenCaptureKit frame of the display with the frontmost window, with every
///   Nefarith window left out, scaled to 1568 px on its longest side, with the text and main colours
///   read from the full-size frame (ScreenReading.swift).
/// - Camera: one still from the default camera; the session starts for it and is torn down at once.
/// - Camera mode (CameraMode.swift): the session keeps running while the hub says it's on, so the
///   camera light stays on, and each request takes one fresh still from it. It's torn down the
///   moment camera mode ends: the hub says so, the screen locks or the Mac sleeps, the camera switch
///   goes off, ten minutes pass with no message from this Mac, the hub goes away, or the app quits.
///
/// Both need the owner's look switch on in Settings › Permissions. macOS's own permission prompt
/// appears the first time (Screen Recording, or Camera): until the owner allows it, the reply is
/// `needs_access` and she says so.
@MainActor
final class MacCapture {
    private let model: AppModel
    private var captionTask: Task<Void, Never>?
    /// One picture at a time.
    private var busy = false
    /// Camera mode's running session, and its start (a request may arrive while it warms up).
    private var live: LiveCamera?
    private var liveReady: Task<Void, Error>?
    private var liveSince = Date()
    private var idleTask: Task<Void, Never>?
    /// Bumped whenever camera mode starts or ends, so late observers and timers do nothing.
    private var liveGeneration = 0

    init(model: AppModel) { self.model = model }

    // MARK: Camera mode

    /// The hub's `camera_mode` event. On: start the session (unless this Mac's own rules say no, and
    /// then the hub is told it's off). Off: tear it down at once.
    func cameraMode(_ on: Bool) {
        guard on else {
            endCameraMode(nil)
            return
        }
        guard live == nil else { return }
        // A locked screen or a sleeping Mac: nobody is in front of the camera to see the light.
        guard !model.screenAway else {
            NativeTalk.log("camera mode refused: the screen is away")
            endCameraMode(.away)
            return
        }
        let prefs = model.prefs
        let access = Self.hasAccess(.camera)
        guard CameraModeRules.canRun(lookCamera: prefs.lookCamera, capabilityOn: prefs.isEnabled(.camera), hasAccess: access) else {
            // macOS shows its own prompt the first time; the owner answers it, then asks again.
            if !access { Self.askAccess(.camera) }
            NativeTalk.log("camera mode refused: \(access ? "the camera switch is off" : "no camera access yet")")
            endCameraMode(prefs.lookCamera && prefs.isEnabled(.camera) ? .failed : .switchOff)
            return
        }
        liveGeneration += 1
        let camera = LiveCamera()
        live = camera
        liveSince = Date()
        model.cameraMode = true
        NativeTalk.log("camera mode on")
        let gen = liveGeneration
        liveReady = Task.detached { try await camera.start() }
        Task { [weak self] in
            do { try await self?.liveReady?.value } catch {
                guard let self, self.liveGeneration == gen else { return }
                NativeTalk.log("camera mode: the camera didn't start (\((error as NSError).code))")
                self.endCameraMode(.failed)
            }
        }
        watchCameraMode(gen)
        scheduleIdleCheck(gen)
    }

    /// Tears camera mode's session down now. With a reason, this Mac ended it, and the hub is told.
    func endCameraMode(_ reason: CameraModeEnd?) {
        let wasOn = live != nil || model.cameraMode
        liveGeneration += 1
        idleTask?.cancel()
        idleTask = nil
        liveReady?.cancel()
        liveReady = nil
        live?.tearDown()
        live = nil
        if model.cameraMode { model.cameraMode = false }
        if wasOn { NativeTalk.log("camera mode off\(reason.map { " (\($0.rawValue))" } ?? "")") }
        if let reason { Task { await CameraModeClient.set(false, reason: reason) } }
    }

    /// The screen locking, the Mac sleeping, or a switch going off ends it from this side.
    private func watchCameraMode(_ gen: Int) {
        withObservationTracking {
            _ = model.screenAway
            _ = model.prefs.lookCamera
            _ = model.prefs.isEnabled(.camera)
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self, self.liveGeneration == gen, self.live != nil else { return }
                let prefs = self.model.prefs
                if let reason = CameraModeRules.endReason(screenAway: self.model.screenAway, lookCamera: prefs.lookCamera, capabilityOn: prefs.isEnabled(.camera), idle: false) {
                    self.endCameraMode(reason)
                } else {
                    self.watchCameraMode(gen)
                }
            }
        }
    }

    /// Ten minutes with no message from this Mac: the hub ends it too, but the camera mustn't wait on it.
    private func scheduleIdleCheck(_ gen: Int) {
        idleTask?.cancel()
        let wait = CameraModeRules.nextCheck(startedAt: liveSince, lastTurn: model.turnSentAt, now: Date())
        idleTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self, self.liveGeneration == gen, self.live != nil else { return }
            if CameraModeRules.idle(startedAt: self.liveSince, lastTurn: self.model.turnSentAt, now: Date()) {
                self.endCameraMode(.idle)
            } else {
                self.scheduleIdleCheck(gen)
            }
        }
    }

    /// Answers one request and posts the reply. Never throws: a failure is the reply.
    func handle(_ request: CaptureRequest) async {
        let prefs = model.prefs
        let capability: Capability = request.kind == .screen ? .screenRecording : .camera
        let reply: [String: Any]
        if !CaptureRules.allowed(request.kind, lookScreen: prefs.lookScreen, lookCamera: prefs.lookCamera, capabilityOn: prefs.isEnabled(capability)) {
            reply = CaptureReply.off(request.id, request.kind)
        } else if busy || !CaptureRules.recentTurn(sentAt: model.turnSentAt, now: Date()) {
            // The hub's word alone isn't enough: the owner must have just asked on this Mac.
            NativeTalk.log("capture \(request.kind.rawValue) refused: \(busy ? "one already running" : "no message sent from this Mac just now")")
            reply = CaptureReply.notNow(request.id)
        } else if !Self.hasAccess(request.kind) {
            // macOS shows its own prompt the first time; the owner answers it. She says to ask again.
            Self.askAccess(request.kind)
            reply = CaptureReply.needsAccess(request.id, request.kind)
        } else if request.needsLiveCamera() && live == nil {
            // The hub thinks camera mode is on and this Mac has no session: they disagree, so no
            // picture, and the hub hears it's off. (After the access check, so access is still asked for.)
            NativeTalk.log("capture camera refused: camera mode isn't running on this Mac")
            reply = CaptureReply.failed(request.id, "Camera mode isn't on on this Mac.")
            endCameraMode(.failed)
        } else {
            busy = true
            // In camera mode the pill and the stage already say "Camera on": no "Looking at you" every message.
            let fromLive = request.kind == .camera ? live : nil
            let gen = liveGeneration
            if fromLive == nil { model.looking = request.kind }
            captionTask?.cancel()
            do {
                var picture: Picture
                if request.kind == .screen {
                    // The front window's text fields, read through Accessibility while the picture is taken
                    // (FormFields.swift): only with "Let her control apps and windows" on, since she could fill them.
                    let front = prefs.controlApps && AXIsProcessTrusted() ? FormFill.frontApp() : nil
                    let fieldsTask: Task<FieldSnapshot?, Never>? = front.map { app in
                        let pid = app.processIdentifier, name = app.localizedName ?? ""
                        return Task.detached { FormFill.read(pid: pid, appName: name) }
                    }
                    picture = try await Self.screen(maxEdge: request.maxEdge, ownPID: ProcessInfo.processInfo.processIdentifier)
                    let snapshot = await fieldsTask?.value
                    FormFill.latest = snapshot
                    picture.fields = snapshot?.reply
                    picture.fieldsAccess = !prefs.controlApps || AXIsProcessTrusted()
                    // Taken: the edge of that screen lights up in her colour, so the owner sees it was looked at.
                    LookGlow.play(on: picture.displayID, tint: NSColor(hex: model.onStage.glowHex))
                } else if let fromLive {
                    let ready = liveReady
                    picture = try await Self.within(CaptureRules.cameraSeconds) {
                        try await ready?.value
                        return try await fromLive.still(maxEdge: request.maxEdge)
                    }
                    // Camera mode ended while it was being taken: the owner turned it off, so it isn't sent.
                    guard liveGeneration == gen else { throw CaptureFailure() }
                } else {
                    picture = try await Self.within(CaptureRules.cameraSeconds) { try await Self.camera(maxEdge: request.maxEdge) }
                }
                reply = CaptureReply.image(request.id, jpeg: picture.jpeg, width: picture.width, height: picture.height, text: picture.text, colors: picture.colors, fields: picture.fields, fieldsAccess: picture.fieldsAccess)
            } catch {
                NativeTalk.log("capture \(request.kind.rawValue) failed: \((error as NSError).code)")
                reply = CaptureReply.failed(request.id, "The Mac couldn't take the picture just now.")
            }
            busy = false
            // Taken: the pill stays a moment while her answer comes. Not taken: it goes now.
            if fromLive != nil { model.looking = nil } else if reply["ok"] as? Bool == true { keepCaption(request.kind) } else { model.looking = nil }
            model.permissions.refresh()
        }
        guard let body = try? JSONSerialization.data(withJSONObject: reply) else { return }
        await MacReplies.post(body)
    }

    /// The pill says she's looking while it happens and for a moment after it's taken, while her answer comes.
    private func keepCaption(_ kind: CaptureKind) {
        captionTask?.cancel()
        captionTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(CaptureRules.captionSeconds))
            guard !Task.isCancelled, let self, self.model.looking == kind else { return }
            self.model.looking = nil
        }
    }

    // MARK: Access

    nonisolated static func hasAccess(_ kind: CaptureKind) -> Bool {
        switch kind {
        case .screen: CGPreflightScreenCaptureAccess()
        case .camera: AVCaptureDevice.authorizationStatus(for: .video) == .authorized
        }
    }

    /// Shows macOS's prompt when it hasn't been answered; once answered, macOS keeps the answer in
    /// System Settings and this shows nothing.
    nonisolated static func askAccess(_ kind: CaptureKind) {
        switch kind {
        case .screen:
            _ = CGRequestScreenCaptureAccess()
        case .camera:
            if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
                AVCaptureDevice.requestAccess(for: .video) { _ in }
            }
        }
    }

    // MARK: Screen

    struct Picture: @unchecked Sendable {
        var jpeg: Data
        var width: Int
        var height: Int
        /// The display a screen picture came from (0 for the camera).
        var displayID: CGDirectDisplayID = 0
        /// What was read from a screen frame before it was scaled down (ScreenReading.swift); never for the camera.
        var text: String?
        var colors: [ScreenColor] = []
        /// The front window's text fields (FormFields.swift `FillReply.fields`); screen only.
        var fields: [String: Any]?
        /// False when Accessibility isn't allowed, so no fields could be listed.
        var fieldsAccess = true
    }

    struct CaptureFailure: Error {}

    /// One frame of the display showing the frontmost window that isn't Nefarith's, with Nefarith's
    /// own windows left out. Taken at full size (at most `ScreenReading.maxReadEdge`), so its text and
    /// colours are read from that; the picture itself is then scaled to `maxEdge`.
    nonisolated static func screen(maxEdge: Int, ownPID: Int32) async throws -> Picture {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let listed = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
            .compactMap(ListedWindow.init(info:))
        let displays = content.displays.map { (id: $0.displayID, frame: CGDisplayBounds($0.displayID)) }
        let chosen = CaptureRules.display(forFrontOf: listed, ownPID: ownPID, displays: displays) ?? CGMainDisplayID()
        guard let display = content.displays.first(where: { $0.displayID == chosen }) ?? content.displays.first else { throw CaptureFailure() }
        let own = content.applications.filter { $0.processID == ownPID }
        let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
        let scale = Double(filter.pointPixelScale)
        let size = CaptureRules.fitted(width: Int(Double(display.width) * scale), height: Int(Double(display.height) * scale), maxEdge: max(maxEdge, ScreenReading.maxReadEdge))
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        config.showsCursor = false
        config.capturesAudio = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        // The text (at most 1.5 s, else none) and the colours, off the main thread, while the picture is made.
        async let read = ScreenReading.read(image)
        var taken = try picture(from: image, maxEdge: maxEdge)
        let (text, colors) = await read
        taken.displayID = display.displayID
        taken.text = text
        taken.colors = colors
        return taken
    }

    // MARK: Camera

    /// One still from the default camera. The session runs only for this, and is stopped and
    /// emptied before returning, whatever happens.
    nonisolated static func camera(maxEdge: Int) async throws -> Picture {
        guard let device = AVCaptureDevice.default(for: .video) else { throw CaptureFailure() }
        let box = SessionBox()
        defer { box.tearDown() }
        let input = try AVCaptureDeviceInput(device: device)
        let output = AVCapturePhotoOutput()
        box.session.beginConfiguration()
        box.session.sessionPreset = .photo
        guard box.session.canAddInput(input), box.session.canAddOutput(output) else {
            box.session.commitConfiguration()
            throw CaptureFailure()
        }
        box.session.addInput(input)
        box.session.addOutput(output)
        box.session.commitConfiguration()
        await box.start()
        // A moment for exposure and white balance to settle, or the photo comes out dark.
        try await Task.sleep(for: .milliseconds(600))
        // capturePhoto raises (a crash, not an error) without a running session and a live video connection.
        guard box.session.isRunning, let connection = output.connection(with: .video), connection.isActive, connection.isEnabled else {
            throw CaptureFailure()
        }
        let grab = PhotoGrab()
        let cgImage = try await grab.take(from: output, seconds: 3)
        return try picture(from: cgImage, maxEdge: maxEdge)
    }

    /// Camera mode's session: configured and started on its own serial queue, kept running (the camera
    /// light stays on) until `tearDown`, which stops it and empties it at once.
    private final class LiveCamera: @unchecked Sendable {
        private let box = SessionBox()
        private let output = AVCapturePhotoOutput()
        /// Every touch of the session happens here, in order: start, each still, tear-down.
        private let queue = DispatchQueue(label: "nefarith.camera-mode")
        /// Set on `queue` by `tearDown`; after it nothing starts or captures again.
        private var tornDown = false

        func start() async throws {
            let added: Bool = await withCheckedContinuation { done in
                queue.async { [self] in done.resume(returning: configureAndRun()) }
            }
            guard added else { throw CaptureFailure() }
            // A moment for exposure and white balance to settle, as for a single still.
            try await Task.sleep(for: .milliseconds(600))
        }

        /// On `queue`: the default camera in, the photo output out, then running. False if it can't be.
        private func configureAndRun() -> Bool {
            guard !tornDown, let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device) else { return false }
            let session = box.session
            session.beginConfiguration()
            session.sessionPreset = .photo
            guard session.canAddInput(input), session.canAddOutput(output) else {
                session.commitConfiguration()
                return false
            }
            session.addInput(input)
            session.addOutput(output)
            session.commitConfiguration()
            session.startRunning()
            return session.isRunning
        }

        /// One fresh still from the running session.
        func still(maxEdge: Int) async throws -> Picture {
            let image = try await PhotoGrab().take(seconds: 3) { [self] grab in
                queue.async { [self] in
                    // capturePhoto raises (a crash, not an error) without a running session and a live
                    // video connection, so the check and the capture happen together, after any start.
                    guard !tornDown, box.session.isRunning, let connection = output.connection(with: .video), connection.isActive, connection.isEnabled else {
                        grab.fail()
                        return
                    }
                    output.capturePhoto(with: AVCapturePhotoSettings(), delegate: grab)
                }
            }
            return try MacCapture.picture(from: image, maxEdge: maxEdge)
        }

        func tearDown() {
            queue.async { [self] in
                tornDown = true
                box.tearDown()
            }
        }
    }

    /// `work`, or a failure after `seconds`, whichever comes first. The work goes on by itself if it's
    /// late (the camera session still tears itself down when it ends); its result is dropped.
    nonisolated static func within<T: Sendable>(_ seconds: Double, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let once = Once<T>()
        return try await withCheckedThrowingContinuation { continuation in
            once.set(continuation)
            Task.detached {
                do { once.finish(.success(try await work())) } catch { once.finish(.failure(error)) }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { once.finish(.failure(CaptureFailure())) }
        }
    }

    /// A continuation resumed exactly once, from whichever side gets there first.
    private final class Once<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<T, Error>?
        private var early: Result<T, Error>?

        func set(_ continuation: CheckedContinuation<T, Error>) {
            let ready: Result<T, Error>? = lock.withLock {
                if let early { return early }
                self.continuation = continuation
                return nil
            }
            if let ready { continuation.resume(with: ready) }
        }

        func finish(_ result: Result<T, Error>) {
            let waiting: CheckedContinuation<T, Error>? = lock.withLock {
                if let current = continuation {
                    continuation = nil
                    early = result
                    return current
                }
                if early == nil { early = result }
                return nil
            }
            waiting?.resume(with: result)
        }
    }

    /// An AVCaptureSession handed between threads: started off the main thread, torn down after.
    private final class SessionBox: @unchecked Sendable {
        let session = AVCaptureSession()

        func start() async {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                DispatchQueue.global(qos: .userInitiated).async { [self] in
                    session.startRunning()
                    done.resume()
                }
            }
        }

        func tearDown() {
            session.stopRunning()
            session.beginConfiguration()
            for input in session.inputs { session.removeInput(input) }
            for output in session.outputs { session.removeOutput(output) }
            session.commitConfiguration()
        }
    }

    /// Waits for one photo from the output, at most `seconds`: a photo that never comes can't keep
    /// the camera on (the session is torn down as soon as this returns).
    private final class PhotoGrab: NSObject, AVCapturePhotoCaptureDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<CGImage, Error>?

        func take(from output: AVCapturePhotoOutput, seconds: Double = 4) async throws -> CGImage {
            try await take(seconds: seconds) { grab in
                output.capturePhoto(with: AVCapturePhotoSettings(), delegate: grab)
            }
        }

        /// `begin` starts the capture (on whatever queue it likes) with this as the delegate, or calls `fail`.
        func take(seconds: Double, begin: (PhotoGrab) -> Void) async throws -> CGImage {
            try await withCheckedThrowingContinuation { continuation in
                lock.withLock { self.continuation = continuation }
                begin(self)
                DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { [self] in finish(.failure(CaptureFailure())) }
            }
        }

        func fail() { finish(.failure(CaptureFailure())) }

        private func finish(_ result: Result<CGImage, Error>) {
            let waiting = lock.withLock {
                let current = continuation
                continuation = nil
                return current
            }
            waiting?.resume(with: result)
        }

        func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: (any Error)?) {
            if error == nil, let image = photo.cgImageRepresentation() {
                finish(.success(image))
            } else {
                finish(.failure(error ?? CaptureFailure()))
            }
        }
    }

    // MARK: JPEG

    /// The picture scaled to fit `maxEdge` and encoded as JPEG under `CaptureRules.maxBytes`.
    nonisolated static func picture(from image: CGImage, maxEdge: Int) throws -> Picture {
        let size = CaptureRules.fitted(width: image.width, height: image.height, maxEdge: maxEdge)
        let scaled = size.width == image.width && size.height == image.height ? image : try resized(image, to: size)
        for quality in CaptureRules.qualities {
            let jpeg = try encode(scaled, quality: quality)
            if jpeg.count <= CaptureRules.maxBytes { return Picture(jpeg: jpeg, width: scaled.width, height: scaled.height) }
        }
        throw CaptureFailure()
    }

    nonisolated static func resized(_ image: CGImage, to size: (width: Int, height: Int)) throws -> CGImage {
        guard let context = CGContext(
            data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw CaptureFailure() }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
        guard let out = context.makeImage() else { throw CaptureFailure() }
        return out
    }

    nonisolated static func encode(_ image: CGImage, quality: Double) throws -> Data {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { throw CaptureFailure() }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw CaptureFailure() }
        return data as Data
    }
}
