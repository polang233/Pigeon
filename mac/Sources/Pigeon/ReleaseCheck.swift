import Foundation

/// 供「关于」里的检查按钮和启动后的自动检查调用（网页每次启动最多自动查一次，设置里能关）。
/// 不要挂到刷新或 GET /api/version。全进程共用一个检查器，不持久化结果，也不重试。只返回发布页，不提供下载或安装入口。
actor ReleaseCheck {
    static let shared = ReleaseCheck()
    private static let endpoint = URL(string: "https://api.github.com/repos/polang233/Pigeon/releases/latest")!
    private static let maxBytes = 256 * 1024
    private static let interval = 60
    private let now: @Sendable () -> TimeInterval
    private let protocolClass: URLProtocol.Type?
    private var checking = false
    private var nextCheck: TimeInterval = 0

    private init() {
        now = { ProcessInfo.processInfo.systemUptime }
        protocolClass = nil
    }

    /// 离线测试独立计时和拦截请求，不能替换生产实例的地址。
    init(protocolClass: URLProtocol.Type, now: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.protocolClass = protocolClass
        self.now = now
    }

    /// 本机版本只在收到发布信息后用于比较。返回值可直接交给 Hub.jsonData。
    func check(currentVersion: String = (Bundle.main.infoDictionary?["PigeonVersion"] ?? Bundle.main.infoDictionary?["CFBundleShortVersionString"]) as? String ?? "") async -> sending [String: Any] {
        guard !checking else { return ["ok": false, "code": "busy"] }
        let remaining = nextCheck - now()
        if remaining > 0 {
            return ["ok": false, "code": "rate_limited", "retryAfter": Int(ceil(remaining))]
        }
        checking = true
        defer { checking = false }
        nextCheck = now() + Double(Self.interval)
        do {
            let data = try await fetch()
            return Self.summary(data, currentVersion: currentVersion)
        } catch Failure.limited(let seconds) {
            nextCheck = now() + Double(seconds)
            return ["ok": false, "code": "rate_limited", "retryAfter": seconds]
        } catch Failure.invalid {
            return ["ok": false, "code": "invalid"]
        } catch {
            return ["ok": false, "code": "unavailable"]
        }
    }

    private enum Failure: Error {
        case limited(Int), invalid, unavailable
    }

    private final class Policy: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            // 只回 nil 仍会继续等原请求的 3xx 响应体。
            task.cancel()
            completionHandler(nil)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            // 保留系统的 TLS 信任检查，拒绝提供登录凭据或客户端证书。
            let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
            completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
        }
    }

    private func fetch() async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 5
        config.timeoutIntervalForResource = 8
        if let protocolClass { config.protocolClasses = [protocolClass] }
        let session = URLSession(configuration: config, delegate: Policy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var request = URLRequest(url: Self.endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.setValue("Pigeon", forHTTPHeaderField: "User-Agent")
        request.setValue("en", forHTTPHeaderField: "Accept-Language")
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.url == Self.endpoint else { throw Failure.invalid }
        if http.statusCode == 403 || http.statusCode == 429 {
            let retry = Int(http.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 0
            var seconds = max(Self.interval, retry)
            if http.value(forHTTPHeaderField: "X-RateLimit-Remaining") == "0",
               let reset = Int(http.value(forHTTPHeaderField: "X-RateLimit-Reset") ?? ""), reset > 0 {
                seconds = max(seconds, reset - Int(Date().timeIntervalSince1970))
            }
            throw Failure.limited(min(seconds, 86400))
        }
        guard http.statusCode == 200 else { throw Failure.unavailable }
        guard http.expectedContentLength <= Self.maxBytes else { throw Failure.invalid }
        // 还要限制实际读到的解压后字节数，不能只相信 Content-Length。
        var data = Data()
        for try await byte in bytes {
            guard data.count < Self.maxBytes else { throw Failure.invalid }
            data.append(byte)
        }
        return data
    }

    private struct Release: Decodable {
        let tag_name: String
        let html_url: String
        let draft: Bool
        let prerelease: Bool
        let assets: [Asset]

        struct Asset: Decodable {
            let name: String
            let state: String
            let browser_download_url: String
            let digest: String?
        }
    }

    /// 只比较三段十进制稳定版，拒绝前导零、溢出、预发布或构建后缀。
    private static func stable(_ version: String) -> [UInt]? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        let numbers = parts.compactMap { UInt($0) }
        guard numbers.map(String.init).joined(separator: ".") == version else { return nil }
        return numbers
    }

    private static func summary(_ data: Data, currentVersion: String) -> [String: Any] {
        guard let release = try? JSONDecoder().decode(Release.self, from: data),
              !release.draft, !release.prerelease else { return ["ok": false, "code": "invalid"] }
        let tag = release.tag_name
        guard tag.hasPrefix("v") else { return ["ok": false, "code": "invalid"] }
        let version = String(tag.dropFirst())
        // 仓库曾以两种大小写出现。只接受完整、逐字匹配的 GitHub 地址，不解析或转发任意 URL。
        let roots = ["https://github.com/polang233/Pigeon/releases", "https://github.com/polang233/pigeon/releases"]
        guard let latest = stable(version),
              let root = roots.first(where: { release.html_url == "\($0)/tag/\(tag)" }) else {
            return ["ok": false, "code": "invalid"]
        }
        let status: String
        if let current = stable(currentVersion) {
            status = current == latest ? "current" : current.lexicographicallyPrecedes(latest) ? "available" : "ahead"
        } else {
            status = "unknown"
        }
        var result: [String: Any] = [
            "ok": true, "status": status, "latestVersion": version, "releaseURL": "\(roots[0])/tag/\(tag)",
        ]
        let name = "Pigeon-\(version).dmg"
        let matches = release.assets.filter { $0.name == name }
        if matches.count == 1, let asset = matches.first, asset.state == "uploaded",
           asset.browser_download_url == "\(root)/download/\(tag)/\(name)" {
            result["dmgName"] = name
            // GitHub 公布的摘要仅供手动核对。旧包可能没有摘要，不能据此断言签名或公证状态。
            if let digest = asset.digest, digest.hasPrefix("sha256:") {
                let hash = digest.dropFirst(7)
                if hash.utf8.count == 64, hash.allSatisfy({ $0.isASCII && $0.isHexDigit }) {
                    result["sha256"] = hash.lowercased()
                }
            }
        }
        return result
    }
}
