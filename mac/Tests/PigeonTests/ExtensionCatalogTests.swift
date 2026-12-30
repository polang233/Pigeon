import Foundation
import os
import Testing
@testable import Pigeon

@Suite struct ExtensionCatalogTests {
    private let web = Paths.packageDir.appendingPathComponent("../web").standardizedFileURL
    private let source = URL(string: "http://127.0.0.1:9/")!
    private let jpg = Data([0xFF, 0xD8, 0xFF, 0xE0])
    private func temp() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }
    private func bundledRev() throws -> Int { try #require(ExtensionCatalog.current(webRoot: web, cache: temp())).catalog.rev }

    /// 在自带目录上加一个主题，版本加一
    private func next(svg: Data, rev: Int, sha: String? = nil) throws -> Data {
        var root = json(try Data(contentsOf: web.appendingPathComponent("ext/catalog.json")))
        var items = try #require(root["items"] as? [String: Any]), x = try #require(items["harbor"] as? [String: Any])
        x["moments"] = [["id": "all", "name": "全天", "start": 0, "dark": false, "tint": "#102030", "opacity": 0.5,
                         "file": "art/themes/new-one-all.svg", "sha256": sha ?? ExtensionCatalog.sha(svg)] as [String: Any]]
        items["new-one"] = x
        x["thumb"] = ["file": "art/themes/new-one.jpg", "sha256": ExtensionCatalog.sha(jpg)]
        items["new-one"] = x
        root["items"] = items
        // 放进第一栏，和真的新主题一样
        var agents = try #require(root["agents"] as? [[String: Any]]), shelves = try #require(agents[0]["shelves"] as? [[String: Any]])
        shelves[0]["items"] = (shelves[0]["items"] as? [String] ?? []) + ["new-one"]
        agents[0]["shelves"] = shelves
        root["agents"] = agents
        root["rev"] = rev
        return jsonBytes(root)
    }

    @Test func sourceIsHTTPSOrLoopbackOnly() {
        #expect(ExtensionCatalog.source("https://example.com/web/") != nil)
        #expect(ExtensionCatalog.source("http://127.0.0.1:5189/") != nil)
        for bad in ["http://example.com/", "http://127.0.0.1.evil.com/", "file:///tmp/", "https://example.com/web", "https://a/?x=/", ""] {
            #expect(ExtensionCatalog.source(bad) == nil, "\(bad)")
        }
    }

    @Test func refusesPicturesThatRunOrReachOut() {
        func safe(_ body: String) -> Bool { ExtensionCatalog.safe(Data("<svg xmlns='http://www.w3.org/2000/svg'>\(body)</svg>".utf8), ext: "svg") }
        #expect(safe("<defs><path id='a'/></defs><use href='#a' fill='url(#b)'/><style>.w{animation:x 2s}</style>"))
        for bad in ["<script>1</script>", "<g onload='x()'/>", "<g/onclick=x>", "<foreignObject/>", "<image href='x'/>", "<use href='https://a/b.svg#c'/>",
                    "<use xlink:href=\"data:x\"/>", "<style>@import 'x';</style>", "<style>a{fill:url(https://a)}</style>", "<style>a{fill:u\\72l(//a)}</style>",
                    "<a href='javascript:x'/>", "<g fill='&#117;rl(x)'/>", "<!DOCTYPE x>", "<SCRIPT/>"] {
            #expect(!safe(bad), "\(bad)")
        }
        #expect(!ExtensionCatalog.safe(Data("<svg>\(String(repeating: "a", count: 131_072))</svg>".utf8), ext: "svg"))
        #expect(!ExtensionCatalog.safe(Data("<svg></svg>".utf8), ext: "jpg"))
    }

    @Test func fetchesOnlyWhatIsNewAndKeepsOldOnFailure() async throws {
        let cache = temp(), rev = try bundledRev(), good = Data("<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>".utf8)
        defer { try? FileManager.default.removeItem(at: cache) }
        let asked = OSAllocatedUnfairLock(initialState: [String]())
        func refresh(_ catalog: Data, _ svg: Data?) async throws -> Bool {
            asked.withLock { $0 = [] }
            return try await ExtensionCatalog.refresh(from: source, webRoot: web, cache: cache) { url, _ in
                asked.withLock { $0.append(url.path) }
                if url.path == "/ext/catalog.json" { return catalog }
                if url.path == "/art/themes/new-one.jpg" { return jpg }
                guard let svg else { throw ExtensionCatalog.Failure.unavailable }
                return svg
            }
        }
        func now() -> (Int, Bool)? { ExtensionCatalog.current(webRoot: web, cache: cache).map { ($0.catalog.rev, $0.cached) } }

        // 没有更高的版本：不下载素材，不留缓存
        #expect(try await refresh(next(svg: good, rev: rev), good) == false)
        #expect(asked.withLock { $0 } == ["/ext/catalog.json"])
        // 素材断网、对不上校验值、带脚本，都不换
        await #expect(throws: ExtensionCatalog.Failure.unavailable) { try await refresh(next(svg: good, rev: rev + 1), nil) }
        await #expect(throws: ExtensionCatalog.Failure.invalid) { try await refresh(next(svg: good, rev: rev + 1), Data("<svg/>".utf8)) }
        let evil = Data("<svg><script>1</script></svg>".utf8)
        await #expect(throws: ExtensionCatalog.Failure.invalid) { try await refresh(next(svg: evil, rev: rev + 1), evil) }
        await #expect(throws: ExtensionCatalog.Failure.invalid) { try await refresh(Data("{}".utf8), good) }
        #expect(now()! == (rev, false))

        #expect(try await refresh(next(svg: good, rev: rev + 1), good))
        // 缩略图在前面没成的几次里可能已经取好了
        let got = asked.withLock { Set($0) }.subtracting(["/art/themes/new-one.jpg"])
        #expect(got == ["/ext/catalog.json", "/art/themes/new-one-all.svg"], "自带的素材不重复下载")
        #expect(now()! == (rev + 1, true))
        let body = json(try #require(ClaudeThemes.content("new-one", webRoot: web, cache: cache)))
        #expect((body["moments"] as? [[String: Any]])?.first?["svg"] as? String == String(decoding: good, as: UTF8.self))
        #expect(ClaudeThemes.content("harbor", webRoot: web, cache: cache) != nil)

        // 换了画面后，旧的那份清掉
        let newer = Data("<svg xmlns='http://www.w3.org/2000/svg'><circle/></svg>".utf8)
        let files = cache.appendingPathComponent("files"), mine = files.appendingPathComponent("我的.txt")
        try Data("别删".utf8).write(to: mine)
        #expect(try await refresh(next(svg: newer, rev: rev + 2), newer))
        #expect(Set(try FileManager.default.contentsOfDirectory(atPath: files.path)) == ["\(ExtensionCatalog.sha(newer)).svg", "\(ExtensionCatalog.sha(jpg)).jpg", "我的.txt"], "只清应用自己放的")
        // 缓存的素材坏了就不用
        try Data("坏的".utf8).write(to: cache.appendingPathComponent("files/\(ExtensionCatalog.sha(newer)).svg"))
        #expect(ClaudeThemes.content("new-one", webRoot: web, cache: cache) == nil)
        // 同一版重新看一次就补回来，补好以后不再重复下载
        #expect(try await refresh(next(svg: newer, rev: rev + 2), newer))
        #expect(ClaudeThemes.content("new-one", webRoot: web, cache: cache) != nil)
        #expect(try await refresh(next(svg: newer, rev: rev + 2), newer) == false)
    }

    /// 高版本目录里渔港的画面坏了，用自带的那份
    @Test func brokenCacheFallsBackToBundled() throws {
        let cache = temp()
        defer { try? FileManager.default.removeItem(at: cache) }
        try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
        var root = json(try Data(contentsOf: web.appendingPathComponent("ext/catalog.json")))
        var items = try #require(root["items"] as? [String: Any]), x = try #require(items["harbor"] as? [String: Any])
        x["moments"] = try #require(x["moments"] as? [[String: Any]]).map { $0.merging(["sha256": String(repeating: "0", count: 64)]) { $1 } }
        items["harbor"] = x
        root["items"] = items
        root["rev"] = 9999
        try jsonBytes(root).write(to: cache.appendingPathComponent("catalog.json"))
        #expect(ExtensionCatalog.current(webRoot: web, cache: cache)?.cached == true)
        #expect(ClaudeThemes.content("harbor", webRoot: web, cache: cache) == ClaudeThemes.content("harbor", webRoot: web, cache: temp()))
    }

    @Test func refusesCatalogWithNothingToShow() throws {
        var root = json(try Data(contentsOf: web.appendingPathComponent("ext/catalog.json")))
        #expect(ExtensionCatalog.parse(jsonBytes(root)) != nil)
        root["agents"] = [["id": "claude", "name": "Claude", "shelves": [["kind": "theme", "items": ["nope"]]]]]
        #expect(ExtensionCatalog.parse(jsonBytes(root)) == nil)
        root["agents"] = [1]
        #expect(ExtensionCatalog.parse(jsonBytes(root)) == nil)
    }

    @Test func linkedCacheIsRefused() async throws {
        let cache = temp(), other = temp(), fm = FileManager.default, svg = Data("<svg xmlns='http://www.w3.org/2000/svg'/>".utf8)
        defer { try? fm.removeItem(at: cache); try? fm.removeItem(at: other) }
        try fm.createDirectory(at: other, withIntermediateDirectories: true)
        try fm.createDirectory(at: cache, withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: cache.appendingPathComponent("files"), withDestinationURL: other)
        let catalog = try next(svg: svg, rev: bundledRev() + 1)
        await #expect(throws: ExtensionCatalog.Failure.unavailable) {
            try await ExtensionCatalog.refresh(from: source, webRoot: web, cache: cache) { url, _ in url.path == "/ext/catalog.json" ? catalog : svg }
        }
        #expect(try fm.contentsOfDirectory(atPath: other.path).isEmpty)
    }
}

extension HubHTTPTests {
    @Test func extensionsServeCatalogAndListedFilesOnly() async throws {
        let web = Paths.packageDir.appendingPathComponent("../web").standardizedFileURL
        let bundled = try Data(contentsOf: web.appendingPathComponent("ext/catalog.json"))
        let hub = try await startHub(webRoot: web) {
            $0.extensionSource = { nil }
            $0.extensionFetch = { _, _ in bundled }
        }
        defer { hub.stop() }
        let client = Client(port: hub.port), path = "/api/extensions/refresh"
        let page = ["Origin": "http://127.0.0.1:\(hub.port)", "X-Pigeon-Snooze": hub.snoozeUIToken, "Content-Type": "application/json"]
        let body = json(try await client.request("GET", "/api/extensions").1)
        #expect(body["cached"] as? Bool == false && (body["catalog"] as? [String: Any])?["rev"] is Int)
        #expect(try await client.request("GET", "/api/extensions/file/harbor-day.svg?v=1").1.starts(with: Data("<svg".utf8)))
        for bad in ["catalog.json", "README.md", "..%2f..%2fapp.css", ""] {
            #expect(try await client.request("GET", "/api/extensions/file/\(bad)").0 != 200, "\(bad)")
        }
        #expect(try await client.request("GET", "/api/extensions/xxxx/harbor-day.svg").0 == 404, "前缀不对的不给")
        #expect(try await client.request("HEAD", "/api/extensions").1.isEmpty)
        #expect(try await client.request("GET", "/api/extensions").0 == 200, "HEAD 之后同一条连接还能用")
        #expect(try await client.request("POST", path, body: Data("{}".utf8), headers: ["Content-Type": "application/json"]).0 == 403)
        #expect(try await client.request("POST", path, body: Data(#"{"url":"x"}"#.utf8), headers: page).0 == 400)
        func refresh() async throws -> String? { json(try await client.request("POST", path, body: Data("{}".utf8), headers: page).1)["code"] as? String }
        #expect(try await refresh() == "off")
        hub.queue.sync { hub.extensionSource = { URL(string: "https://example.invalid/") } }
        #expect(try await refresh() == "")
        #expect(try await refresh() == "recent", "一小时内不再联网")
    }
}
