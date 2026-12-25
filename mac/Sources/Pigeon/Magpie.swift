import Foundation

/// 代读本机 magpie（网页不能直接读它）。只读，不带钥匙，不改 magpie 的任何东西。
/// 转之前只留白名单里的字段，所有字符串里的邮箱换成 `‹账号›`：账号邮箱不能出现在回应里。
enum Magpie {
    enum Route: String, Sendable, CaseIterable {
        case hello, quotas, models

        var upstream: String {
            switch self {
            case .hello: "/api/hello"
            case .quotas: "/v1/magpie/quotas?kept=1"
            case .models: "/v1/models"
            }
        }
    }

    static let cardKeys = ["provider", "name", "kind", "plan", "balance", "error", "readAt", "asOf", "last", "lastServedAt", "from"]
    static let windowKeys = ["name", "used", "remaining", "resetsAt", "display", "text", "lane", "unlimited", "pool"]
    static let modelKeys = ["id", "context_window", "reasoning_levels"]
    static let mask = "‹账号›"

    private static let emailRegex = try! NSRegularExpression(pattern: #"[\w.!#$%&'*+/=?^_\x60{|}~-]+@[\w.-]+"#)
    private static let credentialRegex = try! NSRegularExpression(
        pattern: #"(?i)\b(?:bearer\s+|sk-[\w-]+|(?:api[_-]?key|token|password|authorization|cookie|secret)\s*[:=])"#)

    /// 只有 JSON 的 false 才关闭。NSNumber 会把数字 0 也桥接为 Bool。
    static func enabled(in settings: [String: Any]) -> Bool {
        guard let integrations = settings["integrations"] as? [String: Any],
              let magpie = integrations["magpie"] as? [String: Any],
              let flag = magpie["enabled"] as? NSNumber,
              CFGetTypeID(flag) == CFBooleanGetTypeID() else { return true }
        return flag.boolValue
    }

    /// 端口：MAGPIE_PORT → `~/.config/magpie/settings.json` 的 port → 3425
    static func port(env: [String: String], home: URL) -> Int {
        if let p = env["MAGPIE_PORT"], let n = UInt16(p), n > 0 { return Int(n) }
        let cfg = env["XDG_CONFIG_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? home.appendingPathComponent(".config")
        let file = cfg.appendingPathComponent("magpie/settings.json")
        if let data = try? Data(contentsOf: file),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            if let n = obj["port"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
               let p = UInt16(exactly: n), p > 0 { return Int(p) }
            if let s = obj["port"] as? String, let n = UInt16(s), n > 0 { return Int(n) }
        }
        return 3425
    }

    static func scrub(_ s: String) -> String {
        let range = NSRange(s.startIndex..., in: s)
        if credentialRegex.firstMatch(in: s, range: range) != nil { return mask }
        let clean = emailRegex.stringByReplacingMatches(in: s, range: range, withTemplate: mask)
        return clean.contains("@") ? mask : clean
    }

    /// 递归把所有字符串（含字典的键）里的邮箱换掉
    static func scrub(_ v: Any) -> Any {
        switch v {
        case let s as String: return scrub(s)
        case let a as [Any]: return a.map { scrub($0) }
        case let d as [String: Any]: // 两个键打码后可能变成同一个，留第一个
            return Dictionary(d.map { (scrub($0.key), scrub($0.value)) }, uniquingKeysWith: { first, _ in first })
        default: return v
        }
    }

    /// 白名单字段也不能夹带任意子对象。错误、来源和说明只用于判断有无，不转发原文。
    private static func fields(_ keys: [String], of source: [String: Any]) -> [String: Any] {
        var out: [String: Any] = [:]
        for key in keys {
            guard let value = source[key] else { continue }
            if let s = value as? String, !s.isEmpty {
                switch key {
                case "error": out[key] = "unavailable"
                case "from": out[key] = "remote"
                case "text": out[key] = "…"
                default: out[key] = scrub(s)
                }
            } else if value is NSNumber || value is NSNull || value is String {
                out[key] = value
            } else if key == "reasoning_levels", let levels = value as? [String] {
                out[key] = levels.map { scrub($0) }
            }
        }
        return out
    }

    static func slim(_ route: Route, _ raw: Any) -> Any {
        let d = raw as? [String: Any] ?? [:]
        switch route {
        case .hello:
            return fields(["name", "version"], of: d)
        case .quotas:
            return ["data": (d["data"] as? [[String: Any]] ?? []).map(slimCard)]
        case .models:
            let models = (d["data"] as? [[String: Any]] ?? []).map { fields(modelKeys, of: $0) }
            return ["data": models]
        }
    }

    private static func slimCard(_ c: [String: Any]) -> [String: Any] {
        var out = fields(cardKeys, of: c)
        out["windows"] = (c["windows"] as? [[String: Any]] ?? []).map { fields(windowKeys, of: $0) }
        return out
    }

    struct Failure: Error { var message: String }
    private static let maxBytes = 1024 * 1024

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            // 只回 nil 还会等原请求的 3xx 响应体，直接取消
            task.cancel()
            completionHandler(nil)
        }
    }

    /// 真正去连 magpie。3 秒超时，不走代理，不带任何认证。
    static func fetch(_ route: Route, port number: Int) async throws -> Data {
        guard let url = URL(string: "http://127.0.0.1:\(number)\(route.upstream)") else { throw Failure(message: "地址不对") }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 3
        cfg.timeoutIntervalForResource = 3
        cfg.connectionProxyDictionary = [:]
        cfg.urlCredentialStorage = nil
        cfg.httpCookieStorage = nil
        cfg.httpShouldSetCookies = false
        cfg.urlCache = nil
        let session = URLSession(configuration: cfg, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 3
        let data: Data, resp: URLResponse
        do {
            (data, resp) = try await session.data(for: req)
        } catch let error as URLError where error.code == .cancelled {
            // 跳转时上面主动取消了请求，照旧报成 magpie 的错误
            throw Failure(message: "magpie 回了错误")
        }
        guard resp.url == url, (resp as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(message: "magpie 回了错误") }
        // 和 Windows 版一样最多收 1 MiB，回得异常大就当出错，不往页面转
        guard data.count <= maxBytes else { throw Failure(message: "magpie 回得太大") }
        return data
    }
}
