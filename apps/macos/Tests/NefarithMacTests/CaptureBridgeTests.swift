import CoreGraphics
import Foundation
import Testing
@testable import NefarithMac

// Screen and camera questions (CaptureBridge.swift): the request, the owner's switches, the
// picture's size, which display to take and the replies. No ScreenCaptureKit, no camera, no prompt.

@Suite struct CaptureBridgeTests {
    private let id = "6f1c2e7a-0b9e-4d5e-9a3b-2f4c1d0e8a77"

    @Test func readsOnlyCaptureRequestsWithAnID() throws {
        let screen = try #require(CaptureRequest(json: ["id": id, "family": "capture", "op": "screen", "params": ["maxEdge": 1568]]))
        #expect(screen.kind == .screen)
        #expect(screen.maxEdge == 1568)
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "camera"])?.kind == .camera)
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "video"]) == nil)
        #expect(CaptureRequest(json: ["id": id, "family": "location", "op": "screen"]) == nil)
        #expect(CaptureRequest(json: ["id": "nope", "family": "capture", "op": "screen"]) == nil)
        // Never bigger than the rule, whatever is asked; never silly small.
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "screen", "params": ["maxEdge": 8000]])?.maxEdge == 1568)
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "screen", "params": ["maxEdge": 10]])?.maxEdge == 256)
        // Purpose: one look unless the hub says it's camera mode's.
        #expect(screen.purpose == .ask)
        #expect(screen.needsLiveCamera() == false)
        let frame = try #require(CaptureRequest(json: ["id": id, "family": "capture", "op": "camera", "params": ["purpose": "frame"]]))
        #expect(frame.purpose == .frame)
        #expect(frame.needsLiveCamera())
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "camera", "params": ["purpose": "keep"]])?.needsLiveCamera() == true)
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "camera", "params": ["purpose": "ask"]])?.needsLiveCamera() == false)
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "camera", "params": ["purpose": "weird"]])?.purpose == .ask)
        #expect(CaptureRequest(json: ["id": id, "family": "capture", "op": "screen", "params": ["purpose": "frame"]])?.needsLiveCamera() == false)
        // Other families never read one as theirs.
        #expect(LocationRequest(json: ["id": id, "family": "capture", "op": "screen"]) == nil)
        #expect(CalendarRequest(json: ["id": id, "family": "capture", "op": "screen"]) == nil)
    }

    @Test func fitsThePictureWithoutGrowingIt() {
        #expect(CaptureRules.fitted(width: 3024, height: 1964, maxEdge: 1568) == (1568, 1018))
        #expect(CaptureRules.fitted(width: 1080, height: 1920, maxEdge: 1568) == (882, 1568))
        #expect(CaptureRules.fitted(width: 1280, height: 720, maxEdge: 1568) == (1280, 720))
        #expect(CaptureRules.fitted(width: 0, height: 720, maxEdge: 1568) == (0, 0))
    }

    @Test func takesTheDisplayWithTheFrontWindowThatIsntNefarith() {
        let main = (id: UInt32(1), frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
        let side = (id: UInt32(2), frame: CGRect(x: 1512, y: 0, width: 2560, height: 1440))
        let windows = [
            ListedWindow(pid: 99, layer: 0, bounds: CGRect(x: 100, y: 100, width: 800, height: 600)),  // Nefarith, in front
            ListedWindow(pid: 7, layer: 25, bounds: CGRect(x: 0, y: 0, width: 1512, height: 24)),       // a menu bar item
            ListedWindow(pid: 42, layer: 0, bounds: CGRect(x: 1700, y: 200, width: 1200, height: 800)), // the app in use
        ]
        #expect(CaptureRules.display(forFrontOf: windows, ownPID: 99, displays: [main, side]) == 2)
        // Only Nefarith's windows: no choice, the main display.
        #expect(CaptureRules.display(forFrontOf: [windows[0]], ownPID: 99, displays: [main, side]) == nil)
        // Mostly off the edge: the display it overlaps most.
        let hanging = ListedWindow(pid: 42, layer: 0, bounds: CGRect(x: 1300, y: -900, width: 400, height: 1000))
        #expect(CaptureRules.display(forFrontOf: [hanging], ownPID: 99, displays: [main, side]) == 1)
    }

    @Test func needsTheOwnersSwitchForThatKindAndTheCapabilityOn() {
        #expect(!CaptureRules.allowed(.screen, lookScreen: false, lookCamera: true, capabilityOn: true))
        #expect(CaptureRules.allowed(.screen, lookScreen: true, lookCamera: false, capabilityOn: true))
        #expect(!CaptureRules.allowed(.camera, lookScreen: true, lookCamera: false, capabilityOn: true))
        #expect(!CaptureRules.allowed(.camera, lookScreen: true, lookCamera: true, capabilityOn: false))
    }

    @Test func endsOffWheneverTheMacAndTheHubDisagree() {
        #expect(SharedSettings.lookPlan(hubValue: "on", local: true) == .init(local: true, push: nil))
        #expect(SharedSettings.lookPlan(hubValue: "off", local: false) == .init(local: false, push: nil))
        // A page or phone turned it off: this Mac follows.
        #expect(SharedSettings.lookPlan(hubValue: "off", local: true) == .init(local: false, push: nil))
        // The hub says on and this Mac never chose it: sent off.
        #expect(SharedSettings.lookPlan(hubValue: "on", local: false) == .init(local: false, push: "off"))
        // An older hub has no such setting.
        #expect(SharedSettings.lookPlan(hubValue: nil, local: true) == .init(local: true, push: nil))
        #expect(SharedSettings.lookKey(.screen) == "lookScreen")
        #expect(SharedSettings.lookKey(.camera) == "lookCamera")
    }

    @Test func repliesInTheHubsShape() throws {
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
        let reply = CaptureReply.image(id, jpeg: jpeg, width: 1568, height: 1018)
        #expect(reply["ok"] as? Bool == true)
        let data = try #require(reply["data"] as? [String: Any])
        #expect(data["mediaType"] as? String == "image/jpeg")
        #expect((data["data"] as? String)?.hasPrefix("/9j/") == true)
        #expect(data["width"] as? Int == 1568)
        let body = try JSONSerialization.data(withJSONObject: reply)
        let back = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(back.keys) == ["id", "ok", "data"])
        #expect(CaptureReply.needsAccess(id, .screen)["status"] as? String == "needs_access")
        #expect(CaptureReply.off(id, .camera)["status"] as? String == "off")
        #expect((CaptureReply.failed(id, String(repeating: "x", count: 900))["error"] as? String)?.count == 400)
    }

    @Test func encodesASmallJPEGWithinTheBudget() throws {
        let context = try #require(CGContext(data: nil, width: 3000, height: 2000, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(red: 0.2, green: 0.4, blue: 0.6, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 3000, height: 2000))
        let image = try #require(context.makeImage())
        let picture = try MacCapture.picture(from: image, maxEdge: 1568)
        #expect(picture.width == 1568)
        #expect(picture.height == 1045)
        #expect(picture.jpeg.count <= CaptureRules.maxBytes)
        #expect(Array(picture.jpeg.prefix(3)) == [0xFF, 0xD8, 0xFF])
    }

    @Test func takesAPictureOnlySoonAfterAMessageSentHere() {
        let now = Date()
        #expect(CaptureRules.recentTurn(sentAt: nil, now: now) == false)
        #expect(CaptureRules.recentTurn(sentAt: now.addingTimeInterval(-3), now: now))
        #expect(CaptureRules.recentTurn(sentAt: now.addingTimeInterval(-CaptureRules.turnWindowSeconds), now: now))
        #expect(CaptureRules.recentTurn(sentAt: now.addingTimeInterval(-CaptureRules.turnWindowSeconds - 1), now: now) == false)
        // A clock that went backwards isn't a recent message.
        #expect(CaptureRules.recentTurn(sentAt: now.addingTimeInterval(5), now: now) == false)
        #expect(CaptureReply.notNow(id)["status"] as? String == "failed")
        // The whole camera path ends inside the hub's 7 s wait.
        #expect(CaptureRules.cameraSeconds < 7)
    }

    @Test func givesUpOnWorkThatRunsLate() async throws {
        let quick = try await MacCapture.within(1) { 42 }
        #expect(quick == 42)
        let started = Date()
        await #expect(throws: (any Error).self) {
            try await MacCapture.within(0.2) {
                try await Task.sleep(for: .seconds(3))
                return 1
            }
        }
        #expect(Date().timeIntervalSince(started) < 2)
    }

    @Test func namesWhereAPictureGoes() throws {
        let direct = try JSONDecoder().decode(LookDestination.self, from: Data(#"{"host":"api.openai.com","viaGateway":false}"#.utf8))
        #expect(direct.phrase == "api.openai.com")
        let gateway = LookDestination(host: "gw.example:8080", viaGateway: true)
        #expect(gateway.phrase == "your gateway at gw.example:8080, which passes it on to Anthropic and may keep it in its cache for up to an hour")
    }
}
