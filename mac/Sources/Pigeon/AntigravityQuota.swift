import Darwin
import Foundation

/// 只在页面请求时读取一次本机额度。运行器不接收来自 HTTP 的参数。
enum AntigravityQuota {
    static let path = "/api/antigravity/usage"

    enum Failure: String, Error {
        case missing, unavailable, timeout, invalid
        var body: Data { Hub.jsonData(["ok": false, "code": rawValue]) }
    }

    typealias Run = @Sendable () -> Result<Data, Failure>

    /// 阻塞调用，只在后台队列执行。不给交互输入，不收集诊断，也不继承工作目录里的项目配置。
    static func run(executable: String?, timeout: TimeInterval = 20) -> Result<Data, Failure> {
        guard let executable, executable.hasPrefix("/") else { return .failure(.missing) }
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = ["usage", "--json"]
        process.currentDirectoryURL = Paths.home
        // CLI 自己读本机登录状态，不把其他工具的密钥、会话标识或启动脚本传给它。
        let allowed: Set<String> = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "LC_ALL", "XDG_CONFIG_HOME",
                                    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]
        process.environment = ProcessInfo.processInfo.environment.filter { allowed.contains($0.key.uppercased()) }
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.standardOutput = output
        let done = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in done.signal() }
        do { try process.run() } catch { return .failure(.unavailable) }

        // 边读边等，避免写满管道后卡住。即使子进程保留了写端，等待 EOF 也有同一个期限。
        defer {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            try? output.fileHandleForReading.close()
        }
        let deadline = DispatchTime.now() + timeout
        var fd = pollfd(fd: output.fileHandleForReading.fileDescriptor, events: Int16(POLLIN), revents: 0)
        var buffer = [UInt8](repeating: 0, count: 8192)
        var data = Data()
        while true {
            let now = DispatchTime.now()
            guard now < deadline else { return .failure(.timeout) }
            let ms = (deadline.uptimeNanoseconds - now.uptimeNanoseconds) / 1_000_000
            let ready = poll(&fd, 1, Int32(clamping: ms + 1))
            if ready < 0 && errno == EINTR { continue }
            guard ready >= 0 else { return .failure(.unavailable) }
            guard ready > 0 else { return .failure(.timeout) }
            let n = Darwin.read(fd.fd, &buffer, buffer.count)
            if n < 0 && errno == EINTR { continue }
            guard n >= 0 else { return .failure(.unavailable) }
            if n == 0 { break }
            guard data.count + n <= 512 * 1024 else { return .failure(.invalid) }
            data.append(contentsOf: buffer.prefix(n))
        }
        guard done.wait(timeout: deadline) == .success else { return .failure(.timeout) }
        guard process.terminationReason == .exit, process.terminationStatus == 0 else { return .failure(.unavailable) }
        return .success(data)
    }

    /// 只认已知桶的 id 和对应窗口。分组名、账号、报错和其他原始字符串都不透传。
    static func response(_ result: Result<Data, Failure>, now: Date = Date()) -> Data {
        let data: Data
        switch result {
        case .failure(let failure): return failure.body
        case .success(let stdout): data = stdout
        }
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return Failure.invalid.body
        }
        if let status = root["status"] as? String, ["error", "failed", "failure"].contains(status.lowercased()) {
            return Failure.unavailable.body
        }
        guard let command = root["command"] as? [String: Any],
              let payload = command["data"] as? [String: Any],
              let groups = payload["groups"] as? [[String: Any]] else { return Failure.invalid.body }

        let buckets = groups.flatMap { $0["buckets"] as? [[String: Any]] ?? [] }
        var output: [[String: Any]] = []
        for id in ["gemini", "3p"] {
            var windows: [[String: Any]] = []
            for window in ["weekly", "5h"] {
                guard let bucket = buckets.first(where: { $0["id"] as? String == id + "-" + window }),
                      bucket["window"] as? String == window,
                      let fraction = bucket["remaining_fraction"] as? NSNumber,
                      CFGetTypeID(fraction) != CFBooleanGetTypeID(), fraction.doubleValue.isFinite else { continue }
                let percent = (min(1, max(0, fraction.doubleValue)) * 10_000).rounded() / 100
                windows.append(["window": window, "remaining": percent, "resetsAt": resetTime(bucket["reset_time"])])
            }
            if !windows.isEmpty { output.append(["id": id, "windows": windows]) }
        }
        guard !output.isEmpty else { return Failure.invalid.body }
        return Hub.jsonData(["ok": true, "readAt": now.ISO8601Format(), "groups": output])
    }

    private static func resetTime(_ value: Any?) -> String {
        guard let s = value as? String, s.utf8.count <= 40,
              let date = (try? Date(s, strategy: .iso8601)) ?? (try? Date(s, strategy: .iso8601.time(includingFractionalSeconds: true)))
        else { return "" }
        return date.ISO8601Format()
    }
}
