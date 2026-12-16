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
        let pending = HubSettings.PendingChat(value: ChatChoice(provider: "custom", model: "llama-3", baseUrl: "https://x.example/v1"), deviceName: "Suraj's iPhone", at: nil)
        #expect(PendingChatCard.summary(pending) == "Suraj's iPhone wants chats to go to a custom server (llama-3) at this address:")
        let unnamed = HubSettings.PendingChat(value: ChatChoice(provider: "ollama", model: nil, baseUrl: "http://studio.lan:11434"), deviceName: nil, at: nil)
        #expect(PendingChatCard.summary(unnamed) == "A paired phone wants chats to go to Ollama at this address:")
    }
}
