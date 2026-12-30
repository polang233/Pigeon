import CryptoKit
import Foundation

/// 扩展页的目录：应用自带一份（web/ext/catalog.json），打开扩展页时再去网上看有没有更新的，取到就缓存在本机。
/// 目录里只有文字、地址和画面，不带命令和脚本；怎么用只能从应用已有的动作里选。格式见 docs/EXTENSIONS.md。
enum ExtensionCatalog {
    static let path = "/api/extensions"
    static let refreshPath = "/api/extensions/refresh"
    static let filePrefix = "/api/extensions/file/"

    /// 正式的网上地址，以 / 结尾，下面的结构和 web/ 一样。目录还没公开发布，空着就不联网。
    static let published = ""
    /// 开发时用 PIGEON_EXT_SOURCE 指到本机地址
    static func source(_ override: String? = Paths.envValue("PIGEON_EXT_SOURCE")) -> URL? {
        guard let url = URL(string: override ?? published), url.absoluteString.hasSuffix("/"), url.query == nil, let host = url.host else { return nil }
        return url.scheme == "https" || (url.scheme == "http" && host == "127.0.0.1") ? url : nil
    }

    static let catalogLimit = 512 * 1024, filesLimit = 400
    /// 主题画面不能超过 Claude 收得下的长度
    static let svgLimit = 131_072, thumbLimit = 256 * 1024

    struct File: Sendable, Equatable {
        let path: String, sha256: String
        var name: String { (path as NSString).lastPathComponent }
        var ext: String { (path as NSString).pathExtension }
    }

    struct Catalog: @unchecked Sendable {
        let rev: Int
        let data: Data
        /// 只有 JSON 值，读出来后不再改
        let items: [String: [String: Any]]

        /// 主题的画面。有一处不合规的主题整个不要，和网页的 readCatalog 一致
        func moments(_ id: String) -> [(fields: [String: Any], file: File)]? {
            guard let x = items[id], x["type"] as? String == "scene", id.range(of: "^[a-z0-9][a-z0-9-]{0,63}$", options: .regularExpression) != nil,
                  (x["acts"] as? [Any])?.contains(where: { $0 as? String == "claude-theme" }) == true,
                  (x["thumb"] as? [String: Any]).flatMap(ExtensionCatalog.file) != nil,
                  let list = x["moments"] as? [[String: Any]], !list.isEmpty, list.count <= 24 else { return nil }
            var out: [(fields: [String: Any], file: File)] = []
            for m in list {
                guard let key = m["id"] as? String, ExtensionCatalog.isID(key), ExtensionCatalog.words(m["name"]), let start = m["start"] as? Int, (0..<24).contains(start), let dark = m["dark"] as? Bool,
                      let tint = m["tint"] as? String, tint.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) != nil,
                      let opacity = (m["opacity"] as? NSNumber)?.doubleValue, (0...1).contains(opacity),
                      let file = ExtensionCatalog.file(m), file.ext == "svg" else { return nil }
                out.append((["id": key, "start": start, "dark": dark, "tint": tint, "opacity": opacity], file))
            }
            return out
        }
        /// 网页会不会显示这一件，和网页的 readItem 一致
        func shows(_ id: String) -> Bool {
            guard ExtensionCatalog.isID(id), let x = items[id], ExtensionCatalog.words(x["name"]), ExtensionCatalog.isLink(x["url"]) else { return false }
            return x["type"] as? String == "scene" ? moments(id) != nil : ExtensionCatalog.isLink(x["img"])
        }
        /// 目录用到的全部素材
        var files: [File] {
            items.keys.sorted().flatMap { id -> [File] in
                guard let moments = moments(id) else { return [] }
                return ((items[id]?["thumb"] as? [String: Any]).flatMap(ExtensionCatalog.file).map { [$0] } ?? []) + moments.map(\.file)
            }
        }
    }

    static func file(_ raw: [String: Any]) -> File? {
        guard let path = raw["file"] as? String, path.range(of: "^art/themes/[a-z0-9-]+\\.(svg|jpg)$", options: .regularExpression) != nil,
              let sha = raw["sha256"] as? String, sha.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { return nil }
        return File(path: path, sha256: sha)
    }

    static func isID(_ s: String) -> Bool { s.range(of: "^[a-z0-9][a-z0-9-]{0,63}$", options: .regularExpression) != nil }
    static func isLink(_ raw: Any?) -> Bool {
        (raw as? String)?.range(of: #"^https://[^\s"'()<>\\]{1,500}$"#, options: .regularExpression) != nil
    }
    /// 一句话，或按语言分开写
    static func words(_ raw: Any?) -> Bool {
        if let s = raw as? String { return !s.isEmpty && s.utf16.count <= 300 }
        guard let all = raw as? [String: Any], !all.isEmpty else { return false }
        return all.values.allSatisfy { ($0 as? String).map { $0.utf16.count <= 300 } == true }
    }

    /// 至少有一栏能显示才算数，免得一份空壳目录盖掉好的
    static func parse(_ data: Data) -> Catalog? {
        guard data.count <= catalogLimit, let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              root["version"] as? Int == 1, let rev = root["rev"] as? Int, rev > 0,
              let agents = root["agents"] as? [Any], !agents.isEmpty, let items = root["items"] as? [String: Any], !items.isEmpty else { return nil }
        let catalog = Catalog(rev: rev, data: data, items: items.compactMapValues { $0 as? [String: Any] })
        let usable = agents.contains { raw in
            guard let a = raw as? [String: Any], let id = a["id"] as? String, isID(id), words(a["name"]) else { return false }
            return (a["shelves"] as? [Any] ?? []).contains { raw in
                guard let s = raw as? [String: Any], let kind = s["kind"] as? String, isID(kind) else { return false }
                return (s["items"] as? [Any] ?? []).contains { ($0 as? String).map(catalog.shows) == true }
            }
        }
        return usable ? catalog : nil
    }

    // MARK: 本机

    static var cacheDir: URL { Paths.settingsFile.deletingLastPathComponent().appendingPathComponent("extensions", isDirectory: true) }

    /// 自带的和缓存的，用版本高的那份。应用更新后自带的可能更新
    static func current(webRoot: URL, cache: URL = cacheDir) -> (catalog: Catalog, cached: Bool)? { all(webRoot: webRoot, cache: cache).first }

    /// 能用的几份，先用的在前。缓存的素材坏了时，后面自带的那份能顶上
    static func all(webRoot: URL, cache: URL = cacheDir) -> [(catalog: Catalog, cached: Bool)] {
        let bundled = (try? Data(contentsOf: webRoot.appendingPathComponent("ext/catalog.json"))).flatMap(parse)
        let saved = (try? Data(contentsOf: cache.appendingPathComponent("catalog.json"))).flatMap(parse)
        var out = bundled.map { [(catalog: $0, cached: false)] } ?? []
        if let saved, saved.rev > bundled?.rev ?? 0 { out.insert((saved, true), at: 0) }
        return out
    }

    static func sha(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
    static func cacheFile(_ file: File, in cache: URL) -> URL { cache.appendingPathComponent("files/\(file.sha256).\(file.ext)") }

    /// 一份素材的内容，先看缓存再看自带的。校验值对不上的不用
    static func data(_ file: File, webRoot: URL, cache: URL = cacheDir) -> Data? {
        for url in [cacheFile(file, in: cache), webRoot.appendingPathComponent(file.path)] {
            if let data = try? Data(contentsOf: url), sha(data) == file.sha256 { return data }
        }
        return nil
    }

    private static let tags: Set<String> = ["svg", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "use", "clipPath",
                                            "mask", "pattern", "linearGradient", "radialGradient", "stop", "style", "filter", "title", "desc"]
    /// 画面只能是自己画的图形和 CSS 动画：不带脚本、事件和外部地址
    static func safe(_ data: Data, ext: String) -> Bool {
        if ext == "jpg" { return data.count <= thumbLimit && data.starts(with: [0xFF, 0xD8, 0xFF]) }
        guard let text = String(data: data, encoding: .utf8), text.utf16.count <= svgLimit, text.hasPrefix("<svg"),
              !text.contains("<!"), !text.contains("<?"), !text.contains("&"), !text.contains("\\") else { return false }
        for m in text.matches(of: /<\/?([a-zA-Z][^\s>\/]*)/) where !tags.contains(String(m.1)) && !m.1.hasPrefix("fe") { return false }
        return text.firstMatch(of: /(?i)[\s"'\/]on[a-z]+\s*=|@import|image-set|javascript:/) == nil
            && text.firstMatch(of: /(?i)href\s*=\s*["']?\s*[^#"'\s]/) == nil
            && text.firstMatch(of: /(?i)url\(\s*["']?\s*[^#"'\s]/) == nil
    }

    // MARK: 联网

    enum Failure: String, Error { case invalid, unavailable }
    typealias Fetch = @Sendable (URL, Int) async throws -> Data

    /// 看一次网上的目录。更新了回 true。素材都取齐、核对过才换上，中途出错时原来那份不动
    static func refresh(from source: URL, webRoot: URL, cache: URL = cacheDir, fetch: @escaping Fetch) async throws -> Bool {
        guard let next = parse(try await fetch(source.appendingPathComponent("ext/catalog.json"), catalogLimit)) else { throw Failure.invalid }
        let now = current(webRoot: webRoot, cache: cache), files = next.files
        // 版本一样时，只在缓存的素材缺了或坏了才重新取
        let broken = now?.cached == true && now?.catalog.rev == next.rev && files.contains { data($0, webRoot: webRoot, cache: cache) == nil }
        guard next.rev > now?.catalog.rev ?? 0 || broken else { return false }
        guard files.count <= filesLimit, Set(files.map(\.name)).count == files.count else { throw Failure.invalid }
        let missing = files.filter { data($0, webRoot: webRoot, cache: cache) == nil }
        let fm = FileManager.default, dir = cache.appendingPathComponent("files", isDirectory: true)
        do { try fm.createDirectory(at: dir, withIntermediateDirectories: true) } catch { throw Failure.unavailable }
        // 只往真的目录里写和删，不跟着链接去别处
        for d in [cache, dir] where (try? fm.attributesOfItem(atPath: d.path))?[.type] as? FileAttributeType != .typeDirectory { throw Failure.unavailable }
        try await withThrowingTaskGroup(of: Void.self) { group in
            var rest = missing.makeIterator()
            func add() {
                guard let file = rest.next() else { return }
                group.addTask {
                    let body = try await fetch(source.appendingPathComponent(file.path), max(svgLimit * 4, thumbLimit))
                    guard sha(body) == file.sha256, safe(body, ext: file.ext) else { throw Failure.invalid }
                    try body.write(to: cacheFile(file, in: cache), options: .atomic)
                }
            }
            for _ in 0..<4 { add() }
            while try await group.next() != nil { add() }
        }
        do { try next.data.write(to: cache.appendingPathComponent("catalog.json"), options: .atomic) } catch { throw Failure.unavailable }
        // 新目录用不到的旧素材清掉。只删名字是校验值的，别的不是应用放的
        let keep = Set(files.map { cacheFile($0, in: cache).lastPathComponent })
        for name in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where !keep.contains(name)
            && name.range(of: "^[0-9a-f]{64}\\.(svg|jpg)$", options: .regularExpression) != nil { try? fm.removeItem(at: dir.appendingPathComponent(name)) }
        return true
    }

    private final class Policy: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            task.cancel()
            completionHandler(nil)
        }
    }

    /// 只取公开文件：不带 Cookie 和登录信息，不跟跳转，读到上限就停
    static let download: Fetch = { url, limit in
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 30
        let session = URLSession(configuration: config, delegate: Policy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        request.setValue("Pigeon", forHTTPHeaderField: "User-Agent")
        request.setValue("en", forHTTPHeaderField: "Accept-Language")
        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { throw Failure.unavailable }
            guard http.expectedContentLength <= limit else { throw Failure.invalid }
            var data = Data()
            for try await byte in bytes {
                guard data.count < limit else { throw Failure.invalid }
                data.append(byte)
            }
            return data
        } catch let error as Failure { throw error } catch { throw Failure.unavailable }
    }
}

extension Hub {
    /// 目录（GET）、看有没有更新（POST …/refresh）、素材（GET …/file/<文件名>）
    func handleExtensions(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let head = req.method == "HEAD"
        if req.path == ExtensionCatalog.refreshPath { return refreshExtensions(req, conn: conn, keepAlive: keepAlive) }
        guard req.method == "GET" || head else { return methodNotAllowed(conn, keepAlive: keepAlive) }
        let all = ExtensionCatalog.all(webRoot: webRoot)
        if req.path == ExtensionCatalog.path {
            guard let now = all.first, let body = try? JSONSerialization.jsonObject(with: now.catalog.data) else {
                return respondStatus(conn, 503, Self.jsonData(["ok": false, "code": "missing"]), keepAlive: keepAlive, headOnly: head)
            }
            return respondStatus(conn, 200, Self.jsonData(["ok": true, "cached": now.cached, "catalog": body]), keepAlive: keepAlive, headOnly: head)
        }
        let name = req.path.hasPrefix(ExtensionCatalog.filePrefix) ? String(req.path.dropFirst(ExtensionCatalog.filePrefix.count)) : ""
        // 缓存的那份取不出这张图时，用自带目录里同名的
        let found = all.lazy.compactMap { [webRoot] x in
            x.catalog.files.first { $0.name == name }.flatMap { file in ExtensionCatalog.data(file, webRoot: webRoot).map { (file, $0) } }
        }.first
        guard let (file, data) = found else {
            return respondStatus(conn, 404, Self.jsonData(["ok": false, "code": "missing"]), keepAlive: keepAlive, headOnly: head)
        }
        // 单独打开这张图时也不许跑脚本、不许联网
        conn.respond(status: 200, headers: [("Cache-Control", "no-cache"), ("X-Content-Type-Options", "nosniff"),
                                            ("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")],
                     body: data, contentType: StaticFiles.types[file.ext], keepAlive: keepAlive, headOnly: head)
    }

    private func refreshExtensions(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard req.method == "POST" else { return methodNotAllowed(conn, keepAlive: keepAlive, headOnly: req.method == "HEAD") }
        func reply(_ status: Int, _ code: String, updated: Bool = false) {
            respondStatus(conn, status, Self.jsonData(["ok": status == 200, "code": code, "updated": updated]), keepAlive: keepAlive)
        }
        guard canManageSnooze(req) else { return reply(403, "invalid") }
        guard Self.emptyReleaseRequest(req) else { return reply(400, "invalid") }
        guard let source = extensionSource() else { return reply(200, "off") }
        guard !extensionChecking else { return reply(409, "busy") }
        // 网上的一小时看一次，没看成的过一分钟再试。本机地址是开发时用的，不限
        let uptime = ProcessInfo.processInfo.systemUptime
        guard source.scheme == "http" || uptime >= extensionNextCheck else { return reply(200, "recent") }
        extensionChecking = true
        let root = webRoot, fetch = extensionFetch
        Task {
            var updated = false, code = ""
            do { updated = try await ExtensionCatalog.refresh(from: source, webRoot: root, fetch: fetch) }
            catch { code = (error as? ExtensionCatalog.Failure ?? .unavailable).rawValue }
            queue.async { [self, updated, code] in
                extensionChecking = false
                extensionNextCheck = uptime + (code.isEmpty ? 3600 : 60)
                respondStatus(conn, code.isEmpty ? 200 : 503, Self.jsonData(["ok": code.isEmpty, "code": code, "updated": updated]), keepAlive: keepAlive)
            }
        }
    }
}
