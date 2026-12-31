import Foundation

/// 供「关于」里的检查按钮和启动后的自动检查调用（网页每次启动最多自动查一次，设置里能关）。
/// 不要挂到刷新或 GET /api/version。全进程共用一个检查器。网页只拿到发布摘要，下载器在进程内取得已验证的附件。
actor ReleaseCheck {
    static let shared = ReleaseCheck()
    private static let endpoint = URL(string: "https://api.github.com/repos/polang233/Pigeon/releases/latest")!
    private static let maxBytes = 256 * 1024
    private static let interval = 60
    private let now: @Sendable () -> TimeInterval
    private let protocolClass: URLProtocol.Type?
    private var checking = false
    private var nextCheck: TimeInterval = 0
    private var candidate: Candidate?
    private var checkedAt: TimeInterval?

    struct Candidate: Sendable {
        let version: String
        let url: URL
        let sha256: String

        fileprivate init(version: String, url: URL, sha256: String) {
            self.version = version
            self.url = url
            self.sha256 = sha256
        }
    }

    static var currentVersion: String {
        (Bundle.main.infoDictionary?["PigeonVersion"] ?? Bundle.main.infoDictionary?["CFBundleShortVersionString"]) as? String ?? ""
    }

    /// 用户点安装或重试后才调用。已有新鲜结果时复用，包括缺附件的结果。
    func installCandidate(currentVersion: String = ReleaseCheck.currentVersion) async throws -> Candidate {
        if checkedAt.map({ now() - $0 >= 900 }) ?? true {
            let result = await check(currentVersion: currentVersion)
            guard result["ok"] as? Bool == true else { throw ReleaseUpdateError.check }
        }
        guard let candidate, Self.isNewer(candidate.version, than: currentVersion) else {
            throw ReleaseUpdateError.asset
        }
        return candidate
    }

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
    func check(currentVersion: String = ReleaseCheck.currentVersion) async -> sending [String: Any] {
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
            let (summary, asset) = Self.summary(data, currentVersion: currentVersion)
            checkedAt = summary["ok"] as? Bool == true ? now() : nil
            candidate = asset
            return summary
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
        let body: Notes?

        // 正文格式不对不影响检查版本和验证附件。
        struct Notes: Decodable {
            let text: String?
            init(from decoder: Decoder) throws {
                let value = try decoder.singleValueContainer()
                guard let body = try? value.decode(String.self) else { text = nil; return }
                var bytes = 0
                text = String(body.prefix { character in
                    bytes += character.utf8.count
                    return bytes <= 16 * 1024
                })
            }
        }

        struct Asset: Decodable {
            let name: String
            let state: String
            let browser_download_url: String
            let digest: String?
        }
    }

    /// 只比较三段十进制稳定版，拒绝前导零、溢出、预发布或构建后缀。
    static func stable(_ version: String) -> [UInt]? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        let numbers = parts.compactMap { UInt($0) }
        guard numbers.map(String.init).joined(separator: ".") == version else { return nil }
        return numbers
    }

    static func isNewer(_ target: String, than current: String) -> Bool {
        guard let old = stable(current), let new = stable(target) else { return false }
        return old.lexicographicallyPrecedes(new)
    }

    static func summary(_ data: Data, currentVersion: String) -> ([String: Any], Candidate?) {
        guard let release = try? JSONDecoder().decode(Release.self, from: data),
              !release.draft, !release.prerelease else { return (["ok": false, "code": "invalid"], nil) }
        let tag = release.tag_name
        guard tag.hasPrefix("v") else { return (["ok": false, "code": "invalid"], nil) }
        let version = String(tag.dropFirst())
        // 仓库曾以两种大小写出现。只接受完整、逐字匹配的 GitHub 地址，不解析或转发任意 URL。
        let roots = ["https://github.com/polang233/Pigeon/releases", "https://github.com/polang233/pigeon/releases"]
        guard let latest = stable(version),
              let root = roots.first(where: { release.html_url == "\($0)/tag/\(tag)" }) else {
            return (["ok": false, "code": "invalid"], nil)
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
        if let notes = release.body?.text { result["notes"] = notes }
        let name = "Pigeon-\(version).dmg"
        let matches = release.assets.filter { $0.name == name }
        guard status == "available", matches.count == 1, let asset = matches.first, asset.state == "uploaded",
              asset.browser_download_url == "\(root)/download/\(tag)/\(name)",
              let url = URL(string: asset.browser_download_url),
              let digest = asset.digest, digest.hasPrefix("sha256:") else { return (result, nil) }
        let hash = digest.dropFirst(7)
        guard hash.utf8.count == 64, hash.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return (result, nil) }
        // 公开包是 ad-hoc 签名且没有公证。SHA-256 只能确认与 GitHub 上的附件一致，不能证明发布者身份。
        result["installable"] = true
        return (result, Candidate(version: version, url: url, sha256: hash.lowercased()))
    }
}
