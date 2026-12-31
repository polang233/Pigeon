import Foundation
import os
import Testing
@testable import Pigeon

/// 拦截本套件会话的所有请求（包括意外的重定向），不注册全局 URLProtocol。
private final class ReleaseStub: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (ReleaseStub) -> Void
    static let handler = OSAllocatedUnfairLock<Handler>(initialState: { _ in Issue.record("意外请求") })

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.handler.withLock { $0 }(self) }
    override func stopLoading() {}

    func reply(_ data: Data, status: Int = 200, headers: [String: String] = [:], url: URL? = nil) {
        let response = HTTPURLResponse(url: url ?? request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Suite(.serialized) struct ReleaseCheckTests {
    private let root = "https://github.com/polang233/Pigeon/releases"
    private let hash = String(repeating: "aB09", count: 16)

    private func release(tag: String = "v1.10.0", url: String? = nil, assets: [[String: Any]] = [],
                         draft: Bool = false, prerelease: Bool = false) -> Data {
        jsonBytes(["tag_name": tag, "html_url": url ?? "\(root)/tag/\(tag)", "draft": draft,
                   "prerelease": prerelease, "assets": assets, "body": "- 更新内容", "author": ["login": "PRIVATE"]])
    }

    private var dmg: [String: Any] {
        ["name": "Pigeon-1.10.0.dmg", "state": "uploaded", "digest": "sha256:\(hash)",
         "browser_download_url": "\(root)/download/v1.10.0/Pigeon-1.10.0.dmg"]
    }

    private func checker(_ handler: @escaping ReleaseStub.Handler) -> ReleaseCheck {
        ReleaseStub.handler.withLock { $0 = handler }
        return ReleaseCheck(protocolClass: ReleaseStub.self)
    }

    private func check(_ data: Data, current: String = "1.9.1") async -> [String: Any] {
        await checker { $0.reply(data) }.check(currentVersion: current)
    }

    @Test func fixedAnonymousRequestAndMinimalResult() async {
        let data = release(assets: [dmg])
        let count = OSAllocatedUnfairLock(initialState: 0)
        let service = checker { stub in
            count.withLock { $0 += 1 }
            let request = stub.request
            #expect(request.url?.absoluteString == "https://api.github.com/repos/polang233/Pigeon/releases/latest")
            #expect(request.httpMethod == "GET" && request.httpBody == nil && request.httpBodyStream == nil)
            #expect(request.value(forHTTPHeaderField: "User-Agent") == "Pigeon")
            #expect(request.value(forHTTPHeaderField: "Accept-Language") == "en")
            #expect(request.value(forHTTPHeaderField: "Accept") == "application/vnd.github+json")
            for field in ["Cookie", "Authorization", "Proxy-Authorization", "Referer"] {
                #expect(request.value(forHTTPHeaderField: field) == nil)
            }
            #expect(request.timeoutInterval == 5)
            stub.reply(data)
        }
        #expect(count.withLock { $0 } == 0)
        let result = await service.check(currentVersion: "1.9.197")
        #expect(count.withLock { $0 } == 1)
        let candidate = try? await service.installCandidate(currentVersion: "1.9.197")
        #expect(candidate?.version == "1.10.0")
        #expect(candidate?.url.absoluteString == dmg["browser_download_url"] as? String)
        #expect(candidate?.sha256 == hash.lowercased())
        #expect(count.withLock { $0 } == 1)
        #expect(Hub.jsonData(result) == Hub.jsonData([
            "ok": true, "status": "available", "latestVersion": "1.10.0", "releaseURL": "\(root)/tag/v1.10.0",
            "installable": true, "notes": "- 更新内容",
        ]))
    }

    @Test func stableVersions() async {
        let data = release(tag: "v1.10.0", url: "https://github.com/polang233/pigeon/releases/tag/v1.10.0")
        for (current, expected) in [("1.10.0", "current"), ("1.10.1", "ahead"), ("2.0.0", "ahead"),
                                    ("0.99.99", "available"), ("", "unknown"), ("1.9.1-beta", "unknown")] {
            let result = await check(data, current: current)
            #expect(result["status"] as? String == expected)
            #expect(result["releaseURL"] as? String == "https://github.com/polang233/Pigeon/releases/tag/v1.10.0")
            #expect(result["installable"] == nil && result["sha256"] == nil)
        }
    }

    @Test func invalidOrUnstableRelease() async {
        var cases = [release(draft: true), release(prerelease: true), Data("PRIVATE".utf8), Data("{}".utf8)]
        for tag in ["", "1.10.0", "v1.0", "1.0.0.0", "v1.0.0-rc.1", "v1.0.0+test", "v01.0.0", "v1..0",
                    "v+1.0.0", "v1.0.0\n", "v１.0.0", "v18446744073709551616.1.0", "v1.0.0/path"] {
            cases.append(release(tag: tag))
        }
        for url in ["http://github.com/polang233/Pigeon/releases/tag/v1.10.0",
                    "https://github.com@evil.example/polang233/Pigeon/releases/tag/v1.10.0",
                    "https://github.com:443/polang233/Pigeon/releases/tag/v1.10.0",
                    "https://github.com/other/Pigeon/releases/tag/v1.10.0",
                    "\(root)/tag/v1.9.0", "\(root)/tag/v1.10.0?next=bad", "\(root)/tag/v1.10.0#x",
                    "\(root)/tag/%761.10.0", "\(root)/tag/../tag/v1.10.0"] {
            cases.append(release(url: url))
        }
        for data in cases {
            let result = await check(data)
            #expect(Hub.jsonData(result) == Hub.jsonData(["ok": false, "code": "invalid"]))
        }
    }

    @Test func oldAndUntrustedAssets() async {
        for url in ["http://github.com/polang233/Pigeon/releases/download/v1.10.0/Pigeon-1.10.0.dmg",
                    "\(root)/download/v1.10.0/Pigeon-1.10.0.dmg?x=1",
                    "\(root)/download/v1.10.0/Pigeon-1.10.0.dmg#x",
                    "\(root)/download/v1.10.0/./Pigeon-1.10.0.dmg",
                    "\(root)/download/v1.10.0/Pigeon-1.9.0.dmg"] {
            var asset = dmg
            asset["browser_download_url"] = url
            let result = await check(release(assets: [asset]))
            #expect(result["installable"] == nil)
        }
        for digest: Any? in [nil, NSNull(), "md5:\(hash)", "sha256:a", "sha256:\(hash)!", "sha256:" + String(repeating: "z", count: 64)] {
            var asset = dmg
            asset["digest"] = digest
            let result = await check(release(assets: [asset]))
            #expect(result["installable"] == nil && result["sha256"] == nil)
        }
        var sets = [[dmg, dmg]]
        for (key, value) in [("name", "Pigeon-1.9.0.dmg"), ("state", "starter"), ("browser_download_url", "https://evil.example")] {
            var asset = dmg
            asset[key] = value
            sets.append([asset])
        }
        for assets in sets {
            let result = await check(release(assets: assets))
            #expect(result["status"] as? String == "available")
            #expect(result["installable"] == nil && result["sha256"] == nil)
        }
    }

    @Test func rejectsRedirectAndForeignResponse() async {
        let data = release()
        let other = URL(string: "https://example.invalid/other")!
        let service = checker { stub in
            if stub.request.url == other {
                Issue.record("不应跟随重定向")
                stub.reply(data)
                return
            }
            let response = HTTPURLResponse(url: stub.request.url!, statusCode: 302, httpVersion: nil,
                                           headerFields: ["Location": other.absoluteString])!
            stub.client?.urlProtocol(stub, wasRedirectedTo: URLRequest(url: other), redirectResponse: response)
        }
        let started = ContinuousClock.now
        let redirect = await service.check(currentVersion: "1.0.0")
        #expect(started.duration(to: .now) < .seconds(4))
        #expect(redirect["code"] as? String == "unavailable")
        let result = await checker { $0.reply(data, url: other) }.check()
        #expect(result["code"] as? String == "invalid")
    }

    @Test func releaseNotes() throws {
        var raw = try #require(try JSONSerialization.jsonObject(with: release()) as? [String: Any])
        let prefix = String(repeating: "文", count: 5461)
        for body: Any? in [nil, NSNull(), 123, ["body": "x"], prefix + "🕊️", prefix + "e\u{301}", prefix + "!x"] {
            raw["body"] = body
            let (result, _) = ReleaseCheck.summary(jsonBytes(raw), currentVersion: "1.0.0")
            #expect(result["status"] as? String == "available")
            let expected = (body as? String).map { $0.hasSuffix("!x") ? prefix + "!" : prefix }
            #expect(result["notes"] as? String == expected)
        }
    }

    @Test func bodyLimitsAndErrors() async {
        let data = release()
        let limit = 256 * 1024
        let declared = await checker { $0.reply(data, headers: ["Content-Length": String(limit + 1)]) }.check()
        #expect(declared["code"] as? String == "invalid")
        let padded = data + Data(repeating: 32, count: limit - data.count)
        let exact = await check(padded)
        #expect(exact["ok"] as? Bool == true)
        let oversized = await check(padded + Data([32]))
        #expect(oversized["code"] as? String == "invalid")
        let failed = await checker { $0.reply(data, status: 500) }.check()
        #expect(failed["code"] as? String == "unavailable")
        let timeout = await checker { stub in
            stub.client?.urlProtocol(stub, didFailWithError: URLError(.timedOut, userInfo: [NSLocalizedDescriptionKey: "PRIVATE"]))
        }.check()
        #expect(Hub.jsonData(timeout) == Hub.jsonData(["ok": false, "code": "unavailable"]))
    }

    @Test func concurrentAndFrequentChecks() async throws {
        let (requests, pending) = AsyncStream<Void>.makeStream()
        let resume = DispatchSemaphore(value: 0)
        defer { pending.finish() }
        let count = OSAllocatedUnfairLock(initialState: 0)
        let service = checker { stub in
            count.withLock { $0 += 1 }
            pending.yield()
            #expect(resume.wait(timeout: .now() + 3) == .success)
            stub.reply(Data(), status: 503)
        }
        let first = Task { Hub.jsonData(await service.check(currentVersion: "1.0.0")) }
        var iterator = requests.makeAsyncIterator()
        try #require(await iterator.next() != nil)
        let busy = await service.check()
        #expect(busy["code"] as? String == "busy")
        resume.signal()
        let failed = json(await first.value)
        #expect(failed["code"] as? String == "unavailable")
        let repeated = await service.check()
        #expect(repeated["code"] as? String == "rate_limited")
        #expect(count.withLock { $0 } == 1)
    }

    @Test func githubRateLimits() async {
        let time = OSAllocatedUnfairLock(initialState: 0.0)
        let count = OSAllocatedUnfairLock(initialState: 0)
        ReleaseStub.handler.withLock { handler in
            handler = { stub in
                count.withLock { $0 += 1 }
                stub.reply(Data(), status: 429, headers: ["Retry-After": "180"])
            }
        }
        let service = ReleaseCheck(protocolClass: ReleaseStub.self, now: { time.withLock { $0 } })
        let limited = await service.check()
        #expect(limited["code"] as? String == "rate_limited")
        #expect(limited["retryAfter"] as? Int == 180)
        time.withLock { $0 = 179.1 }
        let early = await service.check()
        #expect(early["retryAfter"] as? Int == 1)
        #expect(count.withLock { $0 } == 1)
        time.withLock { $0 = 180 }
        _ = await service.check()
        #expect(count.withLock { $0 } == 2)

        let reset = Int(Date().timeIntervalSince1970) + 600
        let exhausted = await checker {
            $0.reply(Data(), status: 403, headers: ["X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(reset)])
        }.check()
        #expect((exhausted["retryAfter"] as? Int ?? 0) > 500)
    }
}
