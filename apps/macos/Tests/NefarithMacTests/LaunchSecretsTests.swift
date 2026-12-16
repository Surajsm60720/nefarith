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
        let cloud = HubSettings.PendingChat(value: ChatChoice(provider: "openai", model: "gpt-5", baseUrl: nil), device: "d1", deviceName: "Suraj's iPhone", at: "t")
        #expect(PendingChatCard.summary(cloud) == "Suraj's iPhone wants chats to go to OpenAI (gpt-5).")
        let reset = HubSettings.PendingChat(value: nil, device: "d1", deviceName: "Suraj's iPhone", at: "t")
        #expect(PendingChatCard.summary(reset) == "Suraj's iPhone wants chats to go back to the hub's own chat model.")
    }

    @Test func aPhonesSwitchTurnedOnIsDescribedAndRead() throws {
        let held = HubSettings.PendingSwitch(value: "on", device: "d1", deviceName: "Suraj's iPhone", at: "t")
        #expect(PendingSwitchCard.summary(setting: "connectors", held) == "Suraj's iPhone wants to turn connectors on, so they can read from the services you connected.")
        let page = HubSettings.PendingSwitch(value: "on", device: nil, deviceName: nil, at: "t")
        #expect(PendingSwitchCard.summary(setting: "bridges", page) == "A page in your browser wants to let her control apps and windows on this Mac.")
        // A hub from before 16 Dec sends neither; one since sends both, null when nothing waits.
        let base = #"{"speech":{"value":"qwen","source":"default"},"appearance":{"value":"system","source":"default"},"chatPending":null,"speechPending":null"#
        let old = try JSONDecoder().decode(HubSettings.self, from: Data((base + "}").utf8))
        #expect(old.bridgesPending == nil && old.connectorsPending == nil)
        let new = try JSONDecoder().decode(HubSettings.self, from: Data((base + #","bridgesPending":null,"connectorsPending":{"value":"on","device":"d1","deviceName":"Suraj's iPhone","at":"t"}}"#).utf8))
        #expect(new.connectorsPending == held && new.bridgesPending == nil)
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
