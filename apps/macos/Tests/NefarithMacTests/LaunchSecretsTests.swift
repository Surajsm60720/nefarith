import Foundation
import Testing
@testable import NefarithMac

/// This launch's secrets: what the hub and the voice server are started with, and how the app's own
/// requests and its stage page carry the hub's (apps/hub/devices.ts).
struct LaunchSecretsTests {
    @Test func secretsAreFreshRandomAndSafeInHeadersAndCookies() {
        let shape = /^[A-Za-z0-9_-]{43}$/
        #expect(LaunchSecrets.local.wholeMatch(of: shape) != nil)
        #expect(LaunchSecrets.voice.wholeMatch(of: shape) != nil)
        #expect(LaunchSecrets.local != LaunchSecrets.voice)
        // The same value for the whole launch.
        #expect(LaunchSecrets.local == LaunchSecrets.local)
    }

    @Test func everyHubRequestCarriesTheLocalToken() {
        let request = URLRequest.hub("api/memories")
        #expect(request.value(forHTTPHeaderField: "x-nef-local-token") == LaunchSecrets.local)
        #expect(request.value(forHTTPHeaderField: "x-nef-client") == "macos")
        var plain = URLRequest(url: Services.hubURL.appending(path: "api/events"))
        plain.addLocalToken()
        #expect(plain.value(forHTTPHeaderField: LaunchSecrets.localHeader) == LaunchSecrets.local)
    }

    @Test func theStageCookieIsHttpOnlyAndStrict() throws {
        let cookie = try #require(LaunchSecrets.cookie(for: Services.hubURL))
        #expect(cookie.name == "nef_local")
        #expect(cookie.value == LaunchSecrets.local)
        #expect(cookie.domain == "127.0.0.1")
        #expect(cookie.path == "/")
        #expect(cookie.isHTTPOnly)
        #expect(cookie.sameSitePolicy == .sameSiteStrict)
        #expect(cookie.isSessionOnly)
    }

    @Test func aPhonesChatServerIsDescribedPlainly() {
        let pending = HubSettings.PendingChat(value: ChatChoice(provider: "custom", model: "llama-3", baseUrl: "https://x.example/v1"), device: "d1", deviceName: "Suraj's iPhone", at: "t")
        #expect(PendingChatCard.summary(pending) == "Suraj's iPhone wants chats to go to a custom server (llama-3) at this address:")
        let unnamed = HubSettings.PendingChat(value: ChatChoice(provider: "ollama", model: nil, baseUrl: "http://studio.lan:11434"), device: "d2", deviceName: nil, at: "t")
        #expect(PendingChatCard.summary(unnamed) == "A paired phone wants chats to go to Ollama at this address:")
    }

    @Test func onlyTheStagesOwnOriginIsTrusted() {
        let hub = Services.hubURL
        #expect(TheatreOrigin.same(URL(string: "http://127.0.0.1:8787/pair")!, as: hub))
        #expect(!TheatreOrigin.same(URL(string: "http://127.0.0.1:9000/")!, as: hub))
        #expect(!TheatreOrigin.same(URL(string: "http://localhost:8787/")!, as: hub))
        #expect(!TheatreOrigin.same(URL(string: "https://127.0.0.1:8787/")!, as: hub))
        #expect(TheatreOrigin.same(scheme: "http", host: "127.0.0.1", port: 5173, as: Services.viteURL))
        #expect(!TheatreOrigin.same(scheme: "http", host: "127.0.0.1", port: 8792, as: hub))
    }

    @Test func aPhonesConnectorChangeIsDescribedPlainly() {
        let held = HubConnector.Held(enabled: true, allowChanges: true, config: ["url": "https://x.example"], device: "d1", deviceName: "Suraj's iPhone", at: "t")
        let fields = [HubConnector.Field(key: "url", label: "Server address", type: "url", placeholder: nil, required: false, value: "", source: nil, envName: nil)]
        #expect(HubConnector.heldSummary(held, name: "Kuma", fields: fields) == "Suraj's iPhone wants to switch Kuma on, let her make changes through it and set Server address to https://x.example.")
        let one = HubConnector.Held(enabled: true, device: nil, deviceName: nil, at: "t")
        #expect(HubConnector.heldSummary(one, name: "Kuma", fields: []) == "A page in your browser wants to switch Kuma on.")
    }

    @Test func aChangeFromAPageOnThisMacIsntCalledAPhone() {
        #expect(HeldSource.caption(device: nil) == "Changed from a page in your browser")
        #expect(HeldSource.caption(device: "d1") == "Changed from your phone")
        let page = HubSettings.PendingChat(value: ChatChoice(provider: "ollama", model: "m", baseUrl: "http://x:1"), device: nil, deviceName: nil, at: "t")
        #expect(PendingChatCard.summary(page) == "A page in your browser wants chats to go to Ollama (m) at this address:")
        let speech = HubSettings.PendingSpeech(value: "elevenlabs", device: "d1", deviceName: "Suraj's iPhone", at: "t")
        #expect(PendingSpeechCard.summary(speech) == "Suraj's iPhone wants her replies spoken by ElevenLabs. The words of every reply would go to ElevenLabs.")
    }
}
