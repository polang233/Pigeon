import CryptoKit
import Foundation

enum ReleaseUpdateError: String, Error, Sendable {
    case check, asset, location, download, checksum, image, bundle, signature, gatekeeper, gatekeeperUnavailable, copy, restart, rollback, restore, plugin
}

enum ReleaseDownload {
    static let limit = 256 * 1024 * 1024
    private static let hosts: Set<String> = ["release-assets.githubusercontent.com", "objects.githubusercontent.com",
                                             "github-releases.githubusercontent.com"]
    static func allowsRedirect(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "https", let host = parts.host, hosts.contains(host),
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil else { return false }
        return true
    }

    private final class Policy: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private var hops = 0
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            let allowed = lock.withLock { hops += 1; return hops <= 5 }
            guard allowed, let url = request.url, ReleaseDownload.allowsRedirect(url) else {
                task.cancel()
                completionHandler(nil)
                return
            }
            completionHandler(ReleaseDownload.request(url))
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
            completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
        }
    }

    private static func request(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue("Pigeon", forHTTPHeaderField: "User-Agent")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        return request
    }

    /// 限制实际写入量。一边写一边比对 GitHub 给出的摘要，验证前不会挂载。
    static func fetch(_ asset: ReleaseCheck.Candidate, to file: URL,
                      progress: @Sendable (Int, Int?) async -> Void) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 300
        let session = URLSession(configuration: config, delegate: Policy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (bytes, response) = try await session.bytes(for: request(asset.url))
            guard let http = response as? HTTPURLResponse, http.statusCode == 200, let url = http.url,
                  url == asset.url || allowsRedirect(url) else { throw ReleaseUpdateError.download }
            try await write(bytes, to: file, expected: http.expectedContentLength,
                            sha256: asset.sha256, progress: progress)
        } catch let error as ReleaseUpdateError {
            throw error
        } catch {
            throw ReleaseUpdateError.download
        }
    }

    static func write<Bytes: AsyncSequence>(_ bytes: Bytes, to file: URL, expected: Int64, sha256: String,
                                           limit: Int = limit, progress: (Int, Int?) async -> Void) async throws
      where Bytes.Element == UInt8 {
        guard expected <= limit, FileManager.default.createFile(atPath: file.path, contents: nil,
                                                                attributes: [.posixPermissions: 0o600]) else {
            throw ReleaseUpdateError.download
        }
        let handle = try FileHandle(forWritingTo: file)
        defer { try? handle.close() }
        let total = expected > 0 ? Int(expected) : nil
        var hasher = SHA256()
        var chunk = Data(capacity: 64 * 1024)
        var count = 0
        var reported = ContinuousClock.now
        for try await byte in bytes {
            guard count < limit else { throw ReleaseUpdateError.download }
            count += 1
            chunk.append(byte)
            if chunk.count == 64 * 1024 {
                try handle.write(contentsOf: chunk)
                hasher.update(data: chunk)
                chunk.removeAll(keepingCapacity: true)
                if reported.duration(to: .now) >= .milliseconds(200) {
                    await progress(count, total)
                    reported = .now
                }
            }
        }
        guard count > 0, total == nil || count == total else { throw ReleaseUpdateError.download }
        try handle.write(contentsOf: chunk)
        hasher.update(data: chunk)
        let actual = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        guard actual == sha256 else { throw ReleaseUpdateError.checksum }
        await progress(count, total)
    }
}
