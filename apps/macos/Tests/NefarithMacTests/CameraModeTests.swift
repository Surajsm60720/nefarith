import Foundation
import Testing
@testable import NefarithMac

// Camera mode (CameraMode.swift): reading the hub's event, when this Mac may run the session, what
// ends it from this side, and what it sends the hub. No AVFoundation, no camera, no prompt.

@Suite struct CameraModeTests {
    @Test func readsTheHubsEvent() {
        #expect(CameraModeEvent(json: ["on": true, "since": "2026-12-08T10:00:00.000Z", "expiresAt": "2026-12-08T10:10:00.000Z"])?.on == true)
        #expect(CameraModeEvent(json: ["on": false, "since": NSNull(), "expiresAt": NSNull(), "ended": "idle"])?.on == false)
        #expect(CameraModeEvent(json: ["on": "yes"]) == nil)
        #expect(CameraModeEvent(json: [:]) == nil)
    }

    @Test func runsOnlyWithTheSwitchTheCapabilityAndAccess() {
        #expect(CameraModeRules.canRun(lookCamera: true, capabilityOn: true, hasAccess: true))
        #expect(!CameraModeRules.canRun(lookCamera: false, capabilityOn: true, hasAccess: true))
        #expect(!CameraModeRules.canRun(lookCamera: true, capabilityOn: false, hasAccess: true))
        #expect(!CameraModeRules.canRun(lookCamera: true, capabilityOn: true, hasAccess: false))
    }

    @Test func endsAfterTenQuietMinutesCountedFromTheLastMessage() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        #expect(!CameraModeRules.idle(startedAt: start, lastTurn: nil, now: start.addingTimeInterval(599)))
        #expect(CameraModeRules.idle(startedAt: start, lastTurn: nil, now: start.addingTimeInterval(600)))
        // A message five minutes in: ten more minutes from there.
        let spoke = start.addingTimeInterval(300)
        #expect(!CameraModeRules.idle(startedAt: start, lastTurn: spoke, now: start.addingTimeInterval(800)))
        #expect(CameraModeRules.idle(startedAt: start, lastTurn: spoke, now: start.addingTimeInterval(900)))
        // A message from before it started doesn't count.
        #expect(CameraModeRules.idle(startedAt: start, lastTurn: start.addingTimeInterval(-60), now: start.addingTimeInterval(600)))
        #expect(CameraModeRules.nextCheck(startedAt: start, lastTurn: spoke, now: start.addingTimeInterval(800)) == 100)
        #expect(CameraModeRules.nextCheck(startedAt: start, lastTurn: nil, now: start.addingTimeInterval(5000)) == 1)
    }

    @Test func endsWhenTheScreenGoesAwayOrASwitchGoesOff() {
        #expect(CameraModeRules.endReason(screenAway: false, lookCamera: true, capabilityOn: true, idle: false) == nil)
        #expect(CameraModeRules.endReason(screenAway: true, lookCamera: true, capabilityOn: true, idle: false) == .away)
        #expect(CameraModeRules.endReason(screenAway: false, lookCamera: false, capabilityOn: true, idle: false) == .switchOff)
        #expect(CameraModeRules.endReason(screenAway: false, lookCamera: true, capabilityOn: false, idle: false) == .switchOff)
        #expect(CameraModeRules.endReason(screenAway: false, lookCamera: true, capabilityOn: true, idle: true) == .idle)
    }

    @Test func tellsTheHubWhyInItsOwnWords() {
        #expect(CameraModeRules.body(on: true, reason: nil) as NSDictionary == ["on": true] as NSDictionary)
        #expect(CameraModeRules.body(on: false, reason: .away) as NSDictionary == ["on": false, "reason": "away"] as NSDictionary)
        #expect(CameraModeRules.body(on: false, reason: .switchOff) as NSDictionary == ["on": false, "reason": "switch_off"] as NSDictionary)
        // "on" never carries a reason.
        #expect(CameraModeRules.body(on: true, reason: .owner) as NSDictionary == ["on": true] as NSDictionary)
        // The hub's CAMERA_MODE_ENDS (apps/hub/camera-mode.ts) knows each of these.
        let hub: Set<String> = ["owner", "idle", "switch_off", "away", "quit", "failed", "mac_gone"]
        for reason in [CameraModeEnd.owner, .idle, .switchOff, .away, .quit, .failed] { #expect(hub.contains(reason.rawValue)) }
    }

    @Test func saysWhyTheStageButtonCantStartIt() {
        #expect(CameraModeRules.buttonProblem(lookCamera: true, capabilityOn: true) == nil)
        #expect(CameraModeRules.buttonProblem(lookCamera: false, capabilityOn: true)?.contains("Settings › Permissions") == true)
        #expect(CameraModeRules.buttonProblem(lookCamera: true, capabilityOn: false) != nil)
    }

    @Test func passesTheReasonToThePageAsJSON() throws {
        let json = TheatreCommand.cameraError("Looking through the camera is off. \"Quotes\" too.").json
        let parsed = try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: String])
        #expect(parsed["type"] == "cameraError")
        #expect(parsed["message"] == "Looking through the camera is off. \"Quotes\" too.")
    }
}
