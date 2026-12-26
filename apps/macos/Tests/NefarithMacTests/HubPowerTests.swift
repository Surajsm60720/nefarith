import Foundation
import Testing
@testable import NefarithMac

// What the hub is told before a sleep (HubPower.swift), and that telling it never holds the Mac up.
// The requests go to a stand-in, never to the running hub.

private final class StandInHub: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        // "slow" never answers.
        guard let url = request.url, url.host() != "slow" else { return }
        let status = url.host() == "refuses" ? 403 : 200
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    static var session: URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StandInHub.self]
        return URLSession(configuration: config)
    }
}

@Suite struct HubPowerTests {
    @Test func asksAsTheMacApp() throws {
        let request = HubPower.request(.sleeping, timeout: 8)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path() == "/api/mac/notifications/power")
        #expect(request.value(forHTTPHeaderField: "x-nef-client") == "macos")
        let body = try JSONSerialization.jsonObject(with: #require(request.httpBody)) as? [String: String]
        #expect(body == ["state": "sleeping"])
    }

    @MainActor @Test func waitsForTheAnswerOnTheMainThread() {
        #expect(HubPower.sayAsleep(within: 5, session: StandInHub.session))
        #expect(!HubPower.send(URLRequest(url: URL(string: "http://refuses/")!), within: 5, session: StandInHub.session))
    }

    @MainActor @Test func givesUpInTime() {
        let start = Date()
        #expect(!HubPower.send(URLRequest(url: URL(string: "http://slow/")!), within: 0.3, session: StandInHub.session))
        #expect(Date().timeIntervalSince(start) < 2)
    }
}
